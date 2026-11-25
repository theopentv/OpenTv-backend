import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, call, d1, freshDatabase, insertProfile, makeEnv, tokenFor } from './harness';
import type { Env } from '@/env';

/**
 * THE GATE: the live app (2.4.2) against this server.
 *
 * Every body below is what `mobile/src/community-together.ts` and
 * `community-shared-lists.ts` send on branch 2.4.2 — byte-identical on branch
 * 2.4.3, which never shipped (this server ships with the app as 2.4.3) — and
 * every assertion is a field that phone reads. Nothing here may change except the two refusals the
 * spec intends (§Old phones): creating past the combined free count, and a
 * sixth person joining a free owner's list.
 */

const SHOW = { target_source: 'tvdb', target_key: '121361', title: 'Game of Thrones', poster: 'https://x/p.jpg' };

async function phones(env: Env) {
  const t = (h: string) => tokenFor(env, `p_${h}`);
  return { owner: await t('owner'), friend: await t('friend'), t };
}

function fresh() {
  const { raw, db } = freshDatabase();
  for (const h of ['owner', 'friend', 'a', 'b', 'c', 'd']) insertProfile(raw, `p_${h}`, h);
  return { raw, env: makeEnv(db) };
}

describe('a 2.4.2 phone, start to finish', () => {
  it('creates, joins, adds, publishes, marks for both, reads and leaves as before', async () => {
    const { raw, env } = fresh();
    const { owner, friend } = await phones(env);

    // startTogether()
    const made = await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { kind: 'together', item: SHOW } });
    expect(made.status).toBe(200);
    expect(Object.keys(made.json).sort()).toEqual(['id', 'invite_code']);
    const { id, invite_code } = made.json as { id: string; invite_code: string };

    // fetchSharedLists() → noteTogetherIndex(): kind + show + items + members.
    const index = await call(env, 'GET', '/v1/shared-lists', { token: owner });
    expect(index.json.lists[0]).toMatchObject({ id, kind: 'together', show: SHOW, items: 1, members: 1, is_owner: true });

    // joinSharedList() → `res.kind === 'together'` drives noteTogetherJoined().
    const joined = await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } });
    expect(joined.json).toEqual({ id, name: 'Game of Thrones', kind: 'together', joined: true });

    // addSharedItem() from its together screen: a second show.
    const add = await call(env, 'POST', `/v1/shared-lists/${id}/items`, {
      token: friend,
      body: { target_source: 'tvdb', target_key: '1', title: 'Lost', poster: null },
    });
    expect(add.json).toEqual({ added: true });

    const items = (await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner })).json.items as { id: string; target_key: string }[];
    const got = items.find((i) => i.target_key === '121361')!.id;

    // publishPositions(): PUT then DELETE, both { ok: true }, both phones.
    const path = `/v1/shared-lists/${id}/items/${got}/position`;
    expect((await call(env, 'PUT', path, { token: owner, body: { season: 2, episode: 4 } })).json).toEqual({ ok: true });
    expect((await call(env, 'PUT', path, { token: friend, body: { season: 2, episode: 2 } })).json).toEqual({ ok: true });
    expect((await call(env, 'DELETE', path, { token: friend })).json).toEqual({ ok: true });
    expect((await call(env, 'PUT', path, { token: friend, body: { season: 2, episode: 3 } })).json).toEqual({ ok: true });

    // setMarkTogether()
    const m1 = await call(env, 'PUT', `/v1/shared-lists/${id}/mark-together`, { token: owner, body: { on: true } });
    expect(m1.json).toEqual({ ok: true, mark_together: { me: true, all: false } });
    const m2 = await call(env, 'PUT', `/v1/shared-lists/${id}/mark-together`, { token: friend, body: { on: true } });
    expect(m2.json).toEqual({ ok: true, mark_together: { me: true, all: true } });

    // fetchSharedList() → noteTogetherDetail() + catchUp().
    const d = (await call(env, 'GET', `/v1/shared-lists/${id}`, { token: friend })).json;
    expect(d).toMatchObject({ id, kind: 'together', is_member: true, mark_together: { me: true, all: true } });
    const pos = d.items.find((i: { id: string }) => i.id === got).positions as { member_id: string; season: number; episode: number }[];
    expect(pos.map(({ member_id, season, episode }) => ({ member_id, season, episode })).sort((x, y) => x.member_id.localeCompare(y.member_id))).toEqual([
      { member_id: 'p_friend', season: 2, episode: 3 },
      { member_id: 'p_owner', season: 2, episode: 4 },
    ]);

    // Its together screen offers removing a show it added; and leaving.
    const lost = items.find((i) => i.target_key === '1')!.id;
    expect((await call(env, 'DELETE', `/v1/shared-lists/${id}/items/${lost}`, { token: friend })).json).toEqual({ ok: true });
    expect((await call(env, 'DELETE', `/v1/shared-lists/${id}`, { token: friend })).json).toEqual({ ok: true });
    expect(raw.prepare('SELECT member_id FROM shared_list_positions').all()).toEqual([{ member_id: 'p_owner' }]);
    expect((await call(env, 'DELETE', `/v1/shared-lists/${id}`, { token: owner })).json).toEqual({ ok: true });
    expect((await call(env, 'GET', '/v1/shared-lists', { token: owner })).json.lists).toEqual([]);
  });

  it('a member who joined but has not ticked an episode turns Mark it for both on and reads it back on', async () => {
    const { env } = fresh();
    const { owner, friend } = await phones(env);
    const { id, invite_code } = (await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { kind: 'together', item: SHOW } })).json;
    await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } });
    expect((await call(env, 'PUT', `/v1/shared-lists/${id}/mark-together`, { token: friend, body: { on: true } })).json.mark_together.me).toBe(true);
    expect((await call(env, 'GET', `/v1/shared-lists/${id}`, { token: friend })).json.mark_together).toMatchObject({ me: true });
  });
});

