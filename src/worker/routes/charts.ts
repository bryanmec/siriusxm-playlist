import { Hono } from "hono";
import { queryCharts } from "../../db/queries";
import type { WorkerEnv } from "../../db/types";
import { parseShowWindowQuery, parseTimestampQueryParam } from "./plays";

export const chartsRoutes = new Hono<{ Bindings: WorkerEnv }>();

chartsRoutes.get("/charts", async (c) => {
  const defaultTz = c.env.DEFAULT_TIMEZONE || "America/Chicago";
  const rawType = c.req.query("type") || "tracks";
  if (rawType !== "tracks" && rawType !== "artists") {
    return c.json({ error: "Query parameter 'type' must be 'tracks' or 'artists'." }, 400);
  }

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

  const limitRaw = c.req.query("limit");
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 25;

  const items = await queryCharts(c.env.DB, {
    type: rawType,
    channel: c.req.query("channel"),
    from: parseTimestampQueryParam(c.req.query("from")),
    to: parseTimestampQueryParam(c.req.query("to")),
    showWindow,
    limit: Number.isNaN(limit) ? 25 : limit,
  });

  return c.json({
    type: rawType,
    items,
  });
});
