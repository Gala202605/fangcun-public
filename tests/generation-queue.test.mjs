import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@libsql/client';
import { adaptDatabase } from '../lib/runtime/database.ts';
import { GenerationQueue, generationQueueSchema, STEP_LEASE_MS } from '../lib/generation-queue.ts';
import { createNativeGenerationExecutor, initialGenerationState, nativeGenerationReady } from '../lib/generation-native.ts';
import { createStructureLock } from '../lib/structure-lock.ts';
import { encodePng } from '../lib/image-preview.ts';

async function fixture() {
  const client = createClient({ url: ':memory:' }), db = adaptDatabase(client), objects = new Map();
  const asBytes = (value) => typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
  const files = { async head(key) { return objects.has(key) ? { size: asBytes(objects.get(key)).length } : null; }, async get(key) { const value = objects.get(key); return value === undefined ? null : { arrayBuffer: async () => asBytes(value).buffer }; }, async put(key, value) { objects.set(key, value); }, async delete(key) { objects.delete(key); } };
  await db.batch([
    'CREATE TABLE projects(id TEXT PRIMARY KEY, owner_user_id TEXT, updated_at TEXT, deleted_at TEXT, status TEXT, latest_generation_id TEXT, active_step INTEGER)',
    'CREATE TABLE project_entitlements(project_id TEXT PRIMARY KEY, generation_budget_used INTEGER, generation_budget_total INTEGER, updated_at TEXT)',
    'CREATE TABLE generations(id TEXT PRIMARY KEY, project_id TEXT, status TEXT, prompt TEXT, created_at TEXT, error TEXT, completed_at TEXT)',
    'CREATE TABLE generation_jobs(id TEXT PRIMARY KEY, project_id TEXT, generation_id TEXT, room_id TEXT, status TEXT, progress INTEGER, attempt INTEGER, max_attempts INTEGER, request_key TEXT, cost_units INTEGER, created_at TEXT, updated_at TEXT, current_view TEXT, blueprint TEXT, quality_report TEXT, error TEXT, resolved_at TEXT, resolved_by TEXT, UNIQUE(project_id,request_key))',
    'CREATE TABLE assets(id TEXT PRIMARY KEY, project_id TEXT, generation_id TEXT, kind TEXT, angle TEXT, r2_key TEXT, preview_r2_key TEXT, filename TEXT, mime_type TEXT, size INTEGER, created_at TEXT)',
    'CREATE TABLE project_versions(id TEXT PRIMARY KEY, project_id TEXT, generation_id TEXT, room_id TEXT, kind TEXT, label TEXT, snapshot TEXT, created_at TEXT)',
    ...generationQueueSchema,
  ].map((sql) => db.prepare(sql)));
  await db.prepare("INSERT INTO projects VALUES ('p','owner','initial',NULL,'draft',NULL,0)").run();
  await db.prepare("INSERT INTO project_entitlements VALUES ('p',0,2,'initial')").run();
  let now = Date.parse('2026-10-17T00:00:00Z');
  const queue = new GenerationQueue(db, files, () => now);
  const input = { id: 'job', generationId: 'generation', projectId: 'p', ownerId: 'owner', roomId: 'living', requestKey: 'request', revision: 'initial', costUnits: 7, state: { phase: 'image' }, platformLimit: 500, userLimit: 80 };
  return { db, files, objects, queue, input, advance: (milliseconds) => { now += milliseconds; }, now: () => now, close: () => client.close(), used: async () => (await db.prepare("SELECT generation_budget_used AS used FROM project_entitlements WHERE project_id = 'p'").first()).used };
}

