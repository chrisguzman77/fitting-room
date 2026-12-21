import { describe, expect, it } from 'vitest';
import { createTestDb } from './test-d1';

const addUser = (db: ReturnType<typeof createTestDb>, id: string) =>
  db.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)').bind(id, id, 1).run();

describe('the D1 stand-in', () => {
  it('creates the account tables from the real migrations', async () => {
    const db = createTestDb();
    const { results } = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all<{ name: string }>();
    expect(results.map((row) => row.name)).toEqual(['challenges', 'items', 'looks', 'passkeys', 'photo_trash', 'plans', 'sessions', 'subcategories', 'users']);
  });

  it('returns BLOB columns as arrays of numbers, like D1', async () => {
    const db = createTestDb();
    await addUser(db, 'u1');
    await db
      .prepare('INSERT INTO passkeys (id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('p1', 'u1', new Uint8Array([1, 2, 3]), 0, null, 1)
      .run();
    expect(await db.prepare('SELECT public_key FROM passkeys').first('public_key')).toEqual([1, 2, 3]);
  });

  it('returns null from first() when there is no row', async () => {
    expect(await createTestDb().prepare('SELECT id FROM users').first()).toBeNull();
  });

  it('runs DELETE … RETURNING', async () => {
    const db = createTestDb();
    await db
      .prepare('INSERT INTO challenges (challenge, purpose, user_id, expires_at) VALUES (?, ?, ?, ?)')
      .bind('c1', 'login', null, 5)
      .run();
    const row = await db.prepare('DELETE FROM challenges WHERE challenge = ? RETURNING expires_at').bind('c1').first();
    expect(row).toEqual({ expires_at: 5 });
    expect(await db.prepare('SELECT count(*) AS n FROM challenges').first('n')).toBe(0);
  });

  it("deletes a user's passkeys and sessions with the user", async () => {
    const db = createTestDb();
    await addUser(db, 'u1');
    await db.prepare("INSERT INTO passkeys (id, user_id, public_key, counter, created_at) VALUES ('p1', 'u1', x'01', 0, 1)").run();
    await db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ('h1', 'u1', 9, 1)").run();
    await db.prepare("DELETE FROM users WHERE id = 'u1'").run();
    expect(await db.prepare('SELECT count(*) AS n FROM passkeys').first('n')).toBe(0);
    expect(await db.prepare('SELECT count(*) AS n FROM sessions').first('n')).toBe(0);
  });

  it('refuses an unknown challenge purpose', async () => {
    const db = createTestDb();
    await expect(
      db.prepare("INSERT INTO challenges (challenge, purpose, expires_at) VALUES ('c', 'other', 1)").run(),
    ).rejects.toThrow();
  });

  it('rolls a whole batch back when one statement fails', async () => {
    const db = createTestDb();
    const insert = db.prepare('INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)');
    await expect(db.batch([insert.bind('u1', 'Ana', 1), insert.bind('u1', 'Again', 2)])).rejects.toThrow();
    expect(await db.prepare('SELECT count(*) AS n FROM users').first('n')).toBe(0);
  });
});
