import type { ChannelCatalogEntry, NewPlayInput } from "../db/types";

export const XMPLAYLIST_USER_AGENT = "xm-sync/1.0";
export const DEFAULT_XMPLAYLIST_BASE_URL = "https://xmplaylist.com";

export interface StationPageResult {
  plays: NewPlayInput[];
  nextCursor: string | null;
  channelName: string | null;
  rawCount: number;
}

export interface FetchJsonOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeTextForDedupe(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function buildDedupeKey(
  channelSlug: string,
  playedAtMs: number,
  artist: string,
  title: string,
): string {
  return `${channelSlug.trim().toLowerCase()}:${playedAtMs}:${normalizeTextForDedupe(artist)}:${normalizeTextForDedupe(title)}`;
}

export function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    // Distinguish epoch seconds vs milliseconds
    if (raw > 1e11) return Math.trunc(raw);
    if (raw > 1e8) return Math.trunc(raw * 1000);
    return null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      return parseTimestampMs(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

export function extractSpotifyInfo(rawItem: Record<string, unknown>): {
  spotify_id: string | null;
  spotify_uri: string | null;
  album_art_url: string | null;
} {
  let spotifyId: string | null = null;
  let albumArtUrl: string | null = null;

  const spotifyObj =
    isRecord(rawItem.spotify) ? rawItem.spotify : isRecord(rawItem.links) ? rawItem.links : null;

  const candidateIdStrings: unknown[] = [
    rawItem.spotify_id,
    rawItem.spotifyId,
    spotifyObj?.id,
    spotifyObj?.track_id,
    spotifyObj?.trackId,
  ];
  for (const cand of candidateIdStrings) {
    if (typeof cand === "string" && /^[A-Za-z0-9]{22}$/.test(cand.trim())) {
      spotifyId = cand.trim();
      break;
    }
  }

  const candidateUrisOrUrls: unknown[] = [
    rawItem.spotify_uri,
    rawItem.spotifyUri,
    rawItem.spotify_url,
    rawItem.spotifyUrl,
    spotifyObj?.uri,
    spotifyObj?.url,
    spotifyObj?.href,
    spotifyObj?.external_url,
    isRecord(spotifyObj?.external_urls) ? spotifyObj.external_urls.spotify : undefined,
  ];

  if (Array.isArray(rawItem.links)) {
    for (const link of rawItem.links) {
      if (isRecord(link) && link.site === "spotify" && typeof link.url === "string") {
        candidateUrisOrUrls.push(link.url);
      }
    }
  }

  if (!spotifyId) {
    for (const cand of candidateUrisOrUrls) {
      if (typeof cand !== "string") continue;
      const uriMatch = /spotify:track:([A-Za-z0-9]{22})/.exec(cand);
      if (uriMatch?.[1]) {
        spotifyId = uriMatch[1];
        break;
      }
      const urlMatch = /open\.spotify\.com\/track\/([A-Za-z0-9]{22})/.exec(cand);
      if (urlMatch?.[1]) {
        spotifyId = urlMatch[1];
        break;
      }
    }
  }

  const candidateArt: unknown[] = [
    rawItem.album_art_url,
    rawItem.albumArtUrl,
    rawItem.cover,
    rawItem.image,
    spotifyObj?.albumImageMedium,
    spotifyObj?.albumImageLarge,
    spotifyObj?.albumImageSmall,
    spotifyObj?.cover,
    spotifyObj?.album_art,
    spotifyObj?.image,
    isRecord(spotifyObj?.album) && Array.isArray(spotifyObj.album.images)
      ? (spotifyObj.album.images[0] as Record<string, unknown> | undefined)?.url
      : undefined,
  ];
  for (const cand of candidateArt) {
    if (typeof cand === "string" && /^https?:\/\//i.test(cand.trim())) {
      albumArtUrl = cand.trim();
      break;
    }
  }

  return {
    spotify_id: spotifyId,
    spotify_uri: spotifyId ? `spotify:track:${spotifyId}` : null,
    album_art_url: albumArtUrl,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractArtistString(raw: unknown): string | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed || null;
  }
  if (Array.isArray(raw)) {
    const names = raw
      .map((entry) => {
        if (typeof entry === "string") return entry.trim();
        if (isRecord(entry) && typeof entry.name === "string") return entry.name.trim();
        return "";
      })
      .filter((s) => s.length > 0);
    return names.length > 0 ? names.join(", ") : null;
  }
  if (isRecord(raw) && typeof raw.name === "string") {
    const trimmed = raw.name.trim();
    return trimmed || null;
  }
  return null;
}

export function parseStationPayload(channelSlug: string, payload: unknown): StationPageResult {
  const normalizedSlug = channelSlug.trim().toLowerCase();
  if (!isRecord(payload)) {
    return { plays: [], nextCursor: null, channelName: null, rawCount: 0 };
  }

  let channelName: string | null = null;
  if (isRecord(payload.channel)) {
    const cand = payload.channel.name ?? payload.channel.title ?? payload.channel.displayName;
    if (typeof cand === "string" && cand.trim()) {
      channelName = cand.trim();
    }
  } else if (typeof payload.name === "string" && payload.name.trim()) {
    channelName = payload.name.trim();
  }

  const rawItems: unknown[] = Array.isArray(payload.results)
    ? payload.results
    : Array.isArray(payload.items)
      ? payload.items
      : Array.isArray(payload.plays)
        ? payload.plays
        : [];

  const plays: NewPlayInput[] = [];
  let oldestTsInPage: number | null = null;

  for (const item of rawItems) {
    if (!isRecord(item)) continue;

    const trackObj = isRecord(item.track) ? item.track : item;
    const playedAtMs =
      parseTimestampMs(item.timestamp) ??
      parseTimestampMs(item.played_at) ??
      parseTimestampMs(item.playedAt) ??
      parseTimestampMs(item.start_time) ??
      parseTimestampMs(item.date);

    const artist =
      extractArtistString(trackObj.artists) ??
      extractArtistString(trackObj.artist) ??
      extractArtistString(item.artists) ??
      extractArtistString(item.artist);

    const rawTitle = trackObj.title ?? trackObj.name ?? item.title ?? item.name;
    const title = typeof rawTitle === "string" ? rawTitle.trim() : "";

    if (playedAtMs === null || !artist || !title) {
      continue;
    }

    if (oldestTsInPage === null || playedAtMs < oldestTsInPage) {
      oldestTsInPage = playedAtMs;
    }

    const spotify = extractSpotifyInfo({
      ...trackObj,
      ...item,
      spotify: item.spotify ?? trackObj.spotify,
    });

    plays.push({
      dedupe_key: buildDedupeKey(normalizedSlug, playedAtMs, artist, title),
      channel_slug: normalizedSlug,
      played_at: playedAtMs,
      artist,
      title,
      spotify_id: spotify.spotify_id,
      spotify_uri: spotify.spotify_uri,
      album_art_url: spotify.album_art_url,
    });
  }

  let nextCursor: string | null = null;
  if (typeof payload.next === "string" && payload.next.trim()) {
    try {
      const nextUrl = new URL(payload.next, DEFAULT_XMPLAYLIST_BASE_URL);
      nextCursor = nextUrl.searchParams.get("last") ?? payload.next.trim();
    } catch {
      nextCursor = payload.next.trim();
    }
  } else if (typeof payload.last === "number" || typeof payload.last === "string") {
    nextCursor = String(payload.last);
  } else if (oldestTsInPage !== null) {
    nextCursor = String(oldestTsInPage);
  }

  return {
    plays,
    nextCursor,
    channelName,
    rawCount: rawItems.length,
  };
}

export function parseFeedCatalog(payload: unknown): ChannelCatalogEntry[] {
  const rawList: unknown[] = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.results)
      ? payload.results
      : isRecord(payload) && Array.isArray(payload.channels)
        ? payload.channels
        : isRecord(payload) && Array.isArray(payload.stations)
          ? payload.stations
          : [];

  const seen = new Set<string>();
  const entries: ChannelCatalogEntry[] = [];

  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const channelObj = isRecord(item.channel) ? item.channel : item;
    // Never fall back to item.id (which is a UUID on both /api/station and /api/feed)
    const rawSlug =
      channelObj.deeplink ?? channelObj.slug ?? item.channelId ?? item.channel_slug;
    if (typeof rawSlug !== "string") continue;

    const slug = rawSlug.trim().toLowerCase().replace(/^\/+/, "");
    if (!slug || !/^[a-z0-9_-]+$/.test(slug) || seen.has(slug)) continue;

    const rawName = channelObj.name ?? channelObj.title ?? channelObj.display_name ?? slug;
    const displayName = typeof rawName === "string" && rawName.trim() ? rawName.trim() : slug;

    const rawGenre =
      typeof channelObj.genre === "string"
        ? channelObj.genre
        : Array.isArray(channelObj.genres) && typeof channelObj.genres[0] === "string"
          ? channelObj.genres[0]
          : null;

    seen.add(slug);
    entries.push({
      slug,
      display_name: displayName,
      channel_number:
        typeof channelObj.number === "number" || typeof channelObj.number === "string"
          ? channelObj.number
          : null,
      genre: rawGenre,
    });
  }

  return entries.sort((a, b) => a.display_name.localeCompare(b.display_name));
}

