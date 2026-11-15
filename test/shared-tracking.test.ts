import { describe, expect, it } from 'vitest';
import { call, freshDatabase, insertProfile, makeEnv, tokenFor } from './harness';
import type { Env } from '@/env';

/**
 * "Show which episode I'm on" (2.4.4, spec D9/E5/E8): tracking on every
 * shared list, per member, off until they say so.
 *
 * What is worth pinning: nothing is stored before a member opts in; positions
 * and Mark-for-both are served only to members who share their own, holding
 * only opted-in rows; turning it off deletes exactly that member's positions in
 * that list; a film never has a position.
 */

const SHOW = { target_source: 'tvdb', target_key: '121361', title: 'Game of Thrones' };
const FILM = { target_source: 'movie', target_key: 'Inception', title: 'Inception' };

async function world() {
  const { raw, db } = freshDatabase();
  for (const h of ['owner', 'friend', 'third', 'stranger']) insertProfile(raw, `p_${h}`, h);
  const env = makeEnv(db);
  const t = (h: string) => tokenFor(env, `p_${h}`);
  const owner = await t('owner');
  const friend = await t('friend');
  const third = await t('third');
  const stranger = await t('stranger');
  const made = await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { name: 'Sunday nights' } });
  const { id, invite_code } = made.json as { id: string; invite_code: string };
  for (const token of [friend, third]) await call(env, 'POST', '/v1/shared-lists/join', { token, body: { invite_code } });
  await call(env, 'POST', `/v1/shared-lists/${id}/items`, { token: owner, body: SHOW });
  await call(env, 'POST', `/v1/shared-lists/${id}/items`, { token: owner, body: FILM });
  const items = (await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner })).json.items as { id: string; target_source: string }[];
  const show = items.find((i) => i.target_source === 'tvdb')!.id;
  const film = items.find((i) => i.target_source === 'movie')!.id;
  return { env, raw, owner, friend, third, stranger, id, show, film };
}

const put = (env: Env, token: string, id: string, itemId: string, body: unknown = { season: 2, episode: 4 }) =>
  call(env, 'PUT', `/v1/shared-lists/${id}/items/${itemId}/position`, { token, body });
const track = (env: Env, token: string, id: string, on: unknown) =>
  call(env, 'PUT', `/v1/shared-lists/${id}/tracking`, { token, body: { on } });
const mark = (env: Env, token: string, id: string, on: boolean) =>
  call(env, 'PUT', `/v1/shared-lists/${id}/mark-together`, { token, body: { on } });
const detail = async (env: Env, token: string, id: string) => (await call(env, 'GET', `/v1/shared-lists/${id}`, { token })).json;
const trackingOf = (d: { members: { id: string; tracking: boolean | null }[] }) =>
  Object.fromEntries(d.members.map((m) => [m.id, m.tracking]));

