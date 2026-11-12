-- 2.4.1: WHO STARTED A SHARED LIST, apart from who owns it now.
--
-- The owner leaving a list or together somebody is still in now hands it to
-- that person (routes/shared-lists.ts, DELETE). The free-first cap counted by
-- owner_id, so handing one over gave the starter their free one back: start,
-- invite, hand over, be invited back, start again, for ever. And the heir's
-- own free one was used up by a list they never started. The cap counts this
-- column instead; existing lists were started by their owner.
ALTER TABLE shared_lists ADD COLUMN created_by TEXT;
UPDATE shared_lists SET created_by = owner_id;
