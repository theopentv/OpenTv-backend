import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { call, freshDatabase, insertProfile, makeEnv, tokenFor } from './harness';
import { FREE_MONTH_ENDS, FREE_MONTH_OPEN_KEY, freeMonthUntil, grantCountedIn } from '@/routes/free-month';
import type { Env } from '@/env';

// The claim window closed on 2 Dec 2026 (CLAIM_UNTIL); these tests describe it
// while open, so the clock is held inside it rather than following the calendar.
const realNow = Date.now;
beforeEach(() => {
  const t0 = Date.parse('2026-12-01T12:00:00.000Z') - realNow();
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + t0);
});
afterEach(() => vi.mocked(Date.now).mockRestore?.());
import { sign } from '@/session';

/**
 * The free month of Plus (2.0.3). It grants entitlement, so most of what is
 * worth pinning is a refusal: twice, to a subscriber, to a deleted-and-back
 * account, and never a date shorter than one already granted.
 */

const DAY = 86_400_000;

/** The offer switched ON, as it will be once Mahmood turns it on: most tests are about the claim. */
async function seed(open = true) {
  const { raw, db } = freshDatabase();
  insertProfile(raw, 'p_me', 'me');
  raw
    .prepare("INSERT INTO identities (provider, external_id, profile_id, created_at) VALUES ('google', 'sub-1', 'p_me', '2026-01-01T00:00:00.000Z')")
    .run();
  const env = makeEnv(db);
  if (open) await env.CACHE.put(FREE_MONTH_OPEN_KEY, '1');
  return { raw, env };
}

const until = (raw: ReturnType<typeof freshDatabase>['raw'], id = 'p_me') =>
  (raw.prepare('SELECT plus_until FROM profiles WHERE id = ?').get(id) as { plus_until: string | null }).plus_until;

describe('freeMonthUntil', () => {
  it('ends on 1 January, or thirty days after it is taken if that is later, counted from a gift still running', () => {
    const dec1 = Date.parse('2026-12-01T00:00:00.000Z');
    expect(freeMonthUntil(null, dec1)).toBe(FREE_MONTH_ENDS);
    expect(freeMonthUntil(null, Date.parse('2026-12-20T00:00:00.000Z'))).toBe('2027-01-19T00:00:00.000Z');
    expect(freeMonthUntil('2026-01-01T00:00:00.000Z', dec1)).toBe(FREE_MONTH_ENDS);
    expect(freeMonthUntil('2026-12-10T00:00:00.000Z', dec1)).toBe('2027-01-09T00:00:00.000Z');
  });
});

