import test from 'node:test';
import assert from 'node:assert/strict';
import {createClient} from '@libsql/client';
import {adaptDatabase} from '../lib/runtime/database.ts';
import {supportSchema,supportSubmission,submitSupport,listSupport} from '../lib/support-store.ts';
import {supportFeedback,supportHistory,supportTicket} from '../lib/support-client.ts';

async function fixture(){
  const client=createClient({url:':memory:'}),db=adaptDatabase(client);
  await db.batch([
    'CREATE TABLE users(id TEXT PRIMARY KEY,deleted_at TEXT)',
    'CREATE TABLE projects(id TEXT PRIMARY KEY,owner_user_id TEXT)',
    'CREATE TABLE orders(id TEXT PRIMARY KEY,user_id TEXT,project_id TEXT,status TEXT)',
    "CREATE TABLE support_requests(id TEXT PRIMARY KEY,user_id TEXT,project_id TEXT,category TEXT,message TEXT,status TEXT,created_at TEXT)",...supportSchema,
    "INSERT INTO users VALUES ('owner',NULL),('other',NULL)","INSERT INTO projects VALUES ('p','owner'),('q','other'),('p2','owner')",
    "INSERT INTO orders VALUES ('paid','owner','p','paid'),('foreign','other','q','paid')",
  ].map(sql=>db.prepare(sql)));
  const input=(patch={})=>supportSubmission({projectId:'p',category:'使用问题',message:'My render was interrupted.',requestKey:crypto.randomUUID(),...patch});
  return{db,input,close:()=>client.close()};
}
test('support validation rejects invalid shapes without silently truncating user text',()=>{
  const base={message:'please help',category:'使用问题',requestKey:'valid-request-key-123'};
  for(const value of [null,[],{}, {...base,message:123},{...base,message:'four'},{...base,message:'x'.repeat(2001)},{...base,category:'anything'},{...base,requestKey:'tiny'},{...base,projectId:{}},{...base,orderId:99}])assert.throws(()=>supportSubmission(value),error=>error.status===400);
  assert.equal(supportSubmission({...base,message:'  Original <name>\n内容  '}).message,'Original <name>\n内容');
});
test('feedback follows the current language while keeping reference IDs verbatim',()=>{
  const id='original-ticket-123';
  assert.match(supportFeedback('saved',true,id),new RegExp(id));assert.match(supportFeedback('saved',false,id),new RegExp(id));
  assert.match(supportFeedback('saved',false,id),/不代表退款已批准/);
  for(const code of [400,403,429,503,'uncertain']){
    assert.ok(!/[\u4e00-\u9fff]/.test(supportFeedback(code,true)));
    assert.match(supportFeedback(code,false),/[\u4e00-\u9fff]/);
  }
});
test('concurrent retries persist exactly one ticket and preserve the original receipt',async()=>{
  const f=await fixture();try{
    const input=f.input({orderId:'paid'});
    const results=await Promise.all([submitSupport(f.db,'owner',input),submitSupport(f.db,'owner',input)]);
    assert.equal(results[0].ticket.id,results[1].ticket.id);assert.equal(results.filter(item=>!item.replayed).length,1);
    const replay=await submitSupport(f.db,'owner',input,'2026-10-18T00:00:00.000Z');
    assert.deepEqual(replay.ticket,results[0].ticket);assert.equal(replay.replayed,true);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM support_requests').first()).n,1);
    assert.equal((await f.db.prepare("SELECT status FROM orders WHERE id='paid'").first()).status,'paid');
    await assert.rejects(submitSupport(f.db,'owner',{...input,message:'different content'}),error=>error.status===409);
  }finally{f.close();}
});
test('project and order context must belong to the current account and match each other',async()=>{
  const f=await fixture();try{
    for(const patch of [{projectId:'q'},{orderId:'foreign'},{orderId:'missing'},{projectId:'p2',orderId:'paid'}])await assert.rejects(submitSupport(f.db,'owner',f.input(patch)),error=>error.status===403);
    assert.equal((await listSupport(f.db,'owner')).length,0);
  }finally{f.close();}
});
test('a ticket write failure rolls back its request key so a safe retry can succeed',async()=>{
  const f=await fixture();try{
    const input=f.input();
    await f.db.prepare("CREATE TRIGGER reject_ticket BEFORE INSERT ON support_requests BEGIN SELECT RAISE(ABORT,'write unavailable'); END").run();
    await assert.rejects(submitSupport(f.db,'owner',input));
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM support_request_keys').first()).n,0);
    await f.db.prepare('DROP TRIGGER reject_ticket').run();
    assert.equal((await submitSupport(f.db,'owner',input)).replayed,false);
  }finally{f.close();}
});
test('account deletion between context read and write prevents late private messages',async()=>{
  const f=await fixture();try{
    const db={...f.db,async batch(statements){await f.db.prepare("UPDATE users SET deleted_at='deleted' WHERE id='owner'").run();return f.db.batch(statements);}};
    await assert.rejects(submitSupport(db,'owner',f.input()),error=>error.status===403);
    assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM support_request_keys').first()).n,0);
    assert.equal((await listSupport(f.db,'owner')).length,0);
  }finally{f.close();}
});
test('bounded UTC-day submissions still allow a lost-response retry after the cap',async()=>{
  const f=await fixture();try{
    const now='2026-10-17T12:00:00.000Z',first=f.input();await submitSupport(f.db,'owner',first,now);
    const attempts=await Promise.allSettled(Array.from({length:21},()=>submitSupport(f.db,'owner',f.input(),now)));
    assert.equal(attempts.filter(item=>item.status==='fulfilled').length,19);
    assert.ok(attempts.filter(item=>item.status==='rejected').every(item=>item.reason.status===429));
    assert.equal((await submitSupport(f.db,'owner',first,now)).replayed,true);
    assert.equal((await listSupport(f.db,'owner')).length,20);
    assert.equal((await submitSupport(f.db,'owner',f.input(),'2026-10-18T00:00:00.000Z')).replayed,false);
  }finally{f.close();}
});
test('history is owner-only, bounded and reflects closed and legacy tickets without exposing keys',async()=>{
  const f=await fixture();try{
    const {ticket}=await submitSupport(f.db,'owner',f.input());
    await f.db.prepare("UPDATE support_requests SET status='closed' WHERE id=?").bind(ticket.id).run();
    assert.deepEqual(await listSupport(f.db,'other'),[]);
    const rows=await listSupport(f.db,'owner');assert.equal(rows[0].status,'closed');assert.ok(!('request_key' in rows[0]));
    await f.db.prepare("INSERT INTO support_requests VALUES ('legacy','owner',NULL,'old category','original text','open','2026-10-16T00:00:00.000Z')").run();
    const legacy=(await listSupport(f.db,'owner')).find(item=>item.id==='legacy');assert.equal(legacy.orderId,null);
    assert.ok(supportTicket(legacy));assert.equal(supportHistory({tickets:rows})[0].id,ticket.id);
    for(const value of [null,{}, {tickets:[{}]},{tickets:[...rows,...rows]},{tickets:Array(21).fill(rows[0])},{tickets:[{...rows[0],createdAt:'bad date'}]}])assert.equal(supportHistory(value),null);
  }finally{f.close();}
});
