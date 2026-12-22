import { Hono } from "hono";
import {
  formatLocalTimestamp,
  isValidTimezone,
  parseTimeToMinutes,
  queryPlays,
  queryPlaysForExport,
} from "../../db/queries";
import type { ShowWindowFilter, WorkerEnv } from "../../db/types";

export function parseTimestampQueryParam(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : undefined;
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? undefined : parsed;
}

export function parseShowWindowQuery(
  query: Record<string, string | undefined>,
  defaultTimezone: string,
): { showWindow?: ShowWindowFilter; error?: string } {
  const dayRaw = query.dayOfWeek ?? query.day;
  const startRaw = query.startTime ?? query.start;
  const endRaw = query.endTime ?? query.end;

  if (dayRaw === undefined && startRaw === undefined && endRaw === undefined) {
    return {};
  }

  if (dayRaw === undefined || startRaw === undefined || endRaw === undefined) {
    return {
      error: "Show window filtering requires dayOfWeek (0-6), startTime (HH:MM), and endTime (HH:MM).",
    };
  }

  const dayOfWeek = Number.parseInt(dayRaw, 10);
  if (Number.isNaN(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) {
    return { error: "dayOfWeek must be an integer between 0 (Sunday) and 6 (Saturday)." };
  }

  const startMinute = parseTimeToMinutes(startRaw);
  const endMinute = parseTimeToMinutes(endRaw);
  if (startMinute === null || endMinute === null) {
    return { error: "startTime and endTime must use 24-hour HH:MM format." };
  }
  if (startMinute === endMinute) {
    return { error: "startTime and endTime cannot be identical." };
  }

  const tz = query.tz?.trim() || defaultTimezone || "America/Chicago";
  if (!isValidTimezone(tz)) {
    return { error: `Invalid IANA timezone: ${tz}` };
  }

  return {
    showWindow: {
      dayOfWeek,
      startMinute,
      endMinute,
      timezone: tz,
    },
  };
}

export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const playsRoutes = new Hono<{ Bindings: WorkerEnv }>();

playsRoutes.get("/plays", async (c) => {
  const defaultTz = c.env.DEFAULT_TIMEZONE || "America/Chicago";
  const channel = c.req.query("channel");
  const q = c.req.query("q");
  const from = parseTimestampQueryParam(c.req.query("from"));
  const to = parseTimestampQueryParam(c.req.query("to"));
  const limitRaw = c.req.query("limit");
  const offsetRaw = c.req.query("offset");

  const { showWindow, error } = parseShowWindowQuery(
    {
      dayOfWeek: c.req.query("dayOfWeek"),
      startTime: c.req.query("startTime"),
      endTime: c.req.query("endTime"),
      tz: c.req.query("tz"),
    },
    defaultTz,
  );
  if (error) {
    return c.json({ error }, 400);
  }

  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
  const offset = offsetRaw ? Number.parseInt(offsetRaw, 10) : 0;

  const result = await queryPlays(c.env.DB, {
    channel,
    q,
    from,
    to,
    showWindow,
    limit: Number.isNaN(limit) ? 50 : limit,
    offset: Number.isNaN(offset) ? 0 : offset,
  });

  return c.json(result);
});

playsRoutes.get("/export/csv", async (c) => {
  const defaultTz = c.env.DEFAULT_TIMEZONE || "America/Chicago";
  const tz = c.req.query("tz")?.trim() || defaultTz;
  if (!isValidTimezone(tz)) {
    return c.json({ error: `Invalid IANA timezone: ${tz}` }, 400);
  }

  const { showWindow, error } = parseShowWindowQuery(
    {
      dayOfWeek: c.req.query("dayOfWeek"),
      startTime: c.req.query("startTime"),
      endTime: c.req.query("endTime"),
      tz,
    },
    defaultTz,
  );
  if (error) {
    return c.json({ error }, 400);
  }

  const plays = await queryPlaysForExport(c.env.DB, {
    channel: c.req.query("channel"),
    q: c.req.query("q"),
    from: parseTimestampQueryParam(c.req.query("from")),
    to: parseTimestampQueryParam(c.req.query("to")),
    showWindow,
  });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const header = [
        "played_at_utc",
        `played_at_${tz.replace(/[^A-Za-z0-9_/-]/g, "_")}`,
        "channel_slug",
        "channel_name",
        "artist",
        "title",
        "spotify_uri",
        "spotify_url",
        "album_art_url",
      ].join(",");
      controller.enqueue(encoder.encode(`${header}\r\n`));

      for (const play of plays) {
        const spotifyUrl = play.spotify_id ? `https://open.spotify.com/track/${play.spotify_id}` : "";
        const line = [
          escapeCsvCell(new Date(play.played_at).toISOString()),
          escapeCsvCell(formatLocalTimestamp(play.played_at, tz)),
          escapeCsvCell(play.channel_slug),
          escapeCsvCell(play.channel_display_name),
          escapeCsvCell(play.artist),
          escapeCsvCell(play.title),
          escapeCsvCell(play.spotify_uri),
          escapeCsvCell(spotifyUrl),
          escapeCsvCell(play.album_art_url),
        ].join(",");
        controller.enqueue(encoder.encode(`${line}\r\n`));
      }
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="xm-sync-plays.csv"',
      "Cache-Control": "no-store",
    },
  });
});
