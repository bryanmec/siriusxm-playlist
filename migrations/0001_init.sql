-- Tracked & archived SiriusXM channels
CREATE TABLE IF NOT EXISTS channels (
  slug TEXT PRIMARY KEY,                        -- e.g. 'siriusxmu', 'altnation'
  display_name TEXT NOT NULL,                   -- e.g. 'SiriusXMU'
  sync_enabled INTEGER NOT NULL DEFAULT 1,      -- 1 = actively syncing, 0 = removed/archived (history kept)
  newest_play_ts INTEGER,                       -- high-water mark (UTC epoch ms) for forward polling
  oldest_play_ts INTEGER,                       -- low-water mark (UTC epoch ms) for backward backfill
  backfill_status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'in_progress' | 'complete'
  last_polled_at INTEGER,                       -- UTC epoch ms of last successful poll
  created_at INTEGER NOT NULL,
  removed_at INTEGER                            -- UTC epoch ms when syncing was stopped (NULL if active)
);

-- Seed initial channel (starts with backfill pending so full available history is pulled)
INSERT OR IGNORE INTO channels (slug, display_name, sync_enabled, backfill_status, created_at)
VALUES ('siriusxmu', 'SiriusXMU', 1, 'pending', CAST(strftime('%s','now') AS INTEGER) * 1000);

-- Permanent play history (never deleted when a channel is removed)
CREATE TABLE IF NOT EXISTS plays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT NOT NULL UNIQUE,              -- '{channel_slug}:{played_at}:{norm_artist}:{norm_title}'
  channel_slug TEXT NOT NULL,
  played_at INTEGER NOT NULL,                   -- UTC epoch milliseconds
  artist TEXT NOT NULL,
  title TEXT NOT NULL,
  spotify_id TEXT,                              -- extracted Spotify track ID if present
  spotify_uri TEXT,                             -- 'spotify:track:<id>' if present
  album_art_url TEXT,
  FOREIGN KEY (channel_slug) REFERENCES channels(slug)
);

CREATE INDEX IF NOT EXISTS idx_plays_channel_time ON plays(channel_slug, played_at DESC);
CREATE INDEX IF NOT EXISTS idx_plays_time ON plays(played_at DESC);
CREATE INDEX IF NOT EXISTS idx_plays_artist_title ON plays(channel_slug, artist, title);

-- Full-Text Search (FTS5) over artist and title
CREATE VIRTUAL TABLE IF NOT EXISTS plays_fts USING fts5(
  artist,
  title,
  content='plays',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS plays_ai AFTER INSERT ON plays BEGIN
  INSERT INTO plays_fts(rowid, artist, title) VALUES (new.id, new.artist, new.title);
END;

CREATE TRIGGER IF NOT EXISTS plays_ad AFTER DELETE ON plays BEGIN
  INSERT INTO plays_fts(plays_fts, rowid, artist, title) VALUES ('delete', old.id, old.artist, old.title);
END;

CREATE TRIGGER IF NOT EXISTS plays_au AFTER UPDATE ON plays BEGIN
  INSERT INTO plays_fts(plays_fts, rowid, artist, title) VALUES ('delete', old.id, old.artist, old.title);
  INSERT INTO plays_fts(rowid, artist, title) VALUES (new.id, new.artist, new.title);
END;

-- Cron & backfill audit log (prune entries older than 30 days)
CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_slug TEXT NOT NULL,
  run_type TEXT NOT NULL,                       -- 'forward' | 'backfill' | 'initial'
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  pages_fetched INTEGER NOT NULL DEFAULT 0,
  rows_inserted INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,                         -- 'ok' | 'error'
  error_message TEXT
);