export class HttpStatusError extends Error {
  status: number;
  url: string;
  retryable: boolean;

  constructor(status: number, url: string, message?: string) {
    super(message ?? `xmplaylist API returned HTTP ${status} for ${url}`);
    this.name = "HttpStatusError";
    this.status = status;
    this.url = url;
    this.retryable = status === 429 || status >= 500;
  }
}

export async function fetchXmplaylistJson(
  url: string,
  options: FetchJsonOptions = {},
): Promise<unknown> {
  const maxRetries = options.maxRetries ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 400;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const fetchFn = options.fetchImpl ?? fetch;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchFn(url, {
        method: "GET",
        headers: {
          "User-Agent": XMPLAYLIST_USER_AGENT,
          Accept: "application/json",
        },
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (response.ok) {
        return await response.json();
      }

      const httpErr = new HttpStatusError(response.status, url);
      if (!httpErr.retryable || attempt === maxRetries) {
        throw httpErr;
      }

      const retryAfterHeader = response.headers.get("Retry-After");
      let delayMs = baseDelayMs * Math.pow(2, attempt);
      if (retryAfterHeader) {
        const seconds = Number.parseFloat(retryAfterHeader);
        if (Number.isFinite(seconds) && seconds > 0) {
          delayMs = Math.min(seconds * 1000, 10_000);
        }
      }
      // Small deterministic-safe jitter (non-security)
      delayMs += (attempt + 1) * 75;
      await sleep(delayMs);
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof HttpStatusError && !err.retryable) {
        throw err;
      }
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt === maxRetries) {
        throw lastError;
      }
      await sleep(baseDelayMs * Math.pow(2, attempt));
    }
  }

  throw lastError ?? new Error(`Failed to fetch ${url}`);
}

export async function fetchStationPage(
  baseUrl: string,
  slug: string,
  cursor?: string | null,
  options?: FetchJsonOptions,
): Promise<StationPageResult> {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanSlug = encodeURIComponent(slug.trim().toLowerCase());
  const url = new URL(`${cleanBase}/api/station/${cleanSlug}`);
  if (cursor) {
    url.searchParams.set("last", cursor);
  }
  const payload = await fetchXmplaylistJson(url.toString(), options);
  return parseStationPayload(slug, payload);
}

export async function fetchChannelCatalog(
  baseUrl: string,
  options?: FetchJsonOptions,
): Promise<ChannelCatalogEntry[]> {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const payload = await fetchXmplaylistJson(`${cleanBase}/api/station`, options);
  return parseFeedCatalog(payload);
}
