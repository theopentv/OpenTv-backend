import { describe, expect, it } from 'vitest';
import { call, freshDatabase, insertProfile, makeEnv, tokenFor } from './harness';
import type { Env } from '@/env';

/**
 * Watching together (2.0.0, design §2) — a shared list of one show whose tick
 * became a position.
 *
 * What is worth pinning: that STARTING past a free first needs Plus and
 * joining never does, that a lapse freezes nothing already running (D11), that five is the
 * ceiling (D9), that the server holds one overwritten cursor per member and
 * nothing more, that a visitor never sees it, and that it goes with the pair.
 */

const SHOW = { target_source: 'tvdb', target_key: '121361', title: 'Game of Thrones', poster: 'https://x/p.jpg' };

async function world() {
  const { raw, db } = freshDatabase();
  for (const h of ['owner', 'friend', 'stranger', 'a', 'b', 'c', 'd']) insertProfile(raw, `p_${h}`, h);
  raw.prepare("UPDATE profiles SET is_plus = 1 WHERE id = 'p_owner'").run();
  const env = makeEnv(db);
  const t = async (h: string) => tokenFor(env, `p_${h}`);
  return { env, raw, t, owner: await t('owner'), friend: await t('friend'), stranger: await t('stranger') };
}

async function startTogether(env: Env, token: string) {
  const res = await call(env, 'POST', '/v1/shared-lists', { token, body: { kind: 'together', item: SHOW } });
  expect(res.status).toBe(200);
  const { id, invite_code } = res.json as { id: string; invite_code: string };
  const detail = await call(env, 'GET', `/v1/shared-lists/${id}`, { token });
  return { id, invite_code, itemId: detail.json.items[0].id as string };
}

const put = (env: Env, token: string, id: string, itemId: string, body: unknown) =>
  call(env, 'PUT', `/v1/shared-lists/${id}/items/${itemId}/position`, { token, body });

