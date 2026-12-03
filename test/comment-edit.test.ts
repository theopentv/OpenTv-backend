import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '@/env';
import { call, freshDatabase, insertBlock, insertProfile, makeEnv, tokenFor } from './harness';

/**
 * Editing your own comment. What these pin: only the author, never a deleted
 * one, never one SHARED TO COMMSUNI (the partner agreement forbids a text edit
 * there), and the same body rules as posting.
 */

let raw: ReturnType<typeof freshDatabase>['raw'];
let env: Env;
let owner: string;
let friend: string;
let id: string;

beforeEach(async () => {
  const fresh = freshDatabase();
  raw = fresh.raw;
  env = makeEnv(fresh.db);
  insertProfile(raw, 'p_owner', 'owner');
  insertProfile(raw, 'p_friend', 'friend');
  owner = await tokenFor(env, 'p_owner');
  friend = await tokenFor(env, 'p_friend');
  const posted = await call(env, 'POST', '/v1/comments', {
    token: owner,
    body: { target_source: 'tvdb', target_key: '121361', season: 1, episode: 3, body: 'First go.' },
  });
  id = posted.json.id;
});

const edit = (token: string, body: unknown, cid = id) => call(env, 'PATCH', `/v1/comments/${cid}`, { token, body });

describe('PATCH /v1/comments/:id', () => {
  it('edits your own: new body, edited_at set, and the thread reads it', async () => {
    raw.prepare("INSERT INTO comment_translations (comment_id, lang, text, source_lang, created_at) VALUES (?, 'fr', 'Premier essai.', 'en', 'x')").run(id);
    const res = await edit(owner, { body: '  Second go.  ' });
    expect(res.status).toBe(200);
    expect(res.json.body).toBe('Second go.');
    expect(res.json.edited_at).toEqual(expect.any(String));
    const thread = await call(env, 'GET', '/v1/comments?source=tvdb&key=121361&season=1&episode=3');
    expect(thread.json.items[0].body).toBe('Second go.');
    // The cached translation was of the old words.
    expect(raw.prepare('SELECT COUNT(*) AS n FROM comment_translations WHERE comment_id = ?').get(id)).toEqual({ n: 0 });
  });

  it("someone else's is 403 and untouched", async () => {
    const res = await edit(friend, { body: 'Hijacked.' });
    expect(res.status).toBe(403);
    expect(res.json.error.code).toBe('forbidden');
    expect(raw.prepare('SELECT body, edited_at FROM comments WHERE id = ?').get(id)).toEqual({ body: 'First go.', edited_at: null });
  });

  it('a deleted one is 403', async () => {
    await call(env, 'DELETE', `/v1/comments/${id}`, { token: owner });
    expect((await edit(owner, { body: 'Back.' })).status).toBe(403);
  });

  it('one shared to CommsUni is 409 shared, and keeps its words', async () => {
    raw.prepare("UPDATE comments SET commsuni_id = 'cu1' WHERE id = ?").run(id);
    const res = await edit(owner, { body: 'Changed.' });
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('shared');
    expect(raw.prepare('SELECT body FROM comments WHERE id = ?').get(id)).toEqual({ body: 'First go.' });
  });

  it('someone else\'s SHARED one is still 403, not 409', async () => {
    raw.prepare("UPDATE comments SET commsuni_id = 'cu1' WHERE id = ?").run(id);
    expect((await edit(friend, { body: 'x' })).status).toBe(403);
  });

  it('too long is 400 too_large; empty without a picture is 400', async () => {
    const long = await edit(owner, { body: 'a'.repeat(10001) });
    expect(long.status).toBe(400);
    expect(long.json.error.code).toBe('too_large');
    expect(long.json.error.message).toContain('10,000');
    const empty = await edit(owner, { body: '   ' });
    expect(empty.status).toBe(400);
    expect(empty.json.error.code).toBe('invalid_body');
  });

  it('empty WITH a picture is allowed', async () => {
    raw
      .prepare("INSERT INTO comment_images (comment_id, r2_key, is_gif, scan_status, created_at) VALUES (?, 'k', 0, 'clean', 'x')")
      .run(id);
    const res = await edit(owner, { body: '' });
    expect(res.status).toBe(200);
    expect(res.json.body).toBe('');
  });

  it('changes the spoiler flag when sent, keeps it when not', async () => {
    expect((await edit(owner, { body: 'Big twist.', is_spoiler: true })).json.is_spoiler).toBe(1);
    expect((await edit(owner, { body: 'Big twist!' })).json.is_spoiler).toBe(1);
    expect((await edit(owner, { body: 'Big twist!', is_spoiler: false })).json.is_spoiler).toBe(0);
  });

  it('a held share is reviewed against the edited words', async () => {
    raw
      .prepare("INSERT INTO commsuni_held (id, kind, profile_id, body, reason, created_at) VALUES (?, 'share', 'p_owner', 'First go.', 'link', 'x')")
      .run(id);
    await edit(owner, { body: 'No link now.' });
    expect(raw.prepare('SELECT body FROM commsuni_held WHERE id = ?').get(id)).toEqual({ body: 'No link now.' });
  });

  it('an edit that changes nothing is a no-op: no revision, no edited_at', async () => {
    const res = await edit(owner, { body: 'First go.' });
    expect(res.status).toBe(200);
    expect(res.json.edited_at).toBe(null);
    expect(res.json.edit_count).toBe(0);
    expect(raw.prepare('SELECT COUNT(*) AS n FROM comment_revisions').get()).toEqual({ n: 0 });
  });
});

