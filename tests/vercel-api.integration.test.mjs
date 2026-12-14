import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import Stripe from 'stripe';
import { deflateSync } from 'node:zlib';
import { adaptDatabase } from '../lib/runtime/database.ts';
import { consumeLoginLink, issueLoginLink, randomToken } from '../lib/email-auth-store.ts';
import { sha256Bytes } from '../lib/upload-policy.ts';
import { createLocalFiles } from '../lib/runtime/local-files.ts';
import { recordPaymentReview } from '../lib/payment-reviews.ts';
import { CHECKOUT_POLICY_VERSION } from '../lib/checkout-consent.ts';
import { applyOrderPayment } from '../lib/payment-ledger.ts';
import { accountSnapshot,remainingProjectCredits } from '../lib/account-client.ts';

// A real Next server and isolated SQLite/files; no external mail, AI or payment.
test('Vercel runtime: email identity, project isolation, private upload and logout', { timeout: 90000 }, async (t) => {
  const directory = process.env.FANGCUN_VERIFICATION_DIR;
  assert.ok(directory && path.dirname(path.resolve(directory)) === path.resolve(tmpdir()) && path.basename(directory).startsWith('fangcun-vercel-integration-'), 'Run this fixture through npm run test:vercel-integration so cleanup occurs after native handles exit.');
  const base = 'http://127.0.0.1:3011';
  const root = fileURLToPath(new URL('../', import.meta.url));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../node_modules/next/dist/bin/next', import.meta.url)), 'dev', '--hostname', '127.0.0.1', '--port', '3011'], {
    cwd: root, windowsHide: true, stdio: 'ignore',
    env: { ...process.env, NODE_ENV: 'development', NEXT_TELEMETRY_DISABLED: '1', PUBLIC_AUTH_MODE: 'email', DEPLOYMENT_MARKET: 'global', FANGCUN_LOCAL_STORAGE: '1', FANGCUN_LOCAL_DATA_DIR: directory, TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: '', OPENAI_API_KEY: '', RESEND_API_KEY: '', NEXT_PUBLIC_SITE_URL: base, ADMIN_EMAILS: 'owner@example.test', STRIPE_SECRET_KEY: 'sk_test_http_fixture_only', STRIPE_WEBHOOK_SECRET: 'whsec_http_fixture_only', STRIPE_CHECKOUT_ENABLED: 'false', STRIPE_LIVE_ENABLED: 'false', STRIPE_PRICE_SINGLE_HOME: '', STRIPE_PRICE_LIFETIME: '', GENERATION_TEMP_CLEANUP_ENABLED: 'false', GENERATION_WORKER_ENABLED: 'false', CRON_SECRET: 'fixture_cron_secret_at_least_32_characters' },
  });
  let client;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 80; attempt++) {
      if (child.exitCode !== null) throw new Error(`Isolated Next server exited with ${child.exitCode}.`);
      try { ready = (await fetch(`${base}/api/auth/status`, { signal: AbortSignal.timeout(1000) })).ok; } catch { /* startup */ }
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.ok(ready, 'isolated Next server became ready');
    assert.equal((await fetch(`${base}/api/account`, { headers: { 'oai-authenticated-user-id': 'forged', 'x-fangcun-user-id': 'forged' } })).status, 401);
    assert.equal((await fetch(`${base}/api/auth/email/request`, { method: 'POST', headers: { origin: 'https://evil.test', 'content-type': 'application/json' }, body: JSON.stringify({ email: 'fake@example.test' }) })).status, 403);
    assert.equal((await fetch(`${base}/api/auth/email/request`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'fake@example.test' }) })).status, 503);

    // A well-formed, nonexistent session initializes the real app schema without
    // granting an identity. Test fixtures only then seed verified local sessions.
    await fetch(`${base}/api/account`, { headers: { cookie: `fangcun-session=${randomToken()}` } });
    client = createClient({ url: pathToFileURL(path.join(directory, 'fangcun.db')).href });
    const db = adaptDatabase(client);
    async function verifiedSession(email) {
      const nonce = randomToken(), token = await issueLoginLink(db, email, nonce, '/en/studio');
      return (await consumeLoginLink(db, token, nonce)).session;
    }
    const ownerSession = await verifiedSession('owner@example.test'), otherSession = await verifiedSession('other@example.test');
    const owner = { cookie: `fangcun-session=${ownerSession}`, origin: base, 'content-type': 'application/json' };
    const other = { cookie: `fangcun-session=${otherSession}`, origin: base };
    let project,supportId;
    await t.test('authenticated project is persisted and not readable by a different account', async () => {
      const created = await fetch(`${base}/api/projects`, { method: 'POST', headers: owner, body: JSON.stringify({ title: 'Isolated overseas regression', city: 'Test' }) });
      assert.equal(created.status, 201);
      project = (await created.json()).project;
      const url = `${base}/api/projects/${project.id}`;
      assert.equal((await fetch(url, { headers: { ...owner, 'x-project-token': project.accessToken } })).status, 200);
      assert.equal((await fetch(url, { headers: { ...other, 'x-project-token': project.accessToken } })).status, 404);
      const account = await (await fetch(`${base}/api/account`, { headers: other })).json();
      assert.equal(account.projects.length, 0);
      assert.equal((await fetch(`${base}/api/projects`, { method: 'POST', headers: { ...owner, origin: 'https://evil.test' }, body: JSON.stringify({ title: 'Denied' }) })).status, 401);
    });
    await t.test('account records and archive acknowledgements remain private and malformed delete/restore bodies are safe',async()=>{
      const response=await fetch(`${base}/api/account`,{headers:owner});assert.equal(response.headers.get('cache-control'),'no-store');
      const snapshot=await response.json();
      for(const accountId of [undefined,'different-logged-in-account']){
        const denied=await fetch(`${base}/api/account`,{method:'DELETE',headers:owner,body:JSON.stringify({confirmation:'永久删除',accountId})});
        assert.equal(denied.status,409);assert.equal((await denied.json()).code,'account_changed');
      }
      assert.equal((await (await fetch(`${base}/api/account`,{headers:owner})).json()).account.id,snapshot.account.id);
      const input={title:'Archive restoration fixture'};
      const created=await (await fetch(`${base}/api/projects`,{method:'POST',headers:owner,body:JSON.stringify(input)})).json();
      const url=`${base}/api/projects/${created.project.id}`;
      assert.equal((await fetch(`${base}/api/account`,{method:'DELETE',headers:owner,body:'null'})).status,400);
      assert.equal((await fetch(url,{method:'POST',headers:owner,body:'null'})).status,400);
      assert.equal((await fetch(url,{method:'DELETE',headers:other})).status,404);
      const archive=await fetch(url,{method:'DELETE',headers:owner});assert.equal(archive.status,200);assert.equal((await archive.json()).archived,true);
      const before=await (await fetch(`${base}/api/account`,{headers:owner})).json();assert.ok(before.archivedProjects.some(p=>p.id===created.project.id));assert.ok(!before.projects.some(p=>p.id===created.project.id));
      const restore=await fetch(url,{method:'POST',headers:owner,body:JSON.stringify({action:'restore'})});assert.equal(restore.status,200);assert.equal((await restore.json()).restored,true);
      const after=await (await fetch(`${base}/api/account`,{headers:owner})).json();assert.ok(after.projects.some(p=>p.id===created.project.id));
    });
    await t.test('policies have localized server content, distinct metadata, accessible anchors and safe unknown slugs',async()=>{
      const documents=[['privacy','Privacy policy','隐私政策'],['terms','Terms of service','用户协议'],['refund','Refund policy','退款说明'],['ai-disclaimer','AI concepts and building safety','AI 效果图与施工安全声明']];
      for(const [slug,en,zh] of documents)for(const language of ['en','zh']){
        const heading=language==='en'?en:zh;
        const response=await fetch(`${base}/${language}/legal/${slug}`,{headers:{cookie:`fangcun-locale=${language==='en'?'zh':'en'}`,'x-fangcun-ui-locale':language==='en'?'zh':'en'}});
        assert.equal(response.status,200);
        const html=await response.text();
        assert.ok(html.includes(`<h1>${heading}</h1>`),`${slug}/${language}: real initial heading, not serialized data only`);
        assert.ok(html.includes(`<title>${heading} | ${language==='en'?'Fangcun':'方寸'}</title>`));
        assert.ok(html.includes(`rel="canonical" href="${base}/${language}/legal/${slug}"`));
        const currentLink=[...html.matchAll(/<a\b[^>]*>/g)].find(([tag])=>tag.includes(`href="/${language}/legal/${slug}"`)&&tag.includes('aria-current="page"'));
        assert.ok(currentLink);
        assert.ok(html.includes('href="#policy-section-1"')&&html.includes('id="policy-section-1" tabindex="-1"'));
        assert.ok(html.includes('href="#policy-help"')&&html.includes(`href="/${language}/studio"`));
        assert.ok(html.includes(CHECKOUT_POLICY_VERSION));
        const sections=[...html.matchAll(/<section\b[^>]*>([\s\S]*?)<\/section>/g)].map(match=>match[1]).join(' ');
        assert.ok(sections.length>200);
        if(language==='en')assert.ok(!/[\u4e00-\u9fff]/.test(sections),`all ${slug} paragraphs must be English in initial HTML`);
      }
      for(const slug of ['constructor','__proto__','not-a-policy'])assert.equal((await fetch(`${base}/en/legal/${slug}`)).status,404);
    });
    await t.test('support receipts are private, idempotent and reflect operator closure without a refund',async()=>{
      assert.equal((await fetch(`${base}/api/support`)).status,401);
      assert.equal((await fetch(`${base}/api/support`,{method:'POST',headers:owner,body:'null'})).status,400);
      const input={projectId:project.id,category:'生成失败',message:'Private original <name> support text.',requestKey:crypto.randomUUID()};
      const response=await fetch(`${base}/api/support`,{method:'POST',headers:owner,body:JSON.stringify(input)});
      assert.equal(response.status,201);const saved=await response.json();supportId=saved.ticket.id;
      const replay=await fetch(`${base}/api/support`,{method:'POST',headers:owner,body:JSON.stringify(input)});
      assert.equal(replay.status,200);assert.equal((await replay.json()).ticket.id,supportId);
      assert.equal((await fetch(`${base}/api/support`,{method:'POST',headers:owner,body:JSON.stringify({...input,message:'changed description'})})).status,409);
      assert.equal((await fetch(`${base}/api/support`,{method:'POST',headers:other,body:JSON.stringify({...input,requestKey:crypto.randomUUID()})})).status,403);
      assert.deepEqual((await (await fetch(`${base}/api/support`,{headers:other})).json()).tickets,[]);
      assert.equal((await fetch(`${base}/api/support`,{method:'POST',headers:{...owner,origin:'https://evil.test'},body:JSON.stringify(input)})).status,401);
      assert.equal((await fetch(`${base}/api/ops/support/${supportId}/close`,{method:'POST',headers:other})).status,403);
      assert.equal((await fetch(`${base}/api/ops/support/${supportId}/close`,{method:'POST',headers:owner})).status,200);
      const history=await fetch(`${base}/api/support`,{headers:owner});assert.equal(history.headers.get('cache-control'),'no-store');
      const rows=(await history.json()).tickets;assert.equal(rows.length,1);assert.equal(rows[0].status,'closed');assert.equal(rows[0].message,input.message);
      assert.ok(!('user_id' in rows[0])&&!('request_key' in rows[0]));
      assert.equal(await fCount(db,'orders'),0);
    });
    await t.test('uploaded bytes require owner session plus project credential', async () => {
      assert.ok(project);
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXsAAAAASUVORK5CYII=', 'base64');
      const form = new FormData(); form.set('file', new File([bytes], 'fixture.png', { type: 'image/png' }));
      const upload = await fetch(`${base}/api/projects/${project.id}/upload`, { method: 'POST', headers: { cookie: owner.cookie, origin: base, 'x-project-token': project.accessToken }, body: form });
      assert.equal(upload.status, 200);
      const updated = (await upload.json()).project;
      const asset = updated.assets.find((item) => item.id === updated.sourceAssetId);
      const url = new URL(asset.url, base);
      assert.equal((await fetch(url)).status, 404);
      assert.equal((await fetch(url, { headers: other })).status, 404);
      const downloaded = await fetch(url, { headers: owner });
      assert.equal(downloaded.status, 200);
      assert.equal(downloaded.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
    });
    await t.test('public reports render their language on the server without leaking owner credentials', async () => {
      const share = await db.prepare('SELECT token FROM project_shares WHERE project_id = ? AND revoked_at IS NULL').bind(project.id).first();
      for (const [language, heading] of [['en', 'Project activity'], ['zh', '项目记录']]) {
        const response = await fetch(`${base}/${language}/share/${share.token}`);
        assert.equal(response.status, 200);
        const html = await response.text();
        assert.ok(html.includes(`<h2>${heading}</h2>`), `${language} headings must be real SSR HTML, not just client replacement or serialized data`);
        assert.ok(!html.includes(project.accessToken), 'owner access credential is not in public HTML or RSC props');
        assert.ok(html.includes('Isolated overseas regression'));
      }
    });
    await t.test('generation cron requires its own secret and disabled workers cannot consume credits', async () => {
      const cleanup = `${base}/api/internal/generation/cleanup`;
      assert.equal((await fetch(cleanup)).status, 401);
      assert.equal((await fetch(cleanup, { headers: owner })).status, 401);
      assert.equal((await fetch(cleanup, { headers: { authorization: 'Bearer fixture_cron_secret_at_least_32_characters' } })).status, 503);
      const cron = `${base}/api/internal/generation/tick`;
      assert.equal((await fetch(cron)).status, 401);
      assert.equal((await fetch(cron, { headers: owner })).status, 401);
      assert.equal((await fetch(cron, { headers: { authorization: 'Bearer wrong' } })).status, 401);
      assert.equal((await fetch(cron, { headers: { authorization: 'Bearer fixture_cron_secret_at_least_32_characters' } })).status, 503);
      const response = await fetch(`${base}/api/projects/${project.id}/generate`, { method: 'POST', headers: { ...owner, 'x-project-token': project.accessToken } });
      assert.equal(response.status, 503);
      const result = await response.json(); assert.equal(result.code, 'generation_worker_unavailable'); assert.equal(result.charged, false);
      assert.equal(await fCount(db, 'generation_jobs'), 0);
    });
    await t.test('polling an interrupted durable job does not race the cron lease by launching a legacy retry', async () => {
      const jobId = crypto.randomUUID(), old = new Date(Date.now() - 3600000).toISOString();
      await db.prepare("INSERT INTO generation_jobs (id,project_id,status,progress,attempt,created_at,updated_at) VALUES (?,?,'running',35,1,?,?)").bind(jobId, project.id, old, old).run();
      await db.prepare("INSERT INTO generation_dispatch (job_id,state,status,lease_token,lease_until,available_at,updated_at) VALUES (?, '{}', 'running', 'expired-fixture', 0, 0, 0)").bind(jobId).run();
      try {
        const response = await fetch(`${base}/api/projects/${project.id}/jobs/latest`, { headers: { ...owner, 'x-project-token': project.accessToken } });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).job.status, 'running');
        assert.equal((await db.prepare('SELECT status FROM generation_jobs WHERE id = ?').bind(jobId).first()).status, 'running');
      } finally {
        await db.prepare('DELETE FROM generation_dispatch WHERE job_id = ?').bind(jobId).run();
        await db.prepare('DELETE FROM generation_jobs WHERE id = ?').bind(jobId).run();
      }
    });
    await t.test('five-megabyte floor plan uses a staged upload and finalizes exactly once', async () => {
      const content = paddedPdf();
      assert.ok(content.length > 4.5 * 1024 * 1024);
      const descriptor = { name: 'large-fixture.pdf', type: 'application/pdf', size: content.length, sha256: await sha256Bytes(new Uint8Array(content)) };
      const created = await fetch(`${base}/api/projects/${project.id}/uploads`, { method: 'POST', headers: { ...owner, 'x-project-token': project.accessToken }, body: JSON.stringify({ files: [descriptor] }) });
      assert.equal(created.status, 200);
      const session = await created.json();
      assert.equal(session.transport, 'local'); // S3 itself requires real credentials and CORS acceptance.
      const uploaded = await fetch(new URL(session.uploads[0].url, base), { method: 'PUT', headers: { ...session.uploads[0].headers, cookie: owner.cookie, origin: base, 'x-project-token': project.accessToken }, body: content });
      assert.equal(uploaded.status, 204);
      const completeUrl = `${base}/api/projects/${project.id}/uploads/${session.batchId}/complete`;
      assert.equal((await fetch(completeUrl, { method: 'POST', headers: { ...other, 'x-project-token': project.accessToken } })).status, 404);
      const beforeCount = await fCount(db, 'assets');
      const completed = await fetch(completeUrl, { method: 'POST', headers: { ...owner, 'x-project-token': project.accessToken } });
      assert.equal(completed.status, 200);
      const result = await completed.json();
      assert.equal(result.package.fileCount, 1);
      const source = result.project.assets.find((asset) => asset.id === result.project.sourceAssetId);
      assert.equal(source.mimeType, 'application/pdf');
      const download = await fetch(new URL(source.url, base), { headers: owner });
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), content);
      const replay = await fetch(completeUrl, { method: 'POST', headers: { ...owner, 'x-project-token': project.accessToken } });
      assert.equal(replay.status, 200);
      assert.equal((await replay.json()).project.sourceAssetId, result.project.sourceAssetId);
      assert.equal(await fCount(db, 'assets'), beforeCount + 1);
      const original = await db.prepare('SELECT r2_key FROM assets WHERE id = ?').bind(source.id).first();
      assert.match(original.r2_key, /^projects\//);
      assert.equal((await fetch(new URL(session.uploads[0].url, base), { method: 'PUT', headers: { ...owner, 'x-project-token': project.accessToken }, body: content })).status, 409);
    });
    await t.test('five-megabyte furniture image is private, purpose-bound and finalized only once', async () => {
      const headers = { ...owner, 'x-project-token': project.accessToken };
      const edited = await fetch(`${base}/api/projects/${project.id}`, { method: 'PATCH', headers, body: JSON.stringify({ design: { rooms: [{ id: 'living', name: 'Living room', kind: 'living', x: 5, y: 5, width: 90, height: 90, source: 'manual', reviewed: true }], selectedRoomId: 'living', geometry: { planWidthMm: 10000, planDepthMm: 10000, boundsX: 0, boundsY: 0, boundsWidth: 100, boundsHeight: 100, dimensionSource: 'manual' } } }) });
      assert.equal(edited.status, 200);
      const content = largePng();
      assert.ok(content.length > 4.5 * 1024 * 1024 && content.length < 8 * 1024 * 1024);
      const descriptor = { name: 'reference.png', type: 'image/png', size: content.length, sha256: await sha256Bytes(new Uint8Array(content)) };
      const reservation = await fetch(`${base}/api/projects/${project.id}/uploads`, { method: 'POST', headers, body: JSON.stringify({ files: [descriptor], purpose: 'appliance' }) });
      assert.equal(reservation.status, 200);
      const session = await reservation.json();
      assert.equal((await fetch(`${base}/api/projects/${project.id}/uploads/${session.batchId}/complete`, { method: 'POST', headers })).status, 404);
      assert.equal((await fetch(new URL(session.uploads[0].url, base), { method: 'PUT', headers: { ...headers, ...session.uploads[0].headers }, body: content })).status, 204);
      const url = `${base}/api/projects/${project.id}/appliances`, body = JSON.stringify({ batchId: session.batchId, roomId: 'living', name: 'Fixture fridge', category: 'fridge', widthMm: 600, depthMm: 650, heightMm: 1800 });
      assert.equal((await fetch(url, { method: 'POST', headers: { ...other, 'x-project-token': project.accessToken }, body })).status, 404);
      const count = await fCount(db, 'assets');
      const response = await fetch(url, { method: 'POST', headers, body });
      const result = await response.json();
      assert.equal(response.status, 201, JSON.stringify(result));
      assert.equal(result.project.design.appliances.length, 1);
      const asset = result.project.assets.find((item) => item.id === result.placement.assetId);
      assert.equal((await fetch(new URL(asset.url, base), { headers: other })).status, 404);
      assert.deepEqual(Buffer.from(await (await fetch(new URL(asset.url, base), { headers: owner })).arrayBuffer()), content);
      const replay = await fetch(url, { method: 'POST', headers, body });
      assert.equal(replay.status, 200); assert.equal((await replay.json()).placement.id, result.placement.id);
      assert.equal(await fCount(db, 'assets'), count + 1);
    });
    await t.test('a room edit during upload cannot be overwritten by stale finalization', async () => {
      const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXsAAAAASUVORK5CYII=', 'base64');
      const descriptor = { name: 'stale.png', type: 'image/png', size: bytes.length, sha256: await sha256Bytes(new Uint8Array(bytes)) };
      const response = await fetch(`${base}/api/projects/${project.id}/uploads`, { method: 'POST', headers: { ...owner, 'x-project-token': project.accessToken }, body: JSON.stringify({ files: [descriptor] }) });
      const upload = await response.json();
      assert.equal(response.status, 200);
      const edit = await fetch(`${base}/api/projects/${project.id}`, { method: 'PATCH', headers: { ...owner, 'x-project-token': project.accessToken }, body: JSON.stringify({ design: { rooms: [] } }) });
      assert.equal(edit.status, 200);
      const stale = await fetch(`${base}/api/projects/${project.id}/uploads/${upload.batchId}/complete`, { method: 'POST', headers: { ...owner, 'x-project-token': project.accessToken } });
      assert.equal(stale.status, 409);
      assert.equal((await stale.json()).code, 'project_changed');
    });
    await t.test('public pricing fails closed and raw Stripe webhook signatures survive the HTTP route', async () => {
      const pricing = await (await fetch(`${base}/api/pricing`)).json();
      assert.equal(pricing.paymentStatus.market, 'global');
      assert.equal(pricing.paymentStatus.ready, false);
      assert.deepEqual(pricing.offers, []);
      const orderInput = { projectId: project.id, planCode: 'single_home_launch', provider: 'stripe', idempotencyKey: crypto.randomUUID() };
      assert.equal((await fetch(`${base}/api/orders`,{method:'POST',headers:owner,body:'null'})).status,400);
      for (const consent of [undefined,{accepted:false,version:CHECKOUT_POLICY_VERSION},{accepted:true,version:'stale'}]) {
        const response = await fetch(`${base}/api/orders`, { method: 'POST', headers: owner, body: JSON.stringify({...orderInput,consent}) });
        assert.equal(response.status,428);assert.equal((await response.json()).code,'purchase_policies_required');
      }
      const denied = await fetch(`${base}/api/orders`, { method: 'POST', headers: owner, body: JSON.stringify({...orderInput,consent:{accepted:true,version:CHECKOUT_POLICY_VERSION}}) });
      assert.equal(denied.status, 503);
      assert.equal((await fCount(db, 'orders')), 0);
      assert.equal((await fCount(db, 'checkout_consents')), 0);
      const sdk = new Stripe('sk_test_http_fixture_only');
      const raw = JSON.stringify({ id: 'evt_http_fixture', type: 'invoice.paid', livemode: false, data: { object: {} } });
      const signature = sdk.webhooks.generateTestHeaderString({ payload: raw, secret: 'whsec_http_fixture_only' });
      const valid = await fetch(`${base}/api/payments/stripe/webhook`, { method: 'POST', headers: { 'stripe-signature': signature }, body: raw });
      assert.equal(valid.status, 200);
      const tampered = await fetch(`${base}/api/payments/stripe/webhook`, { method: 'POST', headers: { 'stripe-signature': signature }, body: raw + ' ' });
      assert.equal(tampered.status, 400);
    });
    await t.test('account snapshots reflect isolated ledger grants, new-project allocation and refund without leaking another owner',async()=>{
      const initial=await (await fetch(`${base}/api/account`,{headers:owner})).json(),ownerId=initial.account.id;
      assert.ok(accountSnapshot(initial,ownerId));
      const id=crypto.randomUUID(),now=new Date().toISOString();
      await db.prepare("INSERT INTO orders (id, project_id, user_id, plan_code, amount_cents, currency, status, payment_provider, created_at, updated_at) VALUES (?, ?, ?, 'lifetime_founder', 9900, 'USD', 'pending', 'stripe', ?, ?)").bind(id,project.id,ownerId,now,now).run();
      const order=await db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
      // Direct isolated ledger fixtures: no Checkout, Stripe API or real funds.
      await applyOrderPayment(db,order,'fixture-balance-paid','paid');
      await applyOrderPayment(db,order,'fixture-balance-paid-replayed','paid');
      const paidResponse=await fetch(`${base}/api/account`,{headers:owner});assert.equal(paidResponse.headers.get('cache-control'),'no-store');
      const paid=accountSnapshot(await paidResponse.json(),ownerId);assert.ok(paid);
      assert.equal(paid.account.lifetime,true);assert.equal(remainingProjectCredits(paid.account),99);assert.equal(paid.orders.find(item=>item.id===id).status,'paid');
      const otherData=await (await fetch(`${base}/api/account`,{headers:other})).json();
      const otherSnapshot=accountSnapshot(otherData,otherData.account.id);assert.ok(otherSnapshot);assert.equal(otherSnapshot.account.lifetime,false);assert.equal(remainingProjectCredits(otherSnapshot.account),0);assert.ok(!otherSnapshot.orders.some(item=>item.id===id));
      const created=await fetch(`${base}/api/projects`,{method:'POST',headers:owner,body:JSON.stringify({title:'Isolated balance allocation'})});assert.equal(created.status,201);
      const allocated=accountSnapshot(await (await fetch(`${base}/api/account`,{headers:owner})).json(),ownerId);assert.ok(allocated);assert.equal(remainingProjectCredits(allocated.account),98);
      await applyOrderPayment(db,order,'fixture-balance-refunded','refunded');
      const refunded=accountSnapshot(await (await fetch(`${base}/api/account`,{headers:owner})).json(),ownerId);assert.ok(refunded);
      assert.equal(refunded.account.lifetime,false);assert.equal(refunded.account.projectCreditsTotal,0);assert.equal(refunded.account.projectCreditsUsed,2);assert.equal(remainingProjectCredits(refunded.account),0);assert.equal(refunded.orders.find(item=>item.id===id).status,'refunded');
    });
    await t.test('operations keeps currencies separate instead of adding USD cents to CNY cents', async () => {
      for (const [currency, amount] of [['CNY', 2500], ['USD', 1200]]) await db.prepare("INSERT INTO orders (id, project_id, user_id, plan_code, amount_cents, currency, status, payment_provider, created_at) VALUES (?, ?, 'owner', 'single_home_launch', ?, ?, 'paid', 'alipay', ?)").bind(crypto.randomUUID(), project.id, amount, currency, new Date().toISOString()).run();
      const result = await fetch(`${base}/api/ops/summary`, { headers: owner });
      assert.equal(result.status, 200);
      const summary = await result.json();
      assert.deepEqual(summary.revenueByCurrency, [{ currency: 'CNY', amount: 2500 }, { currency: 'USD', amount: 1200 }]);
      assert.equal(summary.totals.revenueCents, 2500);
    });
    await t.test('payment reviews are admin-only, acknowledgements are audited and cron has its own credential', async () => {
      const cron = `${base}/api/internal/payments/reconcile`;
      assert.equal((await fetch(cron)).status, 401);
      assert.equal((await fetch(cron, { headers: owner })).status, 401);
      assert.equal((await fetch(cron, { headers: { authorization: 'Bearer fixture_cron_secret_at_least_32_characters' } })).status, 503);
      const { reviewId } = await recordPaymentReview(db, { orderId: 'fixture-financial-review', kind: 'dispute', objectId: 'dp_http_fixture', status: 'needs_response', amount: 1500, currency: 'USD', dueAt: Date.now() + 86400000 });
      assert.equal((await fetch(`${base}/api/ops/summary`, { headers: other })).status, 403);
      const summary = await (await fetch(`${base}/api/ops/summary`, { headers: owner })).json();
      const review = summary.paymentReviewItems.find((item) => item.id === reviewId); assert.ok(review);
      const url = `${base}/api/ops/payments/reviews/${encodeURIComponent(reviewId)}/resolve`;
      const body = JSON.stringify({ fingerprint: review.fingerprint, note: 'Verified in Stripe; no refund was initiated by this acknowledgement.' });
      assert.equal((await fetch(url, { method: 'POST', headers: { ...other, 'content-type': 'application/json' }, body })).status, 403);
      assert.equal((await fetch(url, { method: 'POST', headers: owner, body: JSON.stringify({ fingerprint: 'stale', note: 'Do not resolve a stale review.' }) })).status, 409);
      assert.equal((await fetch(url, { method: 'POST', headers: owner, body })).status, 200);
      assert.equal((await fetch(url, { method: 'POST', headers: owner, body })).status, 409);
      assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM payment_review_actions WHERE review_id = ?').bind(reviewId).first()).count, 1);
      assert.equal((await fetch(`${base}/api/ops/payments/fixture/reconcile`, { method: 'POST', headers: other })).status, 403);
      assert.equal((await fetch(`${base}/api/ops/payments/fixture/reconcile`, { method: 'POST', headers: owner, body: JSON.stringify({ sessionId: 'invalid-session' }) })).status, 400);
    });
    await t.test('account deletion waits for an unresolved purchase rather than orphaning a paid callback', async () => {
      const account = await (await fetch(`${base}/api/account`, { headers: owner })).json();
      const id = crypto.randomUUID();
      await db.prepare("INSERT INTO orders (id, project_id, user_id, plan_code, amount_cents, currency, status, payment_provider, created_at) VALUES (?, ?, ?, 'single_home_launch', 1500, 'USD', 'pending', 'stripe', ?)").bind(id, project.id, account.account.id, new Date().toISOString()).run();
      const attempt = await fetch(`${base}/api/account`, { method: 'DELETE', headers: owner, body: JSON.stringify({ confirmation: '永久删除', accountId:account.account.id }) });
      assert.equal(attempt.status, 409);
      assert.equal((await attempt.json()).code, 'pending_order');
      assert.equal((await fetch(`${base}/api/account`, { headers: owner })).status, 200);
      await db.prepare('DELETE FROM orders WHERE id = ?').bind(id).run();
    });
    await t.test('account deletion removes private generation checkpoints and interrupted publish objects', async () => {
      const session = await verifiedSession('delete-checkpoint@example.test'), headers = { cookie: `fangcun-session=${session}`, origin: base, 'content-type': 'application/json' };
      const deletionAccount=await (await fetch(`${base}/api/account`, { headers })).json();
      const created = await (await fetch(`${base}/api/projects`, { method: 'POST', headers, body: JSON.stringify({ title: 'Delete only this fixture' }) })).json();
      const projectId = created.project.id, jobId = crypto.randomUUID(), generationId = crypto.randomUUID(), now = new Date().toISOString();
      const key = `generation-checkpoints/${jobId}/2.json`, image = `projects/${projectId}/generations/${generationId}/steps/2.png`;
      const files = createLocalFiles(path.join(directory, 'files'));
      await files.put(key, JSON.stringify({ privateFixture: true })); await files.put(image, 'interrupted-publish-fixture'); await files.put(`${image}-preview.png`, 'preview-fixture');
      await db.prepare("INSERT INTO generation_jobs (id,project_id,generation_id,status,created_at,updated_at) VALUES (?,?,?,'failed',?,?)").bind(jobId, projectId, generationId, now, now).run();
      await db.prepare("INSERT INTO generation_dispatch (job_id,state,status,available_at,updated_at) VALUES (?,?,'manual_review',0,0)").bind(jobId, JSON.stringify({ privateFixture: true })).run();
      await db.prepare("INSERT INTO generation_step_calls (id,job_id,revision,status,result_key,created_at) VALUES (?,?,2,'ambiguous',?,0)").bind(`${jobId}:2`, jobId, key).run();
      await db.prepare("INSERT INTO generation_temp_cleanup(job_id,status,updated_at) VALUES (?,'blocked',0)").bind(jobId).run();
      const support=await fetch(`${base}/api/support`,{method:'POST',headers,body:JSON.stringify({projectId,category:'隐私与删除',message:'Delete this private fixture message.',requestKey:crypto.randomUUID()})});
      assert.equal(support.status,201);const ticket=(await support.json()).ticket;
      assert.equal((await fetch(`${base}/api/account`, { method: 'DELETE', headers, body: JSON.stringify({ confirmation: '永久删除', accountId:deletionAccount.account.id }) })).status, 200);
      assert.equal(await files.head(key), null); assert.equal(await files.head(image), null); assert.equal(await files.head(`${image}-preview.png`), null);
      assert.equal(await db.prepare('SELECT job_id FROM generation_temp_cleanup WHERE job_id=?').bind(jobId).first(),null);
      assert.equal(await db.prepare('SELECT job_id FROM generation_dispatch WHERE job_id = ?').bind(jobId).first(), null);
      assert.equal(await db.prepare('SELECT id FROM generation_step_calls WHERE job_id = ?').bind(jobId).first(), null);
      assert.equal(await db.prepare('SELECT id FROM support_requests WHERE id=?').bind(ticket.id).first(),null);
      assert.equal(await db.prepare('SELECT ticket_id FROM support_request_keys WHERE ticket_id=?').bind(ticket.id).first(),null);
      assert.ok(await db.prepare('SELECT id FROM support_requests WHERE id=?').bind(supportId).first());
      assert.equal((await fetch(`${base}/api/account`, { headers })).status, 401);
    });
    await t.test('one-time email link is confirmed by POST and logout revokes the server session', async () => {
      const nonce = randomToken(), token = await issueLoginLink(db, 'link@example.test', nonce, '/zh/studio');
      const confirmation = await fetch(`${base}/api/auth/email/confirm`, { method: 'POST', headers: { cookie: `fangcun-login=${nonce}`, origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
      assert.equal(confirmation.status, 200);
      assert.equal((await confirmation.json()).returnPath, '/zh/studio');
      assert.ok(confirmation.headers.getSetCookie().some((cookie) => cookie.includes('HttpOnly') && cookie.includes('SameSite=Lax')));
      const replay = await fetch(`${base}/api/auth/email/confirm`, { method: 'POST', headers: { cookie: `fangcun-login=${nonce}`, origin: base, 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
      assert.equal(replay.status, 400);
      assert.equal((await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: owner })).status, 200);
      assert.equal((await fetch(`${base}/api/account`, { headers: owner })).status, 401);
    });
  } finally {
    client?.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => {
        const timeout = setTimeout(resolve, 5000);
        child.once('exit', () => { clearTimeout(timeout); resolve(); });
      });
      if (process.platform === 'win32') await new Promise((resolve) => {
        const stop = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        const timeout = setTimeout(() => { stop.kill(); resolve(); }, 10000);
        const done = () => { clearTimeout(timeout); resolve(); };
        stop.once('exit', done); stop.once('error', done);
      });
      else child.kill('SIGTERM');
      await exited;
    }
    // The owning runner deletes this directory after this process exits and all
    // native SQLite statements have released their OS handles.
  }
});

async function fCount(db, table) { return (await db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first()).count; }

function paddedPdf() {
  let source = '%PDF-1.4\n';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'];
  const offsets = [];
  objects.forEach((value, index) => { offsets.push(Buffer.byteLength(source)); source += `${index + 1} 0 obj\n${value}\nendobj\n`; });
  source += `%${'x'.repeat(5 * 1024 * 1024)}\n`;
  const xref = Buffer.byteLength(source);
  source += `xref\n0 4\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(source);
}

// Complete, decodable RGB PNG; no padded fake image or external image service.
function largePng() {
  const width = 1400, height = 1300, raw = Buffer.alloc((width * 3 + 1) * height, 128);
  for (let row = 0; row < height; row++) raw[row * (width * 3 + 1)] = 0;
  function chunk(type, data) {
    const tag = Buffer.from(type), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    let crc = 0xffffffff;
    for (const byte of Buffer.concat([tag, data])) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, tag, data, checksum]);
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}