describe('starting a together', () => {
  it('the first is free; a second needs Plus (2.4.0 — it was Plus every time)', async () => {
    const { env, friend } = await world();
    const first = await call(env, 'POST', '/v1/shared-lists', { token: friend, body: { kind: 'together', item: SHOW } });
    expect(first.status).toBe(200);
    const second = await call(env, 'POST', '/v1/shared-lists', { token: friend, body: { kind: 'together', item: SHOW } });
    expect(second.status).toBe(403);
    expect(second.json.error.code).toBe('plus_required');
  });

  it('is counted WITH ordinary lists, both ways (2.4.4)', async () => {
    const { env, t } = await world();
    const a = await t('a');
    expect((await call(env, 'POST', '/v1/shared-lists', { token: a, body: { name: 'Films' } })).status).toBe(200);
    const together = await call(env, 'POST', '/v1/shared-lists', { token: a, body: { kind: 'together', item: SHOW } });
    expect(together.status).toBe(403);
    expect(together.json.error).toMatchObject({ code: 'plus_required', message: 'Starting another shared list needs OpenTV Plus.' });
    const b = await t('b');
    expect((await call(env, 'POST', '/v1/shared-lists', { token: b, body: { kind: 'together', item: SHOW } })).status).toBe(200);
    const list = await call(env, 'POST', '/v1/shared-lists', { token: b, body: { name: 'Films' } });
    expect(list.status).toBe(403);
    expect(list.json.error.code).toBe('plus_required');
  });

  it('an owner of a list AND a together from before 2.4.4 keeps both, working; only a third is refused', async () => {
    const { env, raw, friend } = await world();
    for (const [id, kind] of [['sl_old_list', 'list'], ['sl_old_tog', 'together']] as const) {
      raw
        .prepare(
          `INSERT INTO shared_lists (id, owner_id, created_by, name, invite_code, created_at, kind)
           VALUES (?, 'p_friend', 'p_friend', 'Old', ?, '2026-11-01T00:00:00.000Z', ?)`,
        )
        .run(id, `CODE${id}`, kind);
      raw
        .prepare("INSERT INTO shared_list_members (list_id, member_id, role, joined_at, tracking) VALUES (?, 'p_friend', 'owner', '2026-11-01', ?)")
        .run(id, kind === 'together' ? 1 : null);
    }
    for (const id of ['sl_old_list', 'sl_old_tog']) {
      expect((await call(env, 'POST', `/v1/shared-lists/${id}/items`, { token: friend, body: SHOW })).json).toEqual({ added: true });
      expect((await call(env, 'PATCH', `/v1/shared-lists/${id}`, { token: friend, body: { name: 'Renamed' } })).status).toBe(200);
      expect((await call(env, 'PATCH', `/v1/shared-lists/${id}`, { token: friend, body: { rotate_invite: true } })).status).toBe(200);
    }
    const togItem = (await call(env, 'GET', '/v1/shared-lists/sl_old_tog', { token: friend })).json.items[0].id;
    expect((await put(env, friend, 'sl_old_tog', togItem, { season: 1, episode: 1 })).status).toBe(200);
    expect((await call(env, 'PUT', '/v1/shared-lists/sl_old_tog/mark-together', { token: friend, body: { on: true } })).status).toBe(200);
    const third = await call(env, 'POST', '/v1/shared-lists', { token: friend, body: { name: 'Third' } });
    expect(third.status).toBe(403);
    expect(third.json.error.code).toBe('plus_required');
  });

  it('Plus starts as many as it likes', async () => {
    const { env, owner } = await world();
    for (let i = 0; i < 3; i++) await startTogether(env, owner);
  });

  it('deleting one somebody joined does not give the free one back', async () => {
    const { env, friend, stranger } = await world();
    const { id, invite_code } = await startTogether(env, friend);
    await call(env, 'POST', '/v1/shared-lists/join', { token: stranger, body: { invite_code } });
    await call(env, 'DELETE', `/v1/shared-lists/${id}`, { token: friend });
    const again = await call(env, 'POST', '/v1/shared-lists', { token: friend, body: { kind: 'together', item: SHOW } });
    expect(again.json.error.code).toBe('plus_required');
  });

  it('creates the list, the owner and its one show in one go, named after the show', async () => {
    const { env, owner } = await world();
    const { id } = await startTogether(env, owner);
    const index = await call(env, 'GET', '/v1/shared-lists', { token: owner });
    expect(index.json.lists[0]).toMatchObject({ id, kind: 'together', name: 'Game of Thrones', members: 1, items: 1, show: SHOW });
  });

  it('refuses a film, or no show at all', async () => {
    const { env, owner } = await world();
    for (const item of [undefined, { ...SHOW, target_source: 'movie' }, { ...SHOW, target_key: ' ' }]) {
      const res = await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { kind: 'together', item } });
      expect(res.status).toBe(400);
    }
  });

  it('uses up the free ordinary list (2.4.4: one count across kinds)', async () => {
    const { env, raw, owner } = await world();
    await startTogether(env, owner);
    raw.prepare("UPDATE profiles SET is_plus = 0 WHERE id = 'p_owner'").run();
    const res = await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { name: 'Sunday films' } });
    expect(res.json.error.code).toBe('plus_required');
  });

  it('a member adds a show and removes it again, and the last one too (2.4.4)', async () => {
    const { env, raw, owner, friend } = await world();
    raw.prepare("UPDATE profiles SET is_plus = 0 WHERE id = 'p_owner'").run();
    const { id, invite_code, itemId } = await startTogether(env, owner);
    await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } });
    const add = await call(env, 'POST', `/v1/shared-lists/${id}/items`, { token: friend, body: { target_source: 'tvdb', target_key: '1', title: 'Lost' } });
    expect(add.json).toEqual({ added: true });
    const items = (await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner })).json.items as { id: string; target_key: string }[];
    expect(items.map((i) => i.target_key).sort()).toEqual(['1', '121361']);
    const lost = items.find((i) => i.target_key === '1')!.id;
    expect((await call(env, 'DELETE', `/v1/shared-lists/${id}/items/${lost}`, { token: friend })).status).toBe(200);
    // An empty shared list is fine; it stays a together for 2.4.3 phones.
    expect((await call(env, 'DELETE', `/v1/shared-lists/${id}/items/${itemId}`, { token: owner })).status).toBe(200);
    const detail = await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner });
    expect(detail.json).toMatchObject({ kind: 'together', items: [] });
  });

  it('a film turns a together into a list, for good (2.4.4, E2)', async () => {
    const { env, owner } = await world();
    const { id } = await startTogether(env, owner);
    const add = await call(env, 'POST', `/v1/shared-lists/${id}/items`, { token: owner, body: { target_source: 'movie', target_key: 'Heat' } });
    expect(add.json).toEqual({ added: true });
    expect((await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner })).json.kind).toBe('list');
    const row = (await call(env, 'GET', '/v1/shared-lists', { token: owner })).json.lists.find((l: { id: string }) => l.id === id);
    expect(row).toMatchObject({ kind: 'list', show: null });
  });

  it('no per-show limit (2.4.4): a free owner alone adds as many shows as they like', async () => {
    const { env, raw, owner } = await world();
    raw.prepare("UPDATE profiles SET is_plus = 0 WHERE id = 'p_owner'").run();
    const { id } = await startTogether(env, owner);
    for (let k = 1; k <= 7; k++) {
      const res = await call(env, 'POST', `/v1/shared-lists/${id}/items`, { token: owner, body: { target_source: 'tvdb', target_key: String(k) } });
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ added: true });
    }
    // A show already in it is "not added".
    expect((await call(env, 'POST', `/v1/shared-lists/${id}/items`, { token: owner, body: { target_source: 'tvdb', target_key: '1' } })).json).toEqual({ added: false });
  });
});

