import assert from 'node:assert/strict';
import test from 'node:test';
import { generationPollDelay, isGenerationProtectionPaused, readGenerationSnapshot } from '../lib/generation-monitor.ts';

const job = { id: 'job', kind: 'whole_home', status: 'running', progress: 40, completedCount: 2, totalCount: 6 };
test('network, timeout, throttling, server and missing snapshots are unconfirmed, not failed', async () => {
  for (const status of [undefined, 408, 425, 429, 500, 503]) {
    assert.deepEqual(await readGenerationSnapshot(async () => { throw Object.assign(new Error('private detail'), { status }); }), { state: 'retry' });
  }
  for (const value of [null, undefined, { ...job, progress: NaN }, { ...job, progress: -1 }, { ...job, progress: 101 }, { ...job, status: 'unknown' }, { ...job, completedCount: undefined }, { ...job, completedCount: -1 }]) {
    assert.deepEqual(await readGenerationSnapshot(async () => ({ job: value })), { state: 'retry' });
  }
});
test('loss of access stops observation without treating the job as failed', async () => {
  for (const [status, reason] of [[401, 'signin'], [403, 'unavailable'], [404, 'unavailable'], [422, 'unavailable']]) {
    assert.deepEqual(await readGenerationSnapshot(async () => { throw Object.assign(new Error('private detail'), { status }); }), { state: 'stop', reason });
  }
});
test('authoritative terminal snapshots remain terminal and network recovery keeps the same job', async () => {
  for (const status of ['queued', 'running', 'retryable', 'failed', 'complete']) {
    const snapshot = { ...job, status };
    assert.deepEqual(await readGenerationSnapshot(async () => ({ job: snapshot })), { state: 'ready', job: snapshot });
  }
  let reads = 0;
  const read = async () => { if (++reads === 1) throw new TypeError('offline'); return { job }; };
  assert.deepEqual(await readGenerationSnapshot(read), { state: 'retry' });
  assert.equal((await readGenerationSnapshot(read)).job.id, 'job');
  assert.equal(reads, 2);
});
test('read backoff is bounded and hidden tabs poll less frequently', () => {
  assert.equal(generationPollDelay(0, false), 5000);
  assert.equal(generationPollDelay(0, true), 15000);
  assert.equal(generationPollDelay(1, false), 10000);
  assert.equal(generationPollDelay(2, false), 20000);
  assert.equal(generationPollDelay(100, false), 30000);
});

test('a protection pause preserves the saved job rather than becoming a failure or a new request',async()=>{
  const paused={...job,pauseReason:'usage_protection'};
  assert.equal(isGenerationProtectionPaused(paused),true);
  for(const status of ['failed','complete'])assert.equal(isGenerationProtectionPaused({...paused,status}),false,'terminal jobs must not be held in a pause loop');
  assert.equal(isGenerationProtectionPaused(job),false);assert.equal(isGenerationProtectionPaused(null),false);
  assert.deepEqual(await readGenerationSnapshot(async()=>({job:paused})),{state:'ready',job:paused});
  assert.deepEqual(await readGenerationSnapshot(async()=>({job:{...job,pauseReason:null}})),{state:'ready',job:{...job,pauseReason:null}});
  assert.deepEqual(await readGenerationSnapshot(async()=>({job:{...job,pauseReason:'private diagnostic'}})),{state:'retry'});
});
