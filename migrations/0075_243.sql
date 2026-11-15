-- 2.4.3: BLACK FRIDAY IS THE FREE MONTH.
--
-- `free_month_counted_at`: when this account said "Count me in". It lived only
-- in the phone's meta before, so the server could neither count the people
-- waiting nor give them their month without the phone, nor leave them out of
-- a reminder. Recorded only before the window closes (routes/free-month.ts).
--
-- `offers_push`: may OpenTV send this account a notification about an offer.
-- NULL is "never answered". Apple (guideline 4.5.4) allows promotional pushes
-- only after an explicit yes, so on an iPhone only 1 counts; Android reads
-- NULL as yes, with the same switch in Settings to turn it off.
--
-- `offers_lang`: the app language at the last answer, so a broadcast is sent
-- in the language the person reads the app in. Never inferred from a name.
ALTER TABLE profiles ADD COLUMN free_month_counted_at TEXT;
ALTER TABLE profiles ADD COLUMN offers_push INTEGER;
ALTER TABLE profiles ADD COLUMN offers_lang TEXT;
--
-- `free_month_tried`: the UTC day the morning job last tried to give this
-- account its month. A refusal (a payer the store would not extend, a person
-- who already had it on another account) would otherwise come back first in
-- every run and starve everybody behind it.
ALTER TABLE profiles ADD COLUMN free_month_tried TEXT;