describe('POST /v1/me/free-month', () => {
  it('grants thirty days into plus_until, and /v1/me then says Plus', async () => {
    const { raw, env } = await seed();
    const token = await tokenFor(env, 'p_me');
    const res = await call(env, 'POST', '/v1/me/free-month', { token });
    expect(res.status).toBe(200);
    expect(res.json.granted).toBe(true);
    expect(Date.parse(res.json.plus_until)).toBeGreaterThan(Date.now() + 29 * DAY);
    expect(until(raw)).toBe(res.json.plus_until);
    // A grant, never the subscription flag the webhook owns.
    expect((raw.prepare('SELECT is_plus FROM profiles WHERE id = ?').get('p_me') as { is_plus: number }).is_plus).toBe(0);
    const me = await call(env, 'GET', '/v1/me', { token });
    expect(me.json.is_plus).toBe(true);
  });

  it('is once per account', async () => {
    const { raw, env } = await seed();
    const token = await tokenFor(env, 'p_me');
    const first = await call(env, 'POST', '/v1/me/free-month', { token });
    const second = await call(env, 'POST', '/v1/me/free-month', { token });
    expect(second.json).toEqual({ granted: false, reason: 'claimed' });
    expect(until(raw)).toBe(first.json.plus_until);
  });

  it('never shortens a gift that is still running', async () => {
    const { raw, env } = await seed();
    const later = new Date(Date.now() + 60 * DAY).toISOString();
    raw.prepare('UPDATE profiles SET plus_until = ? WHERE id = ?').run(later, 'p_me');
    const res = await call(env, 'POST', '/v1/me/free-month', { token: await tokenFor(env, 'p_me') });
    expect(res.json.granted).toBe(true);
    expect(Date.parse(until(raw)!)).toBe(Date.parse(later) + 30 * DAY);
  });

  it('is open to somebody whose earlier gifted Plus has ended', async () => {
    const { raw, env } = await seed();
    // A hand gift from the dashboard's "Give Plus", long over: never a free month.
    raw.prepare("UPDATE profiles SET plus_until = '2026-03-01T00:00:00.000Z' WHERE id = 'p_me'").run();
    const token = await tokenFor(env, 'p_me');
    expect((await call(env, 'GET', '/v1/me', { token })).json).toMatchObject({ is_plus: false, free_month_at: null });
    const res = await call(env, 'POST', '/v1/me/free-month', { token });
    expect(res.json.granted).toBe(true);
    expect(Date.parse(until(raw)!)).toBeGreaterThan(Date.now() + 29 * DAY);
  });

  it('hands the claim back when a paying subscriber has nothing to extend at the store', async () => {
    const { raw, env } = await seed();
    raw.prepare('UPDATE profiles SET is_plus = 1 WHERE id = ?').run('p_me');
    const res = await call(env, 'POST', '/v1/me/free-month', { token: await tokenFor(env, 'p_me') });
    expect(res.json).toEqual({ granted: false, reason: 'subscribed' });
    expect(until(raw)).toBeNull();
    expect((raw.prepare('SELECT COUNT(*) AS n FROM free_month_claims').get() as { n: number }).n).toBe(0);
    expect(raw.prepare('SELECT free_month_campaign FROM profiles WHERE id = ?').get('p_me')).toEqual({ free_month_campaign: null });
  });

  const storeFetch = (extendStatus: number) =>
    vi.fn(async (url: string, init?: RequestInit) => {
      const entitlements = { plus: { product_identifier: 'monthly', expires_date: '2099-01-01T00:00:00Z' } };
      if (init?.method !== 'POST') {
        return new Response(
          JSON.stringify({
            subscriber: { entitlements, subscriptions: { monthly: { store: 'app_store', store_transaction_id: '77' } } },
          }),
        );
      }
      expect(url).toContain('/subscriptions/77/extend');
      expect(JSON.parse(String(init.body))).toMatchObject({ extend_by_days: 32 });
      return new Response(JSON.stringify({ subscriber: { entitlements }, message: 'two extensions a year' }), { status: extendStatus });
    });

  it('adds a paying subscriber\'s month at the store, once, and leaves plus_until alone', async () => {
    const { raw, env } = await seed();
    raw.prepare('UPDATE profiles SET is_plus = 1 WHERE id = ?').run('p_me');
    const paid = { ...env, RC_SECRET_API_KEY: 'sk_test' } as Env;
    const fetchMock = storeFetch(200);
    vi.stubGlobal('fetch', fetchMock);
    try {
      const token = await tokenFor(paid, 'p_me');
      const res = await call(paid, 'POST', '/v1/me/free-month', { token });
      expect(res.json).toEqual({ granted: true, plus_until: '2099-01-01T00:00:00Z', via: 'store' });
      expect(until(raw)).toBeNull();
      const again = await call(paid, 'POST', '/v1/me/free-month', { token });
      expect(again.json).toEqual({ granted: false, reason: 'claimed' });
      expect(fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST')).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('hands the claim back when the store refuses, so Give can still reach them', async () => {
    const { raw, env } = await seed();
    raw.prepare('UPDATE profiles SET is_plus = 1 WHERE id = ?').run('p_me');
    const paid = { ...env, RC_SECRET_API_KEY: 'sk_test' } as Env;
    vi.stubGlobal('fetch', storeFetch(400));
    try {
      const res = await call(paid, 'POST', '/v1/me/free-month', { token: await tokenFor(paid, 'p_me') });
      expect(res.json).toEqual({ granted: false, reason: 'subscribed' });
      expect((raw.prepare('SELECT COUNT(*) AS n FROM free_month_claims').get() as { n: number }).n).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('counts a month from before campaigns as no campaign: it may be taken at Christmas', async () => {
    const { raw, env } = await seed();
    raw.prepare("UPDATE profiles SET free_month_at = '2026-10-27T00:00:00.000Z' WHERE id = ?").run('p_me');
    const res = await call(env, 'POST', '/v1/me/free-month', { token: await tokenFor(env, 'p_me') });
    expect(res.json).toMatchObject({ granted: true });
  });

  it('is not given again after deleting the account and signing in with the same Google account', async () => {
    const { raw, env } = await seed();
    const token = await tokenFor(env, 'p_me');
    await call(env, 'POST', '/v1/me/free-month', { token });
    expect((await call(env, 'DELETE', '/v1/me', { token })).status).toBe(204);
    // The new profile resolveProfile would make for the same subject.
    insertProfile(raw, 'p_again', 'again');
    raw
      .prepare("INSERT INTO identities (provider, external_id, profile_id, created_at) VALUES ('google', 'sub-1', 'p_again', '2026-10-27T00:00:00.000Z')")
      .run();
    const res = await call(env, 'POST', '/v1/me/free-month', { token: await tokenFor(env, 'p_again') });
    expect(res.json).toEqual({ granted: false, reason: 'claimed' });
    expect(until(raw, 'p_again')).toBeNull();
  });

  it('stores no subject in the clear', async () => {
    const { raw, env } = await seed();
    await call(env, 'POST', '/v1/me/free-month', { token: await tokenFor(env, 'p_me') });
    const rows = raw.prepare('SELECT subject_hash FROM free_month_claims').all() as { subject_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.subject_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]!.subject_hash).not.toContain('sub-1');
  });

  it('refuses an email account that has not confirmed its address', async () => {
    const { raw, env } = await seed();
    const { token } = await sign(env, 'p_me', Date.now(), 'unverified');
    const res = await call(env, 'POST', '/v1/me/free-month', { token });
    expect(res.status).toBe(403);
    expect(until(raw)).toBeNull();
  });

  it('grants nothing while the dashboard switch is off, and keeps the claim for later', async () => {
    const { raw, env } = await seed(false);
    const token = await tokenFor(env, 'p_me');
    expect((await call(env, 'POST', '/v1/me/free-month', { token })).json).toEqual({ granted: false, reason: 'closed' });
    expect(until(raw)).toBeNull();
    expect((raw.prepare('SELECT COUNT(*) AS n FROM free_month_claims').get() as { n: number }).n).toBe(0);
    await env.CACHE.put(FREE_MONTH_OPEN_KEY, '1');
    expect((await call(env, 'POST', '/v1/me/free-month', { token })).json.granted).toBe(true);
  });

  it('needs a session', async () => {
    const { env } = await seed();
    expect((await call(env, 'POST', '/v1/me/free-month')).status).toBe(401);
  });
});

describe('PATCH /v1/me heard_from', () => {
  it('takes one of the five channels and nothing else', async () => {
    const { raw, env } = await seed();
    const token = await tokenFor(env, 'p_me');
    expect((await call(env, 'PATCH', '/v1/me', { token, body: { heard_from: 'reddit' } })).status).toBe(200);
    expect((raw.prepare('SELECT heard_from FROM profiles WHERE id = ?').get('p_me') as { heard_from: string }).heard_from).toBe('reddit');
    expect((await call(env, 'PATCH', '/v1/me', { token, body: { heard_from: 'r/television' } })).status).toBe(400);
    expect((raw.prepare('SELECT heard_from FROM profiles WHERE id = ?').get('p_me') as { heard_from: string }).heard_from).toBe('reddit');
  });
});

describe('GET /v1/me free month fields', () => {
  it('says whether the offer is open, and whether this account had its month', async () => {
    const { raw, env } = await seed(false);
    const token = await tokenFor(env, 'p_me');
    let me = await call(env, 'GET', '/v1/me', { token });
    expect(me.json).toMatchObject({ free_month_open: false, free_month_at: null });
    expect(me.json.free_month_via).toBeUndefined();
    await env.CACHE.put(FREE_MONTH_OPEN_KEY, '1');
    raw.prepare("UPDATE profiles SET free_month_at = '2026-10-27T00:00:00.000Z' WHERE id = 'p_me'").run();
    me = await call(env, 'GET', '/v1/me', { token });
    // A month from before campaigns is not this campaign's: the card stays up.
    expect(me.json).toMatchObject({ free_month_open: true, free_month_at: null });
    raw.prepare("UPDATE profiles SET free_month_campaign = 'christmas-2026' WHERE id = 'p_me'").run();
    me = await call(env, 'GET', '/v1/me', { token });
    expect(me.json).toMatchObject({ free_month_open: true, free_month_at: '2026-10-27T00:00:00.000Z' });
  });
});

// ── the dashboard ────────────────────────────────────────────────────────────

async function adminEnv() {
  const { raw, env: base } = await seed(false);
  const env = { ...base, ADMIN_EMAIL: 'me@example.com', ADMIN_PASSWORD: 'a-long-one' } as Env;
  const res = await call(env, 'POST', '/v1/admin/login', { body: { email: 'me@example.com', password: 'a-long-one' } });
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const as = (method: 'GET' | 'POST', path: string, body?: unknown) =>
    call(env, method, path, { body, headers: { Cookie: cookie } });
  return { raw, env, as };
}

function person(raw: ReturnType<typeof freshDatabase>['raw'], id: string, subject: string) {
  insertProfile(raw, id, id);
  raw
    .prepare("INSERT INTO identities (provider, external_id, profile_id, created_at) VALUES ('google', ?, ?, '2026-01-01T00:00:00.000Z')")
    .run(subject, id);
}

const fmRow = (raw: ReturnType<typeof freshDatabase>['raw'], id: string) =>
  raw.prepare('SELECT plus_until, free_month_at, free_month_via FROM profiles WHERE id = ?').get(id) as {
    plus_until: string | null;
    free_month_at: string | null;
    free_month_via: string | null;
  };

describe('dashboard: the free month switch', () => {
  it('is off on a fresh deploy, turns on and off, and needs the admin cookie', async () => {
    const { env, as } = await adminEnv();
    expect((await as('GET', '/v1/admin/free-month')).json).toMatchObject({ open: false, ended: false });
    expect((await call(env, 'POST', '/v1/admin/free-month/open', { body: { open: true } })).status).toBe(401);
    expect((await as('POST', '/v1/admin/free-month/open', { open: 'yes' })).status).toBe(400);
    expect((await as('POST', '/v1/admin/free-month/open', { open: true })).json).toEqual({ open: true });
    expect((await as('GET', '/v1/admin/free-month')).json.open).toBe(true);
    await as('POST', '/v1/admin/free-month/open', { open: false });
    expect(await env.CACHE.get(FREE_MONTH_OPEN_KEY)).toBeNull();
    // Off after it ran is ENDED, and the phone hears it; on again clears it.
    expect((await as('GET', '/v1/admin/free-month')).json.ended).toBe(true);
    const token = await tokenFor(env, 'p_me');
    expect((await call(env, 'GET', '/v1/me', { token })).json.free_month_ended).toBe(true);
    await as('POST', '/v1/admin/free-month/open', { open: true });
    expect((await call(env, 'GET', '/v1/me', { token })).json.free_month_ended).toBe(false);
  });
});

describe('dashboard: no bulk gift', () => {
  it('has no "give everyone a month" route any more: the month is opt-in only', async () => {
    const { raw, as } = await adminEnv();
    expect((await as('POST', '/v1/admin/free-month/grant', {})).status).toBe(404);
    expect(fmRow(raw, 'p_me').free_month_at).toBeNull();
  });
});

describe('dashboard: free month stats', () => {
  it('counts claims, claims by day, payers after a month, and where people heard of us', async () => {
    const { raw, as } = await adminEnv();
    const today = new Date().toISOString();
    raw.prepare("UPDATE profiles SET free_month_at = ?, heard_from = 'reddit' WHERE id = 'p_me'").run(today);
    person(raw, 'p_paid', 'sp');
    raw.prepare("UPDATE profiles SET free_month_at = ?, is_plus = 1, heard_from = 'reddit' WHERE id = 'p_paid'").run(today);
    person(raw, 'p_old', 'so');
    raw.prepare("UPDATE profiles SET free_month_at = '2026-01-01T00:00:00.000Z', heard_from = 'store' WHERE id = 'p_old'").run();
    const s = (await as('GET', '/v1/admin/free-month')).json;
    expect(s).toMatchObject({ claimed: 3, paying: 1 });
    expect(s.gifted).toBeUndefined();
    expect(s.days).toEqual([{ day: today.slice(0, 10), n: 2 }]);
    expect(s.heard_from).toEqual([
      { heard_from: 'reddit', n: 2 },
      { heard_from: 'store', n: 1 },
    ]);
  });
});

describe('Black Friday 2026: the window', () => {
  const at = (iso: string) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse(iso));
  };
  afterEach(() => vi.useRealTimers());

  it('records "Count me in" once, keeps the first time and the language', async () => {
    at('2026-11-20T10:00:00.000Z');
    const { raw, env } = await seed(false);
    const token = await tokenFor(env, 'p_me');
    expect((await call(env, 'POST', '/v1/me/free-month/count-in', { token, body: { lang: 'de' } })).json).toEqual({ counted: true });
    at('2026-11-21T10:00:00.000Z');
    await call(env, 'POST', '/v1/me/free-month/count-in', { token, body: { lang: 'xx' } });
    const row = raw.prepare('SELECT free_month_counted_at, offers_lang FROM profiles WHERE id = ?').get('p_me') as Record<string, string>;
    expect(row.free_month_counted_at).toBe('2026-11-20T10:00:00.000Z');
    expect(row.offers_lang).toBe('de');
    expect((await call(env, 'GET', '/v1/me', { token })).json.free_month_counted).toBe(true);
  });

  it('is open while the switch is on, and closes by itself once 1 December is over everywhere', async () => {
    const { raw, env } = await seed();
    at('2026-12-02T11:59:00.000Z');
    expect((await call(env, 'POST', '/v1/me/free-month', { token: await tokenFor(env, 'p_me') })).json).toEqual({ granted: true, plus_until: FREE_MONTH_ENDS });
    insertProfile(raw, 'p_off', 'off');
    await env.CACHE.delete(FREE_MONTH_OPEN_KEY);
    expect((await call(env, 'POST', '/v1/me/free-month', { token: await tokenFor(env, 'p_off') })).json.reason).toBe('closed');
    await env.CACHE.put(FREE_MONTH_OPEN_KEY, '1');
    at('2026-12-02T12:00:00.000Z');
    insertProfile(raw, 'p_late', 'late');
    const late = await tokenFor(env, 'p_late');
    expect((await call(env, 'POST', '/v1/me/free-month', { token: late })).json.reason).toBe('closed');
    expect((await call(env, 'GET', '/v1/me', { token: late })).json).toMatchObject({ free_month_open: false, free_month_ended: true });
  });

  it('on 1 December anybody may still take it, and it runs to 1 January', async () => {
    at('2026-12-01T20:00:00.000Z');
    const { env } = await seed();
    const res = await call(env, 'POST', '/v1/me/free-month', { token: await tokenFor(env, 'p_me') });
    expect(res.json).toEqual({ granted: true, plus_until: FREE_MONTH_ENDS });
  });

  it('the morning job gives the month to everybody who said yes, and nobody else, only while the switch is on', async () => {
    at('2026-12-01T04:00:00.000Z');
    const { raw, env } = await seed(false);
    insertProfile(raw, 'p_no', 'no');
    raw.prepare("UPDATE profiles SET free_month_counted_at = '2026-11-20T00:00:00.000Z' WHERE id = 'p_me'").run();
    expect(await grantCountedIn(env)).toEqual({ granted: 0, tried: 0 });
    await env.CACHE.put(FREE_MONTH_OPEN_KEY, '1');
    expect(await grantCountedIn(env)).toEqual({ granted: 1, tried: 1 });
    expect(until(raw)).toBe(FREE_MONTH_ENDS);
    expect(until(raw, 'p_no')).toBeNull();
    expect(await grantCountedIn(env)).toEqual({ granted: 0, tried: 0 });
    // A yes from an older campaign is not this one's.
    insertProfile(raw, 'p_old', 'old');
    raw.prepare("UPDATE profiles SET free_month_counted_at = '2026-10-01T00:00:00.000Z' WHERE id = 'p_old'").run();
    expect(await grantCountedIn(env)).toEqual({ granted: 0, tried: 0 });
  });
});

describe('PUT /v1/me/offers', () => {
  it('stores the yes or no and the language, and /v1/me reads it back', async () => {
    const { raw, env } = await seed();
    const token = await tokenFor(env, 'p_me');
    expect((await call(env, 'GET', '/v1/me', { token })).json.offers_push).toBeNull();
    await call(env, 'PUT', '/v1/me/offers', { token, body: { on: true, lang: 'ar' } });
    expect((await call(env, 'GET', '/v1/me', { token })).json.offers_push).toBe(1);
    expect((raw.prepare('SELECT offers_lang FROM profiles WHERE id = ?').get('p_me') as { offers_lang: string }).offers_lang).toBe('ar');
    expect((await call(env, 'PUT', '/v1/me/offers', { token, body: { on: 'yes' } })).status).toBe(400);
    // The language alone, keeping the answer.
    await call(env, 'PUT', '/v1/me/offers', { token, body: { lang: 'tr' } });
    expect((await call(env, 'GET', '/v1/me', { token })).json).toMatchObject({ offers_push: 1, offers_lang: 'tr' });
  });
});

describe('dashboard: the Black Friday messages', () => {
  it('counts first, sends once, in each language, and the offer skips iPhones that never said yes and anybody who said yes to the month', async () => {
    const { raw, as } = await adminEnv();
    const tok = (t: string, id: string, platform: string) =>
      raw.prepare("INSERT INTO push_tokens (token, profile_id, platform, created_at, last_seen_at) VALUES (?, ?, ?, '2026-11-01', '2026-11-01')").run(t, id, platform);
    insertProfile(raw, 'p_and', 'and');
    insertProfile(raw, 'p_ios', 'ios');
    insertProfile(raw, 'p_iosyes', 'iosyes');
    insertProfile(raw, 'p_in', 'in');
    tok('t_and', 'p_and', 'android');
    tok('t_ios', 'p_ios', 'ios');
    tok('t_iosyes', 'p_iosyes', 'ios');
    tok('t_in', 'p_in', 'android');
    raw.prepare("UPDATE profiles SET offers_push = 1, offers_lang = 'ar' WHERE id = 'p_iosyes'").run();
    raw.prepare("UPDATE profiles SET free_month_counted_at = '2026-11-20' WHERE id = 'p_in'").run();

    const count = await as('POST', '/v1/admin/broadcast', { which: 'open' });
    expect(count.json).toMatchObject({ accounts: 2, devices: 2, by_lang: { en: 1, ar: 1 }, sent_at: null });

    const sent: { to: string; body: string }[][] = [];
    vi.stubGlobal('fetch', async (_u: string, init: { body: string }) => {
      const batch = JSON.parse(init.body) as { to: string; body: string }[];
      sent.push(batch);
      return new Response(JSON.stringify({ data: batch.map(() => ({ status: 'ok', id: 'x' })) }));
    });
    try {
      const res = await as('POST', '/v1/admin/broadcast', { which: 'open', send: true });
      expect(res.json).toMatchObject({ devices: 2, accepted: 2 });
      expect(sent.flat().map((m) => m.to).sort()).toEqual(['t_and', 't_iosyes']);
      expect(sent.flat().find((m) => m.to === 't_iosyes')!.body).toContain('الجمعة السوداء');
      expect((await as('POST', '/v1/admin/broadcast', { which: 'open', send: true })).status).toBe(409);
    } finally {
      vi.unstubAllGlobals();
    }
    expect((await as('POST', '/v1/admin/broadcast', { which: 'nope' })).status).toBe(400);
  });
});
