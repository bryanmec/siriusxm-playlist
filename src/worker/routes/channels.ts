import { Hono } from "hono";
import {
  addOrResumeChannel,
  archiveChannel,
  getChannelBySlug,
  listChannelsWithStats,
  listRecentSyncRuns,
  updateChannel,
} from "../../db/queries";
import type { BackfillStatus, WorkerEnv } from "../../db/types";
import { backfillChannelStep, syncChannelForward } from "../../ingest/sync";
import { DEFAULT_XMPLAYLIST_BASE_URL, fetchChannelCatalog } from "../../ingest/xmplaylist";

const SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const channelsRoutes = new Hono<{ Bindings: WorkerEnv }>();

channelsRoutes.get("/channels", async (c) => {
  const [channels, recentRuns] = await Promise.all([
    listChannelsWithStats(c.env.DB),
    listRecentSyncRuns(c.env.DB, 20),
  ]);
  return c.json({ channels, recent_runs: recentRuns });
});

channelsRoutes.get("/channels/catalog", async (c) => {
  try {
    const baseUrl = c.env.XMPLAYLIST_BASE_URL || DEFAULT_XMPLAYLIST_BASE_URL;
    const catalog = await fetchChannelCatalog(baseUrl);
    return c.json({ channels: catalog });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: `Failed to fetch xmplaylist catalog: ${message}`, channels: [] }, 502);
  }
});

channelsRoutes.post("/channels", async (c) => {
  let body: { slug?: string; display_name?: string; run_initial_sync?: boolean };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON request body." }, 400);
  }

  const slug = body.slug?.trim().toLowerCase() ?? "";
  if (!SLUG_REGEX.test(slug)) {
    return c.json(
      { error: "Channel slug must be 1-64 lowercase letters, digits, hyphens, or underscores." },
      400,
    );
  }

  const { channel, created } = await addOrResumeChannel(c.env.DB, slug, body.display_name);

  let initialSync = null;
  if (body.run_initial_sync !== false) {
    initialSync = await syncChannelForward(c.env.DB, c.env, channel, 1, "initial");
  }

  const refreshed = await getChannelBySlug(c.env.DB, slug);
  return c.json(
    {
      channel: refreshed ?? channel,
      created,
      initial_sync: initialSync,
    },
    created ? 201 : 200,
  );
});

channelsRoutes.patch("/channels/:slug", async (c) => {
  const slug = c.req.param("slug").trim().toLowerCase();
  let body: {
    display_name?: string;
    sync_enabled?: boolean;
    backfill_status?: BackfillStatus;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON request body." }, 400);
  }

  if (
    body.backfill_status !== undefined &&
    !["pending", "in_progress", "complete"].includes(body.backfill_status)
  ) {
    return c.json({ error: "Invalid backfill_status value." }, 400);
  }

  const updated = await updateChannel(c.env.DB, slug, body);
  if (!updated) {
    return c.json({ error: `Channel '${slug}' not found.` }, 404);
  }

  return c.json({ channel: updated });
});

channelsRoutes.delete("/channels/:slug", async (c) => {
  const slug = c.req.param("slug").trim().toLowerCase();
  const archived = await archiveChannel(c.env.DB, slug);
  if (!archived) {
    return c.json({ error: `Channel '${slug}' not found.` }, 404);
  }
  return c.json({
    archived: true,
    channel: archived,
    message: "Channel syncing stopped. Historical plays remain intact and searchable.",
  });
});

channelsRoutes.post("/channels/:slug/sync", async (c) => {
  const slug = c.req.param("slug").trim().toLowerCase();
  const channel = await getChannelBySlug(c.env.DB, slug);
  if (!channel) {
    return c.json({ error: `Channel '${slug}' not found.` }, 404);
  }
  if (channel.sync_enabled !== 1) {
    return c.json({ error: `Channel '${slug}' is archived. Re-enable syncing first.` }, 409);
  }

  const result = await syncChannelForward(c.env.DB, c.env, channel, 2, "forward");
  const updated = await getChannelBySlug(c.env.DB, slug);
  return c.json({ result, channel: updated });
});

channelsRoutes.post("/channels/:slug/backfill", async (c) => {
  const slug = c.req.param("slug").trim().toLowerCase();
  const channel = await getChannelBySlug(c.env.DB, slug);
  if (!channel) {
    return c.json({ error: `Channel '${slug}' not found.` }, 404);
  }
  if (channel.sync_enabled !== 1) {
    return c.json({ error: `Channel '${slug}' is archived. Re-enable syncing first.` }, 409);
  }

  const result = await backfillChannelStep(c.env.DB, c.env, channel, 3);
  const updated = await getChannelBySlug(c.env.DB, slug);
  return c.json({ result, channel: updated });
});