test('concurrent enqueue atomically reserves one credit and one active job', async () => {
  const f = await fixture();
  try {
    const jobs = await Promise.all(Array.from({ length: 6 }, (_, index) => f.queue.enqueue({ ...f.input, id: `job-${index}`, generationId: `g-${index}` })));
    assert.equal(new Set(jobs.map((job) => job.id)).size, 1);
    assert.equal(await f.used(), 1);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM generations').first()).count, 1);
    assert.equal((await f.queue.enqueue({ ...f.input, id: 'other', requestKey: 'different' })).id, jobs[0].id);
    assert.equal(await f.used(), 1);
  } finally { f.close(); }
});

test('enqueue rolls back credit and generation rows if durable outbox insertion fails', async () => {
  const f = await fixture();
  try {
    await f.db.prepare("CREATE TRIGGER stop_outbox BEFORE INSERT ON generation_dispatch BEGIN SELECT RAISE(ABORT,'fixture outbox unavailable'); END").run();
    await assert.rejects(f.queue.enqueue(f.input));
    assert.equal(await f.used(), 0);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM generations').first()).count, 0);
    assert.equal((await f.db.prepare("SELECT status FROM projects WHERE id = 'p'").first()).status, 'draft');
  } finally { f.close(); }
});

test('leases serialize workers and fence stale commits after takeover', async () => {
  const f = await fixture();
  try {
    await f.queue.enqueue(f.input);
    const claims = await Promise.all(Array.from({ length: 5 }, () => f.queue.claim()));
    assert.equal(claims.filter(Boolean).length, 1);
    const old = claims.find(Boolean);
    f.advance(STEP_LEASE_MS + 1);
    const next = await f.queue.claim();
    assert.ok(next); assert.notEqual(next.lease_token, old.lease_token);
    await assert.rejects(f.queue.commit(old, { state: { phase: 'wrong' }, progress: 99 }));
    await f.queue.commit(next, { state: { phase: 'audit' }, progress: 40 });
    assert.equal(JSON.parse((await f.db.prepare('SELECT state FROM generation_dispatch').first()).state).phase, 'audit');
    await assert.rejects(f.queue.commit(next, { state: {}, progress: 100 }));
  } finally { f.close(); }
});

test('a stored provider result recovers after DB commit failure without another model call', async () => {
  const f = await fixture();
  try {
    await f.queue.enqueue(f.input);
    let calls = 0;
    const executor = { external: () => true, async execute() { calls++; return { state: { phase: 'audit' }, progress: 30, output: { encoded: 'fixture-image-response' } }; } };
    await f.db.prepare("CREATE TRIGGER stop_commit BEFORE UPDATE OF revision ON generation_dispatch BEGIN SELECT RAISE(ABORT,'fixture commit connection lost'); END").run();
    await assert.rejects(f.queue.runOne(executor));
    assert.equal(calls, 1); assert.equal(await f.used(), 1);
    assert.ok(f.objects.has('generation-checkpoints/job/0.json'));
    await f.db.prepare('DROP TRIGGER stop_commit').run(); f.advance(STEP_LEASE_MS + 1);
    assert.equal((await f.queue.runOne(executor)).recovered, true);
    assert.equal(calls, 1); assert.equal(await f.used(), 1);
    assert.equal((await f.db.prepare('SELECT status FROM generation_step_calls').first()).status, 'complete');
  } finally { f.close(); }
});