describe('edit history', () => {
  const history = (token?: string) => call(env, 'GET', `/v1/comments/${id}/revisions`, { token });

  it('keeps every replaced version, dated when it was written, newest first', async () => {
    const created = (raw.prepare('SELECT created_at FROM comments WHERE id = ?').get(id) as { created_at: string }).created_at;
    const one = await edit(owner, { body: 'Second go.' });
    await edit(owner, { body: 'Third go.', is_spoiler: true });
    const res = await history();
    expect(res.status).toBe(200);
    expect(res.json.items.map((v: { body: string }) => v.body)).toEqual(['Third go.', 'Second go.', 'First go.']);
    expect(res.json.items[0]).toMatchObject({ current: true, is_spoiler: 1 });
    expect(res.json.items[1]).toMatchObject({ current: false, is_spoiler: 0, created_at: one.json.edited_at });
    expect(res.json.items[2].created_at).toBe(created);
  });

  it('the thread carries edit_count', async () => {
    await edit(owner, { body: 'Second go.' });
    const thread = await call(env, 'GET', '/v1/comments?source=tvdb&key=121361&season=1&episode=3');
    expect(thread.json.items[0].edit_count).toBe(1);
  });

  it('a comment never edited answers just its current version', async () => {
    const res = await history();
    expect(res.json.items).toHaveLength(1);
    expect(res.json.items[0].current).toBe(true);
  });

  it('dies with the comment: deleted is 404', async () => {
    await edit(owner, { body: 'Second go.' });
    await call(env, 'DELETE', `/v1/comments/${id}`, { token: owner });
    expect((await history(owner)).status).toBe(404);
  });

  it('a hidden comment and a block both read as 404', async () => {
    insertBlock(raw, 'p_owner', 'p_friend');
    expect((await history(friend)).status).toBe(404);
    raw.prepare("UPDATE comments SET hidden_at = 'x' WHERE id = ?").run(id);
    expect((await history(owner)).status).toBe(404);
  });

  it("a private author's history is for followers only", async () => {
    raw.prepare("UPDATE profiles SET is_private = 1 WHERE id = 'p_owner'").run();
    expect((await history(friend)).status).toBe(404);
    expect((await history(owner)).status).toBe(200);
  });
});
