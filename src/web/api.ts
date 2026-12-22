export type BackfillStatus = "pending" | "in_progress" | "complete";

export interface ChannelWithStats {
  slug: string;
  display_name: string;
  sync_enabled: number;
  newest_play_ts: number | null;
  oldest_play_ts: number | null;
  backfill_status: BackfillStatus;
  last_polled_at: number | null;
  created_at: number;
  removed_at: number | null;
  play_count: number;
  last_run_status: "ok" | "error" | null;
  last_run_error: string | null;
  last_run_finished_at: number | null;
}

export interface PlayItem {
  id: number;
  dedupe_key: string;
  channel_slug: string;
  played_at: number;
  artist: string;
  title: string;
  spotify_id: string | null;
  spotify_uri: string | null;
  album_art_url: string | null;
  channel_display_name: string;
  channel_sync_enabled: number;
}

export interface PlaysResponse {
  plays: PlayItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface TrackChartItem {
  artist: string;
  title: string;
  play_count: number;
  last_played_at: number;
  spotify_id: string | null;
  spotify_uri: string | null;
  album_art_url: string | null;
}

export interface ArtistChartItem {
  artist: string;
  play_count: number;
  unique_tracks: number;
  last_played_at: number;
  album_art_url: string | null;
}

export interface HealthResponse {
  ok: boolean;
  db_connected: boolean;
  total_plays: number;
  active_channels: number;
  archived_channels: number;
  last_sync_at: number | null;
  recent_errors: number;
}

export interface CatalogChannel {
  slug: string;
  display_name: string;
  channel_number?: number | string | null;
  genre?: string | null;
}

export interface FilterState {
  q: string;
  channel: string;
  rangePreset: "24h" | "7d" | "30d" | "all" | "custom";
  fromDate: string;
  toDate: string;
  showWindowEnabled: boolean;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  tz: string;
}

const TOKEN_STORAGE_KEY = "xm_sync_admin_token";

export function getStoredAdminToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setStoredAdminToken(token: string): void {
  try {
    if (token.trim()) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token.trim());
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  const token = getStoredAdminToken();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // keep default message
    }
    throw new ApiError(res.status, message);
  }

  return (await res.json()) as T;
}

export function buildFilterQueryParams(filters: FilterState): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.channel && filters.channel !== "all") params.set("channel", filters.channel);

  const now = Date.now();
  if (filters.rangePreset === "24h") {
    params.set("from", String(now - 86_400_000));
  } else if (filters.rangePreset === "7d") {
    params.set("from", String(now - 7 * 86_400_000));
  } else if (filters.rangePreset === "30d") {
    params.set("from", String(now - 30 * 86_400_000));
  } else if (filters.rangePreset === "custom") {
    if (filters.fromDate) params.set("from", `${filters.fromDate}T00:00:00Z`);
    if (filters.toDate) params.set("to", `${filters.toDate}T23:59:59.999Z`);
  }

  if (filters.showWindowEnabled) {
    params.set("dayOfWeek", String(filters.dayOfWeek));
    params.set("startTime", filters.startTime);
    params.set("endTime", filters.endTime);
    params.set("tz", filters.tz);
  }

  return params;
}

export const api = {
  getHealth: () => apiFetch<HealthResponse>("/api/health"),

  getPlays: (filters: FilterState, limit = 50, offset = 0) => {
    const params = buildFilterQueryParams(filters);
    params.set("limit", String(limit));
    params.set("offset", String(offset));
    return apiFetch<PlaysResponse>(`/api/plays?${params.toString()}`);
  },

  getCharts: (type: "tracks" | "artists", filters: FilterState, limit = 25) => {
    const params = buildFilterQueryParams(filters);
    params.set("type", type);
    params.set("limit", String(limit));
    return apiFetch<{ type: "tracks" | "artists"; items: Array<TrackChartItem | ArtistChartItem> }>(
      `/api/charts?${params.toString()}`,
    );
  },

  getChannels: () =>
    apiFetch<{ channels: ChannelWithStats[] }>("/api/channels"),

  getChannelCatalog: () =>
    apiFetch<{ channels: CatalogChannel[] }>("/api/channels/catalog"),

  addChannel: (slug: string, displayName?: string, runInitialSync = true) =>
    apiFetch<{ channel: ChannelWithStats; created: boolean }>("/api/channels", {
      method: "POST",
      body: JSON.stringify({
        slug,
        display_name: displayName || undefined,
        run_initial_sync: runInitialSync,
      }),
    }),

  archiveChannel: (slug: string) =>
    apiFetch<{ archived: boolean; message: string }>(`/api/channels/${encodeURIComponent(slug)}`, {
      method: "DELETE",
    }),

  resumeChannel: (slug: string) =>
    apiFetch<{ channel: ChannelWithStats }>(`/api/channels/${encodeURIComponent(slug)}`, {
      method: "PATCH",
      body: JSON.stringify({ sync_enabled: true }),
    }),

  triggerSync: (slug: string, mode: "sync" | "backfill") =>
    apiFetch<{ result: { rows_inserted: number; pages_fetched: number; backfill_status: string; status: string; error?: string } }>(
      `/api/channels/${encodeURIComponent(slug)}/${mode}`,
      { method: "POST" },
    ),

  downloadCsv: async (filters: FilterState) => {
    const params = buildFilterQueryParams(filters);
    params.set("tz", filters.tz);
    const headers = new Headers();
    const token = getStoredAdminToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);

    const res = await fetch(`/api/export/csv?${params.toString()}`, { headers });
    if (!res.ok) {
      throw new ApiError(res.status, `CSV export failed (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `xm-sync-plays-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
