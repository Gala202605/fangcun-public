import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { adaptDatabase } from '../lib/runtime/database.ts';
import { createFileStore } from '../lib/runtime/files.ts';
import { UploadBatches, uploadSchema } from '../lib/upload-batches.ts';
import { readUploadBody, sha256Bytes, validateUploadDescriptors } from '../lib/upload-policy.ts';

const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXsAAAAASUVORK5CYII=', 'base64'));
async function fixture() {
  const client = createClient({ url: ':memory:' }), db = adaptDatabase(client), objects = new Map();
  await db.prepare('CREATE TABLE projects(id TEXT PRIMARY KEY, owner_user_id TEXT, updated_at TEXT, deleted_at TEXT, status TEXT)').run();
  await db.prepare("INSERT INTO projects VALUES('p', 'owner', 'revision-1', NULL, 'draft')").run();
  await db.batch(uploadSchema.map((sql) => db.prepare(sql)));
  const files = {
    async head(key) { return objects.has(key) ? { size: objects.get(key).length } : null; },
    async get(key) { return objects.has(key) ? { body: new Response(objects.get(key)).body } : null; },
    async put(key, value) { objects.set(key, value); },
    async delete(key) { objects.delete(key); },
  };
  const store = new UploadBatches(db, files);
  return { db, files, objects, store, descriptor: { name: 'home.png', type: 'image/png', size: png.length, sha256: await sha256Bytes(png) }, close: () => client.close() };
}

test('presigned upload binds object, MIME type, exact size and expiry without disclosing secret', async () => {
  const files = createFileStore({ R2_ENDPOINT: 'https://fixture.r2.cloudflarestorage.com', R2_ACCESS_KEY_ID: 'fixture_key', R2_SECRET_ACCESS_KEY: 'fixture_secret_never_real', R2_BUCKET_NAME: 'private-fixture' });
  const signed = await files.signUpload('uploads-staging/owner/batch/file', 68, 'image/png');
  const url = new URL(signed.url), headers = url.searchParams.get('X-Amz-SignedHeaders').split(';');
  assert.ok(headers.includes('content-length')); assert.ok(headers.includes('content-type'));
  assert.equal(url.searchParams.get('X-Amz-Expires'), '300');
  assert.match(url.pathname, /uploads-staging\/owner\/batch\/file$/);
  assert.equal(signed.headers['content-type'], 'image/png');
  assert.equal(signed.url.includes('fixture_secret_never_real'), false);
});

test('upload reservations are owned and quota checks cannot be raced past three pending batches', async () => {
  const f = await fixture();
  try {
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => f.store.create('p', 'owner', 'revision-1', [f.descriptor])));
    assert.equal(results.filter((item) => item.status === 'fulfilled').length, 3);
    const created = results.find((item) => item.status === 'fulfilled').value;
    assert.equal(await f.store.get(created.batch.id, 'p', 'other'), null);
    await assert.rejects(f.store.create('p', 'other', 'revision-1', [f.descriptor]));
  } finally { f.close(); }
});

test('stored files must match size, SHA-256 and content signature before any commit', async () => {
  const f = await fixture();
  try {
    const { batch, items } = await f.store.create('p', 'owner', 'revision-1', [f.descriptor]);
    await assert.rejects(f.store.verifiedFiles(batch.id), /missing/);
    f.objects.set(items[0].object_key, new Uint8Array(png.length + 1));
    await assert.rejects(f.store.verifiedFiles(batch.id), /size changed/);
    f.objects.set(items[0].object_key, new Uint8Array(png.length));
    await assert.rejects(f.store.verifiedFiles(batch.id), /changed during upload/);
    f.objects.set(items[0].object_key, png);
    const files = await f.store.verifiedFiles(batch.id);
    assert.equal(files[0].name, 'home.png'); assert.deepEqual(new Uint8Array(await files[0].arrayBuffer()), png);
  } finally { f.close(); }
});

test('atomic completion cannot duplicate a batch or overwrite a newer project revision', async () => {
  const f = await fixture();
  try {
    const { batch } = await f.store.create('p', 'owner', 'revision-1', [f.descriptor]);
    const claim = await f.store.claim(batch);
    assert.ok(claim); assert.equal(await f.store.claim(batch), null);
    const commit = f.store.commitHooks(batch, claim);
    await f.db.batch([...commit.before, f.db.prepare("UPDATE projects SET updated_at = 'revision-2' WHERE id = 'p'"), ...commit.after({ count: 1 })]);
    assert.equal((await f.store.get(batch.id, 'p', 'owner')).status, 'complete');
    await assert.rejects(f.db.batch([...commit.before, f.db.prepare("UPDATE projects SET updated_at = 'wrong'"), ...commit.after({ count: 2 })]));
    assert.equal((await f.db.prepare("SELECT updated_at FROM projects WHERE id = 'p'").first()).updated_at, 'revision-2');
    const next = await f.store.create('p', 'owner', 'revision-2', [f.descriptor]);
    const nextClaim = await f.store.claim(next.batch);
    await f.db.prepare("UPDATE projects SET updated_at = 'edited-on-another-device'").run();
    const stale = f.store.commitHooks(next.batch, nextClaim);
    await assert.rejects(f.db.batch([...stale.before, f.db.prepare("UPDATE projects SET updated_at = 'lost-edit'"), ...stale.after({})]));
    assert.equal((await f.db.prepare('SELECT updated_at FROM projects').first()).updated_at, 'edited-on-another-device');
  } finally { f.close(); }
});

test('oversized streams cancel early; unsupported extensions and oversized batches are rejected', async () => {
  let cancelled = false;
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(100)); }, cancel() { cancelled = true; } });
  await assert.rejects(readUploadBody(stream, 50), /exceeds/); assert.equal(cancelled, true);
  const descriptor = { name: 'home.png', type: 'image/png', size: 1, sha256: 'a'.repeat(64) };
  for (const change of [{ name: 'home.svg' }, { size: 13 * 1024 * 1024 }, { type: 'text/html' }, { sha256: 'not-a-hash' }]) assert.throws(() => validateUploadDescriptors([{ ...descriptor, ...change }]));
  assert.throws(() => validateUploadDescriptors(Array.from({ length: 7 }, () => descriptor)));
});

test('appliance reservations accept one image only and retain their purpose', async () => {
  const f = await fixture();
  try {
    const { batch } = await f.store.create('p', 'owner', 'revision-1', [f.descriptor], Date.now(), 'appliance');
    assert.equal(batch.purpose, 'appliance');
    for (const input of [[f.descriptor, f.descriptor], [{ ...f.descriptor, size: 8 * 1024 * 1024 + 1 }], [{ ...f.descriptor, name: 'home.pdf', type: 'application/pdf' }]]) {
      await assert.rejects(f.store.create('p', 'owner', 'revision-1', input, Date.now(), 'appliance'), /one JPG/);
    }
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM upload_batches').first()).count, 1);
  } finally { f.close(); }
});

test('edit masks have a separate purpose and a strict PNG-under-four-MB limit', async () => {
  const f = await fixture();
  try {
    const result = await f.store.create('p', 'owner', 'revision-1', [f.descriptor], Date.now(), 'edit_mask'); assert.equal(result.batch.purpose, 'edit_mask');
    for (const input of [[{ ...f.descriptor, size: 4_000_000 }], [{ ...f.descriptor, name: 'mask.jpg', type: 'image/jpeg' }], [f.descriptor, f.descriptor]]) await assert.rejects(f.store.create('p', 'owner', 'revision-1', input, Date.now(), 'edit_mask'), /PNG mask/);
  } finally { f.close(); }
});
