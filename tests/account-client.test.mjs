import test from 'node:test';
import assert from 'node:assert/strict';
import {accountRecords,accountSummary,accountSnapshot,readAccountSnapshot,remainingProjectCredits,accountIdentityLost,accountMutation,AccountRequestError,forgetAccountCredentials,accountFeedback} from '../lib/account-client.ts';
const p={id:'project',token:'private-token',title:'Original <room>',status:'draft',updatedAt:'2026-10-17T00:00:00.000Z'};
const o={id:'order',projectId:'project',projectTitle:p.title,planCode:'single_home_launch',planTitle:'Home package',amountCents:1500,currency:'USD',status:'paid',provider:'stripe',createdAt:p.updatedAt,paidAt:p.updatedAt,refundedAt:null};
const records=()=>({projects:[p],archivedProjects:[],orders:[o]});
const account={id:'owner',email:'owner@example.test',name:'Original <owner>',isAdmin:false,lifetime:true,projectCreditsTotal:100,projectCreditsUsed:1};

test('account snapshots validate identity, typed entitlements and all records together',()=>{
  const raw={...records(),account:{...account,privateKey:'must not reach state'}};
  assert.deepEqual(accountSummary(raw,'owner'),account);
  assert.deepEqual(accountSnapshot(raw,'owner'),{account,...records()});
  for(const invalid of [null,{}, {account:{...account,id:''}}, {account:{...account,name:null}}, {account:{...account,email:8}}, {account:{...account,isAdmin:'true'}}, {account:{...account,lifetime:1}}, ...[NaN,Infinity,-1,0.5,'100',null,Number.MAX_SAFE_INTEGER+1].flatMap(value=>['projectCreditsTotal','projectCreditsUsed'].map(key=>({account:{...account,[key]:value}})))]){
    assert.equal(accountSummary(invalid,'owner'),null);
    assert.equal(accountSnapshot({...records(),...invalid},'owner'),null);
  }
  assert.equal(accountSnapshot(raw,'other'),null);
  assert.equal(accountSnapshot({...raw,orders:[{...o,amountCents:'1500'}]},'owner'),null,'never publish new balance beside invalid order history');
  const refunded={...account,lifetime:false,projectCreditsTotal:0,projectCreditsUsed:3};
  assert.deepEqual(accountSummary({account:refunded},'owner'),refunded,'refunds need not reset lifetime-used counters');
  assert.equal(remainingProjectCredits(refunded),0);assert.equal(remainingProjectCredits(account),99);
});

