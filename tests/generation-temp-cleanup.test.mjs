import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@libsql/client';
import { adaptDatabase } from '../lib/runtime/database.ts';
import { generationQueueSchema } from '../lib/generation-queue.ts';
import { cleanupCompletedGeneration } from '../lib/generation-temp-cleanup.ts';

async function fixture() {
  const client=createClient({url:':memory:'}),db=adaptDatabase(client);
  await db.batch([
    'CREATE TABLE projects(id TEXT PRIMARY KEY,deleted_at TEXT)',
    'CREATE TABLE generation_jobs(id TEXT PRIMARY KEY,project_id TEXT,status TEXT,created_at TEXT)',
    'CREATE TABLE assets(id TEXT PRIMARY KEY,r2_key TEXT,preview_r2_key TEXT)',
    ...generationQueueSchema,
  ].map(sql=>db.prepare(sql)));
  await db.prepare("INSERT INTO projects VALUES ('p',NULL)").run();
  let now=1000000;
  const objects=new Map(),deletes=[];
  const files={async delete(key){deletes.push(key);objects.delete(key);}};
  async function job(id='job',status='complete',dispatch=status) {
    await db.prepare('INSERT INTO generation_jobs VALUES (?,?,?,?)').bind(id,'p',status,'2026-10-17').run();
    await db.prepare("INSERT INTO generation_dispatch(job_id,state,status,available_at,updated_at) VALUES (?,'{}',?,0,0)").bind(id,dispatch).run();
  }
  async function checkpoint(id='job',revision=0,key=`generation-checkpoints/${id}/${revision}.json`) {
    objects.set(key,'private model response');
    await db.prepare("INSERT INTO generation_step_calls VALUES (?,?,?,'complete',?,0)").bind(`${id}:${revision}`,id,revision,key).run();
    return key;
  }
  async function input(id='job',name='source.png') {
    const key=`generation-inputs/${id}/${name}`;objects.set(key,'private input copy');
    await db.prepare("INSERT INTO generation_inputs VALUES (?,?,'p',0)").bind(key,id).run();return key;
  }
  return{db,files,objects,deletes,job,checkpoint,input,clock:()=>now,advance:n=>{now+=n;},close:()=>client.close()};
}
test('completed-job copies are removed but originals, published views and call metadata remain',async()=>{
  const f=await fixture();try{
    await f.job();await f.checkpoint();await f.input();await f.input('job','mask.png');
    for(const key of ['projects/p/source.png','projects/p/generations/g/steps/0.png']){f.objects.set(key,'keep');await f.db.prepare('INSERT INTO assets VALUES (?,?,NULL)').bind(key,key).run();}
    const result=await cleanupCompletedGeneration(f.db,f.files,f.clock);
    assert.equal(result.complete,true);assert.equal(result.deleted,3);
    assert.equal(f.objects.size,2);assert.ok([...f.objects.values()].every(value=>value==='keep'));
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM generation_step_calls').first()).n,1);
    assert.equal((await cleanupCompletedGeneration(f.db,f.files,f.clock)).processed,false);
  }finally{f.close();}
});
test('running, failed, unresolved and preparation-only inputs never qualify',async()=>{
  const f=await fixture();try{
    for(const [id,status,dispatch]of [['active','running','running'],['failed','failed','failed'],['review','failed','manual_review'],['mismatch','complete','running']]){await f.job(id,status,dispatch);await f.checkpoint(id);}
    await f.input('not-yet-enqueued');
    assert.equal((await cleanupCompletedGeneration(f.db,f.files,f.clock)).processed,false);assert.deepEqual(f.deletes,[]);
    await f.job('archived');await f.checkpoint('archived');await f.db.prepare("UPDATE projects SET deleted_at='2026-10-17' WHERE id='p'").run();
    assert.equal((await cleanupCompletedGeneration(f.db,f.files,f.clock)).processed,false);assert.deepEqual(f.deletes,[]);
  }finally{f.close();}
});
test('corrupt or asset-referenced keys block cleanup instead of widening its scope',async()=>{
  for(const kind of ['wrong-prefix','referenced','traversal']){
    const f=await fixture();try{
      const id=kind==='traversal'?'unsafe/../job':'job';await f.job(id);
      const key=await f.checkpoint(id,0,kind==='wrong-prefix'?'projects/p/original.png':`generation-checkpoints/${id}/0.json`);
      if(kind==='referenced')await f.db.prepare("INSERT INTO assets VALUES ('protected',?,NULL)").bind(key).run();
      assert.equal((await cleanupCompletedGeneration(f.db,f.files,f.clock)).blocked,true);assert.deepEqual(f.deletes,[]);assert.ok(f.objects.has(key));
    }finally{f.close();}
  }
});
test('bounded work and atomic leases resume without simultaneous cleanup of the same job',async()=>{
  const f=await fixture();try{
    await f.job();for(let i=0;i<4;i++)await f.checkpoint('job',i);
    const results=await Promise.all([cleanupCompletedGeneration(f.db,f.files,f.clock,2),cleanupCompletedGeneration(f.db,f.files,f.clock,2)]);
    assert.equal(results.filter(value=>value.processed).length,1);assert.equal(f.deletes.length,2);
    await cleanupCompletedGeneration(f.db,f.files,f.clock,2);assert.equal(f.objects.size,0);
    assert.equal((await cleanupCompletedGeneration(f.db,f.files,f.clock,2)).complete,true);
    assert.equal(new Set(f.deletes).size,4);
  }finally{f.close();}
});
test('storage failures and lost cursor commits retry idempotently with backoff',async()=>{
  const f=await fixture();try{
    await f.job();const key=await f.checkpoint();let fail=true;
    const flaky={async delete(value){if(fail){fail=false;throw new Error('private storage detail');}await f.files.delete(value);}};
    assert.equal((await cleanupCompletedGeneration(f.db,flaky,f.clock)).retry,true);assert.ok(f.objects.has(key));
    assert.equal((await cleanupCompletedGeneration(f.db,f.files,f.clock)).processed,false);
    f.advance(60001);
    let loseCommit=true;
    const db={...f.db,prepare(sql){const statement=f.db.prepare(sql);if(!sql.includes('SET checkpoint_cursor='))return statement;return{bind(...args){return{async run(){if(loseCommit){loseCommit=false;throw new Error('lost database write');}return statement.bind(...args).run();}};}};}};
    assert.equal((await cleanupCompletedGeneration(db,f.files,f.clock)).retry,true);assert.ok(!f.objects.has(key));
    f.advance(120001);assert.equal((await cleanupCompletedGeneration(f.db,f.files,f.clock)).complete,true);
    assert.equal(f.deletes.filter(value=>value===key).length,2);
  }finally{f.close();}
});

test('a job that is no longer complete is fenced before object deletion',async()=>{
  const f=await fixture();try{
    await f.job();const key=await f.checkpoint();
    const db={...f.db,prepare(sql){const statement=f.db.prepare(sql);if(!sql.startsWith('SELECT id FROM assets'))return statement;return{bind(...args){return{async first(){await f.db.prepare("UPDATE generation_jobs SET status='running' WHERE id='job'").run();return statement.bind(...args).first();}};}};}};
    const result=await cleanupCompletedGeneration(db,f.files,f.clock);assert.equal(result.deferred,true);assert.deepEqual(f.deletes,[]);assert.ok(f.objects.has(key));
  }finally{f.close();}
});
