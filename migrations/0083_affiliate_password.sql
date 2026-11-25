-- Affiliates (26 Nov 2026): a password on the private page, on top of its
-- unguessable link. PBKDF2 hash, same as email sign-in. NULL = not set yet,
-- and a page without one does not open.
ALTER TABLE affiliates ADD COLUMN pass_hash TEXT;
