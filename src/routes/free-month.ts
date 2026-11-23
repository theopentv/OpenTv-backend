import { Hono } from 'hono';
import type { App, Env } from '@/env';
import { fail } from '@/http';
import { requireAuth } from '@/middleware';
import { rcExtend } from '@/routes/rc';

/**
 * A FREE MONTH OF PLUS FOR SIGNING IN (2.0.3).
 *
 * Every account gets thirty days of Plus once per campaign (2.1.0: it was once
 * for life, which shut out anybody from an earlier window at Christmas). No store trial and nothing that
 * renews: the month is written into `plus_until`, the hand-grant lane gifting
 * already uses (`plusOn` reads `is_plus === 1 || plus_until > now`), so it
 * reaches the phone through the `/v1/me` it asks on every launch and ends on
 * its own with nothing to revoke.
 *
 * A CLAIM THE APP MAKES, NOT A SIDE EFFECT OF CREATING A PROFILE. Profiles are
 * made in three places (`resolveProfile`, email registration, the dev route)
 * and an unconfirmed email registration is one of them; granting there would
 * hand a month to an address nobody has proved. Here the global gate in
 * `index.ts` refuses an unverified token before this runs, so a month needs a
 * real sign-in, and the app asks once, right after one.
 *
 * NEVER SHORTER. A gifted month that still has three weeks left gets thirty
 * days added to its END, not a fresh thirty from today — the same rule the
 * dashboard's "Give Plus" follows. A PAYING SUBSCRIBER (`is_plus = 1`, 2.1.0)
 * gets the month at the store instead: their time is the store's, and a date
 * inside a period they already paid for is worth nothing. `rcExtend` moves the
 * renewal, the path the dashboard's Give uses. If the store refuses, or there
 * is nothing there to extend, the claim is handed back rather than spent: Apple
 * allows two extensions a year, so that refusal is real and needs a person.
 *
 * ONCE PER PERSON, NOT ONLY ONCE PER PROFILE — see 0063. Deleting an account
 * removes its identity rows, so "once per profile" alone would let anybody
 * delete and sign in again every thirty days. Every identity on the profile is
 * hashed into `free_month_claims`, and any one of them already there refuses
 * the claim. What this does NOT stop: a brand-new Google or Apple account, or a
 * new email address. That costs the person a new account each month and loses
 * them their profile, follows and comments each time, which is the ceiling
 * worth paying for a feature that has to work without a phone number.
 */
export const freeMonth = new Hono<App>();

export const FREE_MONTH_DAYS = 30;
/**
 * A PAYER'S RENEWAL MOVES 32 DAYS, not 30 (24 Nov, Mahmood). Their December is
 * the month after the one they paid for, so the next charge should land on the
 * same date in January or later: 30 days from 23 Dec is 22 Jan, which reads as
 * a month short-changed. 32 covers a 31-day month plus the day a renewal near
 * midnight UTC shows as the next date in Baghdad.
 */
export const PAYER_EXTEND_DAYS = 32;

// ponytail: a constant, so a new campaign is a deploy. Move it to KV beside the
// switch once campaigns come more often than releases.
export const FREE_MONTH_CAMPAIGN = 'christmas-2026';

/**
 * THE DASHBOARD'S SWITCH, in KV beside CommsUni's and the event's. '1' means
 * open; ABSENT MEANS CLOSED, so a fresh deploy (or a self-hosted instance that
 * never heard of the offer) grants nothing until somebody turns it on. Read by
 * the claim below and carried to the phone on `GET /v1/me` as
 * `free_month_open`, which is what stops the app asking at all.
 */
export const FREE_MONTH_OPEN_KEY = 'free-month:open';

/**
 * ENDED, not merely off (15 Nov): set when the dashboard turns the month off,
 * cleared when it is turned on. Off-before-it-started and off-because-it-is-
 * over looked the same to a phone, so a card could go on saying "You're in" or
 * "Count me in" after the owner had ended it. A fresh deploy is neither.
 */