describe('a 2.4.2 phone on an ordinary list', () => {
  it('creates, adds a film and a show, ticks, renames, rotates and reads as before — no positions', async () => {
    const { env } = fresh();
    const { owner, friend } = await phones(env);
    // createSharedList(name)
    const made = await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { name: 'Sunday films' } });
    expect(Object.keys(made.json).sort()).toEqual(['id', 'invite_code']);
    const { id, invite_code } = made.json as { id: string; invite_code: string };
    expect((await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } })).json).toEqual({
      id,
      name: 'Sunday films',
      kind: 'list',
      joined: true,
    });
    // addSharedItem(): { target_source, target_key, title, poster }
    for (const body of [
      { target_source: 'movie', target_key: 'Heat', title: 'Heat', poster: null },
      { target_source: 'tvdb', target_key: '121361', title: 'Game of Thrones', poster: 'https://x/p.jpg' },
    ]) {
      expect((await call(env, 'POST', `/v1/shared-lists/${id}/items`, { token: friend, body })).json).toEqual({ added: true });
    }
    const items = (await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner })).json.items as { id: string; target_key: string }[];
    // setSharedWatched(): POST / DELETE …/watched, a show ticked like a film.
    for (const it of items) {
      expect((await call(env, 'POST', `/v1/shared-lists/${id}/items/${it.id}/watched`, { token: owner })).json).toEqual({ ok: true });
    }
    expect((await call(env, 'DELETE', `/v1/shared-lists/${id}/items/${items[0]!.id}/watched`, { token: owner })).json).toEqual({ ok: true });
    expect((await call(env, 'PATCH', `/v1/shared-lists/${id}`, { token: owner, body: { name: 'Films' } })).json).toEqual({ ok: true });
    expect((await call(env, 'PATCH', `/v1/shared-lists/${id}`, { token: owner, body: { rotate_invite: true } })).json).toEqual({
      invite_code: expect.any(String),
    });
    const index = (await call(env, 'GET', '/v1/shared-lists', { token: friend })).json.lists[0];
    expect(index).toMatchObject({ id, name: 'Films', kind: 'list', show: null, items: 2, members: 2, is_owner: false });
    const d = (await call(env, 'GET', `/v1/shared-lists/${id}`, { token: friend })).json;
    expect(d).toMatchObject({ kind: 'list', is_member: true, invite_code: null });
    expect(d).not.toHaveProperty('mark_together');
    expect(d.members.find((m: { id: string }) => m.id === 'p_owner').watched).toBe(1);
    expect(d.items.every((i: { positions: unknown[] }) => i.positions.length === 0)).toBe(true);
  });
});

