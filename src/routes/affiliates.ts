import { Hono } from 'hono';
import type { App, Env } from '@/env';
import { fail } from '@/http';
import { constantTimeEqual } from '@/pure';
import { cookieFrom, valid } from '@/routes/admin';
import { hashPassword, verifyPassword } from '@/passwords';
import { overBudget } from '@/rate-limit';

/**
 * AFFILIATES (25 Nov 2026): a creator's code earns them a share of what OpenTV
 * receives from the people who used it.
 *
 * The first thing a creator asks is "how do I know you count honestly?". So
 * nobody types the numbers: the RevenueCat webhook writes one row per store
 * event that carried a code (`recordAffiliateEvent`), and the creator's private
 * page reads those rows. What a row can never say is WHO paid: no profile id,
 * no country, no product. `customer` is a salted hash, there only so "people"
 * can be counted and each person's months can be limited.
 *
 * HOW A CODE IS KNOWN.
 *  - Android: the app sets the RevenueCat attribute `creator_code` when a code
 *    is bought through (`buy()` in the app's purchases.ts).
 *  - iPhone: the code is redeemed in Apple's sheet, so the app never sees it.
 *    RevenueCat's `offer_code` is the offer's REFERENCE NAME in App Store
 *    Connect, not the typed code: the real ENBETAYEAR sale (12 Oct 2026) came
 *    as "creator-enbeta-year-es". So an affiliate gets their own Apple offer,
 *    and its reference names go in `offer_codes`. Every code seen is stored
 *    as-is, and the dashboard lists the ones nobody owns yet.
 */
export const affiliates = new Hono<App>();

type Ev = Record<string, unknown>;

export type AffiliateRow = {
  code: string;
  name: string;
  lang: string;
  percent: number;
  months: number | null;
  starts_on: string;
  ends_on: string | null;
  payout: string | null;
  secret: string;
  offer_codes: string;
  notes: string | null;
  pass_hash?: string | null;
};

export type EventRow = { code: string; type: string; customer: string; gross_usd: number; net_usd: number; at: string };
export type PayoutRow = { month: string; amount_usd: number; paid_on: string };

const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Every code this event carries: the app's attribute first, then the store's. */
export function eventCodes(ev: Ev): string[] {
  const attrs = (ev.subscriber_attributes ?? {}) as Record<string, { value?: unknown }>;
  return [...new Set([up(attrs.creator_code?.value), up(ev.offer_code)].filter(Boolean))];
}

/**
 * What OpenTV keeps of a price, in USD.
 *
 * `takehome_percentage` FIRST. RevenueCat marks it deprecated, but it is the
 * one our real events carry: the first creator sale (ENBETAYEAR, Spain, 12 Oct
 * 2026) came with takehome 0.74 and no tax or commission fields at all — Spanish
 * VAT plus Apple's 15%. Then tax and commission when those arrive instead.
 * ponytail: with neither, 15% commission and no tax is assumed; the store's
 * monthly report is the truth if a number ever looks off.
 */
export function netUsd(price: number, takehome: number | null, taxPct: number | null = null, commissionPct: number | null = null): number {
  if (takehome !== null) return round2(price * takehome);
  return round2(price * (1 - (taxPct ?? 0)) * (1 - (commissionPct ?? 0.15)));
}

