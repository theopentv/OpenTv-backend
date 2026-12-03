-- Editing your own comment (2.5.2), with its history in sight.
--
-- Every edit keeps the words it replaced, so a reply can always be read
-- against what it answered. One row per REPLACED version; the current words
-- stay on `comments`. `created_at` is when that version was written: the
-- comment's own created_at for the first, the previous edited_at after that.
-- Revisions of a deleted comment are never read (they die with it).
CREATE TABLE IF NOT EXISTS comment_revisions (
  id          TEXT PRIMARY KEY,
  comment_id  TEXT NOT NULL REFERENCES comments(id),
  body        TEXT NOT NULL,
  is_spoiler  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS comment_revisions_by_comment ON comment_revisions (comment_id, created_at);

-- Denormalised so a thread read shows "edited" history without a count per row.
ALTER TABLE comments ADD COLUMN edit_count INTEGER NOT NULL DEFAULT 0;
