-- 0076 (2.4.4): shared lists gain tracking; watching together folds into them.
-- Spec: mobile/docs/superpowers/specs/2026-11-16-shared-lists-tracking-design.md

-- 2.4.4: "SHOW WHICH EPISODE I'M ON", per member per list. NULL = never asked
-- (the list shows a one-time prompt), 0 = no / turned off, 1 = on. Nothing about a
-- member's position is stored or shown until it is 1. Members of a together
-- already agreed when they started or joined it, so they start ON; everybody
-- else, and everybody who joins anything later, starts NULL.
ALTER TABLE shared_list_members ADD COLUMN tracking INTEGER;
UPDATE shared_list_members SET tracking = 1
 WHERE list_id IN (SELECT id FROM shared_lists WHERE kind = 'together');

-- 2.4.4: WATCHING TOGETHER IS A SHARED LIST. A together's name was never shown:
-- the screens drew its first show's title, " +N" for the rest. New phones draw the
-- name, so it becomes what people saw. Guarded on the old default (the title, cut
-- to 60 by POST /shared-lists), so a renamed one is left alone and a second run
-- changes nothing. Cut to 60 (MAX_NAME) so PATCH never refuses a name the owner
-- did not change. `kind` is NOT changed: 2.4.2/2.4.3 phones still draw these as
-- togethers (see routes/shared-lists.ts).
UPDATE shared_lists
   SET name = substr((SELECT i.title FROM shared_list_items i WHERE i.list_id = shared_lists.id
                       ORDER BY i.created_at ASC, i.rowid ASC LIMIT 1)
            || CASE WHEN (SELECT COUNT(*) FROM shared_list_items i WHERE i.list_id = shared_lists.id) > 1
                    THEN ' +' || ((SELECT COUNT(*) FROM shared_list_items i WHERE i.list_id = shared_lists.id) - 1)
                    ELSE '' END, 1, 60)
 WHERE kind = 'together'
   AND deleted_at IS NULL
   AND (SELECT i.title FROM shared_list_items i WHERE i.list_id = shared_lists.id
         ORDER BY i.created_at ASC, i.rowid ASC LIMIT 1) IS NOT NULL
   AND name = substr((SELECT i.title FROM shared_list_items i WHERE i.list_id = shared_lists.id
                       ORDER BY i.created_at ASC, i.rowid ASC LIMIT 1), 1, 60);