describe('joining a together', () => {
  it('is free, and stops at five people while the owner is free', async () => {
    const { env, raw, t, owner } = await world();
    const { invite_code } = await startTogether(env, owner);
    raw.prepare("UPDATE profiles SET is_plus = 0 WHERE id = 'p_owner'").run();
    for (const h of ['friend', 'a', 'b', 'c']) {
      const res = await call(env, 'POST', '/v1/shared-lists/join', { token: await t(h), body: { invite_code } });
      expect(res.json).toMatchObject({ kind: 'together', joined: true });
    }
    const sixth = await call(env, 'POST', '/v1/shared-lists/join', { token: await t('d'), body: { invite_code } });
    expect(sixth.status).toBe(403);
    // Its own code: as `forbidden` the app read it as a rejected sign-in.
    expect(sixth.json).toMatchObject({ error: { code: 'list_full' } });
  });
});

describe('positions', () => {
  it('a member writes their own cursor, overwritten, and it may go down', async () => {
    const { env, raw, owner, friend } = await world();
    const { id, invite_code, itemId } = await startTogether(env, owner);
    await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } });
    expect((await put(env, friend, id, itemId, { season: 2, episode: 4 })).json).toEqual({ ok: true });
    expect((await put(env, friend, id, itemId, { season: 2, episode: 3 })).status).toBe(200);
    // One row, the latest: a cursor, never a history.
    expect(raw.prepare('SELECT season, episode FROM shared_list_positions').all()).toEqual([{ season: 2, episode: 3 }]);
    const detail = await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner });
    expect(detail.json.kind).toBe('together');
    expect(detail.json.items[0].positions).toMatchObject([{ member_id: 'p_friend', season: 2, episode: 3 }]);
  });

  it('DELETE clears only the caller’s row', async () => {
    const { env, owner, friend } = await world();
    const { id, invite_code, itemId } = await startTogether(env, owner);
    await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } });
    await put(env, owner, id, itemId, { season: 1, episode: 1 });
    await put(env, friend, id, itemId, { season: 1, episode: 2 });
    await call(env, 'DELETE', `/v1/shared-lists/${id}/items/${itemId}/position`, { token: friend });
    const detail = await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner });
    expect(detail.json.items[0].positions.map((p: { member_id: string }) => p.member_id)).toEqual(['p_owner']);
  });

  it('refuses out-of-range or non-integer values', async () => {
    const { env, owner } = await world();
    const { id, itemId } = await startTogether(env, owner);
    for (const body of [{ season: -1, episode: 1 }, { season: 1, episode: 10000 }, { season: 1.5, episode: 1 }, { season: '2', episode: 4 }, {}]) {
      expect((await put(env, owner, id, itemId, body)).status).toBe(400);
    }
  });

  it('refuses a non-member, and an ordinary list until the member opts in (2.4.4)', async () => {
    const { env, owner, stranger } = await world();
    const { id, itemId } = await startTogether(env, owner);
    expect((await put(env, stranger, id, itemId, { season: 1, episode: 1 })).status).toBe(404);

    const plain = await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { name: 'Films' } });
    await call(env, 'POST', `/v1/shared-lists/${plain.json.id}/items`, { token: owner, body: { target_source: 'tvdb', target_key: '9' } });
    const plainItem = (await call(env, 'GET', `/v1/shared-lists/${plain.json.id}`, { token: owner })).json.items[0].id;
    expect((await put(env, owner, plain.json.id, plainItem, { season: 1, episode: 1 })).json.error.code).toBe('tracking_off');
    await call(env, 'PUT', `/v1/shared-lists/${plain.json.id}/tracking`, { token: owner, body: { on: true } });
    expect((await put(env, owner, plain.json.id, plainItem, { season: 1, episode: 1 })).status).toBe(200);
  });

  it('a together opts an unasked member in by sending, as a 2.4.2 phone does (E9); never an explicit no', async () => {
    const { env, raw, owner, friend } = await world();
    const { id, invite_code, itemId } = await startTogether(env, owner);
    const tracking = async () =>
      Object.fromEntries(
        ((await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner })).json.members as { id: string; tracking: boolean | null }[]).map(
          (m) => [m.id, m.tracking],
        ),
      );
    await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } });
    expect(await tracking()).toEqual({ p_owner: true, p_friend: null });
    await put(env, friend, id, itemId, { season: 1, episode: 1 });
    expect((await tracking()).p_friend).toBe(true);
    // Turned off on a new phone, an old phone's tick or switch never turns it back
    // on: only an unasked (NULL) member is opted in by sending. The old phone is
    // answered ok (it can do nothing with an error but retry) and nothing is stored.
    await call(env, 'PUT', `/v1/shared-lists/${id}/tracking`, { token: friend, body: { on: false } });
    expect((await tracking()).p_friend).toBe(false);
    expect((await put(env, friend, id, itemId, { season: 1, episode: 2 })).json).toEqual({ ok: true });
    expect((await call(env, 'PUT', `/v1/shared-lists/${id}/mark-together`, { token: friend, body: { on: true } })).status).toBe(200);
    expect((await tracking()).p_friend).toBe(false);
    expect(raw.prepare("SELECT COUNT(*) AS n FROM shared_list_positions WHERE member_id = 'p_friend'").get()).toEqual({ n: 0 });
  });

  it('a visitor sees the together and who is in it, never where anybody is', async () => {
    const { env, owner, stranger } = await world();
    const { id, itemId } = await startTogether(env, owner);
    await put(env, owner, id, itemId, { season: 3, episode: 1 });
    const seen = await call(env, 'GET', `/v1/shared-lists/${id}`, { token: stranger });
    expect(seen.status).toBe(200);
    expect(seen.json.is_member).toBe(false);
    expect(seen.json.items[0].positions).toEqual([]);
  });

  it('keep working for everybody after the creator’s Plus lapses (D11)', async () => {
    const { env, raw, owner, friend } = await world();
    const { id, invite_code, itemId } = await startTogether(env, owner);
    raw.prepare("UPDATE profiles SET is_plus = 0 WHERE id = 'p_owner'").run();
    expect((await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } })).status).toBe(200);
    expect((await put(env, owner, id, itemId, { season: 1, episode: 5 })).status).toBe(200);
    expect((await put(env, friend, id, itemId, { season: 1, episode: 2 })).status).toBe(200);
    expect((await call(env, 'GET', `/v1/shared-lists/${id}`, { token: friend })).json.items[0].positions).toHaveLength(2);
    // Only STARTING another needs Plus again.
    const again = await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { kind: 'together', item: SHOW } });
    expect(again.json.error.code).toBe('plus_required');
  });
});

