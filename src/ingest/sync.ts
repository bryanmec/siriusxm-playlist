import {
  getChannelBySlug,
  insertPlaysBatch,
  listActiveChannels,
  pruneOldSyncRuns,
  recordSyncRun,
  updateChannelWatermarks,
} from "../db/queries";
import type { BackfillStatus, ChannelRow, SyncRunType, WorkerEnv } from "../db/types";
import {
  DEFAULT_XMPLAYLIST_BASE_URL,
  fetchStationPage,
  sleep,
} from "./xmplaylist";

const POLITE_DELAY_MS = 350;
const FORWARD_MAX_PAGES = 3;
const BACKFILL_MAX_PAGES_PER_RUN = 4;
const SCHEDULED_TOTAL_BACKFILL_BUDGET = 6;

export interface SyncStepResult {
  channel_slug: string;
  run_type: SyncRunType;
  pages_fetched: number;
  rows_inserted: number;
  backfill_status: BackfillStatus;
  status: "ok" | "error";
  error?: string;
}

export async function syncChannelForward(
  db: D1Database,
  env: Pick<WorkerEnv, "XMPLAYLIST_BASE_URL">,
  channel: ChannelRow,
  maxPages = FORWARD_MAX_PAGES,
  runType: SyncRunType = "forward",
): Promise<SyncStepResult> {
  const startedAt = Date.now();
  const baseUrl = env.XMPLAYLIST_BASE_URL || DEFAULT_XMPLAYLIST_BASE_URL;
  let pagesFetched = 0;
  let rowsInserted = 0;
  let newestSeen: number | null = channel.newest_play_ts;
  let oldestSeen: number | null = channel.oldest_play_ts;
  let cursor: string | null = null;
  let backfillStatus: BackfillStatus = channel.backfill_status;

  try {
    for (let page = 0; page < maxPages; page++) {
      if (page > 0) {
        await sleep(POLITE_DELAY_MS);
      }

      const result = await fetchStationPage(baseUrl, channel.slug, cursor);
      pagesFetched += 1;

      if (result.plays.length === 0) {
        if (channel.oldest_play_ts === null && backfillStatus === "pending") {
          backfillStatus = "complete";
        }
        break;
      }

      const inserted = await insertPlaysBatch(db, result.plays);
      rowsInserted += inserted;

      let pageMin = Number.POSITIVE_INFINITY;
      let pageMax = Number.NEGATIVE_INFINITY;
      for (const play of result.plays) {
        if (play.played_at < pageMin) pageMin = play.played_at;
        if (play.played_at > pageMax) pageMax = play.played_at;
      }

      if (Number.isFinite(pageMax)) {
        newestSeen = newestSeen === null ? pageMax : Math.max(newestSeen, pageMax);
      }
      if (Number.isFinite(pageMin)) {
        oldestSeen = oldestSeen === null ? pageMin : Math.min(oldestSeen, pageMin);
      }

      // Stop forward pagination once we overlap previously collected plays
      if (
        channel.newest_play_ts !== null &&
        Number.isFinite(pageMin) &&
        pageMin <= channel.newest_play_ts
      ) {
        break;
      }

      if (!result.nextCursor || result.nextCursor === cursor) {
        break;
      }
      cursor = result.nextCursor;
    }

    const finishedAt = Date.now();
    await updateChannelWatermarks(db, channel.slug, {
      newestPlayTs: newestSeen,
      oldestPlayTs: oldestSeen,
      backfillStatus,
      lastPolledAt: finishedAt,
    });

    await recordSyncRun(db, {
      channel_slug: channel.slug,
      run_type: runType,
      started_at: startedAt,
      finished_at: finishedAt,
      pages_fetched: pagesFetched,
      rows_inserted: rowsInserted,
      status: "ok",
      error_message: null,
    });

    return {
      channel_slug: channel.slug,
      run_type: runType,
      pages_fetched: pagesFetched,
      rows_inserted: rowsInserted,
      backfill_status: backfillStatus,
      status: "ok",
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const finishedAt = Date.now();
    console.error(
      JSON.stringify({
        message: "forward sync failed",
        channel_slug: channel.slug,
        error: message,
      }),
    );

    await recordSyncRun(db, {
      channel_slug: channel.slug,
      run_type: runType,
      started_at: startedAt,
      finished_at: finishedAt,
      pages_fetched: pagesFetched,
      rows_inserted: rowsInserted,
      status: "error",
      error_message: message.slice(0, 500),
    });

    return {
      channel_slug: channel.slug,
      run_type: runType,
      pages_fetched: pagesFetched,
      rows_inserted: rowsInserted,
      backfill_status: backfillStatus,
      status: "error",
      error: message,
    };
  }
}

export async function backfillChannelStep(
  db: D1Database,
  env: Pick<WorkerEnv, "XMPLAYLIST_BASE_URL">,
  channel: ChannelRow,
  maxPages = BACKFILL_MAX_PAGES_PER_RUN,
): Promise<SyncStepResult> {
  const startedAt = Date.now();
  const baseUrl = env.XMPLAYLIST_BASE_URL || DEFAULT_XMPLAYLIST_BASE_URL;
  let pagesFetched = 0;
  let rowsInserted = 0;
  let oldestSeen: number | null = channel.oldest_play_ts;
  let newestSeen: number | null = channel.newest_play_ts;
  let backfillStatus: BackfillStatus = "in_progress";
  let cursor: string | null = oldestSeen !== null ? String(oldestSeen) : null;

  try {
    for (let page = 0; page < maxPages; page++) {
      if (page > 0) {
        await sleep(POLITE_DELAY_MS);
      }

      const result = await fetchStationPage(baseUrl, channel.slug, cursor);
      pagesFetched += 1;

      if (result.plays.length === 0) {
        backfillStatus = "complete";
        break;
      }

      const inserted = await insertPlaysBatch(db, result.plays);
      rowsInserted += inserted;

      let pageMin = Number.POSITIVE_INFINITY;
      let pageMax = Number.NEGATIVE_INFINITY;
      for (const play of result.plays) {
        if (play.played_at < pageMin) pageMin = play.played_at;
        if (play.played_at > pageMax) pageMax = play.played_at;
      }

      const progressed =
        Number.isFinite(pageMin) && (oldestSeen === null || pageMin < oldestSeen);

      if (Number.isFinite(pageMax)) {
        newestSeen = newestSeen === null ? pageMax : Math.max(newestSeen, pageMax);
      }
      if (Number.isFinite(pageMin)) {
        oldestSeen = oldestSeen === null ? pageMin : Math.min(oldestSeen, pageMin);
      }

      if (!progressed || !result.nextCursor || result.nextCursor === cursor) {
        backfillStatus = "complete";
        break;
      }

      cursor = result.nextCursor;
    }

    const finishedAt = Date.now();
    await updateChannelWatermarks(db, channel.slug, {
      newestPlayTs: newestSeen,
      oldestPlayTs: oldestSeen,
      backfillStatus,
      lastPolledAt: finishedAt,
    });

    await recordSyncRun(db, {
      channel_slug: channel.slug,
      run_type: "backfill",
      started_at: startedAt,
      finished_at: finishedAt,
      pages_fetched: pagesFetched,
      rows_inserted: rowsInserted,
      status: "ok",
      error_message: null,
    });

    return {
      channel_slug: channel.slug,
      run_type: "backfill",
      pages_fetched: pagesFetched,
      rows_inserted: rowsInserted,
      backfill_status: backfillStatus,
      status: "ok",
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const finishedAt = Date.now();
    console.error(
      JSON.stringify({
        message: "backfill step failed",
        channel_slug: channel.slug,
        error: message,
      }),
    );

    await recordSyncRun(db, {
      channel_slug: channel.slug,
      run_type: "backfill",
      started_at: startedAt,
      finished_at: finishedAt,
      pages_fetched: pagesFetched,
      rows_inserted: rowsInserted,
      status: "error",
      error_message: message.slice(0, 500),
    });

    return {
      channel_slug: channel.slug,
      run_type: "backfill",
      pages_fetched: pagesFetched,
      rows_inserted: rowsInserted,
      backfill_status: channel.backfill_status,
      status: "error",
      error: message,
    };
  }
}

export async function runScheduledSync(env: WorkerEnv): Promise<{
  forward: SyncStepResult[];
  backfill: SyncStepResult[];
  pruned_sync_runs: number;
}> {
  const activeChannels = await listActiveChannels(env.DB);
  const forwardResults: SyncStepResult[] = [];
  const backfillResults: SyncStepResult[] = [];

  for (let i = 0; i < activeChannels.length; i++) {
    const channel = activeChannels[i];
    if (!channel) continue;
    if (i > 0) {
      await sleep(POLITE_DELAY_MS);
    }
    const res = await syncChannelForward(env.DB, env, channel, FORWARD_MAX_PAGES, "forward");
    forwardResults.push(res);
  }

  let remainingBudget = SCHEDULED_TOTAL_BACKFILL_BUDGET;
  for (const channel of activeChannels) {
    if (remainingBudget <= 0) break;
    // Re-read channel to get updated watermarks and backfill_status
    const fresh = await getChannelBySlug(env.DB, channel.slug);
    if (!fresh || fresh.sync_enabled !== 1 || fresh.backfill_status === "complete") {
      continue;
    }

    const pagesForChannel = Math.min(BACKFILL_MAX_PAGES_PER_RUN, remainingBudget);
    await sleep(POLITE_DELAY_MS);
    const res = await backfillChannelStep(env.DB, env, fresh, pagesForChannel);
    backfillResults.push(res);
    remainingBudget -= Math.max(res.pages_fetched, 1);
  }

  const pruned = await pruneOldSyncRuns(env.DB, 30);

  console.log(
    JSON.stringify({
      message: "scheduled sync complete",
      active_channels: activeChannels.length,
      forward_inserted: forwardResults.reduce((acc, r) => acc + r.rows_inserted, 0),
      backfill_inserted: backfillResults.reduce((acc, r) => acc + r.rows_inserted, 0),
      pruned_sync_runs: pruned,
    }),
  );

  return {
    forward: forwardResults,
    backfill: backfillResults,
    pruned_sync_runs: pruned,
  };
}
