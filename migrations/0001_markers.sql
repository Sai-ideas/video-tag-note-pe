CREATE TABLE markers (
  id TEXT PRIMARY KEY NOT NULL,
  video_url TEXT NOT NULL,
  title TEXT NOT NULL,
  time_ms INTEGER NOT NULL CHECK (time_ms >= 0),
  note TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX markers_created_at ON markers (created_at DESC, id DESC);
