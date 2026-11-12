import { describe, expect, it } from 'vitest';
import { call, freshDatabase, insertProfile, makeEnv, tokenFor } from './harness';

/**
 * A PRIVATE ACCOUNT'S COMMENTS ARE FOR ITS FOLLOWERS (2.4.1). Private hid the
 * profile and left every comment standing under the episodes, name and all.
 * Now a thread shows them to the author and accepted followers only, and every
 * count a reader sees agrees with what it lists.
 */

const THREAD = '/v1/comments?source=tvdb&key=121361&season=1&episode=9';
const ON_EPISODE = { target_source: 'tvdb', target_key: '121361', season: 1, episode: 9 };

async function world() {
  const { raw, db } = freshDatabase();
  for (const h of ['quiet', 'friend', 'stranger', 'loud']) insertProfile(raw, `p_${h}`, h);
  raw.prepare("UPDATE profiles SET is_private = 1 WHERE id = 'p_quiet'").run();
  raw.prepare("INSERT INTO follows (follower_id, followee_id, state, created_at) VALUES ('p_friend', 'p_quiet', 'accepted', '2026-11-01T00:00:00Z')").run();
  const env = makeEnv(db);
  const t = async (h: string) => tokenFor(env, `p_${h}`);
  return { env, raw, quiet: await t('quiet'), friend: await t('friend'), stranger: await t('stranger'), loud: await t('loud') };
}
const bodies = (res: { json: { items: { body: string }[] } }) => res.json.items.map((i) => i.body).sort();

describe('a private account in a public thread', () => {
  it('is seen by itself and accepted followers, by nobody else', async () => {
    const { env, quiet, friend, stranger, loud } = await world();
    await call(env, 'POST', '/v1/comments', { token: quiet, body: { ...ON_EPISODE, body: 'quiet one' } });
    await call(env, 'POST', '/v1/comments', { token: loud, body: { ...ON_EPISODE, body: 'loud one' } });
    expect(bodies(await call(env, 'GET', THREAD, { token: quiet }))).toEqual(['loud one', 'quiet one']);
    expect(bodies(await call(env, 'GET', THREAD, { token: friend }))).toEqual(['loud one', 'quiet one']);
    expect(bodies(await call(env, 'GET', THREAD, { token: stranger }))).toEqual(['loud one']);
    expect(bodies(await call(env, 'GET', THREAD, {}))).toEqual(['loud one']);
  });

  it('a pending follow request sees nothing more than a stranger', async () => {
    const { env, raw, quiet, stranger } = await world();
    raw.prepare("INSERT INTO follows (follower_id, followee_id, state, created_at) VALUES ('p_stranger', 'p_quiet', 'pending', '2026-11-01T00:00:00Z')").run();
    await call(env, 'POST', '/v1/comments', { token: quiet, body: { ...ON_EPISODE, body: 'quiet one' } });
    expect(bodies(await call(env, 'GET', THREAD, { token: stranger }))).toEqual([]);
  });

  it('its replies leave the count and the branch, and its comment the direct link', async () => {
    const { env, quiet, stranger, loud } = await world();
    const top = await call(env, 'POST', '/v1/comments', { token: loud, body: { ...ON_EPISODE, body: 'loud one' } });
    const reply = await call(env, 'POST', '/v1/comments', { token: quiet, body: { ...ON_EPISODE, parent_id: top.json.id, body: 'quiet reply' } });
    expect(reply.status).toBe(201);
    const seen = await call(env, 'GET', THREAD, { token: stranger });
    expect(seen.json.items[0].reply_count).toBe(0);
    expect((await call(env, 'GET', THREAD, { token: loud })).json.items[0].reply_count).toBe(0);
    expect((await call(env, 'GET', THREAD, { token: quiet })).json.items[0].reply_count).toBe(1);
    expect((await call(env, 'GET', `/v1/comments?parent_id=${top.json.id}`, { token: stranger })).json.items).toEqual([]);
    expect((await call(env, 'GET', `/v1/comments/${reply.json.id}`, { token: stranger })).status).toBe(404);
    expect((await call(env, 'GET', `/v1/comments/${reply.json.id}`, { token: quiet })).status).toBe(200);
  });

  it('comes back for everyone when the account goes public', async () => {
    const { env, raw, quiet, stranger } = await world();
    await call(env, 'POST', '/v1/comments', { token: quiet, body: { ...ON_EPISODE, body: 'quiet one' } });
    raw.prepare("UPDATE profiles SET is_private = 0 WHERE id = 'p_quiet'").run();
    expect(bodies(await call(env, 'GET', THREAD, { token: stranger }))).toEqual(['quiet one']);
  });
});
