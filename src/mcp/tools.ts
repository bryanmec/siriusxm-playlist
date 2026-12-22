import {
  addOrResumeChannel,
  archiveChannel,
  formatLocalTimestamp,
  getChannelBySlug,
  isValidTimezone,
  listChannelsWithStats,
  parseTimeToMinutes,
  queryCharts,
  queryPlays,
} from "../db/queries";
import type { ShowWindowFilter, WorkerEnv } from "../db/types";
import { backfillChannelStep, syncChannelForward } from "../ingest/sync";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "search_plays",
    description:
      "Search SiriusXM play history across active and archived channels using full-text search (artist/title), optional channel slug, and optional UTC ISO date range.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Full-text search query matching artist or title." },
        channel: {
          type: "string",
          description: "Optional channel slug (e.g. 'siriusxmu') or comma-separated slugs.",
        },
        from: {
          type: "string",
          description: "Optional start date/time (ISO-8601 or UTC epoch ms).",
        },
        to: {
          type: "string",
          description: "Optional end date/time (ISO-8601 or UTC epoch ms).",
        },
        timezone: {
          type: "string",
          description: "IANA timezone for formatted timestamps (default America/Chicago).",
        },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
    },
  },
  {
    name: "get_show_window_plays",
    description:
      "Retrieve the tracklist and deduplicated Spotify URIs for a recurring weekly show window (for example Saturday Night Dive on siriusxmu). Handles Daylight Saving Time safely.",
    inputSchema: {
      type: "object",
      required: ["day_of_week", "start_time", "end_time"],
      properties: {
        channel: {
          type: "string",
          description: "Channel slug (e.g. 'siriusxmu'). Omit to search all channels.",
        },
        day_of_week: {
          type: "integer",
          minimum: 0,
          maximum: 6,
          description: "Day of week when the show starts: 0=Sunday, 1=Monday, ..., 6=Saturday.",
        },
        start_time: {
          type: "string",
          description: "Local start time in 24-hour HH:MM format (e.g. '21:00').",
        },
        end_time: {
          type: "string",
          description:
            "Local end time in 24-hour HH:MM format (e.g. '23:59' or '02:00' for overnight shows).",
        },
        timezone: {
          type: "string",
          description: "IANA timezone (default America/Chicago).",
        },
        weeks_back: {
          type: "integer",
          minimum: 1,
          maximum: 52,
          description: "How many weeks back to look if 'from' is omitted (default 4).",
        },
        from: { type: "string", description: "Optional explicit ISO-8601 start bound." },
        to: { type: "string", description: "Optional explicit ISO-8601 end bound." },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 100 },
      },
    },
  },
  {
    name: "get_charts",
    description:
      "Get Top Tracks or Top Artists charts across active and archived channels, optionally filtered by channel, date range, or recurring show window.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["tracks", "artists"], default: "tracks" },
        channel: { type: "string", description: "Optional channel slug filter." },
        from: { type: "string", description: "Optional ISO-8601 or epoch ms start bound." },
        to: { type: "string", description: "Optional ISO-8601 or epoch ms end bound." },
        day_of_week: { type: "integer", minimum: 0, maximum: 6 },
        start_time: { type: "string" },
        end_time: { type: "string" },
        timezone: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
      },
    },
  },
  {
    name: "list_channels",
    description:
      "List all tracked and archived SiriusXM channels with play counts, date coverage, sync state, and backfill progress.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "manage_channel",
    description:
      "Add a SiriusXM channel to start syncing and deep backfilling, resume an archived channel, or archive/remove a channel (stops future syncing while preserving 100% of historical plays).",
    inputSchema: {
      type: "object",
      required: ["action", "slug"],
      properties: {
        action: { type: "string", enum: ["add", "resume", "remove"] },
        slug: {
          type: "string",
          description: "Channel slug on xmplaylist.com (e.g. 'siriusxmu', 'altnation', 'xmuoldies').",
        },
        display_name: {
          type: "string",
          description: "Optional human-readable display name (used when adding or resuming).",
        },
        run_initial_sync: {
          type: "boolean",
          description: "If true when adding, immediately fetches the first page of recent plays (default true).",
        },
      },
    },
  },
  {
    name: "trigger_channel_sync",
    description:
      "Manually run an immediate forward sync or a bounded historical backfill step for an actively synced channel.",
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug: { type: "string", description: "Active channel slug." },
        mode: { type: "string", enum: ["forward", "backfill"], default: "forward" },
      },
    },
  },
];

