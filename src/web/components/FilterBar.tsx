import { Calendar, Clock, Download, Filter, Search, X } from "lucide-react";
import type { ChannelWithStats, FilterState } from "../api";

interface FilterBarProps {
  filters: FilterState;
  channels: ChannelWithStats[];
  onChange: (next: FilterState) => void;
  onExportCsv: () => void;
  exporting?: boolean;
}

const DAYS = [
  { value: 0, label: "Sunday" },
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
];

export function FilterBar({
  filters,
  channels,
  onChange,
  onExportCsv,
  exporting,
}: FilterBarProps) {
  const activeChannels = channels.filter((c) => c.sync_enabled === 1);
  const archivedChannels = channels.filter((c) => c.sync_enabled === 0);

  const update = (patch: Partial<FilterState>) => onChange({ ...filters, ...patch });

  const applySaturdayNightDive = () => {
    update({
      channel: "siriusxmu",
      showWindowEnabled: true,
      dayOfWeek: 6,
      startTime: "21:00",
      endTime: "23:59",
      tz: "America/Chicago",
    });
  };

  return (
    <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/70 p-4 shadow-lg backdrop-blur">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        {/* FTS5 Search */}
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={filters.q}
            onChange={(e) => update({ q: e.target.value })}
            placeholder="Instant FTS5 search artist or track title..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pr-9 pl-9 text-sm text-zinc-100 placeholder-zinc-500 focus:border-cyan-500 focus:outline-none"
          />
          {filters.q && (
            <button
              type="button"
              onClick={() => update({ q: "" })}
              aria-label="Clear search"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Channel Picker */}
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 shrink-0 text-zinc-500" />
          <select
            value={filters.channel}
            onChange={(e) => update({ channel: e.target.value })}
            aria-label="Channel filter"
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-cyan-500 focus:outline-none"
          >
            <option value="all">All Channels (Active &amp; Archived)</option>
            {activeChannels.length > 0 && (
              <optgroup label="Active Syncing">
                {activeChannels.map((ch) => (
                  <option key={ch.slug} value={ch.slug}>
                    {ch.display_name} ({ch.play_count.toLocaleString()})
                  </option>
                ))}
              </optgroup>
            )}
            {archivedChannels.length > 0 && (
              <optgroup label="Archived History">
                {archivedChannels.map((ch) => (
                  <option key={ch.slug} value={ch.slug}>
                    {ch.display_name} [Archived] ({ch.play_count.toLocaleString()})
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        {/* Date Presets */}
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 p-1">
          {(["24h", "7d", "30d", "all", "custom"] as const).map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => update({ rangePreset: preset })}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                filters.rangePreset === preset
                  ? "bg-cyan-500/20 text-cyan-300"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {preset === "all" ? "All Time" : preset === "custom" ? "Custom" : preset.toUpperCase()}
            </button>
          ))}
        </div>

        {/* Export CSV */}
        <button
          type="button"
          onClick={onExportCsv}
          disabled={exporting}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-100 transition hover:border-cyan-500/60 hover:bg-zinc-700 disabled:opacity-50"
        >
          <Download className="h-3.5 w-3.5" />
          {exporting ? "Exporting..." : "Export CSV"}
        </button>
      </div>

      {/* Custom Date Range Row */}
      {filters.rangePreset === "custom" && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-zinc-800/80 pt-3 text-xs text-zinc-400">
          <Calendar className="h-4 w-4 text-zinc-500" />
          <label className="flex items-center gap-1.5">
            From
            <input
              type="date"
              value={filters.fromDate}
              onChange={(e) => update({ fromDate: e.target.value })}
              className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-100 focus:border-cyan-500 focus:outline-none"
            />
          </label>
          <label className="flex items-center gap-1.5">
            To
            <input
              type="date"
              value={filters.toDate}
              onChange={(e) => update({ toDate: e.target.value })}
              className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-100 focus:border-cyan-500 focus:outline-none"
            />
          </label>
        </div>
      )}

      {/* Recurring Show Window Bar */}
      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-zinc-800/80 pt-3">
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-zinc-300">
          <input
            type="checkbox"
            checked={filters.showWindowEnabled}
            onChange={(e) => update({ showWindowEnabled: e.target.checked })}
            className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-950 accent-cyan-500"
          />
          <Clock className="h-3.5 w-3.5 text-cyan-400" />
          Recurring Show Window
        </label>

        <button
          type="button"
          onClick={applySaturdayNightDive}
          className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-xs text-cyan-300 transition hover:bg-cyan-500/20"
        >
          Preset: Saturday Night Dive
        </button>

        {filters.showWindowEnabled && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={filters.dayOfWeek}
              onChange={(e) => update({ dayOfWeek: Number(e.target.value) })}
              className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-100 focus:border-cyan-500 focus:outline-none"
            >
              {DAYS.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </select>
            <input
              type="time"
              value={filters.startTime}
              onChange={(e) => update({ startTime: e.target.value })}
              className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-100 focus:border-cyan-500 focus:outline-none"
            />
            <span className="text-zinc-500">to</span>
            <input
              type="time"
              value={filters.endTime}
              onChange={(e) => update({ endTime: e.target.value })}
              className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 text-zinc-100 focus:border-cyan-500 focus:outline-none"
            />
            <span className="rounded bg-zinc-800 px-2 py-1 text-[11px] text-zinc-400">
              {filters.tz} (DST-safe)
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