describe('a together ending', () => {
  it('leaving takes the leaver’s position with them, and only theirs', async () => {
    const { env, raw, owner, friend } = await world();
    const { id, invite_code, itemId } = await startTogether(env, owner);
    await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } });
    await put(env, owner, id, itemId, { season: 1, episode: 1 });
    await put(env, friend, id, itemId, { season: 1, episode: 2 });
    await call(env, 'DELETE', `/v1/shared-lists/${id}`, { token: friend });
    expect(raw.prepare('SELECT member_id FROM shared_list_positions').all()).toEqual([{ member_id: 'p_owner' }]);
  });

  it('the owner deleting it alone removes every position', async () => {
    const { env, raw, owner } = await world();
    const { id, itemId } = await startTogether(env, owner);
    await put(env, owner, id, itemId, { season: 1, episode: 1 });
    await call(env, 'DELETE', `/v1/shared-lists/${id}`, { token: owner });
    expect(raw.prepare('SELECT COUNT(*) AS n FROM shared_list_positions').get()).toEqual({ n: 0 });
    expect((await put(env, owner, id, itemId, { season: 1, episode: 3 })).status).toBe(404);
  });

  it('the owner leaving while somebody is in it hands it on, progress kept (2.4.1)', async () => {
    const { env, raw, t, owner, friend } = await world();
    const { id, invite_code, itemId } = await startTogether(env, owner);
    await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } });
    await call(env, 'POST', '/v1/shared-lists/join', { token: await t('a'), body: { invite_code } });
    await put(env, owner, id, itemId, { season: 1, episode: 1 });
    await put(env, friend, id, itemId, { season: 1, episode: 2 });
    const res = await call(env, 'DELETE', `/v1/shared-lists/${id}`, { token: owner });
    // The longest-standing member, not whoever joined last.
    expect(res.json).toEqual({ ok: true, handed_to: 'p_friend' });
    expect(raw.prepare('SELECT member_id FROM shared_list_positions').all()).toEqual([{ member_id: 'p_friend' }]);
    const detail = await call(env, 'GET', `/v1/shared-lists/${id}`, { token: friend });
    expect(detail.json.is_owner).toBe(true);
    expect(detail.json.invite_code).toEqual(expect.any(String));
    expect(detail.json.members.map((m: { handle: string }) => m.handle)).toEqual(['friend', 'a']);
    expect((await call(env, 'GET', '/v1/shared-lists', { token: owner })).json.lists).toEqual([]);
  });

  it('handing one on neither gives the starter a free one back nor spends the heir\'s', async () => {
    const { env, friend, stranger } = await world();
    const { id, invite_code } = await startTogether(env, friend);
    await call(env, 'POST', '/v1/shared-lists/join', { token: stranger, body: { invite_code } });
    await call(env, 'DELETE', `/v1/shared-lists/${id}`, { token: friend });
    const again = await call(env, 'POST', '/v1/shared-lists', { token: friend, body: { kind: 'together', item: SHOW } });
    expect(again.json.error.code).toBe('plus_required');
    const heirs = await call(env, 'POST', '/v1/shared-lists', { token: stranger, body: { kind: 'together', item: SHOW } });
    expect(heirs.status).toBe(200);
  });

  it('an account purged cascades its position away', async () => {
    const { env, raw, owner, friend } = await world();
    const { id, invite_code, itemId } = await startTogether(env, owner);
    await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } });
    await put(env, friend, id, itemId, { season: 1, episode: 2 });
    raw.prepare("DELETE FROM profiles WHERE id = 'p_friend'").run();
    expect(raw.prepare('SELECT COUNT(*) AS n FROM shared_list_positions').get()).toEqual({ n: 0 });
  });
});