export const FREE_MONTH_ENDED_KEY = 'free-month:ended';

export async function freeMonthEnded(env: Env): Promise<boolean> {
  if (Date.now() >= CLAIM_UNTIL) return true;
  return (await env.CACHE.get(FREE_MONTH_ENDED_KEY)) === '1';
}

export async function freeMonthOpen(env: Env): Promise<boolean> {
  if (Date.now() >= CLAIM_UNTIL) return false;
  return (await env.CACHE.get(FREE_MONTH_OPEN_KEY)) === '1';
}

/**
 * BLACK FRIDAY 2026 (decided 15 Nov): the free month instead of a 50% sale.
 * Plus runs to 1 January for everybody; WHEN PEOPLE MAY STILL TAKE IT is the
 * dashboard's switch and nothing else (Mahmood: "it depends on me").
 * 12:00 UTC on 1 January reads as 1 January in every timezone, so no phone
 * shows the 31st or the 2nd.
 */
export const FREE_MONTH_ENDS = '2027-01-01T12:00:00.000Z';
/**
 * CLAIMS CLOSE BY THEMSELVES once 1 December is over everywhere (18 Nov,
 * Mahmood: "make this automatic"), switch or not. 12:00 UTC on the 2nd is the
 * end of the 1st in the last timezone, and a claim at that moment plus thirty
 * days lands exactly on FREE_MONTH_ENDS, so every gift ends on 1 January and
 * nobody holds one on the 2nd, the day Clubs launch. From then the phone is
 * told the month is over (`freeMonthEnded`) without anybody touching the
 * dashboard.
 */
export const CLAIM_UNTIL = Date.parse('2026-12-02T12:00:00.000Z');
/** A "Count me in" from before this campaign belongs to an older one. */
export const COUNT_IN_SINCE = '2026-11-01';

/**
 * The end of the free month: 1 January, or thirty days after it is taken,
 * WHICHEVER IS LATER (15 Nov). The card in 2.4.2 promised "30 days", and
 * somebody taking it on 20 December must not get eleven. Thirty days count
 * from the end of a gift still running: never shorter.
 */
export function freeMonthUntil(current: string | null, nowMs: number): string {
  const cur = current ? Date.parse(current) : NaN;
  const from = Number.isFinite(cur) && cur > nowMs ? cur : nowMs;
  const thirty = from + FREE_MONTH_DAYS * 86_400_000;
  return thirty > Date.parse(FREE_MONTH_ENDS) ? new Date(thirty).toISOString() : FREE_MONTH_ENDS;
}

/**
 * HMAC, NOT A PLAIN HASH. A SHA-256 of an email address is reversed by hashing
 * a list of addresses; keyed with SESSION_SECRET it is not. Rotating the secret
 * forgets every claim, which signs everybody out anyway and costs at most one
 * extra month per person.
 */
export async function subjectHash(env: Env, provider: string, subject: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.SESSION_SECRET ?? ''),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`free-month:${provider}:${subject}`));
  return Buffer.from(new Uint8Array(mac)).toString('hex');
}

export type FreeMonthResult =
  | { granted: true; plus_until: string | null; via?: 'store' }
  | { granted: false; reason: 'closed' | 'claimed' | 'subscribed' | 'unauthenticated' };

/**
 * THE CLAIM, shared by the app's tap and the morning job that gives the month
 * to everybody who said "Count me in" (`grantCountedIn`).
 *
 * Open while the dashboard's switch is on, and never from 1 January: a month
 * ending on a date already past would be nothing.
 */
