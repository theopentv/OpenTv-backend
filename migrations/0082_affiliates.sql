-- Affiliates (25 Nov 2026): creators whose code earns them a share.
--
-- WHAT IS KEPT, AND WHAT IS NOT. One row per store event that carried a
-- creator's code: the code, the type, the net amount. No profile id, no
-- country, no product: the creator's page shows counts and money, and nothing
-- here can say who paid. This is the one place the server keeps an amount at
-- all, and only for purchases a creator is owed a share of.

CREATE TABLE IF NOT EXISTS affiliates (
  code           TEXT PRIMARY KEY,           -- upper case, e.g. MUALLIF
  name           TEXT NOT NULL,
  lang           TEXT NOT NULL DEFAULT 'en',
  percent        REAL NOT NULL,              -- share of net, 0..100
  months         INTEGER,                    -- per subscriber; NULL = no limit
  starts_on      TEXT NOT NULL,              -- YYYY-MM-DD
  ends_on        TEXT,                       -- YYYY-MM-DD, NULL = open
  payout         TEXT,                       -- "PayPal: x@y" / "Wise: …", free text
  secret         TEXT NOT NULL UNIQUE,       -- their private page: theopentv.com/affiliate/<secret>
  offer_codes    TEXT NOT NULL DEFAULT '',   -- other codes that count as theirs, comma-separated (e.g. MUALLIFYEAR)
  notes          TEXT,
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS affiliate_events (
  event_id       TEXT PRIMARY KEY,           -- RevenueCat's event id; retries reuse it
  code           TEXT NOT NULL,              -- as seen on the event, upper case
  type           TEXT NOT NULL,              -- INITIAL_PURCHASE, RENEWAL, CANCELLATION, ...
  store          TEXT,
  customer       TEXT NOT NULL,              -- a hash, only to count people and their months
  period_type    TEXT,                       -- TRIAL / INTRO / NORMAL ...
  gross_usd      REAL NOT NULL DEFAULT 0,    -- negative for a refund
  net_usd        REAL NOT NULL DEFAULT 0,    -- after store commission and tax (estimated)
  at             TEXT NOT NULL               -- purchased_at, ISO
);
CREATE INDEX IF NOT EXISTS affiliate_events_code ON affiliate_events (code, at);

CREATE TABLE IF NOT EXISTS affiliate_payouts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  code           TEXT NOT NULL,
  month          TEXT NOT NULL,              -- YYYY-MM it pays for
  amount_usd     REAL NOT NULL,
  paid_on        TEXT NOT NULL,              -- YYYY-MM-DD
  reference      TEXT
);
CREATE INDEX IF NOT EXISTS affiliate_payouts_code ON affiliate_payouts (code);
