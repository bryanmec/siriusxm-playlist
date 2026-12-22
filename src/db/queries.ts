import type {
  ArtistChartItem,
  BackfillStatus,
  ChannelRow,
  ChannelWithStats,
  ChartsQueryOptions,
  HealthSummary,
  NewPlayInput,
  PlayWithChannel,
  PlaysQueryOptions,
  PlaysQueryResult,
  ShowWindowFilter,
  SyncRunRow,
  SyncRunStatus,
  SyncRunType,
  TrackChartItem,
} from "./types";

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function getTzFormatter(timezone: string): Intl.DateTimeFormat {
  let fmt = FORMATTER_CACHE.get(timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    FORMATTER_CACHE.set(timezone, fmt);
  }
  return fmt;
}

export interface LocalDateParts {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
  second: number;
}

export function getLocalDateParts(utcMs: number, timezone: string): LocalDateParts {
  const parts = getTzFormatter(timezone).formatToParts(new Date(utcMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number.parseInt(part.value, 10);
        break;
      case "month":
        month = Number.parseInt(part.value, 10);
        break;
      case "day":
        day = Number.parseInt(part.value, 10);
        break;
      case "weekday":
        weekday = WEEKDAY_MAP[part.value] ?? 0;
        break;
      case "hour":
        hour = Number.parseInt(part.value, 10) % 24;
        break;
      case "minute":
        minute = Number.parseInt(part.value, 10);
        break;
      case "second":
        second = Number.parseInt(part.value, 10);
        break;
    }
  }

  return { year, month, day, weekday, hour, minute, second };
}

/**
 * Convert a local wall-clock date/time in an IANA timezone to UTC epoch ms.
 * Iterative refinement handles DST spring-forward and fall-back transitions cleanly.
 */
export function localDateTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetAsUtc;

  for (let i = 0; i < 3; i++) {
    const local = getLocalDateParts(guess, timezone);
    const localAsUtc = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
      0,
    );
    const diff = localAsUtc - targetAsUtc;
    if (diff === 0) {
      break;
    }
    guess -= diff;
  }

  return guess;
}

