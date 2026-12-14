import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { encodePng, decodePng } from '../lib/image-preview.ts';
import { issueLoginLink, consumeLoginLink, randomToken, ensureAuthSchema } from '../lib/email-auth-store.ts';
import { sha256Bytes } from '../lib/upload-policy.ts';
import { GenerationQueue, STEP_LEASE_MS } from '../lib/generation-queue.ts';

// Real route handlers, auth, schema, libSQL and private file store. Only the
// provider is injected, and no actual model/HTTP provider request is made.
test('native local edits: private mask -> atomic queue -> protected publication', async (t) => {
  const directory = process.env.FANGCUN_VERIFICATION_DIR;
  assert.ok(directory && path.dirname(path.resolve(directory)) === path.resolve(tmpdir()) && path.basename(directory).startsWith('fangcun-vercel-integration-'));
  Object.assign(process.env, { NODE_ENV: 'development', FANGCUN_LOCAL_STORAGE: '1', FANGCUN_LOCAL_DATA_DIR: directory, TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: '', PUBLIC_AUTH_MODE: 'email', NEXT_PUBLIC_SITE_URL: 'http://127.0.0.1:3013', OPENAI_API_KEY: 'sk_fixture_no_actual_provider_requests', OPENAI_BASE_URL: 'http://127.0.0.1:9/never-called', GENERATION_WORKER_ENABLED: 'true', CRON_SECRET: 'fixture_cron_secret_at_least_32_characters', VERCEL: '' });
  const { ensureSchema, getBindings } = await import('../db/index.ts');
  const { createProject, getProject } = await import('../lib/project-store.ts');
  const { createLocalEditExecutor } = await import('../lib/local-edit.ts');
  const editRoute = await import('../app/api/projects/[id]/edit/route.ts');
  const uploadRoute = await import('../app/api/projects/[id]/uploads/route.ts');
  const bytesRoute = await import('../app/api/projects/[id]/uploads/[batchId]/bytes/route.ts');
  const latestRoute = await import('../app/api/projects/[id]/jobs/latest/route.ts');
  await ensureSchema(); const { db, files } = getBindings(); await ensureAuthSchema(db);
  async function identity(email) { const nonce = randomToken(), token = await issueLoginLink(db, email, nonce, '/en/studio'); return consumeLoginLink(db, token, nonce); }
  const owner = await identity('local-owner@example.test'), other = await identity('local-other@example.test');
  const base = process.env.NEXT_PUBLIC_SITE_URL;
  const originalPixels = new Uint8Array(8 * 4 * 4).fill(50); for (let index = 3; index < originalPixels.length; index += 4) originalPixels[index] = 255;
  const maskPixels = new Uint8Array(8 * 4 * 4).fill(255); for (const pixel of [9, 10, 17, 18]) maskPixels[pixel * 4 + 3] = 0;
  const original = await encodePng(8, 4, originalPixels), mask = await encodePng(8, 4, maskPixels);
  const changedPixels = new Uint8Array(originalPixels).fill(200), changed = await encodePng(8, 4, changedPixels);
  function request(project, suffix, { method = 'POST', body, identity = owner, type = 'application/json' } = {}) {
    return new Request(`${base}/api/projects/${project.id}/${suffix}`, { method, headers: { origin: base, ...(identity ? { cookie: `fangcun-session=${identity.session}` } : {}), 'x-project-token': project.accessToken, 'content-type': type }, ...(body === undefined ? {} : { body: typeof body === 'object' && !(body instanceof Uint8Array) ? JSON.stringify(body) : body }) });
  }
  const context = (project) => ({ params: Promise.resolve({ id: project.id }) });
  async function projectFixture() {
    const project = await createProject({ title: 'Local edit fixture' }, owner.userId), generationId = crypto.randomUUID(), assetId = crypto.randomUUID();
    await db.prepare("INSERT INTO generations (id, project_id, status, prompt, created_at) VALUES (?, ?, 'complete', '', ?)").bind(generationId, project.id, new Date().toISOString()).run();
    const key = `projects/${project.id}/source.png`; await files.put(key, original, { httpMetadata: { contentType: 'image/png' } });
    await db.prepare("INSERT INTO assets (id,project_id,generation_id,kind,angle,r2_key,filename,mime_type,size,created_at) VALUES (?,?,?,'generated','Living · Main',?,'source.png','image/png',?,?)").bind(assetId, project.id, generationId, key, original.length, new Date().toISOString()).run();
    await db.prepare("UPDATE projects SET status = 'complete', active_step = 4, latest_generation_id = ? WHERE id = ?").bind(generationId, project.id).run();
    await db.prepare('UPDATE project_entitlements SET generation_budget_total = 8 WHERE project_id = ?').bind(project.id).run();
    return { project: await getProject(project.id, project.accessToken), assetId, generationId, key };
  }
  const used = async (project) => (await db.prepare('SELECT generation_budget_used AS used FROM project_entitlements WHERE project_id = ?').bind(project.id).first()).used;
  async function upload(project, content = mask) {
    const response = await uploadRoute.POST(request(project, 'uploads', { body: { purpose: 'edit_mask', files: [{ name: 'mask.png', type: 'image/png', size: content.length, sha256: await sha256Bytes(content) }] } }), context(project));
    assert.equal(response.status, 200); const session = await response.json(); assert.equal(session.transport, 'local');
    const url = new URL(session.uploads[0].url, base);
    const uploaded = await bytesRoute.PUT(new Request(url, { method: 'PUT', headers: { origin: base, cookie: `fangcun-session=${owner.session}`, 'x-project-token': project.accessToken }, body: content }), { params: Promise.resolve({ id: project.id, batchId: session.batchId }) });
    assert.equal(uploaded.status, 204); return session.batchId;
  }
  const enqueue = (f, batchId, overrides = {}) => editRoute.POST(request(f.project, 'edit', { body: { batchId, assetId: f.assetId, instruction: 'Change only the selected area', ...overrides } }), context(f.project));

  await t.test('original dimensions are private and do not depend on the preview dimensions', async () => {
    const f = await projectFixture();
    for (const [identity, status] of [[null, 401], [other, 404], [owner, 200]]) {
      const response = await editRoute.GET(request(f.project, `edit?assetId=${f.assetId}`, { method: 'GET', identity }), context(f.project)); assert.equal(response.status, status);
      if (status === 200) assert.deepEqual(await response.json(), { width: 8, height: 4 });
    }
  });
  await t.test('duplicate submit reserves once; output keeps parent version and outside pixels', async () => {
    const f = await projectFixture(), batchId = await upload(f.project);
    assert.equal((await editRoute.POST(request(f.project, 'edit', { identity: other, body: { batchId, assetId: f.assetId, instruction: 'Forbidden request' } }), context(f.project))).status, 404);
    const response = await enqueue(f, batchId); assert.equal(response.status, 202, await response.clone().text());
    const result = await response.json(), replay = await enqueue(f, batchId); assert.equal((await replay.json()).job.id, result.job.id); assert.equal(await used(f.project), 1);
    const state = JSON.parse((await db.prepare('SELECT state FROM generation_dispatch WHERE job_id = ?').bind(result.job.id).first()).state);
    assert.equal(JSON.stringify(state).includes(f.project.accessToken), false);
    assert.match(state.maskKey, /^generation-inputs\//); assert.ok(await files.head(state.maskKey));
    let calls = 0;
    const executor = createLocalEditExecutor(db, files, () => ({ images: { async edit(input) { calls++; assert.equal(input.model, 'gpt-image-2'); assert.equal(input.mask.type, 'image/png'); assert.equal(input.size, '8x4'); return { data: [{ b64_json: Buffer.from(changed).toString('base64') }] }; } } }));
    const queue = new GenerationQueue(db, files); await queue.runOne(executor); assert.equal((await queue.runOne(executor)).complete, true); assert.equal(calls, 1);
    const edited = await db.prepare("SELECT * FROM assets WHERE project_id = ? AND filename = 'local-edit.png'").bind(f.project.id).first(); assert.ok(edited); assert.equal(edited.generation_id, f.generationId);
    const decoded = await decodePng(new Uint8Array(await (await files.get(edited.r2_key)).arrayBuffer()));
    for (let pixel = 0; pixel < 32; pixel++) assert.deepEqual(decoded.pixels.slice(pixel * 4, pixel * 4 + 4), (maskPixels[pixel * 4 + 3] === 0 ? changedPixels : originalPixels).slice(pixel * 4, pixel * 4 + 4));
    const project = await getProject(f.project.id, f.project.accessToken); assert.equal(project.latestGenerationId, f.generationId); assert.equal(project.status, 'complete');
    const latest = await latestRoute.GET(request(f.project, 'jobs/latest', { method: 'GET' }), context(f.project)); const job = (await latest.json()).job;
    assert.equal(job.kind, 'local_edit'); assert.equal(job.completedCount, 1); assert.equal(job.totalCount, 1);
    assert.equal((await db.prepare('SELECT kind FROM project_versions WHERE id = ?').bind(result.job.id).first()).kind, 'local_edit');
  });
  await t.test('invalid usage protection keeps an edit upload reusable without credits, input copies or new jobs',async()=>{
    const f=await projectFixture(),batchId=await upload(f.project),names=['DAILY_GENERATION_COST_LIMIT','USER_DAILY_GENERATION_LIMIT'];
    const saved=Object.fromEntries(names.map(name=>[name,process.env[name]]));
    const batch=await db.prepare('SELECT * FROM upload_batches WHERE id = ?').bind(batchId).first();
    try {
      Object.assign(process.env,{DAILY_GENERATION_COST_LIMIT:'500',USER_DAILY_GENERATION_LIMIT:'80'});
      for(const key of names)for(const value of ['0','invalid','1.5','100001']){
        process.env[key]=value;const response=await enqueue(f,batchId);assert.equal(response.status,503);
        const body=await response.json();assert.equal(body.code,'generation_limits_unavailable');assert.equal(body.charged,false);
        assert.equal(await used(f.project),0);assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM generation_inputs WHERE project_id = ?').bind(f.project.id).first()).count,0);
        assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM generation_jobs WHERE project_id = ?').bind(f.project.id).first()).count,0);
        assert.deepEqual(await db.prepare('SELECT * FROM upload_batches WHERE id = ?').bind(batchId).first(),batch);
        process.env[key]=key==='DAILY_GENERATION_COST_LIMIT'?'500':'80';
      }
      assert.equal((await enqueue(f,batchId)).status,202);assert.equal(await used(f.project),1,'the same mask can queue after configuration is corrected');
      // Finish this accepted fixture through the real executor with a fake
      // response, so later tests do not claim its still-active global job.
      let calls=0;
      const executor=createLocalEditExecutor(db,files,()=>({images:{async edit(){calls++;return{data:[{b64_json:Buffer.from(changed).toString('base64')}]};}}}));
      const queue=new GenerationQueue(db,files);await queue.runOne(executor);assert.equal((await queue.runOne(executor)).complete,true);assert.equal(calls,1);
    }finally{for(const name of names){if(saved[name]===undefined)delete process.env[name];else process.env[name]=saved[name];}}
  });
  await t.test('wrong-sized or empty selections are rejected before credit reservation', async () => {
    for (const content of [await encodePng(4, 4, new Uint8Array(4 * 4 * 4)), await encodePng(8, 4, new Uint8Array(8 * 4 * 4).fill(255))]) {
      const f = await projectFixture(), batchId = await upload(f.project, content), response = await enqueue(f, batchId);
      assert.equal(response.status, 422); assert.equal(await used(f.project), 0);
      assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM generation_inputs WHERE project_id = ?').bind(f.project.id).first()).count, 0);
    }
  });
  await t.test('saved model response resumes after a commit failure without a second provider call', async () => {
    const f = await projectFixture(), batchId = await upload(f.project), response = await enqueue(f, batchId); assert.equal(response.status, 202);
    let now = Date.now() + 1, calls = 0;
    const queue = new GenerationQueue(db, files, () => now), executor = createLocalEditExecutor(db, files, () => ({ images: { async edit() { calls++; return { data: [{ b64_json: Buffer.from(changed).toString('base64') }] }; } } }));
    await db.prepare("CREATE TRIGGER fail_edit_commit BEFORE UPDATE OF revision ON generation_dispatch BEGIN SELECT RAISE(ABORT,'fixture commit lost'); END").run();
    await assert.rejects(queue.runOne(executor)); await db.prepare('DROP TRIGGER fail_edit_commit').run();
    now += STEP_LEASE_MS + 1; assert.equal((await queue.runOne(executor)).recovered, true); assert.equal((await queue.runOne(executor)).complete, true);
    assert.equal(calls, 1); assert.equal(await used(f.project), 1);
  });
  await t.test('changed output dimensions fail safely and return the one reserved credit', async () => {
    const f = await projectFixture(), batchId = await upload(f.project); assert.equal((await enqueue(f, batchId)).status, 202);
    const wrong = await encodePng(4, 4, new Uint8Array(4 * 4 * 4)), queue = new GenerationQueue(db, files), executor = createLocalEditExecutor(db, files, () => ({ images: { async edit() { return { data: [{ b64_json: Buffer.from(wrong).toString('base64') }] }; } } }));
    await queue.runOne(executor); assert.equal((await queue.runOne(executor)).failed, true); assert.equal(await used(f.project), 0);
    const project = await getProject(f.project.id, f.project.accessToken); assert.equal(project.status, 'complete'); assert.equal(project.latestGenerationId, f.generationId);
    assert.deepEqual(new Uint8Array(await (await files.get(f.key)).arrayBuffer()), original);
  });
  await t.test('product references are project-owned and copied before background execution', async () => {
    const f = await projectFixture(), referenceId = crypto.randomUUID(), referenceKey = `projects/${f.project.id}/reference.png`;
    await files.put(referenceKey, changed);
    await db.prepare("INSERT INTO assets (id, project_id, kind, r2_key, filename, mime_type, size, created_at) VALUES (?, ?, 'appliance', ?, 'product.png', 'image/png', ?, ?)").bind(referenceId, f.project.id, referenceKey, changed.length, new Date().toISOString()).run();
    const batchId = await upload(f.project); assert.equal((await enqueue(f, batchId, { referenceAssetId: referenceId })).status, 202);
    await files.delete(referenceKey);
    let calls = 0;
    const executor = createLocalEditExecutor(db, files, () => ({ images: { async edit(input) {
      calls++; assert.equal(input.image.length, 2); assert.equal(input.image[1].name, 'product-reference.png'); assert.deepEqual(new Uint8Array(await input.image[1].arrayBuffer()), changed);
      return { data: [{ b64_json: Buffer.from(changed).toString('base64') }] };
    } } }));
    const queue = new GenerationQueue(db, files); await queue.runOne(executor); assert.equal((await queue.runOne(executor)).complete, true); assert.equal(calls, 1);
    const differentProject = await projectFixture(), wrongBatch = await upload(differentProject.project);
    assert.equal((await enqueue(differentProject, wrongBatch, { referenceAssetId: referenceId })).status, 422); assert.equal(await used(differentProject.project), 0);
  });
  await t.test('account deletion removes copied edit inputs without touching another owner', async () => {
    const mine = await db.prepare('SELECT object_key FROM generation_inputs').all(); assert.ok(mine.results.length > 0);
    const otherProject = await createProject({ title: 'Other account fixture' }, other.userId);
    const key = 'generation-inputs/other-owner-fixture/source.png'; await files.put(key, original);
    await db.prepare('INSERT INTO generation_inputs (object_key,job_id,project_id,created_at) VALUES (?,?,?,?)').bind(key, 'other-job', otherProject.id, Date.now()).run();
    const account = await import('../app/api/account/route.ts');
    const response = await account.DELETE(new Request(`${base}/api/account`, { method: 'DELETE', headers: { origin: base, cookie: `fangcun-session=${owner.session}`, 'content-type': 'application/json' }, body: JSON.stringify({ confirmation: '永久删除', accountId:owner.userId }) }));
    assert.equal(response.status, 200, await response.clone().text());
    for (const row of mine.results) assert.equal(await files.head(row.object_key), null);
    assert.ok(await files.head(key));
  });
});