test('crash during external request never auto-repeats an unknown paid call and refunds once', async () => {
  const f = await fixture();
  try {
    await f.queue.enqueue(f.input);
    const task = await f.queue.claim();
    await f.db.prepare("INSERT INTO generation_step_calls VALUES ('job:0','job',0,'calling','generation-checkpoints/job/0.json',?)").bind(f.now()).run();
    f.advance(STEP_LEASE_MS + 1);
    let calls = 0;
    const executor = { external: () => true, async execute() { calls++; throw new Error('must not call'); } };
    assert.equal((await f.queue.runOne(executor)).review, true);
    assert.equal(calls, 0); assert.equal(await f.used(), 0);
    assert.equal((await f.db.prepare('SELECT status FROM generation_dispatch').first()).status, 'manual_review');
    const reviewedProject = await f.db.prepare("SELECT updated_at FROM projects WHERE id = 'p'").first();
    await assert.rejects(f.queue.enqueue({ ...f.input, id: 'new-job-before-review', generationId: 'new-generation', requestKey: 'new-request', revision: reviewedProject.updated_at }));
    assert.equal((await f.queue.runOne(executor)).processed, false);
    await assert.rejects(f.queue.fail(task, 'stale compensation', true));
    assert.equal(await f.used(), 0);
    await assert.rejects(f.queue.retry('job'));
    assert.equal(await f.used(), 0);
    const retries = await Promise.allSettled([f.queue.retry('job', true), f.queue.retry('job', true)]);
    assert.equal(retries.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(await f.used(), 1);
    assert.equal((await f.db.prepare("SELECT generation_budget_total AS total FROM project_entitlements WHERE project_id = 'p'").first()).total, 2);
  } finally { f.close(); }
});

test('explicit throttling backs off, while network timeouts require review', async () => {
  const f = await fixture();
  try {
    await f.queue.enqueue(f.input);
    let calls = 0;
    const rejected = { external: () => true, async execute() { calls++; throw Object.assign(new Error('Rate limited'), { status: 429 }); } };
    assert.equal((await f.queue.runOne(rejected)).retry, true);
    assert.equal((await f.queue.runOne(rejected)).processed, false);
    f.advance(60001); assert.equal((await f.queue.runOne(rejected)).retry, true);
    f.advance(120001); assert.equal((await f.queue.runOne(rejected)).failed, true);
    assert.equal(calls, 3); assert.equal(await f.used(), 0);
    await f.queue.retry('job');
    const unknown = { external: () => true, async execute() { throw new TypeError('Connection lost after sending image request'); } };
    assert.equal((await f.queue.runOne(unknown)).review, true);
    assert.equal(await f.used(), 0);
  } finally { f.close(); }
});

test('completion atomically publishes asset, quality report, version and project status', async () => {
  const f = await fixture();
  try {
    await f.queue.enqueue(f.input);
    const executor = { external: () => false, async execute() { return { state: { phase: 'done' }, progress: 100, asset: { id: 'asset', angle: 'Living · Main', key: 'private/image.png', previewKey: 'private/preview.png', filename: '01-main.png', size: 42 }, qualityReports: [{ fidelity: { passed: true } }], complete: { roomId: 'living', snapshot: { verified: true } } }; } };
    const result = await f.queue.runOne(executor); assert.equal(result.complete, true);
    assert.equal((await f.queue.runOne(executor)).processed, false);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM assets').first()).count, 1);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM project_versions').first()).count, 1);
    assert.equal((await f.db.prepare("SELECT status FROM projects WHERE id = 'p'").first()).status, 'complete');
    assert.equal(await f.used(), 1);
  } finally { f.close(); }
});

