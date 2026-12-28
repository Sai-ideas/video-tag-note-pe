CREATE TABLE libraries (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO libraries (id, name) VALUES (1, '個人庫');

CREATE TABLE library_items (
  id INTEGER PRIMARY KEY,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  video_url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  thumbnail TEXT NOT NULL DEFAULT '',
  favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0,1)),
  reaction INTEGER NOT NULL DEFAULT 0 CHECK (reaction IN (-1,0,1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (library_id, video_url)
);
CREATE INDEX library_items_recent ON library_items(library_id, archived, created_at DESC);

ALTER TABLE markers ADD COLUMN item_id INTEGER REFERENCES library_items(id) ON DELETE CASCADE;
ALTER TABLE markers ADD COLUMN out_ms INTEGER CHECK (out_ms IS NULL OR out_ms > time_ms);
ALTER TABLE markers ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1));
CREATE INDEX markers_item ON markers(item_id, archived, time_ms);

INSERT INTO library_items (library_id, video_url, title, created_at)
SELECT 1, video_url, MAX(title), MIN(created_at)
FROM markers GROUP BY video_url;

UPDATE markers SET item_id = (
  SELECT id FROM library_items WHERE library_id = 1 AND video_url = markers.video_url
);

CREATE TRIGGER attach_legacy_marker AFTER INSERT ON markers WHEN NEW.item_id IS NULL BEGIN
  INSERT INTO library_items (library_id, video_url, title)
  SELECT 1, NEW.video_url, NEW.title
  WHERE NOT EXISTS (SELECT 1 FROM library_items WHERE video_url = NEW.video_url)
  ON CONFLICT (library_id, video_url) DO NOTHING;
  UPDATE markers SET item_id = (
    SELECT id FROM library_items WHERE video_url = NEW.video_url
    ORDER BY archived ASC, (library_id = 1) DESC, id LIMIT 1
  ) WHERE id = NEW.id;
END;

CREATE TABLE folders (
  id INTEGER PRIMARY KEY,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE
);
CREATE UNIQUE INDEX folders_name_at_level ON folders(library_id, COALESCE(parent_id, 0), name COLLATE NOCASE);

CREATE TABLE tags (
  id INTEGER PRIMARY KEY,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  UNIQUE (library_id,name)
);
CREATE TABLE item_folders (
  item_id INTEGER NOT NULL REFERENCES library_items(id) ON DELETE CASCADE,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id,folder_id)
);
CREATE TABLE item_tags (
  item_id INTEGER NOT NULL REFERENCES library_items(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (item_id,tag_id)
);
CREATE TABLE marker_tags (
  marker_id TEXT NOT NULL REFERENCES markers(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (marker_id,tag_id)
);

CREATE TABLE playlists (
  id INTEGER PRIMARY KEY,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('videos','clips')),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
  UNIQUE (library_id,name,kind)
);
CREATE TABLE playlist_entries (
  id INTEGER PRIMARY KEY,
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES library_items(id) ON DELETE CASCADE,
  marker_id TEXT REFERENCES markers(id) ON DELETE CASCADE,
  position INTEGER NOT NULL
);
CREATE INDEX playlist_entries_order ON playlist_entries(playlist_id,position,id);
CREATE TABLE activity (
  id INTEGER PRIMARY KEY,
  library_id INTEGER NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX activity_recent ON activity(library_id,id DESC);
