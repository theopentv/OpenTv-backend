/**
 * Affiliates: the webhook leaves an anonymous row for a creator's code, and the
 * creator's private page counts it by the agreement's rules.
 */
import type Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '@/env';
import { affiliateSummary, netUsd, type AffiliateRow } from '@/routes/affiliates';
import { call, freshDatabase, insertProfile, makeEnv } from './harness';

const SECRET = 'rc-secret';
let raw: Database.Database;
let env: Env;
let cookie: string;
let n = 0;

const rcEvent = (event: Record<string, unknown>) =>
  call(env, 'POST', '/v1/rc/webhook', { body: { api_version: '1.0', event: { id: `ev${++n}`, ...event } }, headers: { Authorization: SECRET } });

const buy = (user: string, code: { attr?: string; offer?: string }, price: number, at: string, type = 'INITIAL_PURCHASE') =>
  rcEvent({
    type,
    app_user_id: user,
    original_app_user_id: user,
    entitlement_ids: ['plus'],
    price,
    tax_percentage: 0,
    commission_percentage: 0.15,
    purchased_at_ms: Date.parse(at),
    ...(code.attr ? { subscriber_attributes: { creator_code: { value: code.attr, updated_at_ms: 1 } } } : {}),
    ...(code.offer ? { offer_code: code.offer } : {}),
  });

const addAffiliate = (body: Record<string, unknown>) =>
  call(env, 'POST', '/v1/admin/affiliates', { body, headers: { Cookie: cookie } });

beforeEach(async () => {
  const fresh = freshDatabase();
  raw = fresh.raw;
  env = { ...makeEnv(fresh.db), RC_WEBHOOK_SECRET: SECRET, ADMIN_EMAIL: 'me@example.com', ADMIN_PASSWORD: 'a-long-one' } as Env;
  insertProfile(raw, 'p1', 'amanda');
  const res = await call(env, 'POST', '/v1/admin/login', { body: { email: 'me@example.com', password: 'a-long-one' } });
  cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
});

describe('the webhook', () => {
  it('stores a code from the app attribute and from the store, with no profile id', async () => {
    await buy('p1', { attr: 'muallif' }, 2.99, '2026-12-02T10:00:00Z');
    await buy('$RCAnonymousID:x', { offer: 'MUALLIFYEAR' }, 19.99, '2026-12-03T10:00:00Z');
    const rows = raw.prepare('SELECT * FROM affiliate_events ORDER BY at').all() as Record<string, unknown>[];
    expect(rows.map((r) => r.code)).toEqual(['MUALLIF', 'MUALLIFYEAR']);
    expect(rows[0]!.net_usd).toBe(netUsd(2.99, null, 0, 0.15));
    expect(JSON.stringify(rows)).not.toContain('p1');
    // Plus still granted as before.
    expect((raw.prepare('SELECT is_plus FROM profiles WHERE id = ?').get('p1') as { is_plus: number }).is_plus).toBe(1);
  });

  it('keeps nothing without a code, and a retry is stored once', async () => {
    await buy('p1', {}, 2.99, '2026-12-02T10:00:00Z');
    const ev = { id: 'same', type: 'RENEWAL', app_user_id: 'p1', entitlement_ids: ['plus'], price: 2.99, offer_code: 'X', purchased_at_ms: 1 };
    await call(env, 'POST', '/v1/rc/webhook', { body: { event: ev }, headers: { Authorization: SECRET } });
    await call(env, 'POST', '/v1/rc/webhook', { body: { event: ev }, headers: { Authorization: SECRET } });
    expect(raw.prepare('SELECT COUNT(*) AS n FROM affiliate_events').get()).toEqual({ n: 1 });
  });
});

const aff = (over: Partial<AffiliateRow> = {}): AffiliateRow => ({
  code: 'MUALLIF', name: 'Muallif', lang: 'ar', percent: 30, months: 12, starts_on: '2026-12-01', ends_on: '2027-02-28',
  payout: null, secret: 's', offer_codes: 'MUALLIFYEAR', notes: null, ...over,
});
const e = (customer: string, at: string, net: number, code = 'MUALLIF', type = 'RENEWAL') => ({ code, type, customer, gross_usd: net, net_usd: net, at });

describe('the real ENBETAYEAR event (12 Oct 2026)', () => {
  it('is counted under its Apple reference name, at the take-home it carried', async () => {
    await rcEvent({
      type: 'INITIAL_PURCHASE', app_user_id: 'p1', entitlement_ids: ['plus'], store: 'APP_STORE', period_type: 'NORMAL',
      offer_code: 'creator-enbeta-year-es', price: 11.193327477097938, price_in_purchased_currency: 9.99,
      takehome_percentage: 0.74, purchased_at_ms: 1791808534000,
    });
    const row = raw.prepare('SELECT code, net_usd, gross_usd FROM affiliate_events').get();
    expect(row).toEqual({ code: 'CREATOR-ENBETA-YEAR-ES', net_usd: 8.28, gross_usd: 11.19 });
  });
});

