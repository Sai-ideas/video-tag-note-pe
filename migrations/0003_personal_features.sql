ALTER TABLE libraries ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1));
ALTER TABLE folders ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1));
ALTER TABLE tags ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1));
ALTER TABLE library_items ADD COLUMN updated_at TEXT;
ALTER TABLE library_items ADD COLUMN duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0);
ALTER TABLE library_items ADD COLUMN platform_title TEXT NOT NULL DEFAULT '';
UPDATE library_items SET platform_title=title WHERE author!='';
ALTER TABLE library_items ADD COLUMN media_key TEXT GENERATED ALWAYS AS (
  CASE WHEN video_url LIKE 'https://vimeo.com/%' AND instr(substr(video_url,19),'/')>0
  THEN substr(video_url,1,17+instr(substr(video_url,19),'/')) ELSE video_url END
) VIRTUAL;
CREATE INDEX library_item_media ON library_items(library_id,media_key);
ALTER TABLE markers ADD COLUMN updated_at TEXT;
ALTER TABLE activity ADD COLUMN entity_kind TEXT;
ALTER TABLE activity ADD COLUMN entity_id TEXT;
ALTER TABLE activity ADD COLUMN before_json TEXT;
ALTER TABLE activity ADD COLUMN after_json TEXT;
ALTER TABLE activity ADD COLUMN revision_key TEXT;
CREATE UNIQUE INDEX activity_revision_key ON activity(revision_key) WHERE revision_key IS NOT NULL;

CREATE TABLE preferences (
  id INTEGER PRIMARY KEY CHECK (id=1),
  theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark','light','system')),
  loop_clip INTEGER NOT NULL DEFAULT 0 CHECK (loop_clip IN (0,1)),
  loop_queue INTEGER NOT NULL DEFAULT 0 CHECK (loop_queue IN (0,1)),
  autoplay INTEGER NOT NULL DEFAULT 1 CHECK (autoplay IN (0,1)),
  startup TEXT NOT NULL DEFAULT 'last' CHECK (startup IN ('last','first','fixed')),
  startup_library INTEGER REFERENCES libraries(id) ON DELETE SET NULL,
  last_library INTEGER REFERENCES libraries(id) ON DELETE SET NULL
);
INSERT INTO preferences(id) VALUES (1);

CREATE TRIGGER prevent_folder_cycle BEFORE UPDATE OF parent_id ON folders WHEN NEW.parent_id IS NOT NULL BEGIN
  SELECT RAISE(ABORT,'invalid folder nesting') WHERE EXISTS (
    WITH RECURSIVE path(id,parent_id) AS (
      SELECT id,parent_id FROM folders WHERE id=NEW.parent_id
      UNION
      SELECT f.id,f.parent_id FROM folders f JOIN path p ON f.id=p.parent_id
    )
    SELECT 1 FROM path WHERE id=NEW.id
  );
END;

DROP TRIGGER attach_legacy_marker;
CREATE TRIGGER attach_legacy_marker AFTER INSERT ON markers WHEN NEW.item_id IS NULL BEGIN
  INSERT INTO library_items (library_id, video_url, title)
  SELECT 1, NEW.video_url, NEW.title
  WHERE NOT EXISTS (
    SELECT 1 FROM library_items i JOIN libraries l ON l.id=i.library_id
    WHERE i.video_url=NEW.video_url AND i.archived=0 AND l.archived=0
  )
  ON CONFLICT (library_id, video_url) DO NOTHING;
  UPDATE markers SET item_id = (
    SELECT i.id FROM library_items i JOIN libraries l ON l.id=i.library_id
    WHERE i.video_url=NEW.video_url AND l.archived=0
    ORDER BY i.archived ASC, (i.library_id=1) DESC, i.id LIMIT 1
  ) WHERE id=NEW.id;
END;