function parseDateArg(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return undefined;
}

function buildOptionalShowWindow(
  args: Record<string, unknown>,
  defaultTimezone: string,
): ShowWindowFilter | undefined {
  if (
    args.day_of_week === undefined &&
    args.start_time === undefined &&
    args.end_time === undefined
  ) {
    return undefined;
  }

  const day = Number(args.day_of_week);
  const startStr = typeof args.start_time === "string" ? args.start_time : "";
  const endStr = typeof args.end_time === "string" ? args.end_time : "";
  if (!Number.isInteger(day) || day < 0 || day > 6) {
    throw new Error("day_of_week must be an integer between 0 (Sunday) and 6 (Saturday).");
  }
  const startMinute = parseTimeToMinutes(startStr);
  const endMinute = parseTimeToMinutes(endStr);
  if (startMinute === null || endMinute === null) {
    throw new Error("start_time and end_time must be formatted as 24-hour HH:MM.");
  }
  if (startMinute === endMinute) {
    throw new Error("start_time and end_time cannot be equal.");
  }

  const tz = typeof args.timezone === "string" && args.timezone.trim()
    ? args.timezone.trim()
    : defaultTimezone;
  if (!isValidTimezone(tz)) {
    throw new Error(`Invalid IANA timezone: ${tz}`);
  }

  return {
    dayOfWeek: day,
    startMinute,
    endMinute,
    timezone: tz,
  };
}

