ALTER TABLE library_items ADD COLUMN source_url TEXT NOT NULL DEFAULT '';

-- Vimeo unlisted videos have a hash, while ordinary Vimeo web links retain their full path.
DROP INDEX library_item_media;
ALTER TABLE library_items DROP COLUMN media_key;
ALTER TABLE library_items ADD COLUMN media_key TEXT GENERATED ALWAYS AS (
  CASE WHEN video_url GLOB 'https://vimeo.com/[0-9]*/*'
    AND substr(video_url,19,instr(substr(video_url,19),'/')-1) NOT GLOB '*[^0-9]*'
    AND substr(video_url,19+instr(substr(video_url,19),'/')) <> ''
    AND substr(video_url,19+instr(substr(video_url,19),'/')) NOT GLOB '*[^a-zA-Z0-9]*'
  THEN substr(video_url,1,17+instr(substr(video_url,19),'/')) ELSE video_url END
) VIRTUAL;
CREATE INDEX library_item_media ON library_items(library_id,media_key);