describe('the summary', () => {
  it('counts both codes, only people who joined inside the agreement, for their first months', () => {
    const s = affiliateSummary(
      aff({ months: 2 }),
      [
        e('a', '2026-11-30T00:00:00Z', 10), // before the start: never counts
        e('a', '2026-12-30T00:00:00Z', 10),
        e('b', '2026-12-05T00:00:00Z', 10),
        e('b', '2027-01-05T00:00:00Z', 10),
        e('b', '2027-02-05T00:00:00Z', 10), // third month: outside months = 2
        e('c', '2026-12-10T00:00:00Z', 20, 'MUALLIFYEAR'),
        e('d', '2026-12-10T00:00:00Z', 99, 'SOMEONEELSE'),
      ],
      [{ month: '2026-12', amount_usd: 5, paid_on: '2027-01-15' }],
    );
    expect(s.people).toBe(2); // b and c
    expect(s.net_usd).toBe(40);
    expect(s.share_usd).toBe(12);
    expect(s.paid_usd).toBe(5);
    expect(s.owed_usd).toBe(7);
  });

  it('takes a refund off', () => {
    const s = affiliateSummary(aff(), [e('b', '2026-12-05T00:00:00Z', 10), e('b', '2026-12-06T00:00:00Z', -10, 'MUALLIF', 'CANCELLATION')], []);
    expect(s.net_usd).toBe(0);
  });
});

describe('the pages', () => {
  it('the dashboard creates an affiliate; the page needs the link AND the password', async () => {
    expect((await call(env, 'POST', '/v1/admin/affiliates', { body: {} })).status).toBe(401);
    const made = await addAffiliate({ code: 'muallif', name: 'Muallif', lang: 'ar', percent: 30, months: 12, starts_on: '2026-11-25', offer_codes: 'creator-muallif' });
    expect(made.status).toBe(200);
    const { secret, password } = made.json as { secret: string; password: string };
    expect(password).toMatch(/^[a-zA-Z2-9]{10}$/);
    await buy('p1', { attr: 'MUALLIF' }, 2.99, '2026-12-02T10:00:00Z');

    const open = (id: string, pw: string) => call(env, 'POST', `/v1/affiliate/${id}`, { body: { password: pw } });
    expect((await call(env, 'GET', `/v1/affiliate/${secret}`)).status).toBe(404);
    expect((await open(secret, 'wrongwrong')).status).toBe(404);
    expect((await open('0'.repeat(32), password)).status).toBe(404);
    const page = await open(secret, password);
    expect(page.status).toBe(200);
    const body = page.json as { people: number; share_usd: number };
    expect(body.people).toBe(1);
    expect(body.share_usd).toBe(Math.round(netUsd(2.99, null, 0, 0.15) * 30) / 100);

    // Editing keeps the password; a reset replaces it, and with new_link the link too.
    expect((await addAffiliate({ code: 'MUALLIF', name: 'Muallif', percent: 25, starts_on: '2026-11-25' })).json.password).toBeNull();
    expect((await open(secret, password)).status).toBe(200);
    const reset = await call(env, 'POST', '/v1/admin/affiliates/MUALLIF/password', { body: { new_link: true }, headers: { Cookie: cookie } });
    const fresh = reset.json as { secret: string; password: string };
    expect((await open(secret, password)).status).toBe(404);
    expect((await open(fresh.secret, fresh.password)).status).toBe(200);

    const pay = await call(env, 'POST', '/v1/admin/affiliates/MUALLIF/payout', { body: { amount_usd: 0.5, month: '2026-12' }, headers: { Cookie: cookie } });
    expect(pay.status).toBe(200);
    const list = (await call(env, 'GET', '/v1/admin/affiliates', { headers: { Cookie: cookie } })).json as { affiliates: { paid_usd: number; has_password: boolean }[] };
    expect(list.affiliates[0]!.paid_usd).toBe(0.5);
    expect(list.affiliates[0]!.has_password).toBe(true);
  });

  it('stops guessing after twenty tries an hour', async () => {
    const made = await addAffiliate({ code: 'X', name: 'X', percent: 10, starts_on: '2026-11-25' });
    const { secret, password } = (await addAffiliate({ code: 'XX', name: 'X', percent: 10, starts_on: '2026-11-25' })).json as { secret: string; password: string };
    expect(made.status).toBe(400); // codes are 2-30 characters
    for (let i = 0; i < 20; i++) await call(env, 'POST', `/v1/affiliate/${secret}`, { body: { password: `guess${i}` } });
    expect((await call(env, 'POST', `/v1/affiliate/${secret}`, { body: { password } })).status).toBe(429);
  });
});