export async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  env: WorkerEnv,
): Promise<unknown> {
  const defaultTz = env.DEFAULT_TIMEZONE || "America/Chicago";

  switch (name) {
    case "search_plays": {
      const tz =
        typeof args.timezone === "string" && args.timezone.trim()
          ? args.timezone.trim()
          : defaultTz;
      if (!isValidTimezone(tz)) {
        throw new Error(`Invalid IANA timezone: ${tz}`);
      }

      const result = await queryPlays(env.DB, {
        q: typeof args.q === "string" ? args.q : undefined,
        channel: typeof args.channel === "string" ? args.channel : undefined,
        from: parseDateArg(args.from),
        to: parseDateArg(args.to),
        limit: typeof args.limit === "number" ? args.limit : 50,
        offset: typeof args.offset === "number" ? args.offset : 0,
      });

      return {
        timezone: tz,
        total: result.total,
        limit: result.limit,
        offset: result.offset,
        has_more: result.hasMore,
        plays: result.plays.map((p) => ({
          id: p.id,
          channel_slug: p.channel_slug,
          channel_name: p.channel_display_name,
          archived_channel: p.channel_sync_enabled === 0,
          played_at_utc: new Date(p.played_at).toISOString(),
          played_at_local: formatLocalTimestamp(p.played_at, tz),
          artist: p.artist,
          title: p.title,
          spotify_uri: p.spotify_uri,
          spotify_url: p.spotify_id ? `https://open.spotify.com/track/${p.spotify_id}` : null,
          album_art_url: p.album_art_url,
        })),
      };
    }

    case "get_show_window_plays": {
      const showWindow = buildOptionalShowWindow(args, defaultTz);
      if (!showWindow) {
        throw new Error("day_of_week, start_time, and end_time are required.");
      }

      const weeksBack =
        typeof args.weeks_back === "number" && args.weeks_back >= 1
          ? Math.min(args.weeks_back, 52)
          : 4;
      const to = parseDateArg(args.to) ?? Date.now();
      const from = parseDateArg(args.from) ?? to - weeksBack * 7 * 86_400_000;

      const result = await queryPlays(env.DB, {
        channel: typeof args.channel === "string" ? args.channel : undefined,
        from,
        to,
        showWindow,
        limit: typeof args.limit === "number" ? args.limit : 100,
        offset: 0,
      });

      const spotifyUris = Array.from(
        new Set(result.plays.map((p) => p.spotify_uri).filter((u): u is string => Boolean(u))),
      );

      return {
        show_window: showWindow,
        range_utc: {
          from: new Date(from).toISOString(),
          to: new Date(to).toISOString(),
        },
        total: result.total,
        spotify_uri_count: spotifyUris.length,
        spotify_uris: spotifyUris,
        plays: result.plays.map((p) => ({
          channel_slug: p.channel_slug,
          played_at_utc: new Date(p.played_at).toISOString(),
          played_at_local: formatLocalTimestamp(p.played_at, showWindow.timezone),
          artist: p.artist,
          title: p.title,
          spotify_uri: p.spotify_uri,
          spotify_url: p.spotify_id ? `https://open.spotify.com/track/${p.spotify_id}` : null,
        })),
      };
    }

    case "get_charts": {
      const type = args.type === "artists" ? "artists" : "tracks";
      const showWindow = buildOptionalShowWindow(args, defaultTz);
      const items = await queryCharts(env.DB, {
        type,
        channel: typeof args.channel === "string" ? args.channel : undefined,
        from: parseDateArg(args.from),
        to: parseDateArg(args.to),
        showWindow,
        limit: typeof args.limit === "number" ? args.limit : 25,
      });

      return { type, count: items.length, items };
    }

    case "list_channels": {
      const channels = await listChannelsWithStats(env.DB);
      return {
        total: channels.length,
        active: channels.filter((ch) => ch.sync_enabled === 1).length,
        archived: channels.filter((ch) => ch.sync_enabled === 0).length,
        channels: channels.map((ch) => ({
          slug: ch.slug,
          display_name: ch.display_name,
          sync_enabled: ch.sync_enabled === 1,
          backfill_status: ch.backfill_status,
          play_count: ch.play_count,
          newest_play_utc: ch.newest_play_ts ? new Date(ch.newest_play_ts).toISOString() : null,
          oldest_play_utc: ch.oldest_play_ts ? new Date(ch.oldest_play_ts).toISOString() : null,
          last_polled_utc: ch.last_polled_at ? new Date(ch.last_polled_at).toISOString() : null,
          removed_at_utc: ch.removed_at ? new Date(ch.removed_at).toISOString() : null,
          last_run_status: ch.last_run_status,
        })),
      };
    }

    case "manage_channel": {
      const action = typeof args.action === "string" ? args.action : "";
      const slug = typeof args.slug === "string" ? args.slug.trim().toLowerCase() : "";
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) {
        throw new Error("Invalid channel slug format.");
      }

      if (action === "remove") {
        const archived = await archiveChannel(env.DB, slug);
        if (!archived) {
          throw new Error(`Channel '${slug}' does not exist.`);
        }
        return {
          action: "remove",
          archived: true,
          channel: archived,
          note: "Syncing disabled. All historical plays remain intact and searchable.",
        };
      }

      if (action === "add" || action === "resume") {
        const displayName = typeof args.display_name === "string" ? args.display_name : undefined;
        const { channel, created } = await addOrResumeChannel(env.DB, slug, displayName);
        let initialSync = null;
        if (args.run_initial_sync !== false) {
          initialSync = await syncChannelForward(env.DB, env, channel, 1, "initial");
        }
        const refreshed = await getChannelBySlug(env.DB, slug);
        return {
          action,
          created,
          channel: refreshed ?? channel,
          initial_sync: initialSync,
        };
      }

      throw new Error("action must be one of 'add', 'resume', or 'remove'.");
    }

    case "trigger_channel_sync": {
      const slug = typeof args.slug === "string" ? args.slug.trim().toLowerCase() : "";
      const mode = args.mode === "backfill" ? "backfill" : "forward";
      const channel = await getChannelBySlug(env.DB, slug);
      if (!channel) {
        throw new Error(`Channel '${slug}' not found.`);
      }
      if (channel.sync_enabled !== 1) {
        throw new Error(`Channel '${slug}' is archived. Resume it before syncing.`);
      }

      const result =
        mode === "backfill"
          ? await backfillChannelStep(env.DB, env, channel, 3)
          : await syncChannelForward(env.DB, env, channel, 2, "forward");
      return { mode, result };
    }

    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}
