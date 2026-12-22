/// <reference path="../../worker-configuration.d.ts" />

export type BackfillStatus = "pending" | "in_progress" | "complete";
export type SyncRunType = "forward" | "backfill" | "initial";
export type SyncRunStatus = "ok" | "error";

export interface WorkerEnv extends Env {
  ADMIN_API_TOKEN?: string;
  MCP_OAUTH_SECRET?: string;
  MCP_OAUTH_PASSPHRASE?: string;
  MCP_ALLOWED_REDIRECT_URIS?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
}

export interface ChannelRow {
  slug: string;
  display_name: string;
  sync_enabled: number;
  newest_play_ts: number | null;
  oldest_play_ts: number | null;
  backfill_status: BackfillStatus;
  last_polled_at: number | null;
  created_at: number;
  removed_at: number | null;
}

export interface ChannelWithStats extends ChannelRow {
  play_count: number;
  last_run_status: SyncRunStatus | null;
  last_run_error: string | null;
  last_run_finished_at: number | null;
}

export interface PlayRow {
  id: number;
  dedupe_key: string;
  channel_slug: string;
  played_at: number;
  artist: string;
  title: string;
  spotify_id: string | null;
  spotify_uri: string | null;
  album_art_url: string | null;
}

export interface PlayWithChannel extends PlayRow {
  channel_display_name: string;
  channel_sync_enabled: number;
}

export interface NewPlayInput {
  dedupe_key: string;
  channel_slug: string;
  played_at: number;
  artist: string;
  title: string;
  spotify_id: string | null;
  spotify_uri: string | null;
  album_art_url: string | null;
}

export interface SyncRunRow {
  id: number;
  channel_slug: string;
  run_type: SyncRunType;
  started_at: number;
  finished_at: number | null;
  pages_fetched: number;
  rows_inserted: number;
  status: SyncRunStatus;
  error_message: string | null;
}

export interface ShowWindowFilter {
  /** 0 = Sunday, 1 = Monday, ..., 6 = Saturday */
  dayOfWeek: number;
  /** Local start time in minutes from midnight (0-1439) */
  startMinute: number;
  /** Local end time in minutes from midnight (0-1439). If <= startMinute, wraps past midnight into next day. */
  endMinute: number;
  /** IANA timezone name, e.g. 'America/Chicago' */
  timezone: string;
}

export interface PlaysQueryOptions {
  channel?: string;
  q?: string;
  from?: number;
  to?: number;
  showWindow?: ShowWindowFilter;
  limit?: number;
  offset?: number;
}

export interface PlaysQueryResult {
  plays: PlayWithChannel[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface ChartsQueryOptions {
  type: "tracks" | "artists";
  channel?: string;
  from?: number;
  to?: number;
  showWindow?: ShowWindowFilter;
  limit?: number;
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

export interface HealthSummary {
  ok: boolean;
  db_connected: boolean;
  total_plays: number;
  active_channels: number;
  archived_channels: number;
  last_sync_at: number | null;
  recent_errors: number;
}

export interface ChannelCatalogEntry {
  slug: string;
  display_name: string;
  channel_number?: number | string | null;
  genre?: string | null;
}