export async function grantFreeMonth(env: Env, me: string, nowMs = Date.now()): Promise<FreeMonthResult> {
  const db = env.DB;
  const row = await db
    .prepare('SELECT is_plus, plus_until, free_month_at, free_month_campaign, free_month_counted_at FROM profiles WHERE id = ? AND deleted_at IS NULL')
    .bind(me)
    .first<{
      is_plus: number | null;
      plus_until: string | null;
      free_month_at: string | null;
      free_month_campaign: string | null;
      free_month_counted_at: string | null;
    }>();
  if (!row) return { granted: false, reason: 'unauthenticated' };

  // Before anything else, and without spending the claim: switched back on,
  // the same person may still take their month.
  if (!(await freeMonthOpen(env))) return { granted: false, reason: 'closed' };
  if (nowMs >= CLAIM_UNTIL) return { granted: false, reason: 'closed' };
  if (row.free_month_campaign === FREE_MONTH_CAMPAIGN) return { granted: false, reason: 'claimed' };
  const paying = row.is_plus === 1;

  const ids = await db
    .prepare('SELECT provider, external_id FROM identities WHERE profile_id = ?')
    .bind(me)
    .all<{ provider: string; external_id: string }>();
  const hashes = await Promise.all((ids.results ?? []).map((i) => subjectHash(env, `${FREE_MONTH_CAMPAIGN}:${i.provider}`, i.external_id)));
  if (hashes.length > 0) {
    const seen = await db
      .prepare(`SELECT 1 AS n FROM free_month_claims WHERE subject_hash IN (${hashes.map(() => '?').join(',')}) LIMIT 1`)
      .bind(...hashes)
      .first<{ n: number }>();
    if (seen) return { granted: false, reason: 'claimed' };
  }

  const nowIso = new Date(nowMs).toISOString();
  // A payer's end date is the store's: `plus_until` stays as it is.
  const until = paying ? row.plus_until : freeMonthUntil(row.plus_until, nowMs);
  /*
   * ONE BATCH, AND THE GUARD IS IN THE UPDATE. Two devices claiming in the same
   * instant both get past the reads above; the campaign test lets exactly one
   * UPDATE change a row, and the loser is told it was already claimed. Before
   * the store call for a payer too, so two taps cannot extend twice.
   */
  const results = await db.batch([
    db
      .prepare(
        `UPDATE profiles SET plus_until = ?, free_month_at = ?, free_month_campaign = ?
          WHERE id = ? AND free_month_campaign IS NOT ? AND deleted_at IS NULL`,
      )
      .bind(until, nowIso, FREE_MONTH_CAMPAIGN, me, FREE_MONTH_CAMPAIGN),
    ...hashes.map((h) =>
      db.prepare('INSERT OR IGNORE INTO free_month_claims (subject_hash, claimed_at) VALUES (?, ?)').bind(h, nowIso),
    ),
  ]);
  if (!results[0]?.meta.changes) return { granted: false, reason: 'claimed' };
  if (paying) {
    const store = await rcExtend(env, me, PAYER_EXTEND_DAYS);
    if (store?.ok) return { granted: true, plus_until: store.expires, via: 'store' };
    await db.batch([
      db
        .prepare('UPDATE profiles SET free_month_at = ?, free_month_campaign = ? WHERE id = ?')
        .bind(row.free_month_at, row.free_month_campaign, me),
      ...hashes.map((h) => db.prepare('DELETE FROM free_month_claims WHERE subject_hash = ?').bind(h)),
    ]);
    return { granted: false, reason: 'subscribed' };
  }
  return { granted: true, plus_until: until };
}

freeMonth.post('/me/free-month', requireAuth, async (c) => {
  const res = await grantFreeMonth(c.env, c.get('profileId'));
  const noStore = { 'Cache-Control': 'no-store' };
  if (!res.granted && res.reason === 'unauthenticated') return fail(c, 401, 'unauthenticated', 'No such profile.');
  return c.json(res, 200, noStore);
});

/** The app languages a broadcast can be written in; anything else reads English. */
export const OFFER_LANGS = ['en', 'ar', 'de', 'es', 'fr', 'it', 'pl', 'pt-BR', 'tr'] as const;
const offerLang = (v: unknown): string | null =>
  typeof v === 'string' && (OFFER_LANGS as readonly string[]).includes(v) ? v : null;

