import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadFloorplanFiles, uploadApplianceImage, uploadLocalEdit, uploadErrorMessage } from '../lib/upload-client.ts';

test('browser upload omits account credentials at storage and resumes a lost finalization response without re-uploading', async (t) => {
  const descriptors = new Map(['window', 'sessionStorage'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const storage = new Map();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { origin: 'https://fangcun.example.test' } } });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) } });
  t.after(() => { for (const [name, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; } });
  let reservations = 0, transfers = 0, completions = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/uploads')) {
      reservations++;
      assert.equal(options.headers['x-project-token'], 'private-project-fixture');
      assert.equal(JSON.parse(options.body).files[0].sha256.length, 64);
      return Response.json({ transport: 's3', batchId: 'batch', expiresAt: Date.now() + 60000, uploads: [{ id: 'item', url: 'https://fixture.r2.cloudflarestorage.com/staging/object?signed=fixture', headers: { 'content-type': 'image/png' } }] });
    }
    if (String(url).startsWith('https://fixture.r2.')) {
      transfers++;
      assert.equal(options.method, 'PUT'); assert.equal(options.credentials, 'omit');
      assert.equal(options.headers['x-project-token'], undefined);
      assert.equal(options.headers.cookie, undefined); assert.equal(options.headers.authorization, undefined);
      return new Response(null, { status: 200 });
    }
    if (String(url).endsWith('/complete')) {
      completions++;
      if (completions === 1) throw new TypeError('Fixture: completion response lost after commit');
      return Response.json({ project: { id: 'project', sourceAssetId: 'already-committed' }, package: { fileCount: 1 } });
    }
    throw new Error('Unexpected request in upload fixture');
  });
  const project = { id: 'project', accessToken: 'private-project-fixture' }, files = [new File([new Uint8Array([137, 80, 78, 71])], 'fixture.png', { type: 'image/png' })];
  await assert.rejects(uploadFloorplanFiles(project, files, () => undefined), /response lost/);
  assert.ok(storage.size);
  const restored = await uploadFloorplanFiles(project, files, () => undefined);
  assert.equal(restored.project.sourceAssetId, 'already-committed');
  assert.equal(reservations, 1); assert.equal(transfers, 1); assert.equal(completions, 2); assert.equal(storage.size, 0);
});

test('Chinese upload recovery messages remain readable without exposing storage diagnostics', () => {
  assert.equal(uploadErrorMessage(new Error('A file package cannot exceed 36 MB.'), 'zh'), '一次上传的资料总计不能超过 36MB。');
  assert.doesNotMatch(uploadErrorMessage(new Error('S3 internal diagnostic'), 'zh'), /S3/);
  assert.equal(uploadErrorMessage(new Error('Please retry'), 'en'), 'Please retry');
});

test('reference images go directly to storage and finalize with small JSON dimensions', async (t) => {
  const originals = new Map(['window', 'sessionStorage'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const storage = new Map();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { origin: 'https://fangcun.example.test' } } });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) } });
  t.after(() => { for (const [name, descriptor] of originals) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; } });
  let transfers = 0, completions = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/uploads')) {
      assert.equal(JSON.parse(options.body).purpose, 'appliance');
      return Response.json({ transport: 's3', batchId: 'reference', expiresAt: Date.now() + 60000, uploads: [{ url: 'https://fixture.r2.example.test/item', headers: { 'content-type': 'image/png' } }] });
    }
    if (String(url).startsWith('https://fixture.r2.')) {
      transfers++; assert.equal(options.credentials, 'omit'); assert.ok(options.body instanceof File); assert.equal(options.headers['x-project-token'], undefined);
      return new Response(null, { status: 200 });
    }
    if (String(url).endsWith('/appliances')) {
      completions++;
      const body = JSON.parse(options.body);
      assert.equal(body.batchId, 'reference'); assert.equal(body.roomId, 'living'); assert.equal(body.widthMm, '600');
      assert.ok(options.body.length < 1000);
      if (completions === 1) throw new TypeError('Lost reference completion response');
      return Response.json({ project: { id: 'p' }, placement: { id: 'existing-placement' } });
    }
    throw new Error('Unexpected fixture request');
  });
  const form = new FormData(); form.set('file', new File([new Uint8Array(5 * 1024 * 1024)], 'reference.png', { type: 'image/png' })); form.set('roomId', 'living'); form.set('widthMm', '600');
  const project = { id: 'p', accessToken: 'secret' };
  await assert.rejects(uploadApplianceImage(project, form, () => undefined), /Lost reference/);
  const result = await uploadApplianceImage(project, form, () => undefined);
  assert.equal(result.placement.id, 'existing-placement'); assert.equal(transfers, 1); assert.equal(completions, 2); assert.equal(storage.size, 0);
});

test('local edit masks use a private upload, small JSON completion and lost-response recovery', async (t) => {
  const originals = new Map(['window', 'sessionStorage'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)])), storage = new Map();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { origin: 'https://fangcun.example.test' } } });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) } });
  t.after(() => { for (const [name, descriptor] of originals) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; } });
  let transfers = 0, completions = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/uploads')) { assert.equal(JSON.parse(options.body).purpose, 'edit_mask'); return Response.json({ transport: 's3', batchId: 'edit-batch', expiresAt: Date.now() + 60000, uploads: [{ url: 'https://fixture.r2.example.test/mask', headers: { 'content-type': 'image/png' } }] }); }
    if (String(url).startsWith('https://fixture.r2.')) { transfers++; assert.equal(options.credentials, 'omit'); assert.equal(options.headers['x-project-token'], undefined); return new Response(null, { status: 200 }); }
    assert.ok(String(url).endsWith('/edit')); const body = JSON.parse(options.body); assert.equal(body.batchId, 'edit-batch'); assert.equal(body.assetId, 'source'); assert.ok(options.body.length < 1000);
    if (++completions === 1) throw new TypeError('Edit queue response lost after commit');
    return Response.json({ project: { id: 'p' }, job: { id: 'existing-job', status: 'queued' } }, { status: 202 });
  });
  const form = new FormData(); form.set('mask', new File([new Uint8Array([137, 80, 78, 71])], 'mask.png', { type: 'image/png' })); form.set('assetId', 'source'); form.set('instruction', 'Change only the selection');
  await assert.rejects(uploadLocalEdit({ id: 'p', accessToken: 'private' }, form, () => undefined), /response lost/);
  assert.equal((await uploadLocalEdit({ id: 'p', accessToken: 'private' }, form, () => undefined)).job.id, 'existing-job');
  assert.equal(transfers, 1); assert.equal(completions, 2); assert.equal(storage.size, 0);
});
