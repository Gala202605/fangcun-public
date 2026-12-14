import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { deploymentPreflight } from '../lib/deployment-preflight.ts';

function preview() { return {
  DEPLOYMENT_MARKET:'global', PUBLIC_AUTH_MODE:'email', NEXT_PUBLIC_SITE_URL:'https://preview.demo.vercel.app',
  FANGCUN_LOCAL_STORAGE:'0', SITE_INDEXING_ENABLED:'false',
  TURSO_DATABASE_URL:'libsql://fixture.turso.io', TURSO_AUTH_TOKEN:'fixture-db-token',
  R2_ENDPOINT:'https://fixture.r2.cloudflarestorage.com', R2_BUCKET_NAME:'fixture-private', R2_ACCESS_KEY_ID:'fixture-access', R2_SECRET_ACCESS_KEY:'fixture-file-secret',
  RESEND_API_KEY:'fixture-mail-key', AUTH_EMAIL_FROM:'Fangcun <hello@demo.fangcun.app>',
  STRIPE_CHECKOUT_ENABLED:'false', STRIPE_LIVE_ENABLED:'false', GENERATION_WORKER_ENABLED:'false', STRIPE_RECONCILIATION_ENABLED:'false',
}; }
function paid(mode='test') { return {...preview(), OPENAI_API_KEY:'fixture-model-key', GENERATION_WORKER_ENABLED:'true', CRON_SECRET:'c'.repeat(40), ADMIN_EMAILS:'owner@demo.fangcun.app', STRIPE_SECRET_KEY:`sk_${mode}_fixture`,STRIPE_WEBHOOK_SECRET:'whsec_fixture',STRIPE_PRICE_SINGLE_HOME:'price_fixture',STRIPE_CHECKOUT_ENABLED:'true',STRIPE_LIVE_ENABLED:String(mode==='live'),STRIPE_RECONCILIATION_ENABLED:'true'}; }

