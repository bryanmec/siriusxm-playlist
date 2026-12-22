import { Check, Copy, Disc3, ExternalLink } from "lucide-react";
import { useState } from "react";
import type { PlayItem } from "../api";

interface PlaysTableProps {
  plays: PlayItem[];
  total: number;
  limit: number;
  offset: number;
  loading: boolean;
  timezone: string;
  onPageChange: (nextOffset: number) => void;
}

function formatPlayedAt(ts: number, timezone: string): { primary: string; relative: string } {
  const date = new Date(ts);
  const primary = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);

  const diffSec = Math.round((Date.now() - ts) / 1000);
  if (diffSec < 60) return { primary, relative: "just now" };
  if (diffSec < 3600) return { primary, relative: `${Math.floor(diffSec / 60)}m ago` };
  if (diffSec < 86400) return { primary, relative: `${Math.floor(diffSec / 3600)}h ago` };
  return { primary, relative: `${Math.floor(diffSec / 86400)}d ago` };
}

export function PlaysTable({
  plays,
  total,
  limit,
  offset,
  loading,
  timezone,
  onPageChange,
}: PlaysTableProps) {
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const copyUri = async (play: PlayItem) => {
    if (!play.spotify_uri) return;
    try {
      await navigator.clipboard.writeText(play.spotify_uri);
      setCopiedId(play.id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  if (loading && plays.length === 0) {
    return (
      <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-10 text-center text-sm text-zinc-400">
        Loading plays...
      </div>
    );
  }

  if (!loading && plays.length === 0) {
    return (
      <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-12 text-center">
        <Disc3 className="mx-auto mb-3 h-8 w-8 text-zinc-600" />
        <p className="text-sm font-medium text-zinc-300">No plays match the current filters.</p>
        <p className="mt-1 text-xs text-zinc-500">
          Try widening the date range, clearing the search query, or triggering a channel sync.
        </p>
      </div>
    );
  }

  const startIdx = offset + 1;
  const endIdx = Math.min(offset + plays.length, total);

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/50 shadow-lg">
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-2.5 text-xs text-zinc-400">
        <span>
          Showing <strong className="text-zinc-200">{startIdx.toLocaleString()}</strong>–
          <strong className="text-zinc-200">{endIdx.toLocaleString()}</strong> of{" "}
          <strong className="text-zinc-200">{total.toLocaleString()}</strong> plays
        </span>
        <span className="text-zinc-500">Times in {timezone}</span>
      </div>

      <div className="divide-y divide-zinc-800/60">
        {plays.map((play) => {
          const ts = formatPlayedAt(play.played_at, timezone);
          const spotifyUrl = play.spotify_id
            ? `https://open.spotify.com/track/${play.spotify_id}`
            : null;

          return (
            <div
              key={play.id}
              className="flex items-center gap-3.5 px-4 py-3 transition hover:bg-zinc-800/40"
            >
              {/* Album Art */}
              <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
                {play.album_art_url ? (
                  <img
                    src={play.album_art_url}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-zinc-600">
                    <Disc3 className="h-5 w-5" />
                  </div>
                )}
              </div>

              {/* Track & Artist */}
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-zinc-100">{play.title}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                  <span className="truncate">{play.artist}</span>
                  <span className="text-zinc-700">•</span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      play.channel_sync_enabled === 1
                        ? "bg-cyan-500/10 text-cyan-300"
                        : "bg-zinc-800 text-zinc-400"
                    }`}
                  >
                    {play.channel_display_name}
                    {play.channel_sync_enabled === 0 && (
                      <span className="text-[10px] text-amber-400">(Archived)</span>
                    )}
                  </span>
                </div>
              </div>

              {/* Timestamp */}
              <div className="hidden text-right sm:block">
                <div className="text-xs font-medium tabular-nums text-zinc-300">{ts.primary}</div>
                <div className="text-[11px] text-zinc-500">{ts.relative}</div>
              </div>

              {/* Spotify Actions */}
              <div className="flex shrink-0 items-center gap-1.5">
                {play.spotify_uri && (
                  <button
                    type="button"
                    onClick={() => copyUri(play)}
                    title={`Copy ${play.spotify_uri}`}
                    className="rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-100"
                  >
                    {copiedId === play.id ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
                {spotifyUrl && (
                  <a
                    href={spotifyUrl}
                    target="_blank"
                    rel="noreferrer"
                    title="Open in Spotify"
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20"
                  >
                    Spotify
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Pagination */}
      <div className="flex items-center justify-between border-t border-zinc-800/80 px-4 py-3 text-xs">
        <button
          type="button"
          disabled={offset === 0 || loading}
          onClick={() => onPageChange(Math.max(0, offset - limit))}
          className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-medium text-zinc-300 transition hover:border-zinc-700 disabled:opacity-40"
        >
          Previous
        </button>
        <span className="text-zinc-500">
          Page {Math.floor(offset / limit) + 1} of {Math.max(1, Math.ceil(total / limit))}
        </span>
        <button
          type="button"
          disabled={offset + plays.length >= total || loading}
          onClick={() => onPageChange(offset + limit)}
          className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-medium text-zinc-300 transition hover:border-zinc-700 disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </div>
  );
}