test('account reads are uncached and never accept a partial, failed or wrong-owner response',async()=>{
  const signal=new AbortController().signal;
  let calls=0;
  const fetcher=async(url,init)=>{calls++;assert.equal(url,'/api/account');assert.equal(init.cache,'no-store');assert.equal(init.signal,signal);return Response.json({account,...records()});};
  assert.deepEqual(await readAccountSnapshot('owner',signal,fetcher),{account,...records()});assert.equal(calls,1);
  for(const response of [Response.json({account,...records()},{status:503}),Response.json({account:{...account,lifetime:'yes'},...records()}),Response.json({account}),new Response('invalid json')])await assert.rejects(readAccountSnapshot('owner',signal,async()=>response),error=>error instanceof AccountRequestError&&!accountIdentityLost(error));
  await assert.rejects(readAccountSnapshot('owner',signal,async()=>Response.json({account:{...account,id:'other'},...records()})),error=>accountIdentityLost(error)&&error.code==='account_changed');
  await assert.rejects(readAccountSnapshot('owner',signal,async()=>Response.json({privateDiagnostic:'not rendered'},{status:401})),accountIdentityLost);
  let failures=0;
  await assert.rejects(readAccountSnapshot('owner',signal,async()=>{failures++;throw new TypeError('offline');}));assert.equal(failures,1,'no automatic read or mutation retry');
  assert.equal(accountIdentityLost(new TypeError('offline')),false);
  const cancelled=new AbortController();cancelled.abort();
  await assert.rejects(readAccountSnapshot('owner',cancelled.signal,async()=>Response.json({account,...records()})),error=>error.name==='AbortError','a transport that ignores cancellation still cannot publish a timed-out snapshot');
});
test('account records are validated before replacing any displayed project or order',()=>{
  assert.deepEqual(accountRecords({...records(),serverPrivateField:'discard'}),records());
  assert.deepEqual(accountRecords({...records(),account:{id:'owner'}},'owner'),records());
  assert.equal(accountRecords({...records(),account:{id:'other'}},'owner'),null);
  for(const raw of [null,{}, {...records(),orders:null},{...records(),projects:[{...p,token:null}]},{...records(),projects:[{...p,status:{}}]},{...records(),projects:[{...p,updatedAt:'invalid'}]},{...records(),orders:[{...o,amountCents:NaN}]},{...records(),orders:[{...o,currency:'not-money'}]},{...records(),archivedProjects:[p]},{...records(),orders:[o,o]},{...records(),projects:Array(51).fill(p)}])assert.equal(accountRecords(raw),null);
  assert.deepEqual(accountRecords({projects:[],archivedProjects:[],orders:[]}),{projects:[],archivedProjects:[],orders:[]});
});
test('mutations require their exact acknowledgement and never retry a network failure',async()=>{
  let calls=0;
  const offline=async()=>{calls++;throw new TypeError('private network diagnostic');};
  await assert.rejects(accountMutation('/api/account',{method:'DELETE'},'deleted',offline));assert.equal(calls,1);
  for(const body of [null,{}, {deleted:'true'},{archived:true}])await assert.rejects(accountMutation('/api/account',{method:'DELETE'},'deleted',async()=>Response.json(body)),error=>error instanceof AccountRequestError);
  for(const ack of ['deleted','archived','restored','signedOut'])await accountMutation('/fixture',{method:'POST'},ack,async(_url,options)=>{assert.ok(options.signal);return Response.json({[ack]:true});});
  await assert.rejects(accountMutation('/fixture',{method:'POST'},'restored',async()=>new Response('bad json')),AccountRequestError);
  await assert.rejects(accountMutation('/fixture',{method:'DELETE'},'deleted',async()=>Response.json({code:'pending_order',privateDetail:'never display'},{status:409})),error=>error.status===409&&error.code==='pending_order');
});
test('credential cleanup is best-effort and archive never erases another project',()=>{
  let value=JSON.stringify([{id:'one',token:'a'},{id:'two',token:'b'}]);
  const storage={getItem:()=>value,setItem:(_key,next)=>{value=next;},removeItem:()=>{value=null;}};
  forgetAccountCredentials(()=>storage,'one');assert.deepEqual(JSON.parse(value),[{id:'two',token:'b'}]);
  value='corrupt-json';forgetAccountCredentials(()=>storage,'one');assert.equal(value,'corrupt-json');
  for(const factory of [()=>{throw new Error('denied');},()=>({getItem(){throw new Error();},setItem(){throw new Error();},removeItem(){throw new Error();}})])assert.doesNotThrow(()=>{forgetAccountCredentials(factory);forgetAccountCredentials(factory,'one');});
  forgetAccountCredentials(()=>storage);assert.equal(value,null);
});
test('action feedback keeps uncertain deletion distinct from confirmed failure and hides raw diagnostics',()=>{
  for(const action of ['archive','restore','delete','logout']){
    const error=new Error('PRIVATE_DIAGNOSTIC');assert.ok(!accountFeedback(action,error,true).includes(error.message));assert.match(accountFeedback(action,error,false),/[\u4e00-\u9fff]/);
    assert.match(accountFeedback(action,new AccountRequestError(401),true),/original account/);
  }
  assert.match(accountFeedback('delete',new Error(),true),/don't submit deletion repeatedly/);
  assert.match(accountFeedback('delete',new AccountRequestError(409,'pending_order'),true),/order/);
  assert.match(accountFeedback('archive',new AccountRequestError(409),true),/generating/);
});