test('preview inspection is offline, does not mutate values, and does not equate configuration with launch approval', () => {
  const input=preview(), original=structuredClone(input);
  const result=deploymentPreflight(input,'preview');
  assert.equal(result.configurationPassed,true);
  assert.deepEqual(input,original);
  assert.match(result.requiresExternalAcceptance.join(' '),/not a deployment.*merchant approval/);
  const output=JSON.stringify(result);
  for(const value of [input.TURSO_AUTH_TOKEN,input.R2_SECRET_ACCESS_KEY,input.RESEND_API_KEY,input.NEXT_PUBLIC_SITE_URL,input.AUTH_EMAIL_FROM]) assert.ok(!output.includes(value));
});
test('the local demo and malformed hosted origins cannot pass overseas inspection', () => {
  assert.equal(deploymentPreflight({},'preview').configurationPassed,false);
  for(const value of ['http://localhost:3000','https://127.0.0.1','https://10.0.0.1','https://[::ffff:127.0.0.1]','https://user:secret@demo.vercel.app','https://demo.vercel.app/en','https://demo.vercel.app/?secret=x','https://replace-with-your-preview-host.vercel.app','https://fixture.invalid']) {
    assert.equal(deploymentPreflight({...preview(),NEXT_PUBLIC_SITE_URL:value},'preview').checks.find(c=>c.id==='site-origin').passed,false,value);
  }
  for(const changes of [{PUBLIC_AUTH_MODE:'sites'},{TURSO_DATABASE_URL:'file:demo.db'},{FANGCUN_LOCAL_STORAGE:'1'},{AUTH_EMAIL_FROM:'hello@demo.fangcun.app\r\nBcc:person@demo.fangcun.app'},{R2_ENDPOINT:'http://storage.local'}]) assert.equal(deploymentPreflight({...preview(),...changes},'preview').configurationPassed,false);
});
test('non-selling previews reject independent recognition spend and payment/worker/indexing switches', () => {
  for(const key of ['STRIPE_CHECKOUT_ENABLED','STRIPE_LIVE_ENABLED','GENERATION_WORKER_ENABLED','STRIPE_RECONCILIATION_ENABLED','SITE_INDEXING_ENABLED']) {
    assert.equal(deploymentPreflight({...preview(),[key]:'true'},'preview').configurationPassed,false,key);
    assert.equal(deploymentPreflight({...preview(),[key]:'FALSE'},'preview').configurationPassed,false,key);
  }
  assert.equal(deploymentPreflight({...preview(),OPENAI_API_KEY:'fixture-model-key'},'preview').configurationPassed,false);
  assert.equal(deploymentPreflight({...preview(),STRIPE_SECRET_KEY:'sk_live_fixture'},'preview').configurationPassed,false);
  assert.equal(deploymentPreflight({...preview(),GENERATION_TEMP_CLEANUP_ENABLED:'true'},'preview').configurationPassed,false);
  assert.equal(deploymentPreflight({...paid(),GENERATION_TEMP_CLEANUP_ENABLED:'typo'},'sandbox').configurationPassed,false);
});
test('sandbox and live configurations have distinct gates, without claiming provider or merchant verification', () => {
  assert.equal(deploymentPreflight(paid(),'sandbox').configurationPassed,true);
  assert.equal(deploymentPreflight(paid('live'),'live').configurationPassed,true);
  assert.equal(deploymentPreflight(paid('live'),'sandbox').configurationPassed,false);
  assert.equal(deploymentPreflight(paid(),'live').configurationPassed,false);
  for(const changes of [{CRON_SECRET:'short'},{ADMIN_EMAILS:'Name <owner@demo.fangcun.app>'},{STRIPE_PRICE_SINGLE_HOME:''},{STRIPE_RECONCILIATION_ENABLED:'false'},{OPENAI_API_KEY:''},{SITE_INDEXING_ENABLED:'true'}]) assert.equal(deploymentPreflight({...paid(),...changes},'sandbox').configurationPassed,false);
  assert.equal(deploymentPreflight({...paid(),GENERATION_WORKER_ENABLED:'false',OPENAI_API_KEY:''},'sandbox').configurationPassed,true,'payment-only sandbox does not require a paid model');
  assert.equal(deploymentPreflight({...paid('live'),GENERATION_WORKER_ENABLED:'false'},'live').configurationPassed,false);
  assert.equal(deploymentPreflight({...paid('live'),DAILY_GENERATION_COST_LIMIT:'0'},'live').configurationPassed,false);
  assert.equal(deploymentPreflight({...paid(),USER_DAILY_GENERATION_LIMIT:'invalid'},'sandbox').configurationPassed,false);
  for(const key of ['DAILY_GENERATION_COST_LIMIT','USER_DAILY_GENERATION_LIMIT'])for(const value of ['0','1.5','100001','invalid',' 10 '])assert.equal(deploymentPreflight({...paid(),[key]:value},'sandbox').checks.find(item=>item.id==='delivery-capacity').passed,false);
  assert.match(deploymentPreflight(paid(),'sandbox').checks.find(item=>item.id==='delivery-capacity').message,/block submissions and pause native worker steps/);
  const output=JSON.stringify(deploymentPreflight(paid('live'),'live'));
  for(const value of Object.values(paid('live')).filter(value=>value.includes('fixture')||value.length===40)) assert.ok(!output.includes(value));
});
test('CLI rejects missing profile, returns nonzero for missing configuration, and never prints values', () => {
  const run = (args, environment={}) => spawnSync(process.execPath,['--import','./tests/register-typescript.mjs','scripts/check-deployment-config.mjs',...args],{cwd:new URL('../',import.meta.url),env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,...environment},encoding:'utf8',windowsHide:true});
  assert.equal(run([]).status,2);
  const missing=run(['--profile','preview']); assert.equal(missing.status,1); assert.match(missing.stdout,/Configuration issues remain/);
  const good=run(['--profile','preview'],preview()); assert.equal(good.status,0,good.stderr); assert.match(good.stdout,/External acceptance is still required/);
  for(const value of ['fixture-db-token','fixture-file-secret','fixture-mail-key']) assert.ok(!good.stdout.includes(value));
});
