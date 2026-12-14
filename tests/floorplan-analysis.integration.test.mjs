import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { issueLoginLink, consumeLoginLink, randomToken, ensureAuthSchema } from '../lib/email-auth-store.ts';
import { floorplanAnalysisError } from '../lib/floorplan-analysis-policy.ts';
import { analysisUsageLimits, reserveAnalysisUsage, purgeAnalysisUsage } from '../lib/floorplan-analysis-usage.ts';

test('floor-plan analysis: real auth and atomic stale-result protection, fake provider only', async (t) => {
  const directory = process.env.FANGCUN_VERIFICATION_DIR;
  assert.ok(directory && path.dirname(path.resolve(directory)) === path.resolve(tmpdir()) && path.basename(directory).startsWith('fangcun-vercel-integration-'));
  Object.assign(process.env, { NODE_ENV: 'development', FANGCUN_LOCAL_STORAGE: '1', FANGCUN_LOCAL_DATA_DIR: directory, TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: '', PUBLIC_AUTH_MODE: 'email', NEXT_PUBLIC_SITE_URL: 'http://127.0.0.1:3013', OPENAI_API_KEY: 'sk_fixture_no_network', OPENAI_BASE_URL: 'http://127.0.0.1:9/fixture', VERCEL: '' });
  const budgetEnvironment = { ANALYSIS_PLATFORM_DAILY_LIMIT: '10000', ANALYSIS_USER_DAILY_LIMIT: '1000', ANALYSIS_PROJECT_DAILY_LIMIT: '100' };
  Object.assign(process.env, budgetEnvironment);
  const { ensureSchema, getBindings } = await import('../db/index.ts');
  const { createProject, getProject, saveProjectDesign } = await import('../lib/project-store.ts');
  const route = await import('../app/api/projects/[id]/analyze/route.ts');
  await ensureSchema(); const { db, files } = getBindings(); await ensureAuthSchema(db);
  async function identity(email) { const nonce = randomToken(), token = await issueLoginLink(db, email, nonce, '/en/studio'); return consumeLoginLink(db, token, nonce); }
  const owner = await identity('plan-owner@example.test'), other = await identity('plan-other@example.test');
  const context = (project) => ({ params: Promise.resolve({ id: project.id }) });
  const request = (project, identity = owner) => new Request(`${process.env.NEXT_PUBLIC_SITE_URL}/api/projects/${project.id}/analyze`, { method: 'POST', headers: { origin: process.env.NEXT_PUBLIC_SITE_URL, 'x-project-token': project.accessToken, ...(identity ? { cookie: `fangcun-session=${identity.session}` } : {}) } });
  const room = (id, name) => ({ id, name, kind: 'living', x: 10, y: 10, width: 60, height: 60, confidence: 1, source: 'manual', reviewed: true });
  async function fixture(identity = owner) {
    const project = await createProject({ title: 'Plan race fixture' }, identity.userId), assetId = crypto.randomUUID(), key = `projects/${project.id}/plan.png`;
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXsAAAAASUVORK5CYII=', 'base64');
    await files.put(key, bytes, { httpMetadata: { contentType: 'image/png' } });
    await db.prepare("INSERT INTO assets (id,project_id,kind,r2_key,filename,mime_type,size,created_at) VALUES (?,?,'floorplan',?,'plan.png','image/png',?,?)").bind(assetId, project.id, key, bytes.length, new Date().toISOString()).run();
    await db.prepare('UPDATE projects SET source_asset_id = ? WHERE id = ?').bind(assetId, project.id).run();
    await saveProjectDesign(project.id, project.accessToken, { rooms: [room('original', 'Original room')] }, identity.userId);
    return getProject(project.id, project.accessToken, { ownerUserId: identity.userId });
  }
  const modelResult = (suitable = true) => ({ assessment: { documentType: suitable ? 'floorplan' : 'ceiling_plan', suitableForRoomExtraction: suitable, confidence: 95, evidence: ['Visible wall boundaries'], recommendedAction: 'Check each room.' }, geometry: { planWidthMm: 9000, planDepthMm: 8000, boundsX: 0, boundsY: 0, boundsWidth: 100, boundsHeight: 100 }, rooms: suitable ? [{ ...room('ignored', 'Recognized room'), source: 'ai', reviewed: false }] : [], notes: 'Check boundaries.' });
  const success = (result = modelResult()) => Response.json({ output: [{ content: [{ text: JSON.stringify(result) }] }] });
  const originalFetch = globalThis.fetch;
  let calls = 0, provider = () => success(), lastBody;
  globalThis.fetch = async (url, options) => { assert.equal(url, 'http://127.0.0.1:9/fixture/responses'); calls++; const body = JSON.parse(options.body); lastBody = body; assert.equal(body.model, 'gpt-5.4'); assert.equal(body.store, false); return provider(); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const invoke = (project, identity) => route.POST(request(project, identity), context(project));
  const current = (project) => getProject(project.id, project.accessToken, { ownerUserId: owner.userId });
  async function pending(project) {
    let resolve, entered;
    const reached = new Promise((done) => { entered = done; });
    provider = () => { entered(); return new Promise((done) => { resolve = done; }); };
    const response = invoke(project); await reached;
    return { response, finish: (value = success()) => resolve(value) };
  }

  await t.test('unauthenticated and other-account requests cannot call the provider', async () => {
    const p = await fixture(), before = calls;
    assert.equal((await invoke(p, null)).status, 401);
    assert.equal((await invoke(p, other)).status, 404);
    assert.equal(calls, before);
  });
  await t.test('generation-in-progress and missing service configuration fail before a model call', async () => {
    const p = await fixture(), before = calls;
    await db.prepare("UPDATE projects SET status = 'generating' WHERE id = ?").bind(p.id).run();
    const busy = await invoke(p); assert.equal(busy.status, 409); assert.equal((await busy.json()).canContinueManually, false);
    await db.prepare("UPDATE projects SET status = 'draft' WHERE id = ?").bind(p.id).run();
    const key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = '';
    try {
      const unavailable = await invoke(p); assert.equal(unavailable.status, 503);
      const body = await unavailable.json(); assert.equal(body.code, 'analysis_not_configured'); assert.equal(body.canContinueManually, true); assert.equal(body.retryable, false);
    } finally { process.env.OPENAI_API_KEY = key; }
    assert.equal(calls, before);
  });
  await t.test('recognized rooms and completed analysis commit together without generation debit', async () => {
    provider = () => success(); const p = await fixture();
    const response = await invoke(p); assert.equal(response.status, 200, await response.clone().text());
    const next = await current(p); assert.equal(next.design.rooms[0].name, 'Recognized room'); assert.equal(next.design.rooms[0].reviewed, false);
    assert.equal((await db.prepare('SELECT status FROM floorplan_analyses WHERE project_id = ?').bind(p.id).first()).status, 'complete');
    assert.equal((await db.prepare('SELECT generation_budget_used FROM project_entitlements WHERE project_id = ?').bind(p.id).first()).generation_budget_used, 0);
  });
  await t.test('concurrent submissions make one provider call, not two', async () => {
    const p = await fixture(), before = calls, held = await pending(p);
    const duplicate = await invoke(p); assert.equal(duplicate.status, 409); assert.equal((await duplicate.json()).code, 'analysis_in_progress');
    assert.equal(calls, before + 1); held.finish(); assert.equal((await held.response).status, 200);
  });
  await t.test('expired recognition is fenced before a new attempt begins', async () => {
    const p = await fixture(), held = await pending(p);
    await db.prepare('UPDATE floorplan_analyses SET updated_at = ? WHERE project_id = ?').bind(new Date(Date.now() - 180000).toISOString(), p.id).run();
    provider = () => success();
    assert.equal((await invoke(p)).status, 200);
    held.finish(); assert.equal((await held.response).status, 409);
    const results = await db.prepare('SELECT status FROM floorplan_analyses WHERE project_id = ?').bind(p.id).all();
    assert.equal(results.results.filter((item) => item.status === 'complete').length, 1);
    assert.equal(results.results.filter((item) => item.status === 'running').length, 0);
  });
  await t.test('a manual edit during recognition wins; delayed result is rejected atomically', async () => {
    const p = await fixture(), held = await pending(p);
    await saveProjectDesign(p.id, p.accessToken, { rooms: [room('new-manual', 'Keep manual room')] }, owner.userId);
    const revised = await current(p); assert.notEqual(revised.updatedAt, p.updatedAt);
    held.finish(); const response = await held.response; assert.equal(response.status, 409, await response.clone().text());
    assert.equal((await response.json()).code, 'analysis_project_changed');
    assert.equal((await current(p)).design.rooms[0].name, 'Keep manual room');
    assert.equal((await db.prepare('SELECT status FROM floorplan_analyses WHERE project_id = ?').bind(p.id).first()).status, 'failed');
  });
  await t.test('source replacement alone also invalidates the old result', async () => {
    const p = await fixture(), held = await pending(p);
    await db.prepare('UPDATE projects SET source_asset_id = ? WHERE id = ?').bind('new-source', p.id).run();
    held.finish(); assert.equal((await held.response).status, 409);
    assert.equal((await current(p)).design.rooms[0].name, 'Original room');
  });
  await t.test('structural snapshot protects edits even when timestamps coincide', async () => {
    const p = await fixture(), held = await pending(p);
    await saveProjectDesign(p.id, p.accessToken, { rooms: [room('same-time', 'Same-time edit')] }, owner.userId);
    await db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').bind(p.updatedAt, p.id).run();
    held.finish(); assert.equal((await held.response).status, 409);
    assert.equal((await current(p)).design.rooms[0].name, 'Same-time edit');
  });
  await t.test('rejected document keeps prior rooms and saves only its assessment', async () => {
    const p = await fixture(); provider = () => success(modelResult(false));
    const response = await invoke(p); assert.equal(response.status, 422);
    const next = await current(p); assert.equal(next.design.rooms[0].name, 'Original room'); assert.equal(next.design.floorplanAssessment.documentType, 'ceiling_plan');
  });
  await t.test('archive during recognition never recreates or changes the project', async () => {
    const p = await fixture(), held = await pending(p);
    await db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').bind(new Date().toISOString(), p.id).run();
    held.finish(); assert.equal((await held.response).status, 409); assert.equal(await current(p), null);
    assert.equal(JSON.parse((await db.prepare('SELECT rooms FROM project_designs WHERE project_id = ?').bind(p.id).first()).rooms)[0].name, 'Original room');
  });
  await t.test('archive after the design pre-read is still fenced by the write transaction', async () => {
    const p = await fixture(); provider = () => success();
    const batch = db.batch; let injected = false;
    db.batch = async (statements) => {
      if (statements[0]?.sql.includes('INSERT INTO floorplan_analyses')) {
        injected = true;
        await db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').bind(new Date().toISOString(), p.id).run();
      }
      return batch(statements);
    };
    try {
      const response = await invoke(p); assert.equal(response.status, 409); assert.equal(injected, true);
      assert.equal(await current(p), null);
      assert.equal(JSON.parse((await db.prepare('SELECT rooms FROM project_designs WHERE project_id = ?').bind(p.id).first()).rooms)[0].name, 'Original room');
    } finally { db.batch = batch; }
  });
  await t.test('unknown provider failure does not leak private diagnostic text', async () => {
    const p = await fixture(); provider = () => Response.json({ error: { message: 'private-provider-detail secret-fixture-only' } }, { status: 500 });
    const response = await invoke(p); assert.equal(response.status, 502); assert.doesNotMatch(await response.text(), /secret-fixture|private-provider/);
    assert.equal((await current(p)).design.rooms[0].name, 'Original room');
  });
  await t.test('a design write failure rolls back the analysis-complete record', async () => {
    const p = await fixture(); provider = () => success();
    await db.prepare(`CREATE TRIGGER fixture_block_analysis_design BEFORE UPDATE ON project_designs WHEN NEW.project_id = '${p.id}' BEGIN SELECT RAISE(ABORT, 'fixture database write failure'); END`).run();
    try {
      const response = await invoke(p); assert.equal(response.status, 502);
      assert.equal((await current(p)).design.rooms[0].name, 'Original room');
      assert.equal((await db.prepare('SELECT status FROM floorplan_analyses WHERE project_id = ?').bind(p.id).first()).status, 'failed');
    } finally { await db.prepare('DROP TRIGGER fixture_block_analysis_design').run(); }
  });
  await t.test('quota/spend errors are non-retryable, unlike transient throttling', () => {
    for (const code of ['credit_balance_exhausted', 'insufficient_quota', 'organization_spend_limit_exceeded', 'project_spend_limit_exceeded', 'organization_usage_limit_exceeded']) assert.equal(floorplanAnalysisError({ status: 429, code }).retryable, false);
    assert.equal(floorplanAnalysisError({ status: 429 }).retryable, true);
    assert.equal(floorplanAnalysisError({ status: 401 }).retryable, false);
  });
  await t.test('English recognition sends explicit shared-room and output-language constraints', async () => {
    const p = await fixture(), result = modelResult();
    result.rooms[0].kind = 'studio_kitchen'; result.rooms[0].name = 'Studio living and sleeping with kitchenette'; provider = () => success(result);
    const input = request(p); input.headers.set('x-fangcun-locale', 'en');
    const response = await route.POST(input, context(p)); assert.equal(response.status, 200);
    const text = JSON.stringify(lastBody.input); assert.match(text, /studio_kitchen/); assert.match(text, /English/);
    assert.equal((await current(p)).design.rooms[0].name, result.rooms[0].name);
  });
  await t.test('a two-room studio can freeze and queue the native home flow without splitting its polygon', async () => {
    const p = await fixture(), before = calls;
    const rooms = [{ ...room('studio', 'Studio with kitchenette'), kind: 'studio_kitchen', x: 0, y: 0, width: 75, height: 100 }, { ...room('bath', 'Bathroom'), kind: 'bathroom', x: 75, y: 0, width: 25, height: 100 }];
    await saveProjectDesign(p.id, p.accessToken, { rooms, selectedRoomId: 'studio', geometry: { planWidthMm: 10000, planDepthMm: 8000, boundsX: 0, boundsY: 0, boundsWidth: 100, boundsHeight: 100, dimensionSource: 'manual' } }, owner.userId);
    const lock = await import('../app/api/projects/[id]/lock/route.ts'), generate = await import('../app/api/projects/[id]/generate/route.ts');
    const locked = await lock.POST(request(p), context(p)); assert.equal(locked.status, 200, await locked.clone().text());
    const lockedProject = (await locked.json()).project; assert.equal(lockedProject.design.rooms.length, 2); assert.equal(lockedProject.design.structureLock.cameraPlan.length, 6);
    const enabled = process.env.GENERATION_WORKER_ENABLED, secret = process.env.CRON_SECRET;
    process.env.GENERATION_WORKER_ENABLED = 'true'; process.env.CRON_SECRET = 'fixture_shared_cron_secret_at_least_32_characters';
    try {
      const generationRequest = new Request(`${process.env.NEXT_PUBLIC_SITE_URL}/api/projects/${p.id}/generate`, { method: 'POST', headers: request(p).headers });
      generationRequest.headers.set('x-fangcun-locale', 'en');
      const queued = await generate.POST(generationRequest, context(p)); assert.equal(queued.status, 202, await queued.clone().text());
      const job = (await queued.json()).job, dispatch = await db.prepare('SELECT state FROM generation_dispatch WHERE job_id = ?').bind(job.id).first();
      const state = JSON.parse(dispatch.state); assert.equal(state.targets.length, 6); assert.equal(new Set(state.targets.map((target) => target.room.id)).size, 2); assert.equal(state.project.design.rooms.length, 2); assert.equal(state.outputLocale, 'en');
      assert.equal(calls, before, 'queueing does not start a real provider request');
    } finally { if (enabled === undefined) delete process.env.GENERATION_WORKER_ENABLED; else process.env.GENERATION_WORKER_ENABLED = enabled; if (secret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = secret; }
  });

  await t.test('invalid generation protection blocks new tasks and pauses native cron without altering a saved checkpoint',async()=>{
    const names=['GENERATION_WORKER_ENABLED','CRON_SECRET','DAILY_GENERATION_COST_LIMIT','USER_DAILY_GENERATION_LIMIT','ADMIN_EMAILS'];
    const saved=Object.fromEntries(names.map(name=>[name,process.env[name]])),before=calls;
    try {
      Object.assign(process.env,{GENERATION_WORKER_ENABLED:'true',CRON_SECRET:'fixture_usage_secret_at_least_32_characters',DAILY_GENERATION_COST_LIMIT:'500',USER_DAILY_GENERATION_LIMIT:'80',ADMIN_EMAILS:'plan-owner@example.test'});
      const p=await fixture();
      const rooms=[{...room('studio','Studio with kitchenette'),kind:'studio_kitchen',x:0,y:0,width:75,height:100},{...room('bath','Bathroom'),kind:'bathroom',x:75,y:0,width:25,height:100}];
      await saveProjectDesign(p.id,p.accessToken,{rooms,selectedRoomId:'studio',geometry:{planWidthMm:10000,planDepthMm:8000,boundsX:0,boundsY:0,boundsWidth:100,boundsHeight:100,dimensionSource:'manual'}},owner.userId);
      const lock=await import('../app/api/projects/[id]/lock/route.ts'),generate=await import('../app/api/projects/[id]/generate/route.ts'),tick=await import('../app/api/internal/generation/tick/route.ts'),ops=await import('../app/api/ops/summary/route.ts');
      assert.equal((await lock.POST(request(p),context(p))).status,200);
      const submit=()=>generate.POST(new Request(`${process.env.NEXT_PUBLIC_SITE_URL}/api/projects/${p.id}/generate`,{method:'POST',headers:request(p).headers}),context(p));
      const cron=()=>tick.GET(new Request('http://localhost/api/internal/generation/tick',{headers:{authorization:`Bearer ${process.env.CRON_SECRET}`}}));
      const used=async()=>(await db.prepare('SELECT generation_budget_used AS used FROM project_entitlements WHERE project_id = ?').bind(p.id).first()).used;
      assert.equal((await tick.GET(new Request('http://localhost/api/internal/generation/tick'))).status,401);
      for(const key of ['DAILY_GENERATION_COST_LIMIT','USER_DAILY_GENERATION_LIMIT'])for(const value of ['0','typo','1.5','100001','-5']){
        process.env[key]=value;
        const response=await submit();assert.equal(response.status,503);assert.equal(response.headers.get('cache-control'),'no-store');
        const body=await response.json();assert.equal(body.code,'generation_limits_unavailable');assert.equal(body.charged,false);
        assert.equal(await used(),0);assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM generation_jobs WHERE project_id = ?').bind(p.id).first()).count,0);
        process.env[key]=key==='DAILY_GENERATION_COST_LIMIT'?'500':'80';
      }
      const queued=await submit();assert.equal(queued.status,202);const job=(await queued.json()).job;assert.equal(await used(),1);
      const latest=await import('../app/api/projects/[id]/jobs/latest/route.ts');
      const checkpoint=await db.prepare('SELECT * FROM generation_dispatch WHERE job_id = ?').bind(job.id).first();
      for(const key of ['DAILY_GENERATION_COST_LIMIT','USER_DAILY_GENERATION_LIMIT']){
        process.env[key]='0';
        const response=await cron();assert.equal(response.status,503);assert.equal((await response.json()).code,'generation_limits_unavailable');
        const observed=await latest.GET(new Request(`http://localhost/api/projects/${p.id}/jobs/latest`,{headers:request(p).headers}),context(p));
        assert.equal(observed.headers.get('cache-control'),'no-store');const snapshot=(await observed.json()).job;assert.equal(snapshot.id,job.id);assert.equal(snapshot.status,'queued');assert.equal(snapshot.pauseReason,'usage_protection');
        assert.deepEqual(await db.prepare('SELECT * FROM generation_dispatch WHERE job_id = ?').bind(job.id).first(),checkpoint);
        assert.equal(await used(),1);
        const operation=await ops.GET(new Request('http://localhost/api/ops/summary',{headers:request(p).headers}));assert.equal(operation.status,200);
        const summary=await operation.json();assert.equal(summary.readiness.dailyLimit,null);assert.ok(summary.alerts.some(item=>item.includes('生成用量保护配置无效')));
        process.env[key]=key==='DAILY_GENERATION_COST_LIMIT'?'500':'80';
      }
      const resumed=await submit();assert.equal(resumed.status,202);assert.equal((await resumed.json()).job.id,job.id);assert.equal(await used(),1,'correcting configuration must reuse the saved task without a second debit');
      assert.equal((await (await latest.GET(new Request(`http://localhost/api/projects/${p.id}/jobs/latest`,{headers:request(p).headers}),context(p))).json()).job.pauseReason,null);
      assert.equal(calls,before,'no model is called by blocked admission, cron or read-only recovery');
    }finally{for(const name of names){if(saved[name]===undefined)delete process.env[name];else process.env[name]=saved[name];}}
  });

  await t.test('completed-copy housekeeping is secret-gated and independent of paid generation', async () => {
    const cleanup = await import('../app/api/internal/generation/cleanup/route.ts');
    const names=['GENERATION_TEMP_CLEANUP_ENABLED','GENERATION_WORKER_ENABLED','OPENAI_API_KEY','CRON_SECRET'];
    const saved=Object.fromEntries(names.map(name=>[name,process.env[name]])),before=calls;
    try {
      process.env.CRON_SECRET='fixture_cleanup_secret_at_least_32_characters';process.env.GENERATION_TEMP_CLEANUP_ENABLED='false';
      assert.equal((await cleanup.GET(new Request('http://localhost/api/internal/generation/cleanup'))).status,401);
      const authorized=()=>new Request('http://localhost/api/internal/generation/cleanup',{headers:{authorization:`Bearer ${process.env.CRON_SECRET}`}});
      assert.equal((await cleanup.GET(authorized())).status,503);
      process.env.GENERATION_TEMP_CLEANUP_ENABLED='true';process.env.GENERATION_WORKER_ENABLED='false';process.env.OPENAI_API_KEY='';
      const response=await cleanup.GET(authorized());assert.equal(response.status,200);assert.equal((await response.json()).processed,false);
      assert.equal(calls,before,'housekeeping cannot request a model');
    } finally {for(const name of names){if(saved[name]===undefined)delete process.env[name];else process.env[name]=saved[name];}}
  });
  await t.test('project cap stops the next request before the provider and preserves rooms', async () => {
    const p = await fixture(); process.env.ANALYSIS_PROJECT_DAILY_LIMIT = '1'; provider = () => success(); const before = calls;
    try {
      assert.equal((await invoke(p)).status, 200);
      const response = await invoke(p); assert.equal(response.status, 429); assert.equal((await response.json()).code, 'analysis_daily_limit');
      assert.ok(Number(response.headers.get('retry-after')) > 0); assert.equal(calls, before + 1);
      assert.equal((await current(p)).design.rooms[0].name, 'Recognized room');
    } finally { Object.assign(process.env, budgetEnvironment); }
  });
  await t.test('failed model requests still use the account cap across different projects', async () => {
    const user = await identity('budget-user@example.test'), p = await fixture(user), next = await fixture(user), before = calls;
    process.env.ANALYSIS_USER_DAILY_LIMIT = '1'; provider = () => Response.json({ error: { message: 'fixture failure' } }, { status: 500 });
    try {
      assert.equal((await invoke(p, user)).status, 502);
      const response = await invoke(next, user); assert.equal(response.status, 429); assert.equal(calls, before + 1);
    } finally { Object.assign(process.env, budgetEnvironment); }
  });
  await t.test('competing projects cannot exceed the global final available request', async () => {
    const p = await fixture(), next = await fixture(), before = calls, day = new Date().toISOString().slice(0, 10);
    const used = (await db.prepare('SELECT COUNT(*) AS used FROM floorplan_analysis_usage WHERE day = ?').bind(day).first()).used;
    process.env.ANALYSIS_PLATFORM_DAILY_LIMIT = String(used + 1); provider = () => success();
    try {
      const responses = await Promise.all([invoke(p), invoke(next)]);
      assert.deepEqual(responses.map((item) => item.status).sort(), [200, 429]); assert.equal(calls, before + 1);
      assert.equal((await db.prepare('SELECT COUNT(*) AS used FROM floorplan_analysis_usage WHERE day = ?').bind(day).first()).used, used + 1);
    } finally { Object.assign(process.env, budgetEnvironment); }
  });
  await t.test('invalid or paused protection never makes a provider request', async () => {
    const p = await fixture(), before = calls;
    for (const value of ['-1', '10001', 'not-a-number', '0']) {
      process.env.ANALYSIS_PLATFORM_DAILY_LIMIT = value;
      try { assert.equal((await invoke(p)).status, 503); } finally { Object.assign(process.env, budgetEnvironment); }
    }
    assert.equal(calls, before);
    assert.deepEqual(analysisUsageLimits({}), { platform: 100, user: 10, project: 5 });
  });
  await t.test('account deletion and re-registration cannot reset the same UTC-day cap', async () => {
    const email = 'returning-budget@example.test', user = await identity(email), p = await fixture(user), before = calls;
    process.env.ANALYSIS_USER_DAILY_LIMIT = '1'; provider = () => success();
    try {
      assert.equal((await invoke(p, user)).status, 200);
      const accountRoute = await import('../app/api/account/route.ts');
      const deleted = await accountRoute.DELETE(new Request(`${process.env.NEXT_PUBLIC_SITE_URL}/api/account`, { method: 'DELETE', headers: { origin: process.env.NEXT_PUBLIC_SITE_URL, cookie: `fangcun-session=${user.session}`, 'content-type': 'application/json' }, body: JSON.stringify({ confirmation: '永久删除', accountId:user.userId }) }));
      assert.equal(deleted.status, 200);
      const returning = await identity(email), next = await fixture(returning);
      assert.equal((await invoke(next, returning)).status, 429); assert.equal(calls, before + 1);
    } finally { Object.assign(process.env, budgetEnvironment); }
  });
  await t.test('unavailable usage storage fails closed before the provider request', async () => {
    const p = await fixture(), before = calls;
    await db.prepare("CREATE TRIGGER fixture_block_usage BEFORE INSERT ON floorplan_analysis_usage BEGIN SELECT RAISE(ABORT, 'fixture receipt storage unavailable'); END").run();
    try {
      const response = await invoke(p); assert.ok(response.status >= 500); assert.equal(calls, before);
      assert.doesNotMatch(await response.text(), /fixture receipt|SQLITE/);
    } finally { await db.prepare('DROP TRIGGER fixture_block_usage').run(); }
  });
  await t.test('authenticated cron prunes expired receipts while paid generation stays disabled', async () => {
    const cron = await import('../app/api/internal/generation/tick/route.ts');
    const secret = 'fixture_usage_cron_secret_at_least_32_characters'; process.env.CRON_SECRET = secret; process.env.GENERATION_WORKER_ENABLED = 'false';
    await db.prepare("INSERT INTO floorplan_analysis_usage (id,day,user_key,project_key,reserved_at,allowed) VALUES ('expired-receipt','2000-01-01','old-user','old-project',1,1)").run();
    const before = calls;
    assert.equal((await cron.GET(new Request('http://127.0.0.1:3013/api/internal/generation/tick'))).status, 401);
    assert.ok(await db.prepare("SELECT id FROM floorplan_analysis_usage WHERE id = 'expired-receipt'").first());
    assert.equal((await cron.GET(new Request('http://127.0.0.1:3013/api/internal/generation/tick', { headers: { authorization: `Bearer ${secret}` } }))).status, 503);
    assert.equal(await db.prepare("SELECT id FROM floorplan_analysis_usage WHERE id = 'expired-receipt'").first(), null); assert.equal(calls, before);
  });
  await t.test('daily reservations are idempotent, reset at UTC midnight, and have bounded retention', async () => {
    const limits = { platform: 10000, user: 1, project: 1 }, now = Date.parse('2030-01-01T23:59:59Z');
    const input = { analysisId: crypto.randomUUID(), userId: 'raw-test-user', projectId: 'raw-test-project', limits };
    assert.equal((await reserveAnalysisUsage(db, input, now)).created, true);
    assert.equal((await reserveAnalysisUsage(db, input, now)).created, false);
    await assert.rejects(reserveAnalysisUsage(db, { ...input, analysisId: crypto.randomUUID() }, now), (error) => error.code === 'analysis_daily_limit' && error.retryAfter === 1);
    assert.equal((await reserveAnalysisUsage(db, { ...input, analysisId: crypto.randomUUID() }, now + 1000)).created, true);
    const rows = await db.prepare('SELECT * FROM floorplan_analysis_usage').all();
    assert.doesNotMatch(JSON.stringify(rows.results), /raw-test-user|raw-test-project/);
    await purgeAnalysisUsage(db, Date.parse('2030-01-05T00:00:00Z'));
    assert.equal((await db.prepare('SELECT COUNT(*) AS used FROM floorplan_analysis_usage').first()).used, 0);
  });
});
