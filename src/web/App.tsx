import { BarChart3, KeyRound, ListMusic, Radio, Settings2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  api,
  ApiError,
  getStoredAdminToken,
  setStoredAdminToken,
  type ArtistChartItem,
  type ChannelWithStats,
  type FilterState,
  type HealthResponse,
  type PlayItem,
  type TrackChartItem,
} from "./api";
import { ChannelsManager } from "./components/ChannelsManager";
import { ChartsView } from "./components/ChartsView";
import { FilterBar } from "./components/FilterBar";
import { PlaysTable } from "./components/PlaysTable";

type Tab = "plays" | "charts" | "channels";

const DEFAULT_FILTERS: FilterState = {
  q: "",
  channel: "all",
  rangePreset: "7d",
  fromDate: "",
  toDate: "",
  showWindowEnabled: false,
  dayOfWeek: 6,
  startTime: "21:00",
  endTime: "23:59",
  tz: "America/Chicago",
};

export function App() {
  const [tab, setTab] = useState<Tab>("plays");
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [debouncedQ, setDebouncedQ] = useState(filters.q);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [channels, setChannels] = useState<ChannelWithStats[]>([]);

  const [plays, setPlays] = useState<PlayItem[]>([]);
  const [playsTotal, setPlaysTotal] = useState(0);
  const [playsOffset, setPlaysOffset] = useState(0);
  const [playsLoading, setPlaysLoading] = useState(false);

  const [chartType, setChartType] = useState<"tracks" | "artists">("tracks");
  const [chartItems, setChartItems] = useState<Array<TrackChartItem | ArtistChartItem>>([]);
  const [chartsLoading, setChartsLoading] = useState(false);

  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsToken, setNeedsToken] = useState(false);
  const [tokenInput, setTokenInput] = useState(getStoredAdminToken());

  // Debounce search input for smooth FTS5 querying
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQ(filters.q);
      setPlaysOffset(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [filters.q]);

  const effectiveFilters: FilterState = { ...filters, q: debouncedQ };

  const handleApiError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) {
      setNeedsToken(true);
      setError("Authentication required. Provide your local ADMIN_API_TOKEN or sign in via Cloudflare Access.");
      return;
    }
    setError(err instanceof Error ? err.message : "Unexpected error.");
  }, []);

  const refreshMetadata = useCallback(async () => {
    try {
      const [h, ch] = await Promise.all([api.getHealth(), api.getChannels()]);
      setHealth(h);
      setChannels(ch.channels);
      setNeedsToken(false);
      setError(null);
    } catch (err) {
      handleApiError(err);
    }
  }, [handleApiError]);

  useEffect(() => {
    void refreshMetadata();
  }, [refreshMetadata]);

  useEffect(() => {
    if (tab !== "plays") return;
    let cancelled = false;
    setPlaysLoading(true);
    api
      .getPlays(effectiveFilters, 50, playsOffset)
      .then((res) => {
        if (cancelled) return;
        setPlays(res.plays);
        setPlaysTotal(res.total);
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) handleApiError(err);
      })
      .finally(() => {
        if (!cancelled) setPlaysLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tab,
    debouncedQ,
    filters.channel,
    filters.rangePreset,
    filters.fromDate,
    filters.toDate,
    filters.showWindowEnabled,
    filters.dayOfWeek,
    filters.startTime,
    filters.endTime,
    filters.tz,
    playsOffset,
  ]);

  useEffect(() => {
    if (tab !== "charts") return;
    let cancelled = false;
    setChartsLoading(true);
    api
      .getCharts(chartType, effectiveFilters, 25)
      .then((res) => {
        if (cancelled) return;
        setChartItems(res.items);
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) handleApiError(err);
      })
      .finally(() => {
        if (!cancelled) setChartsLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tab,
    chartType,
    debouncedQ,
    filters.channel,
    filters.rangePreset,
    filters.fromDate,
    filters.toDate,
    filters.showWindowEnabled,
    filters.dayOfWeek,
    filters.startTime,
    filters.endTime,
    filters.tz,
  ]);

  const handleFilterChange = (next: FilterState) => {
    setFilters(next);
    setPlaysOffset(0);
  };

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      await api.downloadCsv(effectiveFilters);
    } catch (err) {
      handleApiError(err);
    } finally {
      setExporting(false);
    }
  };

  const handleSaveToken = (e: React.FormEvent) => {
    e.preventDefault();
    setStoredAdminToken(tokenInput);
    setNeedsToken(false);
    void refreshMetadata();
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-indigo-600 text-zinc-950 shadow-lg shadow-cyan-500/20">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-zinc-100">xm-sync</h1>
              <p className="text-[11px] text-zinc-400">
                Self-Hosted SiriusXM Archive &amp; Gemini MCP
              </p>
            </div>
          </div>

          {/* Navigation Tabs */}
          <nav className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900/80 p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setTab("plays")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
                tab === "plays"
                  ? "bg-zinc-800 text-cyan-300 shadow"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <ListMusic className="h-3.5 w-3.5" />
              Plays
            </button>
            <button
              type="button"
              onClick={() => setTab("charts")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
                tab === "charts"
                  ? "bg-zinc-800 text-cyan-300 shadow"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              Charts
            </button>
            <button
              type="button"
              onClick={() => setTab("channels")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
                tab === "channels"
                  ? "bg-zinc-800 text-cyan-300 shadow"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Settings2 className="h-3.5 w-3.5" />
              Channels
            </button>
          </nav>

          {/* Status Pill */}
          {health && (
            <div className="hidden items-center gap-3 rounded-full border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs text-zinc-400 md:flex">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              <span>
                <strong className="text-zinc-200">{health.total_plays.toLocaleString()}</strong> plays
              </span>
              <span className="text-zinc-700">|</span>
              <span>
                <strong className="text-zinc-200">{health.active_channels}</strong> active
                {health.archived_channels > 0 ? `, ${health.archived_channels} archived` : ""}
              </span>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6">
        {needsToken && (
          <form
            onSubmit={handleSaveToken}
            className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/30 bg-amber-950/30 p-4 text-sm"
          >
            <KeyRound className="h-4 w-4 text-amber-400" />
            <span className="text-amber-200">Local Dev Token Required:</span>
            <input
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Enter ADMIN_API_TOKEN"
              className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-cyan-400"
            >
              Save Token
            </button>
          </form>
        )}

        {error && !needsToken && (
          <div className="rounded-xl border border-red-500/30 bg-red-950/40 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        {(tab === "plays" || tab === "charts") && (
          <FilterBar
            filters={filters}
            channels={channels}
            onChange={handleFilterChange}
            onExportCsv={handleExportCsv}
            exporting={exporting}
          />
        )}

        {tab === "plays" && (
          <PlaysTable
            plays={plays}
            total={playsTotal}
            limit={50}
            offset={playsOffset}
            loading={playsLoading}
            timezone={filters.tz}
            onPageChange={setPlaysOffset}
          />
        )}

        {tab === "charts" && (
          <ChartsView
            chartType={chartType}
            items={chartItems}
            loading={chartsLoading}
            onTypeChange={setChartType}
          />
        )}

        {tab === "channels" && (
          <ChannelsManager channels={channels} onRefresh={refreshMetadata} />
        )}
      </main>
    </div>
  );
}