async function customerHash(env: Env, ev: Ev): Promise<string> {
  const id = String(ev.original_app_user_id ?? ev.app_user_id ?? '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`affiliate:${env.SESSION_SECRET}:${id}`));
  return [...new Uint8Array(digest).slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Called by the webhook for every event. Never throws: Plus must not depend on it. */
export async function recordAffiliateEvent(env: Env, ev: Ev): Promise<void> {
  try {
    const codes = eventCodes(ev);
    const price = num(ev.price);
    const id = typeof ev.id === 'string' ? ev.id : '';
    if (!codes.length || price === null || !id) return;
    const at = num(ev.purchased_at_ms) ?? num(ev.event_timestamp_ms) ?? Date.now();
    const customer = await customerHash(env, ev);
    const net = netUsd(price, num(ev.takehome_percentage), num(ev.tax_percentage), num(ev.commission_percentage));
    // One row per code seen, so an attribute and a store code that disagree are
    // both visible; the summary counts a person once per affiliate.
    for (const code of codes) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO affiliate_events (event_id, code, type, store, customer, period_type, gross_usd, net_usd, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          codes.length > 1 ? `${id}:${code}` : id,
          code,
          String(ev.type ?? ''),
          typeof ev.store === 'string' ? ev.store : null,
          customer,
          typeof ev.period_type === 'string' ? ev.period_type : null,
          round2(price),
          net,
          new Date(at).toISOString(),
        )
        .run();
    }
  } catch (e) {
    console.error('affiliate record failed', String((e as Error)?.message ?? e));
  }
}

const codesOf = (a: AffiliateRow) => [a.code, ...a.offer_codes.split(',').map(up)].filter(Boolean);

/**
 * The numbers on a creator's page, from the raw rows.
 *
 * A PERSON COUNTS when their first event with this creator's code falls inside
 * the agreement (starts_on .. ends_on). Their money counts for `months` months
 * from that first event (a yearly plan inside the window counts whole), and
 * refunds inside the window come off. Same rows, same rules, every time: the
 * page and the dashboard can never disagree.
 */
export function affiliateSummary(a: AffiliateRow, events: EventRow[], payouts: PayoutRow[]) {
  const mine = new Set(codesOf(a));
  const start = Date.parse(`${a.starts_on}T00:00:00Z`);
  const end = a.ends_on ? Date.parse(`${a.ends_on}T23:59:59Z`) : Infinity;
  const rows = events.filter((e) => mine.has(e.code)).sort((x, y) => x.at.localeCompare(y.at));

  const first = new Map<string, number>();
  const before = new Set<string>(); // used the code outside the agreement first: never theirs
  const seen = new Set<string>();
  const byMonth = new Map<string, { net: number; share: number }>();
  let net = 0;
  for (const e of rows) {
    const t = Date.parse(e.at);
    // An event that names two of this creator's codes is stored twice; count it once.
    const key = `${e.customer}|${e.type}|${e.at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (before.has(e.customer)) continue;
    if (!first.has(e.customer)) {
      if (t < start || t > end) {
        before.add(e.customer);
        continue;
      }
      first.set(e.customer, t);
    }
    const from = first.get(e.customer)!;
    if (a.months != null) {
      const limit = new Date(from);
      limit.setUTCMonth(limit.getUTCMonth() + a.months);
      if (t >= limit.getTime()) continue;
    }
    net += e.net_usd;
    const m = e.at.slice(0, 7);
    const cur = byMonth.get(m) ?? { net: 0, share: 0 };
    cur.net += e.net_usd;
    cur.share += (e.net_usd * a.percent) / 100;
    byMonth.set(m, cur);
  }

  const people = first.size;
  const paying = new Set(rows.filter((e) => e.gross_usd > 0 && first.has(e.customer)).map((e) => e.customer)).size;
  const share = round2((net * a.percent) / 100);
  const paid = round2(payouts.reduce((s, p) => s + p.amount_usd, 0));
  return {
    name: a.name,
    code: a.code,
    lang: a.lang,
    terms: { percent: a.percent, months: a.months, starts_on: a.starts_on, ends_on: a.ends_on },
    people,
    paying,
    net_usd: round2(net),
    share_usd: share,
    paid_usd: paid,
    owed_usd: round2(share - paid),
    months: [...byMonth.entries()]
      .sort(([x], [y]) => y.localeCompare(x))
      .map(([month, v]) => ({ month, net_usd: round2(v.net), share_usd: round2(v.share) })),
    payouts: payouts.map((p) => ({ month: p.month, amount_usd: p.amount_usd, paid_on: p.paid_on })),
  };
}

async function load(env: Env, a: AffiliateRow) {
  const codes = codesOf(a);
  const marks = codes.map(() => '?').join(',');
  const ev = await env.DB.prepare(
    `SELECT code, type, customer, gross_usd, net_usd, at FROM affiliate_events WHERE code IN (${marks})`,
  )
    .bind(...codes)
    .all<EventRow>();
  const pay = await env.DB.prepare('SELECT month, amount_usd, paid_on FROM affiliate_payouts WHERE code = ? ORDER BY month DESC')
    .bind(a.code)
    .all<PayoutRow>();
  return affiliateSummary(a, ev.results ?? [], pay.results ?? []);
}

/**
 * The creator's private page reads this: the link's id AND the password, both.
 * The id can't be guessed from a code said on air; the password means a
 * forwarded link alone opens nothing. Twenty tries an hour per page, then a
 * wait. Every failure is the same 404, so nothing says which half was wrong.
 */
const TRIES = { limit: 20, windowSeconds: 3600 };

affiliates.post('/affiliate/:id', async (c) => {
  const id = c.req.param('id');
  const b = (await c.req.json().catch(() => ({}))) as { password?: unknown };
  const password = typeof b.password === 'string' ? b.password.trim() : '';
  if (!/^[0-9a-f]{32}$/.test(id) || !password) return fail(c, 404, 'not_found', 'No such page.');
  if (await overBudget(c.env, 'affiliate', id, TRIES, Date.now())) return fail(c, 429, 'rate_limited', 'Too many tries. Wait an hour.');
  const a = await c.env.DB.prepare('SELECT * FROM affiliates WHERE secret = ?').bind(id).first<AffiliateRow>();
  if (!a || !a.pass_hash || !(await verifyPassword(password, a.pass_hash))) return fail(c, 404, 'not_found', 'No such page.');
  return c.json(await load(c.env, a), 200, { 'Cache-Control': 'no-store' });
});

/** Ten characters a person can read off a screen: no 0/O, 1/l/I. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newAffiliatePassword(): string {
  let out = '';
  while (out.length < 10) {
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
      // 216 = 4 × 54: dropping the rest keeps every character equally likely.
      if (byte < 216 && out.length < 10) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return out;
}

// ── dashboard ────────────────────────────────────────────────────────────────

const signedIn = async (c: { env: Env; req: { header: (n: string) => string | undefined } }) =>
  valid(c.env, cookieFrom(c.req.header('Cookie')), Date.now());

affiliates.get('/admin/affiliates', async (c) => {
  if (!(await signedIn(c))) return fail(c, 401, 'unauthenticated', 'Sign in first.');
  const list = (await c.env.DB.prepare('SELECT * FROM affiliates ORDER BY created_at DESC').all<AffiliateRow>()).results ?? [];
  const out = [];
  for (const a of list) out.push({ ...(await load(c.env, a)), secret: a.secret, has_password: !!a.pass_hash, payout: a.payout, offer_codes: a.offer_codes, notes: a.notes });
  // Codes the store sent that no affiliate owns yet: this is how the first
  // iPhone redemption shows what `offer_code` really contains.
  const owned = new Set(list.flatMap(codesOf));
  const seen = (await c.env.DB.prepare('SELECT code, COUNT(*) AS n FROM affiliate_events GROUP BY code ORDER BY n DESC').all<{ code: string; n: number }>())
    .results ?? [];
  return c.json({ affiliates: out, unowned: seen.filter((s) => !owned.has(s.code)) }, 200, { 'Cache-Control': 'no-store' });
});

const DAY = /^\d{4}-\d{2}-\d{2}$/;

affiliates.post('/admin/affiliates', async (c) => {
  if (!(await signedIn(c))) return fail(c, 401, 'unauthenticated', 'Sign in first.');
  const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const code = up(b.code);
  const percent = num(b.percent);
  const months = b.months == null || b.months === '' ? null : num(Number(b.months));
  const starts = String(b.starts_on ?? '');
  const ends = b.ends_on ? String(b.ends_on) : null;
  if (!/^[A-Z0-9]{2,30}$/.test(code) || !String(b.name ?? '').trim() || percent === null || percent < 0 || percent > 100 || !DAY.test(starts) || (ends && !DAY.test(ends)) || (months !== null && (months < 1 || !Number.isInteger(months)))) {
    return fail(c, 400, 'invalid_body', 'Code, name, percent (0-100), start date (YYYY-MM-DD) are required.');
  }
  const existing = await c.env.DB.prepare('SELECT secret FROM affiliates WHERE code = ?').bind(code).first<{ secret: string }>();
  const secret = existing && !b.new_secret ? existing.secret : [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const offerCodes = String(b.offer_codes ?? '').split(',').map(up).filter(Boolean).join(',');
  await c.env.DB.prepare(
    `INSERT INTO affiliates (code, name, lang, percent, months, starts_on, ends_on, payout, secret, offer_codes, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (code) DO UPDATE SET name = excluded.name, lang = excluded.lang, percent = excluded.percent,
       months = excluded.months, starts_on = excluded.starts_on, ends_on = excluded.ends_on, payout = excluded.payout,
       secret = excluded.secret, offer_codes = excluded.offer_codes, notes = excluded.notes`,
  )
    .bind(code, String(b.name).trim(), String(b.lang ?? 'en'), percent, months, starts, ends, b.payout ? String(b.payout) : null, secret, offerCodes, b.notes ? String(b.notes) : null, new Date().toISOString())
    .run();
  // A NEW affiliate gets a password now, shown once. Editing one keeps theirs.
  let password: string | null = null;
  if (!existing) {
    password = newAffiliatePassword();
    await c.env.DB.prepare('UPDATE affiliates SET pass_hash = ? WHERE code = ?').bind(await hashPassword(password), code).run();
  }
  return c.json({ code, secret, password }, 200, { 'Cache-Control': 'no-store' });
});

affiliates.post('/admin/affiliates/:code/payout', async (c) => {
  if (!(await signedIn(c))) return fail(c, 401, 'unauthenticated', 'Sign in first.');
  const code = up(c.req.param('code'));
  const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const amount = num(Number(b.amount_usd));
  const month = String(b.month ?? '');
  const paidOn = String(b.paid_on ?? new Date().toISOString().slice(0, 10));
  if (!(await c.env.DB.prepare('SELECT 1 FROM affiliates WHERE code = ?').bind(code).first())) return fail(c, 404, 'not_found', 'No such affiliate.');
  if (amount === null || amount <= 0 || !/^\d{4}-\d{2}$/.test(month) || !DAY.test(paidOn)) {
    return fail(c, 400, 'invalid_body', 'Amount, month (YYYY-MM) and date (YYYY-MM-DD) are required.');
  }
  await c.env.DB.prepare('INSERT INTO affiliate_payouts (code, month, amount_usd, paid_on, reference) VALUES (?, ?, ?, ?, ?)')
    .bind(code, month, round2(amount), paidOn, b.reference ? String(b.reference) : null)
    .run();
  return c.json({ ok: true });
});

/** A new password (and, with `new_link`, a new link): the old ones stop at once. Shown once. */
affiliates.post('/admin/affiliates/:code/password', async (c) => {
  if (!(await signedIn(c))) return fail(c, 401, 'unauthenticated', 'Sign in first.');
  const code = up(c.req.param('code'));
  const b = (await c.req.json().catch(() => ({}))) as { new_link?: unknown };
  const password = newAffiliatePassword();
  const secret = b.new_link ? [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('') : null;
  const res = await c.env.DB.prepare('UPDATE affiliates SET pass_hash = ?, secret = COALESCE(?, secret) WHERE code = ? RETURNING secret')
    .bind(await hashPassword(password), secret, code)
    .first<{ secret: string }>();
  if (!res) return fail(c, 404, 'not_found', 'No such affiliate.');
  return c.json({ code, secret: res.secret, password }, 200, { 'Cache-Control': 'no-store' });
});