export function formatLocalTimestamp(utcMs: number, timezone: string): string {
  const p = getLocalDateParts(utcMs, timezone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

export function parseTimeToMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number.parseInt(match[1] ?? "", 10);
  const minutes = Number.parseInt(match[2] ?? "", 10);
  if (Number.isNaN(hours) || Number.isNaN(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * DST-safe check of whether a UTC timestamp falls inside a recurring weekly show window.
 * Supports same-day windows (startMinute < endMinute) and overnight wrapping windows
 * (endMinute <= startMinute, e.g., Saturday 22:00 to Sunday 02:00).
 */
export function matchesShowWindow(utcMs: number, window: ShowWindowFilter): boolean {
  const local = getLocalDateParts(utcMs, window.timezone);
  const minuteOfDay = local.hour * 60 + local.minute;

  if (window.endMinute > window.startMinute) {
    return (
      local.weekday === window.dayOfWeek &&
      minuteOfDay >= window.startMinute &&
      minuteOfDay < window.endMinute
    );
  }

  // Overnight window: [startMinute, 1440) on dayOfWeek OR [0, endMinute) on (dayOfWeek + 1) % 7
  const nextDay = (window.dayOfWeek + 1) % 7;
  if (local.weekday === window.dayOfWeek && minuteOfDay >= window.startMinute) {
    return true;
  }
  if (local.weekday === nextDay && minuteOfDay < window.endMinute) {
    return true;
  }
  return false;
}

/**
 * Computes exact UTC [startMs, endMs) intervals for a recurring show window inside [fromMs, toMs].
 * Returns null if the span would generate more than `maxIntervals` intervals (caller falls back to JS filter).
 */
export function computeShowWindowUtcRanges(
  fromMs: number,
  toMs: number,
  window: ShowWindowFilter,
  maxIntervals = 40,
): Array<[number, number]> | null {
  if (toMs < fromMs) return [];

  const msPerDay = 86_400_000;
  // Pad by 2 days on each side so overnight windows straddling boundaries are never clipped
  const startLocal = getLocalDateParts(fromMs - msPerDay * 2, window.timezone);
  const endLocal = getLocalDateParts(toMs + msPerDay * 2, window.timezone);

  const cursor = new Date(Date.UTC(startLocal.year, startLocal.month - 1, startLocal.day));
  const limitDate = new Date(Date.UTC(endLocal.year, endLocal.month - 1, endLocal.day));

  const intervals: Array<[number, number]> = [];
  const startHour = Math.floor(window.startMinute / 60);
  const startMin = window.startMinute % 60;
  const endHour = Math.floor(window.endMinute / 60);
  const endMin = window.endMinute % 60;
  const wrapsOvernight = window.endMinute <= window.startMinute;

  while (cursor <= limitDate) {
    if (cursor.getUTCDay() === window.dayOfWeek) {
      const y = cursor.getUTCFullYear();
      const m = cursor.getUTCMonth() + 1;
      const d = cursor.getUTCDate();

      const startUtc = localDateTimeToUtcMs(y, m, d, startHour, startMin, window.timezone);

      let endY = y;
      let endM = m;
      let endD = d;
      if (wrapsOvernight) {
        const next = new Date(cursor.getTime() + msPerDay);
        endY = next.getUTCFullYear();
        endM = next.getUTCMonth() + 1;
        endD = next.getUTCDate();
      }

      const endUtc = localDateTimeToUtcMs(endY, endM, endD, endHour, endMin, window.timezone);
      const clampedStart = Math.max(startUtc, fromMs);
      const clampedEnd = Math.min(endUtc - 1, toMs);

      if (clampedStart <= clampedEnd) {
        intervals.push([clampedStart, clampedEnd]);
        if (intervals.length > maxIntervals) {
          return null;
        }
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return intervals;
}

/**
 * Safely convert freeform search input into an FTS5 MATCH query string.
 * Wraps each token in quotes with a prefix wildcard so punctuation cannot trigger FTS syntax errors.
 */
export function sanitizeFtsQuery(raw: string | undefined): string | null {
  if (!raw) return null;
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/"/g, "").trim())
    .filter((t) => t.length > 0 && /[\p{L}\p{N}]/u.test(t));

  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(" ");
}

function parseChannelList(channel?: string): string[] {
  if (!channel) return [];
  return channel
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0 && s !== "all");
}

interface FilterClauseResult {
  joins: string;
  whereSql: string;
  params: unknown[];
  needsJsShowWindowFilter: boolean;
}

async function buildPlaysFilterClauses(
  db: D1Database,
  opts: { channel?: string; q?: string; from?: number; to?: number; showWindow?: ShowWindowFilter },
): Promise<FilterClauseResult> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  let joins = "INNER JOIN channels c ON c.slug = p.channel_slug";
  let needsJsShowWindowFilter = false;

  const ftsQuery = sanitizeFtsQuery(opts.q);
  if (ftsQuery) {
    joins = `INNER JOIN plays_fts fts ON fts.rowid = p.id ${joins}`;
    conditions.push("plays_fts MATCH ?");
    params.push(ftsQuery);
  }

  const channels = parseChannelList(opts.channel);
  if (channels.length === 1) {
    conditions.push("p.channel_slug = ?");
    params.push(channels[0]);
  } else if (channels.length > 1) {
    const placeholders = channels.map(() => "?").join(", ");
    conditions.push(`p.channel_slug IN (${placeholders})`);
    params.push(...channels);
  }

  if (typeof opts.from === "number" && Number.isFinite(opts.from)) {
    conditions.push("p.played_at >= ?");
    params.push(opts.from);
  }
  if (typeof opts.to === "number" && Number.isFinite(opts.to)) {
    conditions.push("p.played_at <= ?");
    params.push(opts.to);
  }

  if (opts.showWindow) {
    let rangeFrom = opts.from;
    let rangeTo = opts.to;

    if (rangeFrom === undefined || rangeTo === undefined) {
      const bounds = await db
        .prepare("SELECT MIN(played_at) AS min_ts, MAX(played_at) AS max_ts FROM plays")
        .first<{ min_ts: number | null; max_ts: number | null }>();
      if (bounds?.min_ts != null && bounds?.max_ts != null) {
        rangeFrom = rangeFrom ?? bounds.min_ts;
        rangeTo = rangeTo ?? bounds.max_ts;
      }
    }

    if (rangeFrom !== undefined && rangeTo !== undefined) {
      const intervals = computeShowWindowUtcRanges(rangeFrom, rangeTo, opts.showWindow, 35);
      if (intervals !== null) {
        if (intervals.length === 0) {
          conditions.push("1 = 0");
        } else {
          const orClauses = intervals.map(() => "(p.played_at >= ? AND p.played_at <= ?)");
          conditions.push(`(${orClauses.join(" OR ")})`);
          for (const [startMs, endMs] of intervals) {
            params.push(startMs, endMs);
          }
        }
      } else {
        needsJsShowWindowFilter = true;
      }
    } else {
      needsJsShowWindowFilter = true;
    }
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  return { joins, whereSql, params, needsJsShowWindowFilter };
}

export async function queryPlays(
  db: D1Database,
  opts: PlaysQueryOptions,
): Promise<PlaysQueryResult> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);

  const { joins, whereSql, params, needsJsShowWindowFilter } = await buildPlaysFilterClauses(db, opts);

  if (needsJsShowWindowFilter && opts.showWindow) {
    // Fallback for multi-year All-Time show-window scans
    const rows = await db
      .prepare(
        `SELECT p.id, p.dedupe_key, p.channel_slug, p.played_at, p.artist, p.title,
                p.spotify_id, p.spotify_uri, p.album_art_url,
                c.display_name AS channel_display_name, c.sync_enabled AS channel_sync_enabled
         FROM plays p
         ${joins}
         ${whereSql}
         ORDER BY p.played_at DESC
         LIMIT 5000`,
      )
      .bind(...params)
      .all<PlayWithChannel>();

    const filtered = (rows.results ?? []).filter((row) =>
      matchesShowWindow(row.played_at, opts.showWindow!),
    );
    const slice = filtered.slice(offset, offset + limit);
    return {
      plays: slice,
      total: filtered.length,
      limit,
      offset,
      hasMore: offset + slice.length < filtered.length,
    };
  }

  const countRow = await db
    .prepare(`SELECT COUNT(*) AS total FROM plays p ${joins} ${whereSql}`)
    .bind(...params)
    .first<{ total: number }>();

  const total = Number(countRow?.total ?? 0);

  const rows = await db
    .prepare(
      `SELECT p.id, p.dedupe_key, p.channel_slug, p.played_at, p.artist, p.title,
              p.spotify_id, p.spotify_uri, p.album_art_url,
              c.display_name AS channel_display_name, c.sync_enabled AS channel_sync_enabled
       FROM plays p
       ${joins}
       ${whereSql}
       ORDER BY p.played_at DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(...params, limit, offset)
    .all<PlayWithChannel>();

  const plays = rows.results ?? [];
  return {
    plays,
    total,
    limit,
    offset,
    hasMore: offset + plays.length < total,
  };
}

export async function queryPlaysForExport(
  db: D1Database,
  opts: Omit<PlaysQueryOptions, "limit" | "offset">,
  maxRows = 10000,
): Promise<PlayWithChannel[]> {
  const { joins, whereSql, params, needsJsShowWindowFilter } = await buildPlaysFilterClauses(db, opts);

  const rows = await db
    .prepare(
      `SELECT p.id, p.dedupe_key, p.channel_slug, p.played_at, p.artist, p.title,
              p.spotify_id, p.spotify_uri, p.album_art_url,
              c.display_name AS channel_display_name, c.sync_enabled AS channel_sync_enabled
       FROM plays p
       ${joins}
       ${whereSql}
       ORDER BY p.played_at DESC
       LIMIT ?`,
    )
    .bind(...params, maxRows)
    .all<PlayWithChannel>();

  const results = rows.results ?? [];
  if (needsJsShowWindowFilter && opts.showWindow) {
    return results.filter((r) => matchesShowWindow(r.played_at, opts.showWindow!));
  }
  return results;
}

export async function queryCharts(
  db: D1Database,
  opts: ChartsQueryOptions,
): Promise<TrackChartItem[] | ArtistChartItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);
  const { joins, whereSql, params, needsJsShowWindowFilter } = await buildPlaysFilterClauses(db, opts);

  if (needsJsShowWindowFilter && opts.showWindow) {
    const rows = await db
      .prepare(
        `SELECT p.artist, p.title, p.played_at, p.spotify_id, p.spotify_uri, p.album_art_url
         FROM plays p
         ${joins}
         ${whereSql}
         ORDER BY p.played_at DESC
         LIMIT 10000`,
      )
      .bind(...params)
      .all<{
        artist: string;
        title: string;
        played_at: number;
        spotify_id: string | null;
        spotify_uri: string | null;
        album_art_url: string | null;
      }>();

    const filtered = (rows.results ?? []).filter((r) =>
      matchesShowWindow(r.played_at, opts.showWindow!),
    );

    if (opts.type === "tracks") {
      const map = new Map<string, TrackChartItem>();
      for (const r of filtered) {
        const key = `${r.artist.toLowerCase()}::${r.title.toLowerCase()}`;
        const existing = map.get(key);
        if (!existing) {
          map.set(key, {
            artist: r.artist,
            title: r.title,
            play_count: 1,
            last_played_at: r.played_at,
            spotify_id: r.spotify_id,
            spotify_uri: r.spotify_uri,
            album_art_url: r.album_art_url,
          });
        } else {
          existing.play_count += 1;
          if (r.played_at > existing.last_played_at) existing.last_played_at = r.played_at;
          if (!existing.spotify_id && r.spotify_id) existing.spotify_id = r.spotify_id;
          if (!existing.spotify_uri && r.spotify_uri) existing.spotify_uri = r.spotify_uri;
          if (!existing.album_art_url && r.album_art_url) existing.album_art_url = r.album_art_url;
        }
      }
      return Array.from(map.values())
        .sort((a, b) => b.play_count - a.play_count || b.last_played_at - a.last_played_at)
        .slice(0, limit);
    }

    const artistMap = new Map<
      string,
      { item: ArtistChartItem; tracks: Set<string> }
    >();
    for (const r of filtered) {
      const key = r.artist.toLowerCase();
      const existing = artistMap.get(key);
      if (!existing) {
        const tracks = new Set<string>([r.title.toLowerCase()]);
        artistMap.set(key, {
          item: {
            artist: r.artist,
            play_count: 1,
            unique_tracks: 1,
            last_played_at: r.played_at,
            album_art_url: r.album_art_url,
          },
          tracks,
        });
      } else {
        existing.item.play_count += 1;
        existing.tracks.add(r.title.toLowerCase());
        existing.item.unique_tracks = existing.tracks.size;
        if (r.played_at > existing.item.last_played_at) existing.item.last_played_at = r.played_at;
        if (!existing.item.album_art_url && r.album_art_url) {
          existing.item.album_art_url = r.album_art_url;
        }
      }
    }
    return Array.from(artistMap.values())
      .map((entry) => entry.item)
      .sort((a, b) => b.play_count - a.play_count || b.last_played_at - a.last_played_at)
      .slice(0, limit);
  }

  if (opts.type === "tracks") {
    const res = await db
      .prepare(
        `SELECT p.artist, p.title,
                COUNT(*) AS play_count,
                MAX(p.played_at) AS last_played_at,
                MAX(p.spotify_id) AS spotify_id,
                MAX(p.spotify_uri) AS spotify_uri,
                MAX(p.album_art_url) AS album_art_url
         FROM plays p
         ${joins}
         ${whereSql}
         GROUP BY LOWER(p.artist), LOWER(p.title)
         ORDER BY play_count DESC, last_played_at DESC
         LIMIT ?`,
      )
      .bind(...params, limit)
      .all<TrackChartItem>();
    return res.results ?? [];
  }

  const res = await db
    .prepare(
      `SELECT p.artist,
              COUNT(*) AS play_count,
              COUNT(DISTINCT LOWER(p.title)) AS unique_tracks,
              MAX(p.played_at) AS last_played_at,
              MAX(p.album_art_url) AS album_art_url
       FROM plays p
       ${joins}
       ${whereSql}
       GROUP BY LOWER(p.artist)
       ORDER BY play_count DESC, last_played_at DESC
       LIMIT ?`,
    )
    .bind(...params, limit)
    .all<ArtistChartItem>();
  return res.results ?? [];
}

export async function listChannelsWithStats(db: D1Database): Promise<ChannelWithStats[]> {
  const res = await db
    .prepare(
      `SELECT
         c.slug,
         c.display_name,
         c.sync_enabled,
         c.newest_play_ts,
         c.oldest_play_ts,
         c.backfill_status,
         c.last_polled_at,
         c.created_at,
         c.removed_at,
         COALESCE(ps.play_count, 0) AS play_count,
         lr.status AS last_run_status,
         lr.error_message AS last_run_error,
         lr.finished_at AS last_run_finished_at
       FROM channels c
       LEFT JOIN (
         SELECT channel_slug, COUNT(*) AS play_count
         FROM plays
         GROUP BY channel_slug
       ) ps ON ps.channel_slug = c.slug
       LEFT JOIN sync_runs lr ON lr.id = (
         SELECT sr.id
         FROM sync_runs sr
         WHERE sr.channel_slug = c.slug
         ORDER BY sr.started_at DESC, sr.id DESC
         LIMIT 1
       )
       ORDER BY c.sync_enabled DESC, c.display_name ASC`,
    )
    .all<ChannelWithStats>();

  return res.results ?? [];
}

export async function getChannelBySlug(db: D1Database, slug: string): Promise<ChannelRow | null> {
  const normalized = slug.trim().toLowerCase();
  const row = await db
    .prepare("SELECT * FROM channels WHERE slug = ?")
    .bind(normalized)
    .first<ChannelRow>();
  return row ?? null;
}

export async function listActiveChannels(db: D1Database): Promise<ChannelRow[]> {
  const res = await db
    .prepare("SELECT * FROM channels WHERE sync_enabled = 1 ORDER BY created_at ASC")
    .all<ChannelRow>();
  return res.results ?? [];
}

export async function addOrResumeChannel(
  db: D1Database,
  slug: string,
  displayName?: string,
): Promise<{ channel: ChannelRow; created: boolean }> {
  const normalizedSlug = slug.trim().toLowerCase();
  const cleanName = (displayName?.trim() || normalizedSlug).slice(0, 120);
  const now = Date.now();

  const existing = await getChannelBySlug(db, normalizedSlug);
  if (existing) {
    const nextName = displayName?.trim() ? cleanName : existing.display_name;
    await db
      .prepare(
        `UPDATE channels
         SET display_name = ?, sync_enabled = 1, removed_at = NULL
         WHERE slug = ?`,
      )
      .bind(nextName, normalizedSlug)
      .run();

    const updated = await getChannelBySlug(db, normalizedSlug);
    return { channel: updated!, created: false };
  }

  await db
    .prepare(
      `INSERT INTO channels (slug, display_name, sync_enabled, backfill_status, created_at)
       VALUES (?, ?, 1, 'pending', ?)`,
    )
    .bind(normalizedSlug, cleanName, now)
    .run();

  const createdRow = await getChannelBySlug(db, normalizedSlug);
  return { channel: createdRow!, created: true };
}

/**
 * Non-destructive channel removal: ONLY disables syncing and records removed_at.
 * Never deletes rows from `plays`.
 */
export async function archiveChannel(db: D1Database, slug: string): Promise<ChannelRow | null> {
  const normalizedSlug = slug.trim().toLowerCase();
  const existing = await getChannelBySlug(db, normalizedSlug);
  if (!existing) return null;

  const now = Date.now();
  await db
    .prepare(
      `UPDATE channels
       SET sync_enabled = 0, removed_at = COALESCE(removed_at, ?)
       WHERE slug = ?`,
    )
    .bind(now, normalizedSlug)
    .run();

  return await getChannelBySlug(db, normalizedSlug);
}

export async function updateChannel(
  db: D1Database,
  slug: string,
  patch: {
    display_name?: string;
    sync_enabled?: boolean;
    backfill_status?: BackfillStatus;
  },
): Promise<ChannelRow | null> {
  const normalizedSlug = slug.trim().toLowerCase();
  const existing = await getChannelBySlug(db, normalizedSlug);
  if (!existing) return null;

  const nextName = patch.display_name?.trim() || existing.display_name;
  const nextSync =
    patch.sync_enabled === undefined ? existing.sync_enabled : patch.sync_enabled ? 1 : 0;
  const nextRemovedAt =
    patch.sync_enabled === undefined
      ? existing.removed_at
      : patch.sync_enabled
        ? null
        : existing.removed_at ?? Date.now();
  const nextBackfill = patch.backfill_status ?? existing.backfill_status;

  await db
    .prepare(
      `UPDATE channels
       SET display_name = ?, sync_enabled = ?, removed_at = ?, backfill_status = ?
       WHERE slug = ?`,
    )
    .bind(nextName, nextSync, nextRemovedAt, nextBackfill, normalizedSlug)
    .run();

  return await getChannelBySlug(db, normalizedSlug);
}

export async function updateChannelWatermarks(
  db: D1Database,
  slug: string,
  update: {
    newestPlayTs?: number | null;
    oldestPlayTs?: number | null;
    backfillStatus?: BackfillStatus;
    lastPolledAt?: number;
  },
): Promise<void> {
  const normalizedSlug = slug.trim().toLowerCase();
  const existing = await getChannelBySlug(db, normalizedSlug);
  if (!existing) return;

  const nextNewest =
    update.newestPlayTs != null
      ? existing.newest_play_ts != null
        ? Math.max(existing.newest_play_ts, update.newestPlayTs)
        : update.newestPlayTs
      : existing.newest_play_ts;

  const nextOldest =
    update.oldestPlayTs != null
      ? existing.oldest_play_ts != null
        ? Math.min(existing.oldest_play_ts, update.oldestPlayTs)
        : update.oldestPlayTs
      : existing.oldest_play_ts;

  const nextBackfill = update.backfillStatus ?? existing.backfill_status;
  const nextPolled = update.lastPolledAt ?? existing.last_polled_at;

  await db
    .prepare(
      `UPDATE channels
       SET newest_play_ts = ?, oldest_play_ts = ?, backfill_status = ?, last_polled_at = ?
       WHERE slug = ?`,
    )
    .bind(nextNewest, nextOldest, nextBackfill, nextPolled, normalizedSlug)
    .run();
}

export async function insertPlaysBatch(db: D1Database, plays: NewPlayInput[]): Promise<number> {
  if (plays.length === 0) return 0;

  let inserted = 0;
  const chunkSize = 50;
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO plays (
       dedupe_key, channel_slug, played_at, artist, title, spotify_id, spotify_uri, album_art_url
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  for (let i = 0; i < plays.length; i += chunkSize) {
    const chunk = plays.slice(i, i + chunkSize);
    const batch = chunk.map((p) =>
      stmt.bind(
        p.dedupe_key,
        p.channel_slug,
        p.played_at,
        p.artist,
        p.title,
        p.spotify_id,
        p.spotify_uri,
        p.album_art_url,
      ),
    );
    const results = await db.batch(batch);
    for (const res of results) {
      // Each statement inserts at most 1 play row; FTS5 trigger writes also increment meta.changes
      if (Number(res.meta?.changes ?? 0) > 0) {
        inserted += 1;
      }
    }
  }

  return inserted;
}

export async function recordSyncRun(
  db: D1Database,
  run: {
    channel_slug: string;
    run_type: SyncRunType;
    started_at: number;
    finished_at: number;
    pages_fetched: number;
    rows_inserted: number;
    status: SyncRunStatus;
    error_message: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sync_runs (
         channel_slug, run_type, started_at, finished_at, pages_fetched, rows_inserted, status, error_message
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      run.channel_slug,
      run.run_type,
      run.started_at,
      run.finished_at,
      run.pages_fetched,
      run.rows_inserted,
      run.status,
      run.error_message,
    )
    .run();
}

export async function listRecentSyncRuns(db: D1Database, limit = 25): Promise<SyncRunRow[]> {
  const res = await db
    .prepare("SELECT * FROM sync_runs ORDER BY started_at DESC, id DESC LIMIT ?")
    .bind(Math.min(Math.max(limit, 1), 100))
    .all<SyncRunRow>();
  return res.results ?? [];
}

export async function pruneOldSyncRuns(db: D1Database, retentionDays = 30): Promise<number> {
  const cutoff = Date.now() - retentionDays * 86_400_000;
  const res = await db
    .prepare("DELETE FROM sync_runs WHERE started_at < ?")
    .bind(cutoff)
    .run();
  return Number(res.meta?.changes ?? 0);
}

export async function getHealthSummary(db: D1Database): Promise<HealthSummary> {
  const [playCount, channelCounts, lastSync, recentErrors] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS count FROM plays").first<{ count: number }>(),
    db
      .prepare(
        `SELECT
           SUM(CASE WHEN sync_enabled = 1 THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN sync_enabled = 0 THEN 1 ELSE 0 END) AS archived
         FROM channels`,
      )
      .first<{ active: number | null; archived: number | null }>(),
    db
      .prepare("SELECT MAX(finished_at) AS last_ts FROM sync_runs WHERE status = 'ok'")
      .first<{ last_ts: number | null }>(),
    db
      .prepare("SELECT COUNT(*) AS count FROM sync_runs WHERE status = 'error' AND started_at >= ?")
      .bind(Date.now() - 86_400_000)
      .first<{ count: number }>(),
  ]);

  return {
    ok: true,
    db_connected: true,
    total_plays: Number(playCount?.count ?? 0),
    active_channels: Number(channelCounts?.active ?? 0),
    archived_channels: Number(channelCounts?.archived ?? 0),
    last_sync_at: lastSync?.last_ts ?? null,
    recent_errors: Number(recentErrors?.count ?? 0),
  };
}
