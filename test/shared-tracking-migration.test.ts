import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, insertProfile } from './harness';

/**
 * 0076 (2.4.4): a together's members start with tracking ON, everybody else
 * NULL; a together's never-shown name becomes what people saw ("Severance +1").
 *
 * Built at 0075, seeded, then 0076 run for real — the way production meets it.
 */

const FILE = readFileSync(new URL('../migrations/0076_shared_tracking.sql', import.meta.url), 'utf8');
const NAME_HEADER = '-- 2.4.4: WATCHING TOGETHER IS A SHARED LIST.';
const NAME_PART = FILE.slice(FILE.indexOf(NAME_HEADER));

function before0076() {
  const raw = new Database(':memory:');
  raw.pragma('foreign_keys = ON');
  // Everything before 0076, whatever has been added after it since.
  const at = MIGRATIONS.indexOf(FILE);
  if (at < 0) throw new Error('0076 must be in the harness');
  for (const sql of MIGRATIONS.slice(0, at)) raw.exec(sql);
  for (const h of ['owner', 'friend', 'other']) insertProfile(raw, `p_${h}`, h);
  return raw;
}

function list(raw: Database.Database, id: string, kind: 'list' | 'together', name: string, deleted = false) {
  raw
    .prepare(
      `INSERT INTO shared_lists (id, owner_id, created_by, name, invite_code, created_at, deleted_at, kind)
       VALUES (?, 'p_owner', 'p_owner', ?, ?, '2026-11-01T00:00:00.000Z', ?, ?)`,
    )
    .run(id, name, `CODE_${id}`, deleted ? '2026-11-02T00:00:00.000Z' : null, kind);
  raw
    .prepare("INSERT INTO shared_list_members (list_id, member_id, role, joined_at) VALUES (?, 'p_owner', 'owner', '2026-11-01')")
    .run(id);
  raw
    .prepare("INSERT INTO shared_list_members (list_id, member_id, role, joined_at) VALUES (?, 'p_friend', 'member', '2026-11-02')")
    .run(id);
}

function item(raw: Database.Database, listId: string, n: number, title: string, source = 'tvdb') {
  raw
    .prepare(
      `INSERT INTO shared_list_items (id, list_id, added_by, target_source, target_key, title, created_at)
       VALUES (?, ?, 'p_owner', ?, ?, ?, ?)`,
    )
    .run(`${listId}_i${n}`, listId, source, String(n), title, `2026-11-0${n}T00:00:00.000Z`);
}

const names = (raw: Database.Database) =>
  Object.fromEntries((raw.prepare('SELECT id, name FROM shared_lists ORDER BY id').all() as { id: string; name: string }[]).map((r) => [r.id, r.name]));

describe('0076_shared_tracking', () => {
  function seeded() {
    const raw = before0076();
    list(raw, 'one', 'together', 'Severance');
    item(raw, 'one', 1, 'Severance');
    list(raw, 'two', 'together', 'Severance');
    item(raw, 'two', 1, 'Severance');
    item(raw, 'two', 2, 'Andor');
    list(raw, 'three', 'together', 'Severance');
    item(raw, 'three', 1, 'Severance');
    item(raw, 'three', 2, 'Andor');
    item(raw, 'three', 3, 'Lost');
    list(raw, 'renamed', 'together', 'Our couch');
    item(raw, 'renamed', 1, 'Severance');
    item(raw, 'renamed', 2, 'Andor');
    const long = 'A'.repeat(70);
    list(raw, 'long', 'together', long.slice(0, 60));
    item(raw, 'long', 1, long);
    const near = 'B'.repeat(58);
    list(raw, 'near', 'together', near);
    item(raw, 'near', 1, near);
    item(raw, 'near', 2, 'Andor');
    list(raw, 'plain', 'list', 'Severance');
    item(raw, 'plain', 1, 'Severance');
    item(raw, 'plain', 2, 'Heat', 'movie');
    list(raw, 'gone', 'together', 'Severance', true);
    item(raw, 'gone', 1, 'Severance');
    item(raw, 'gone', 2, 'Andor');
    raw.exec(FILE);
    return { raw, long, near };
  }

  it('writes the name people saw, and leaves everything else alone', () => {
    const { raw, long, near } = seeded();
    expect(names(raw)).toEqual({
      one: 'Severance',
      two: 'Severance +1',
      three: 'Severance +2',
      renamed: 'Our couch',
      // Never past MAX_NAME, so PATCH never refuses a name the owner did not change.
      long: long.slice(0, 60),
      near: `${near} +1`.slice(0, 60),
      plain: 'Severance',
      gone: 'Severance',
    });
  });

  it('a second run of the name part changes nothing', () => {
    const { raw } = seeded();
    const first = names(raw);
    raw.exec(NAME_PART);
    expect(names(raw)).toEqual(first);
  });

  it('together members (live or deleted) start ON; list members and later joiners NULL', () => {
    const { raw } = seeded();
    const rows = raw.prepare('SELECT list_id, tracking FROM shared_list_members ORDER BY list_id, member_id').all() as {
      list_id: string;
      tracking: number | null;
    }[];
    for (const r of rows) expect(r.tracking).toBe(r.list_id === 'plain' ? null : 1);
    raw
      .prepare("INSERT INTO shared_list_members (list_id, member_id, role, joined_at) VALUES ('one', 'p_other', 'member', '2026-11-03')")
      .run();
    expect(raw.prepare("SELECT tracking FROM shared_list_members WHERE member_id = 'p_other'").get()).toEqual({ tracking: null });
  });

  it('does not touch kind', () => {
    const { raw } = seeded();
    expect(raw.prepare("SELECT COUNT(*) AS n FROM shared_lists WHERE kind = 'together'").get()).toEqual({ n: 7 });
  });
});
