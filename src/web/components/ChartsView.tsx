import { BarChart3, Disc3, ExternalLink, Mic2 } from "lucide-react";
import type { ArtistChartItem, TrackChartItem } from "../api";

interface ChartsViewProps {
  chartType: "tracks" | "artists";
  items: Array<TrackChartItem | ArtistChartItem>;
  loading: boolean;
  onTypeChange: (next: "tracks" | "artists") => void;
}

export function ChartsView({ chartType, items, loading, onTypeChange }: ChartsViewProps) {
  const maxCount = items.reduce((max, item) => Math.max(max, item.play_count), 1);

  return (
    <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/50 shadow-lg">
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
          <BarChart3 className="h-4 w-4 text-cyan-400" />
          Charts
        </div>
        <div className="flex rounded-lg border border-zinc-800 bg-zinc-950 p-1 text-xs">
          <button
            type="button"
            onClick={() => onTypeChange("tracks")}
            className={`rounded-md px-3 py-1 font-medium transition ${
              chartType === "tracks"
                ? "bg-cyan-500/20 text-cyan-300"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Top Tracks
          </button>
          <button
            type="button"
            onClick={() => onTypeChange("artists")}
            className={`rounded-md px-3 py-1 font-medium transition ${
              chartType === "artists"
                ? "bg-cyan-500/20 text-cyan-300"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            Top Artists
          </button>
        </div>
      </div>

      {loading ? (
        <div className="p-10 text-center text-sm text-zinc-400">Calculating charts...</div>
      ) : items.length === 0 ? (
        <div className="p-10 text-center text-sm text-zinc-500">
          No plays found for this filter selection.
        </div>
      ) : (
        <div className="divide-y divide-zinc-800/60">
          {items.map((item, idx) => {
            const pct = Math.max(4, Math.round((item.play_count / maxCount) * 100));
            const isTrack = "title" in item;
            const spotifyUrl =
              isTrack && item.spotify_id
                ? `https://open.spotify.com/track/${item.spotify_id}`
                : null;

            return (
              <div
                key={isTrack ? `${item.artist}-${item.title}-${idx}` : `${item.artist}-${idx}`}
                className="flex items-center gap-3.5 px-4 py-3"
              >
                <div className="w-7 text-right text-sm font-bold tabular-nums text-zinc-500">
                  #{idx + 1}
                </div>

                <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
                  {item.album_art_url ? (
                    <img
                      src={item.album_art_url}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-zinc-600">
                      {isTrack ? <Disc3 className="h-4 w-4" /> : <Mic2 className="h-4 w-4" />}
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="truncate text-sm font-medium text-zinc-100">
                      {isTrack ? item.title : item.artist}
                    </div>
                    <div className="shrink-0 text-xs font-semibold tabular-nums text-cyan-300">
                      {item.play_count.toLocaleString()} plays
                    </div>
                  </div>
                  <div className="mt-0.5 text-xs text-zinc-400">
                    {isTrack
                      ? item.artist
                      : `${item.unique_tracks.toLocaleString()} unique track${item.unique_tracks === 1 ? "" : "s"}`}
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-indigo-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>

                {spotifyUrl && (
                  <a
                    href={spotifyUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-emerald-400 transition hover:border-emerald-500/40"
                    title="Open in Spotify"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