test('global cost limits are enforced inside the reservation transaction across projects', async () => {
  const f = await fixture();
  try {
    await f.db.prepare("INSERT INTO projects VALUES ('p2','owner','initial',NULL,'draft',NULL,0)").run();
    await f.db.prepare("INSERT INTO project_entitlements VALUES ('p2',0,2,'initial')").run();
    const results = await Promise.allSettled([
      f.queue.enqueue({ ...f.input, platformLimit: 7 }),
      f.queue.enqueue({ ...f.input, id: 'j2', projectId: 'p2', generationId: 'g2', platformLimit: 7 }),
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal((await f.db.prepare('SELECT SUM(generation_budget_used) AS used FROM project_entitlements').first()).used, 1);
  } finally { f.close(); }
});

async function nativeFixture() {
  const f = await fixture();
  const image = await encodePng(32, 32, new Uint8Array(32 * 32 * 4).fill(180));
  const project = { id: 'p', accessToken: 'fixture-private-project-token', title: 'A saved home', area: '60', height: '2.76', width: '6', styleKey: 'cream', material: 'Oak', light: 'Warm', sourceAssetId: 'source', assets: [], events: [], shareUrl: '', design: {
    selectedRoomId: 'living', rooms: [{ id: 'living', name: 'Living', kind: 'living', x: 10, y: 20, width: 80, height: 60, source: 'manual', reviewed: true, openings: [] }], appliances: [], wallEdits: [], requirements: { household: '', budget: '', priorities: [], specialNeeds: '', existingItems: '' },
    geometry: { planWidthMm: 10000, planDepthMm: 6000, boundsX: 10, boundsY: 20, boundsWidth: 80, boundsHeight: 60, dimensionSource: 'manual', notes: '' },
  } };
  project.design.structureLock = createStructureLock(project);
  const state = initialGenerationState(project); state.targets = state.targets.slice(0, 2);
  assert.equal(JSON.stringify(state).includes('fixture-private-project-token'), false);
  f.objects.set('source.png', image);
  await f.db.prepare("INSERT INTO assets (id,project_id,kind,r2_key,filename,mime_type,size) VALUES ('source','p','floorplan','source.png','home.png','image/png',?)").bind(image.length).run();
  await f.queue.enqueue({ ...f.input, state });
  return { ...f, encoded: Buffer.from(image).toString('base64') };
}

test('native executor checkpoints each model call, corrects a failed view and preserves room anchors', async () => {
  const f = await nativeFixture();
  try {
    let calls = 0, imageCalls = 0, fidelityCalls = 0, consistencyCalls = 0;
    const client = {
      images: { async edit(input) { calls++; imageCalls++; assert.equal(input.model, 'gpt-image-2'); assert.ok(input.image.length <= 16); return { data: [{ b64_json: f.encoded }] }; } },
      responses: { async create(input) {
        calls++;
        const name = input.text.format.name;
        if (name === 'scene_manifest') return { output_text: JSON.stringify({ globalRules: ['Keep the layout'], rooms: [] }) };
        if (name === 'floorplan_fidelity') {
          fidelityCalls++;
          return { output_text: JSON.stringify({ passed: fidelityCalls > 1, score: fidelityCalls > 1 ? 90 : 40, structure_score: fidelityCalls > 1 ? 90 : 40, scale_score: 90, single_view: true, issues: ['Keep the original window position'] }) };
        }
        assert.equal(name, 'view_consistency'); consistencyCalls++;
        return { output_text: JSON.stringify({ consistent: true, score: 90, layout_score: 90, viewpoint_score: 90, single_view: true, issues: [] }) };
      } },
    };
    const executor = createNativeGenerationExecutor(f.db, f.files, () => client);
    let finished = false;
    for (let index = 0; index < 20 && !finished; index++) {
      const before = calls, result = await f.queue.runOne(executor);
      assert.ok(calls - before <= 1, 'one provider call at most per persisted step');
      assert.equal(result.failed, undefined); assert.equal(result.retry, undefined);
      finished = Boolean(result.complete);
    }
    assert.equal(finished, true); assert.equal(imageCalls, 3); assert.equal(fidelityCalls, 2); assert.equal(consistencyCalls, 1);
    assert.equal((await f.db.prepare("SELECT COUNT(*) AS count FROM assets WHERE kind = 'generated'").first()).count, 2);
    const report = JSON.parse((await f.db.prepare('SELECT quality_report FROM generation_jobs').first()).quality_report);
    assert.equal(report[0].fidelity.retries, 1); assert.equal(report[1].consistency.passed, true);
    assert.equal(await f.used(), 1);
  } finally { f.close(); }
});

test('native quality gate stops after two corrections and returns the project credit', async () => {
  const f = await nativeFixture();
  try {
    let imageCalls = 0;
    const client = { images: { async edit() { imageCalls++; return { data: [{ b64_json: f.encoded }] }; } }, responses: { async create(input) { return { output_text: JSON.stringify(input.text.format.name === 'scene_manifest' ? { globalRules: [], rooms: [] } : { passed: false, score: 20, structure_score: 20, scale_score: 20, single_view: false, issues: ['Not a single view'] }) }; } } };
    const executor = createNativeGenerationExecutor(f.db, f.files, () => client);
    let failed = false;
    for (let index = 0; index < 12 && !failed; index++) failed = Boolean((await f.queue.runOne(executor)).failed);
    assert.equal(failed, true); assert.equal(imageCalls, 3); assert.equal(await f.used(), 0);
    assert.equal((await f.db.prepare("SELECT COUNT(*) AS count FROM assets WHERE kind = 'generated'").first()).count, 0);
  } finally { f.close(); }
});

test('background worker is disabled unless explicitly enabled with a strong cron secret', () => {
  assert.equal(nativeGenerationReady({}), false);
  assert.equal(nativeGenerationReady({ GENERATION_WORKER_ENABLED: 'true', CRON_SECRET: 'short' }), false);
  assert.equal(nativeGenerationReady({ GENERATION_WORKER_ENABLED: 'true', CRON_SECRET: 'a'.repeat(32) }), true);
  for(const key of ['DAILY_GENERATION_COST_LIMIT','USER_DAILY_GENERATION_LIMIT'])for(const value of ['0','invalid','1.5','100001'])assert.equal(nativeGenerationReady({ GENERATION_WORKER_ENABLED:'true',CRON_SECRET:'a'.repeat(32),[key]:value }),false);
});

test('invalid internal queue capacities and cost units cannot reserve credits or run hooks',async()=>{
  const f=await fixture();
  try {
    for(const key of ['platformLimit','userLimit','costUnits'])for(const value of [0,-1,0.5,NaN,Infinity,100001]){
      await assert.rejects(f.queue.enqueue({...f.input,[key]:value,hooks:{before:[f.db.prepare("UPDATE projects SET title='must not run'")],after:[]}}),/protection is unavailable/);
    }
    assert.equal(await f.used(),0);assert.equal(f.objects.size,0);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM generation_jobs').first()).count,0);
  }finally{f.close();}
});

test('refunded but attempted generations still count toward the daily spend-unit ceiling', async () => {
  const f = await fixture();
  try {
    await f.queue.enqueue({ ...f.input, platformLimit: 7 });
    await f.queue.runOne({ external: () => true, async execute() { throw new Error('Provider outcome unknown'); } });
    assert.equal(await f.used(), 0);
    const project = await f.db.prepare("SELECT updated_at FROM projects WHERE id = 'p'").first();
    await assert.rejects(f.queue.enqueue({ ...f.input, id: 'j2', generationId: 'g2', requestKey: 'new-request', revision: project.updated_at, platformLimit: 7 }));
    assert.equal(await f.used(), 0);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS count FROM generation_jobs').first()).count, 1);
  } finally { f.close(); }
});

test('a provider response that cannot be saved is not silently billed a second time', async () => {
  const f = await fixture();
  try {
    await f.queue.enqueue(f.input);
    let calls = 0;
    const executor = { external: () => true, async execute() { calls++; return { state: { phase: 'audit' }, progress: 25, output: { encoded: 'response-that-could-not-be-saved' } }; } };
    const originalPut = f.files.put;
    f.files.put = async () => { throw new Error('Fixture private storage unavailable'); };
    await assert.rejects(f.queue.runOne(executor), /storage unavailable/);
    assert.equal(calls, 1); assert.equal(await f.used(), 1);
    f.files.put = originalPut; f.advance(STEP_LEASE_MS + 1);
    assert.equal((await f.queue.runOne(executor)).review, true);
    assert.equal(calls, 1); assert.equal(await f.used(), 0);
  } finally { f.close(); }
});