describe('a together as 0076 found it', () => {
  it('serves positions and Mark it for both with no opt-in call ever made', async () => {
    const raw = new Database(':memory:');
    raw.pragma('foreign_keys = ON');
    const at = MIGRATIONS.findIndex((m) => m.includes('WATCHING TOGETHER IS A SHARED LIST'));
    for (const sql of MIGRATIONS.slice(0, at)) raw.exec(sql);
    for (const h of ['owner', 'friend']) insertProfile(raw, `p_${h}`, h);
    raw.exec(`
      INSERT INTO shared_lists (id, owner_id, created_by, name, invite_code, created_at, kind, was_shared)
      VALUES ('sl_t', 'p_owner', 'p_owner', 'Game of Thrones', 'CODEOLD234', '2026-11-01T00:00:00.000Z', 'together', 1);
      INSERT INTO shared_list_members (list_id, member_id, role, joined_at, mark_together) VALUES
        ('sl_t', 'p_owner', 'owner', '2026-11-01', 1), ('sl_t', 'p_friend', 'member', '2026-11-02', 1);
      INSERT INTO shared_list_items (id, list_id, added_by, target_source, target_key, title, created_at) VALUES
        ('si_1', 'sl_t', 'p_owner', 'tvdb', '121361', 'Game of Thrones', '2026-11-01T00:00:00.000Z'),
        ('si_2', 'sl_t', 'p_friend', 'tvdb', '1', 'Lost', '2026-11-03T00:00:00.000Z');
      INSERT INTO shared_list_positions (item_id, member_id, season, episode, updated_at) VALUES
        ('si_1', 'p_owner', 3, 1, '2026-11-04'), ('si_1', 'p_friend', 2, 9, '2026-11-04');
    `);
    for (const sql of MIGRATIONS.slice(at)) raw.exec(sql);
    const env = makeEnv(d1(raw));
    const { owner, friend } = await phones(env);

    const row = (await call(env, 'GET', '/v1/shared-lists', { token: friend })).json.lists[0];
    expect(row).toMatchObject({ id: 'sl_t', kind: 'together', show: { target_key: '121361', title: 'Game of Thrones' }, items: 2 });
    for (const token of [owner, friend]) {
      const d = (await call(env, 'GET', '/v1/shared-lists/sl_t', { token })).json;
      expect(d.kind).toBe('together');
      expect(d.mark_together).toEqual({ me: true, all: true });
      expect(d.items.find((i: { id: string }) => i.id === 'si_1').positions).toHaveLength(2);
    }
    expect((await call(env, 'PUT', '/v1/shared-lists/sl_t/items/si_2/position', { token: friend, body: { season: 1, episode: 1 } })).json).toEqual({
      ok: true,
    });
  });
});

describe('the two intended differences', () => {
  it('starting past the combined free count is the paywall it already draws', async () => {
    const { env } = fresh();
    const { friend } = await phones(env);
    expect((await call(env, 'POST', '/v1/shared-lists', { token: friend, body: { name: 'Films' } })).status).toBe(200);
    const res = await call(env, 'POST', '/v1/shared-lists', { token: friend, body: { kind: 'together', item: SHOW } });
    expect(res.status).toBe(403);
    expect(res.json.error.code).toBe('plus_required');
  });

  it('a sixth person joining a free owner\'s list is list_full, which it already handles', async () => {
    const { env } = fresh();
    const { owner, t } = await phones(env);
    const { invite_code } = (await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { name: 'Films' } })).json;
    for (const h of ['friend', 'a', 'b', 'c']) {
      expect((await call(env, 'POST', '/v1/shared-lists/join', { token: await t(h), body: { invite_code } })).status).toBe(200);
    }
    const sixth = await call(env, 'POST', '/v1/shared-lists/join', { token: await t('d'), body: { invite_code } });
    expect(sixth.status).toBe(403);
    expect(sixth.json.error.code).toBe('list_full');
  });
});
