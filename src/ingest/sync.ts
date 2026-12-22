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
  HttpStatusError,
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

  let paginationBlocked = false;

  try {
    for (let page = 0; page < maxPages; page++) {
      if (page > 0) {
        await sleep(POLITE_DELAY_MS);
      }

      let result;
      try {
        result = await fetchStationPage(baseUrl, channel.slug, cursor);
      } catch (pageErr) {
        // If page 1 already succeeded and upstream blocks `?last=` pagination with HTTP 403,
        // keep page 1's plays & watermarks intact instead of failing the forward sync.
        if (page > 0 && pageErr instanceof HttpStatusError && pageErr.status === 403) {
          paginationBlocked = true;
          console.log(
            JSON.stringify({
              message: "upstream blocked paginated cursor with 403; preserving page 1 forward sync",
              channel_slug: channel.slug,
              url: pageErr.url,
            }),
          );
          break;
        }
        throw pageErr;
      }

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

      // Persist watermarks after every successful page so partial progress is never lost
      await updateChannelWatermarks(db, channel.slug, {
        newestPlayTs: newestSeen,
        oldestPlayTs: oldestSeen,
        backfillStatus,
        lastPolledAt: Date.now(),
      });

      // Stop forward pagination once we overlap previously collected plays, or on initial seed
      if (
        channel.newest_play_ts === null ||
        (Number.isFinite(pageMin) && pageMin <= channel.newest_play_ts)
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
      error_message: paginationBlocked
        ? "Page 1 synced; upstream returned HTTP 403 on paginated ?last= cursor."
        : null,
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

      // Persist watermarks after every page so partial backfill progress is saved even if a later page fails
      await updateChannelWatermarks(db, channel.slug, {
        newestPlayTs: newestSeen,
        oldestPlayTs: oldestSeen,
        backfillStatus,
        lastPolledAt: Date.now(),
      });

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
    const isBlocked403 = err instanceof HttpStatusError && err.status === 403;
    const message = isBlocked403
      ? `Upstream xmplaylist.com blocked paginated backfill (?last=) with HTTP 403 from Worker egress. Ongoing 15-minute forward sync continues normally.`
      : err instanceof Error
        ? err.message
        : String(err);
    const finishedAt = Date.now();
    console.error(
      JSON.stringify({
        message: "backfill step failed",
        channel_slug: channel.slug,
        status: err instanceof HttpStatusError ? err.status : undefined,
        error: message,
      }),
    );

    if (pagesFetched > 0) {
      await updateChannelWatermarks(db, channel.slug, {
        newestPlayTs: newestSeen,
        oldestPlayTs: oldestSeen,
        backfillStatus: isBlocked403 ? "complete" : channel.backfill_status,
        lastPolledAt: finishedAt,
      });
    } else if (isBlocked403) {
      // Avoid hammering an upstream endpoint that actively rejects paginated Worker requests
      await updateChannelWatermarks(db, channel.slug, {
        backfillStatus: "complete",
      });
    }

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
      backfill_status: isBlocked403 ? "complete" : channel.backfill_status,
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