describe('the opt-in', () => {
  it('starts unasked (null) for every member; a visitor sees null for everybody', async () => {
    const { env, owner, stranger, id } = await world();
    await track(env, owner, id, true);
    expect(trackingOf(await detail(env, owner, id))).toEqual({ p_owner: true, p_friend: null, p_third: null });
    expect(trackingOf(await detail(env, stranger, id))).toEqual({ p_owner: null, p_friend: null, p_third: null });
  });

  it('refuses a position before the member opts in, and stores nothing', async () => {
    const { env, raw, friend, id, show } = await world();
    const res = await put(env, friend, id, show);
    expect(res.status).toBe(403);
    expect(res.json.error.code).toBe('tracking_off');
    expect(raw.prepare('SELECT COUNT(*) AS n FROM shared_list_positions').get()).toEqual({ n: 0 });
  });

  it('once in, a position is stored and served only to members who share their own', async () => {
    const { env, raw, owner, friend, third, id, show } = await world();
    expect((await track(env, friend, id, true)).json).toEqual({ ok: true, tracking: true });
    expect((await put(env, friend, id, show)).json).toEqual({ ok: true });
    // The owner has not opted in yet: no race to watch.
    let o = await detail(env, owner, id);
    expect(o).not.toHaveProperty('mark_together');
    expect(o.items.every((i: { positions: unknown[] }) => i.positions.length === 0)).toBe(true);
    await track(env, owner, id, true);
    o = await detail(env, owner, id);
    expect(o.items.find((i: { id: string }) => i.id === show).positions).toMatchObject([{ member_id: 'p_friend', season: 2, episode: 4 }]);
    expect(o.mark_together).toEqual({ me: false, all: false });
    // The third member, not opted in, gets neither.
    const th = await detail(env, third, id);
    expect(th).not.toHaveProperty('mark_together');
    expect(th.items.every((i: { positions: unknown[] }) => i.positions.length === 0)).toBe(true);
    // A row for somebody not opted in is never served, however it got there.
    raw
      .prepare("INSERT INTO shared_list_positions (item_id, member_id, season, episode, updated_at) VALUES (?, 'p_third', 9, 9, '2026-11-16')")
      .run(show);
    o = await detail(env, owner, id);
    expect(o.items.find((i: { id: string }) => i.id === show).positions.map((p: { member_id: string }) => p.member_id)).toEqual(['p_friend']);
  });

  it('turning it off deletes my positions in this list only', async () => {
    const { env, raw, owner, friend, id, show } = await world();
    // A second list the friend tracks in too.
    raw.prepare("UPDATE profiles SET is_plus = 1 WHERE id = 'p_owner'").run();
    const other = (await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { name: 'Other' } })).json as { id: string; invite_code: string };
    await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code: other.invite_code } });
    await call(env, 'POST', `/v1/shared-lists/${other.id}/items`, { token: owner, body: SHOW });
    const otherShow = (await detail(env, owner, other.id)).items[0].id;
    for (const [list, item] of [[id, show], [other.id, otherShow]] as const) {
      await track(env, friend, list, true);
      expect((await put(env, friend, list, item)).status).toBe(200);
    }
    expect((await track(env, friend, id, false)).json).toEqual({ ok: true, tracking: false });
    expect(raw.prepare('SELECT item_id FROM shared_list_positions').all()).toEqual([{ item_id: otherShow }]);
    expect(trackingOf(await detail(env, friend, id)).p_friend).toBe(false);
    expect((await put(env, friend, id, show)).json.error.code).toBe('tracking_off');
  });

  it('turning it off between the check and the write stores nothing (the write is conditional)', async () => {
    const { env, raw, friend, id, show } = await world();
    await track(env, friend, id, true);
    // The friend turns it off on another device right after this PUT read their row.
    const db = env.DB;
    const racing: D1Database = {
      ...db,
      prepare(sql: string) {
        const p = db.prepare(sql);
        if (!sql.includes('m.tracking AS tracking FROM shared_list_items')) return p;
        return {
          ...p,
          bind: (...v: unknown[]) => {
            const b = p.bind(...v);
            return {
              ...b,
              first: async () => {
                const row = await b.first();
                raw.prepare("UPDATE shared_list_members SET tracking = 0 WHERE member_id = 'p_friend'").run();
                return row;
              },
            } as D1PreparedStatement;
          },
        } as D1PreparedStatement;
      },
    } as D1Database;
    const res = await put({ ...env, DB: racing }, friend, id, show);
    expect(res.status).toBe(403);
    expect(res.json.error.code).toBe('tracking_off');
    expect(raw.prepare('SELECT COUNT(*) AS n FROM shared_list_positions').get()).toEqual({ n: 0 });
  });

  it('a film has no position', async () => {
    const { env, friend, id, film } = await world();
    await track(env, friend, id, true);
    const res = await put(env, friend, id, film);
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('target_invalid');
    expect((await call(env, 'DELETE', `/v1/shared-lists/${id}/items/${film}/position`, { token: friend })).status).toBe(400);
  });

  it('DELETE position is always allowed for a member, opted in or not', async () => {
    const { env, friend, stranger, id, show } = await world();
    expect((await call(env, 'DELETE', `/v1/shared-lists/${id}/items/${show}/position`, { token: friend })).status).toBe(200);
    expect((await call(env, 'DELETE', `/v1/shared-lists/${id}/items/${show}/position`, { token: stranger })).status).toBe(404);
  });

  it('refuses a non-member and a bad body; needs no Plus', async () => {
    const { env, raw, owner, stranger, id } = await world();
    expect((await track(env, stranger, id, true)).status).toBe(404);
    expect((await track(env, owner, 'sl_nope', true)).status).toBe(404);
    expect((await track(env, owner, id, 'yes')).status).toBe(400);
    raw.prepare("UPDATE profiles SET is_plus = 0, plus_until = '2026-01-01T00:00:00.000Z' WHERE id = 'p_owner'").run();
    expect((await track(env, owner, id, true)).status).toBe(200);
  });
});

describe('mark it for both, among the opted-in', () => {
  it('ignores members who have not opted in; needs two who have', async () => {
    const { env, owner, friend, third, id } = await world();
    await track(env, owner, id, true);
    await mark(env, owner, id, true);
    // One opted-in member alone: nobody to follow.
    expect((await detail(env, owner, id)).mark_together).toEqual({ me: true, all: false });
    await track(env, friend, id, true);
    expect((await mark(env, friend, id, true)).json.mark_together).toEqual({ me: true, all: true });
    // The third, switch off and not opted in, blocks nothing...
    expect((await detail(env, owner, id)).mark_together).toEqual({ me: true, all: true });
    // ...until they opt in with it off.
    await track(env, third, id, true);
    expect((await detail(env, owner, id)).mark_together).toEqual({ me: true, all: false });
  });

  it('turning tracking off turns my switch off too, so opting back in arrives with it off', async () => {
    const { env, raw, owner, friend, id } = await world();
    for (const token of [owner, friend]) {
      await track(env, token, id, true);
      await mark(env, token, id, true);
    }
    expect((await detail(env, owner, id)).mark_together).toEqual({ me: true, all: true });
    await track(env, friend, id, false);
    expect(raw.prepare("SELECT mark_together FROM shared_list_members WHERE member_id = 'p_friend'").get()).toEqual({ mark_together: 0 });
    await track(env, friend, id, true);
    expect((await detail(env, friend, id)).mark_together).toEqual({ me: false, all: false });
  });

  it('the switch is stored whatever tracking is, and counts only once tracking is on', async () => {
    const { env, owner, friend, id } = await world();
    await track(env, owner, id, true);
    await mark(env, owner, id, true);
    expect((await mark(env, friend, id, true)).json).toEqual({ ok: true, mark_together: { me: false, all: false } });
    await track(env, friend, id, true);
    expect((await detail(env, friend, id)).mark_together).toEqual({ me: true, all: true });
  });
});
