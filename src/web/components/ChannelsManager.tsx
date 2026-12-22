import {
  Archive,
  CheckCircle2,
  History,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useState } from "react";
import { api, type CatalogChannel, type ChannelWithStats } from "../api";

interface ChannelsManagerProps {
  channels: ChannelWithStats[];
  onRefresh: () => Promise<void>;
}

function formatDate(ts: number | null): string {
  if (!ts) return "—";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(ts));
}

export function ChannelsManager({ channels, onRefresh }: ChannelsManagerProps) {
  const [slug, setSlug] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [catalog, setCatalog] = useState<CatalogChannel[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogFilter, setCatalogFilter] = useState("");

  const active = channels.filter((c) => c.sync_enabled === 1);
  const archived = channels.filter((c) => c.sync_enabled === 0);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSlug = slug.trim().toLowerCase();
    if (!cleanSlug) return;
    setBusyKey("add");
    setFeedback(null);
    try {
      await api.addChannel(cleanSlug, displayName.trim() || undefined, true);
      setSlug("");
      setDisplayName("");
      setFeedback({
        kind: "ok",
        text: `Added '${cleanSlug}'. Initial sync finished and automatic deep backfill is queued.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof Error ? err.message : "Failed to add channel.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleLoadCatalog = async () => {
    setCatalogLoading(true);
    setFeedback(null);
    try {
      const res = await api.getChannelCatalog();
      setCatalog(res.channels);
      if (res.channels.length === 0) {
        setFeedback({ kind: "err", text: "Catalog returned no channels. You can still enter any slug manually." });
      }
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof Error ? err.message : "Could not load xmplaylist catalog.",
      });
    } finally {
      setCatalogLoading(false);
    }
  };

  const handleSync = async (channelSlug: string, mode: "sync" | "backfill") => {
    setBusyKey(`${mode}:${channelSlug}`);
    setFeedback(null);
    try {
      const res = await api.triggerSync(channelSlug, mode);
      setFeedback({
        kind: res.result.status === "ok" ? "ok" : "err",
        text:
          res.result.status === "ok"
            ? `${channelSlug} ${mode}: fetched ${res.result.pages_fetched} page(s), inserted ${res.result.rows_inserted} new play(s). Backfill: ${res.result.backfill_status}.`
            : `${channelSlug} ${mode} error: ${res.result.error ?? "Unknown error"}`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof Error ? err.message : "Sync request failed.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleArchive = async (channelSlug: string) => {
    setBusyKey(`archive:${channelSlug}`);
    setFeedback(null);
    try {
      const res = await api.archiveChannel(channelSlug);
      setFeedback({ kind: "ok", text: res.message });
      await onRefresh();
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof Error ? err.message : "Failed to archive channel.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleResume = async (channelSlug: string) => {
    setBusyKey(`resume:${channelSlug}`);
    setFeedback(null);
    try {
      await api.resumeChannel(channelSlug);
      setFeedback({ kind: "ok", text: `Resumed syncing for '${channelSlug}'.` });
      await onRefresh();
    } catch (err) {
      setFeedback({
        kind: "err",
        text: err instanceof Error ? err.message : "Failed to resume channel.",
      });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-950/40 text-emerald-200"
              : "border-red-500/30 bg-red-950/40 text-red-200"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Add Channel Card */}
      <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 p-5 shadow-lg">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Add SiriusXM Channel</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              New channels pull recent plays immediately and automatically backfill maximum available history on each cron run.
            </p>
          </div>
          <button
            type="button"
            onClick={handleLoadCatalog}
            disabled={catalogLoading}
            className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-cyan-500/60 disabled:opacity-50"
          >
            {catalogLoading ? "Loading Catalog..." : "Browse xmplaylist Catalog"}
          </button>
        </div>

        <form onSubmit={handleAdd} className="mt-4 flex flex-col gap-3 sm:flex-row">
          <input
            type="text"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="Channel slug (e.g. altnation, xmuoldies, lithium)"
            required
            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 focus:border-cyan-500 focus:outline-none"
          />
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Display Name (optional, e.g. Alt Nation)"
            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busyKey === "add"}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-cyan-400 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {busyKey === "add" ? "Adding..." : "Add Channel"}
          </button>
        </form>

        {catalog.length > 0 && (() => {
          const query = catalogFilter.trim().toLowerCase();
          const filteredCatalog = query
            ? catalog.filter(
                (item) =>
                  item.display_name.toLowerCase().includes(query) ||
                  item.slug.toLowerCase().includes(query) ||
                  String(item.channel_number ?? "").toLowerCase().includes(query) ||
                  (item.genre ?? "").toLowerCase().includes(query),
              )
            : catalog;

          return (
            <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950 p-3">
              <div className="mb-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <span className="text-[11px] font-medium text-zinc-400">
                  Click a station to prefill ({filteredCatalog.length} of {catalog.length} channels):
                </span>
                <input
                  type="text"
                  value={catalogFilter}
                  onChange={(e) => setCatalogFilter(e.target.value)}
                  placeholder="Filter by name, channel #, slug, or genre..."
                  className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-100 placeholder-zinc-500 focus:border-cyan-500 focus:outline-none sm:w-72"
                />
              </div>
              <div className="grid max-h-56 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                {filteredCatalog.map((item) => (
                  <button
                    key={item.slug}
                    type="button"
                    onClick={() => {
                      setSlug(item.slug);
                      setDisplayName(item.display_name);
                    }}
                    className="flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-zinc-300 transition hover:bg-zinc-800"
                  >
                    <span className="min-w-0 truncate font-medium text-zinc-100">
                      {item.channel_number != null && (
                        <span className="mr-1.5 font-mono text-[11px] text-cyan-400">
                          Ch.{item.channel_number}
                        </span>
                      )}
                      {item.display_name}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-zinc-500">
                      {item.slug}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          );
        })()}
      </section>

      {/* Active Channels */}
      <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/50 shadow-lg">
        <div className="flex items-center gap-2 border-b border-zinc-800/80 px-5 py-3">
          <Radio className="h-4 w-4 text-emerald-400" />
          <h3 className="text-sm font-semibold text-zinc-100">
            Active Channels ({active.length})
          </h3>
        </div>
        {active.length === 0 ? (
          <div className="p-8 text-center text-sm text-zinc-500">
            No active channels. Add one above or resume an archived channel below.
          </div>
        ) : (
          <div className="divide-y divide-zinc-800/60">
            {active.map((ch) => (
              <div
                key={ch.slug}
                className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-100">{ch.display_name}</span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-400">
                      {ch.slug}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        ch.backfill_status === "complete"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-cyan-500/15 text-cyan-300"
                      }`}
                    >
                      {ch.backfill_status === "complete" && <CheckCircle2 className="h-3 w-3" />}
                      Backfill: {ch.backfill_status.replace("_", " ")}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-400">
                    <span>
                      <strong className="text-zinc-200">{ch.play_count.toLocaleString()}</strong> plays
                    </span>
                    <span>Oldest: {formatDate(ch.oldest_play_ts)}</span>
                    <span>Newest: {formatDate(ch.newest_play_ts)}</span>
                    <span>Last polled: {formatDate(ch.last_polled_at)}</span>
                  </div>
                  {ch.last_run_status === "error" && ch.last_run_error && (
                    <div className="text-xs text-red-400">Last error: {ch.last_run_error}</div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => handleSync(ch.slug, "sync")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-cyan-500/60 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${busyKey === `sync:${ch.slug}` ? "animate-spin" : ""}`}
                    />
                    Sync Now
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => handleSync(ch.slug, "backfill")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:border-indigo-500/60 disabled:opacity-50"
                  >
                    <History className="h-3.5 w-3.5" />
                    Backfill Step
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => handleArchive(ch.slug)}
                    title="Stops future polling while keeping 100% of historical plays"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    <Archive className="h-3.5 w-3.5" />
                    Remove (Keep History)
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Archived Channels */}
      {archived.length > 0 && (
        <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 shadow-lg">
          <div className="flex items-center gap-2 border-b border-zinc-800/80 px-5 py-3">
            <Archive className="h-4 w-4 text-amber-400" />
            <h3 className="text-sm font-semibold text-zinc-200">
              Archived Channels ({archived.length}) — History Preserved
            </h3>
          </div>
          <div className="divide-y divide-zinc-800/60">
            {archived.map((ch) => (
              <div
                key={ch.slug}
                className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-zinc-300">{ch.display_name}</span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-500">
                      {ch.slug}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-x-4 text-xs text-zinc-500">
                    <span>{ch.play_count.toLocaleString()} archived plays</span>
                    <span>Archived: {formatDate(ch.removed_at)}</span>
                    <span>
                      Range: {formatDate(ch.oldest_play_ts)} → {formatDate(ch.newest_play_ts)}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => handleResume(ch.slug)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300 transition hover:bg-cyan-500/20 disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Resume Sync
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