/**
 * "COUNT ME IN", RECORDED (2.4.3). The yes used to live only on the phone, so
 * the server could not count it, could not give the month without the phone,
 * and could not leave the person out of a reminder they no longer needed.
 * The first yes is the one kept.
 */
freeMonth.post('/me/free-month/count-in', requireAuth, async (c) => {
  const noStore = { 'Cache-Control': 'no-store' };
  const nowMs = Date.now();
  const body = (await c.req.json().catch(() => ({}))) as { lang?: unknown };
  const res = await c.env.DB.prepare(
    `UPDATE profiles SET free_month_counted_at = COALESCE(free_month_counted_at, ?), offers_lang = COALESCE(?, offers_lang)
      WHERE id = ? AND deleted_at IS NULL AND free_month_campaign IS NOT ?`,
  )
    .bind(new Date(nowMs).toISOString(), offerLang(body.lang), c.get('profileId'), FREE_MONTH_CAMPAIGN)
    .run();
  if (!res.meta.changes) return c.json({ counted: false, reason: 'claimed' }, 200, noStore);
  return c.json({ counted: true }, 200, noStore);
});

/**
 * NEWS AND OFFERS FROM OPENTV, the Settings switch (2.4.3). Apple allows a
 * promotional push only after an explicit yes (4.5.4), so this is the only
 * thing that lets an iPhone receive one. The language rides along so the
 * message arrives in the language the app is read in.
 */
freeMonth.put('/me/offers', requireAuth, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { on?: unknown; lang?: unknown };
  // `on` may be left out to correct only the language (the phone does that on launch).
  if (body.on !== undefined && typeof body.on !== 'boolean') return fail(c, 400, 'invalid_body', 'on must be true or false');
  const lang = offerLang(body.lang);
  if (body.on === undefined && !lang) return fail(c, 400, 'invalid_body', 'on or lang is needed');
  await c.env.DB.prepare('UPDATE profiles SET offers_push = COALESCE(?, offers_push), offers_lang = COALESCE(?, offers_lang) WHERE id = ?')
    .bind(body.on === undefined ? null : body.on ? 1 : 0, lang, c.get('profileId'))
    .run();
  return c.json({ on: body.on ?? null }, 200, { 'Cache-Control': 'no-store' });
});

/**
 * THE MONTH FOR EVERYBODY WHO SAID YES, without waiting for their phone: run
 * when the dashboard turns the switch on and by every morning's job after.
 * Bounded per run, so a large list finishes over a few mornings rather than
 * timing out in one.
 */
export async function grantCountedIn(env: Env, limit = 200): Promise<{ granted: number; tried: number }> {
  if (!(await freeMonthOpen(env))) return { granted: 0, tried: 0 };
  const rows = await env.DB.prepare(
    `SELECT id FROM profiles
      WHERE free_month_counted_at >= ? AND deleted_at IS NULL
        AND (free_month_campaign IS NULL OR free_month_campaign <> ?)
        AND (free_month_tried IS NULL OR free_month_tried < ?)
      LIMIT ?`,
  )
    .bind(COUNT_IN_SINCE, FREE_MONTH_CAMPAIGN, new Date().toISOString().slice(0, 10), limit)
    .all<{ id: string }>();
  let granted = 0;
  const today = new Date().toISOString().slice(0, 10);
  for (const r of rows.results ?? []) {
    const res = await grantFreeMonth(env, r.id);
    if (res.granted) granted++;
    // Only a refusal waits for tomorrow; a run cut short simply picks up where it stopped.
    else await env.DB.prepare('UPDATE profiles SET free_month_tried = ? WHERE id = ?').bind(today, r.id).run();
  }
  return { granted, tried: rows.results?.length ?? 0 };
}
