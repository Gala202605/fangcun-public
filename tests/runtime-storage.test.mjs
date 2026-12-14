import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { adaptDatabase, databaseConfig } from '../lib/runtime/database.ts';
import { createLocalFiles } from '../lib/runtime/local-files.ts';

test('SQLite adapter binds safely, returns named rows, and reports conditional changes', async () => {
  const client = createClient({ url: ':memory:' });
  try {
    const db = adaptDatabase(client);
    await db.prepare('CREATE TABLE items(id TEXT PRIMARY KEY, count INTEGER)').run();
    const statement = db.prepare('INSERT INTO items VALUES(?, ?)');
    assert.equal((await statement.bind("a'; DROP TABLE items; --", 2).run()).meta.changes, 1);
    assert.deepEqual(await db.prepare('SELECT count FROM items WHERE id = ?').bind("a'; DROP TABLE items; --").first(), { count: 2 });
    assert.equal(await db.prepare('SELECT * FROM items WHERE id = ?').bind('missing').first(), null);
    assert.equal((await db.prepare('UPDATE items SET count = 5 WHERE count = 99').run()).meta.changes, 0);
    assert.throws(() => statement.bind(undefined, 1), /Unsupported SQL/);
  } finally { client.close(); }
});

test('failed batch rolls back every statement; successful batch commits once', async () => {
  const client = createClient({ url: ':memory:' });
  try {
    const db = adaptDatabase(client);
    await db.prepare('CREATE TABLE accounts(id TEXT PRIMARY KEY, credits INTEGER)').run();
    await db.prepare('INSERT INTO accounts VALUES(?, ?)').bind('one', 0).run();
    await assert.rejects(db.batch([
      db.prepare('UPDATE accounts SET credits = credits + 100 WHERE id = ?').bind('one'),
      db.prepare('INSERT INTO accounts VALUES(?, ?)').bind('one', 100),
    ]));
    assert.deepEqual(await db.prepare('SELECT credits FROM accounts').first(), { credits: 0 });
    await db.batch([db.prepare('UPDATE accounts SET credits = 100'), db.prepare('INSERT INTO accounts VALUES(?, ?)').bind('two', 5)]);
    assert.equal((await db.prepare('SELECT * FROM accounts').all()).results.length, 2);
    assert.deepEqual(await db.prepare('SELECT credits FROM accounts WHERE id = ?').bind('one').first(), { credits: 100 });
  } finally { client.close(); }
});

test('production cannot fall back to temporary SQLite even when local flag is set', () => {
  assert.throws(() => databaseConfig({ NODE_ENV: 'production', FANGCUN_LOCAL_STORAGE: '1' }), /remote/);
  assert.throws(() => databaseConfig({ VERCEL: '1', FANGCUN_LOCAL_STORAGE: '1' }), /remote/);
  assert.throws(() => databaseConfig({ TURSO_DATABASE_URL: 'file:/tmp/db', TURSO_AUTH_TOKEN: 'test' }), /remote/);
  assert.throws(() => databaseConfig({ TURSO_DATABASE_URL: 'libsql://db.example.test' }), /TOKEN/);
  assert.match(databaseConfig({ NODE_ENV: 'development', FANGCUN_LOCAL_STORAGE: '1' }).url, /^file:.*\/work\/vercel-local\/fangcun\.db$/);
});

test('local object storage persists bytes and MIME type, rejects traversal, and deletes privately', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'fangcun-storage-test-'));
  try {
    const store = createLocalFiles(directory);
    assert.equal(await store.get('project/missing'), null);
    await store.put('project/test.png', new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/png' } });
    const restored = await createLocalFiles(directory).get('project/test.png');
    assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), new Uint8Array([1, 2, 3]));
    const headers = new Headers(); restored.writeHttpMetadata(headers);
    assert.equal(headers.get('content-type'), 'image/png');
    assert.ok(await store.head('project/test.png'));
    for (const key of ['../escape', 'a/../../escape', 'a\\..\\escape', '/absolute']) await assert.rejects(store.put(key, 'no'));
    await store.delete('project/test.png');
    assert.equal(await store.get('project/test.png'), null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