describe('mark it for both of us (2.4.0)', () => {
  const mark = (env: Env, token: string, id: string, on: unknown) =>
    call(env, 'PUT', `/v1/shared-lists/${id}/mark-together`, { token, body: { on } });

  it('is only "all" once every member, and at least two, have it on', async () => {
    const { env, t, owner, friend } = await world();
    const { id, invite_code } = await startTogether(env, owner);
    // Alone: on for me, never "all" — there is nobody to follow.
    expect((await mark(env, owner, id, true)).json).toEqual({ ok: true, mark_together: { me: true, all: false } });
    await call(env, 'POST', '/v1/shared-lists/join', { token: friend, body: { invite_code } });
    expect((await mark(env, friend, id, true)).json.mark_together).toEqual({ me: true, all: true });
    // A third member arrives unasked (2.4.4): not in the race, so they block
    // nothing until they share their episode; then they arrive off, and nobody
    // is marked for until they agree.
    const a = await t('a');
    await call(env, 'POST', '/v1/shared-lists/join', { token: a, body: { invite_code } });
    expect((await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner })).json.mark_together).toEqual({ me: true, all: true });
    await call(env, 'PUT', `/v1/shared-lists/${id}/tracking`, { token: a, body: { on: true } });
    expect((await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner })).json.mark_together).toEqual({ me: true, all: false });
    expect((await mark(env, a, id, true)).json.mark_together.all).toBe(true);
    expect((await mark(env, friend, id, false)).json.mark_together).toEqual({ me: false, all: false });
  });

  it('is in the detail for opted-in members only (a together\'s owner is in from the start)', async () => {
    const { env, owner, stranger } = await world();
    const { id } = await startTogether(env, owner);
    expect((await call(env, 'GET', `/v1/shared-lists/${id}`, { token: owner })).json.mark_together).toEqual({ me: false, all: false });
    expect((await call(env, 'GET', `/v1/shared-lists/${id}`, { token: stranger })).json).not.toHaveProperty('mark_together');
    const plain = await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { name: 'Films' } });
    expect((await call(env, 'GET', `/v1/shared-lists/${plain.json.id}`, { token: owner })).json).not.toHaveProperty('mark_together');
  });

  it('works on any list (2.4.4); refuses a non-member, a missing list and a bad body', async () => {
    const { env, owner, stranger } = await world();
    const { id } = await startTogether(env, owner);
    const plain = await call(env, 'POST', '/v1/shared-lists', { token: owner, body: { name: 'Films' } });
    expect((await mark(env, owner, plain.json.id, true)).status).toBe(200);
    expect((await mark(env, stranger, id, true)).status).toBe(404);
    expect((await mark(env, owner, 'sl_nope', true)).status).toBe(404);
    expect((await mark(env, owner, id, 'yes')).status).toBe(400);
  });

  it('needs no Plus', async () => {
    const { env, raw, owner } = await world();
    const { id } = await startTogether(env, owner);
    raw.prepare("UPDATE profiles SET is_plus = 0 WHERE id = 'p_owner'").run();
    expect((await mark(env, owner, id, true)).status).toBe(200);
  });
});
