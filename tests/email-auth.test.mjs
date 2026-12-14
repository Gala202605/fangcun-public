import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { adaptDatabase } from '../lib/runtime/database.ts';
import { consumeLoginLink, digest, ensureAuthSchema, isSameOrigin, issueLoginLink, LOGIN_TTL, normalizeEmail, randomToken, reserveEmailAttempt, safeReturnPath, sessionUser, SESSION_TTL } from '../lib/email-auth-store.ts';

async function fixture() {
  const client = createClient({ url: ':memory:' }), db = adaptDatabase(client);
  await db.prepare('CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, name TEXT, created_at TEXT, last_seen_at TEXT, deleted_at TEXT)').run();
  await ensureAuthSchema(db);
  return { db, close: () => client.close() };
}

test('magic link requires the requesting browser and can create only one session even concurrently', async () => {
  const { db, close } = await fixture();
  try {
    const now = Date.now(), nonce = randomToken();
    const token = await issueLoginLink(db, 'owner@example.test', nonce, '/en/studio', now);
    assert.equal(await consumeLoginLink(db, token, randomToken(), now + 1), null);
    const results = await Promise.all([consumeLoginLink(db, token, nonce, now + 1), consumeLoginLink(db, token, nonce, now + 1)]);
    assert.equal(results.filter(Boolean).length, 1);
    const success = results.find(Boolean);
    assert.equal((await sessionUser(db, success.session, now + 2)).email, 'owner@example.test');
    assert.equal(await consumeLoginLink(db, token, nonce, now + 3), null);
    assert.equal(await sessionUser(db, success.session, now + SESSION_TTL + 2), null);
    const link = await db.prepare('SELECT * FROM auth_links').first();
    assert.equal(link.token_hash, await digest(token)); assert.notEqual(link.nonce_hash, nonce);
    await db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').bind(success.userId).run();
    assert.equal(await sessionUser(db, success.session, now + 5), null);
  } finally { close(); }
});

test('expired links and deleted accounts cannot authenticate', async () => {
  const { db, close } = await fixture();
  try {
    const now = Date.now(), nonce = randomToken();
    const expired = await issueLoginLink(db, 'owner@example.test', nonce, '/zh/studio', now);
    assert.equal(await consumeLoginLink(db, expired, nonce, now + LOGIN_TTL), null);
    const token = await issueLoginLink(db, 'owner@example.test', nonce, '/zh/studio', now + LOGIN_TTL);
    const session = await consumeLoginLink(db, token, nonce, now + LOGIN_TTL + 1);
    await db.prepare("UPDATE users SET deleted_at = 'deleted' WHERE id = ?").bind(session.userId).run();
    assert.equal(await sessionUser(db, session.session, now + LOGIN_TTL + 2), null);
  } finally { close(); }
});

test('rate limits survive new requests and cannot be raced past the email limit', async () => {
  const { db, close } = await fixture();
  try {
    const results = await Promise.all(Array.from({ length: 8 }, () => reserveEmailAttempt(db, 'owner@example.test', '127.0.0.1', 1000000)));
    assert.equal(results.filter(Boolean).length, 5);
    assert.equal(await reserveEmailAttempt(db, 'owner@example.test', '127.0.0.1', 2000000), true);
  } finally { close(); }
});

test('redirects and cross-origin sign-in requests are rejected', () => {
  for (const input of ['https://evil.test', '//evil.test', '/en/studio?next=https://evil.test', '/api/account', '/en/../api']) assert.equal(safeReturnPath(input), '/en/studio');
  assert.equal(safeReturnPath('/zh/studio'), '/zh/studio');
  assert.equal(normalizeEmail(' Owner@Example.test '), 'owner@example.test');
  assert.equal(normalizeEmail('test@example.test\r\nBcc: attacker@example.test'), null);
  assert.equal(isSameOrigin(new Request('https://fangcun.test/api/auth/email/request', { method: 'POST', headers: { origin: 'https://evil.test' } })), false);
  assert.equal(isSameOrigin(new Request('https://fangcun.test/api/auth/email/request', { method: 'POST', headers: { origin: 'https://fangcun.test' } })), true);
});
