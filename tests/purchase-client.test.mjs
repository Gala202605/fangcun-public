import assert from 'node:assert/strict';
import test from 'node:test';
import { publicPricing, purchaseRequestKey, clearPurchaseRequestKey, safeCheckoutDestination } from '../lib/purchase-client.ts';
const pricing = () => ({offers:[{planCode:'single_home_launch',amountCents:1500,currency:'USD'}],paymentStatus:{market:'global',ready:true,mode:'test',providers:['stripe']}});
test('pricing accepts the server contract without inventing prices or exposing extra fields',()=>{
  assert.deepEqual(publicPricing({...pricing(),privateKey:'never returned'}),pricing());
  assert.deepEqual(publicPricing({offers:[],paymentStatus:{market:'global',ready:false,mode:'unconfigured',providers:['stripe']}}).offers,[]);
  for(const input of [null,{}, {...pricing(),offers:[]},{...pricing(),offers:[...pricing().offers,...pricing().offers]},{...pricing(),paymentStatus:{...pricing().paymentStatus,ready:'true'}},{...pricing(),paymentStatus:{...pricing().paymentStatus,providers:['wechat']}},{...pricing(),paymentStatus:{...pricing().paymentStatus,mode:'unexpected'}}]) assert.equal(publicPricing(input),null);
  for(const amountCents of [0,-1,1.2,NaN,Number.MAX_SAFE_INTEGER+1]) assert.equal(publicPricing({...pricing(),offers:[{...pricing().offers[0],amountCents}]}),null);
  assert.equal(publicPricing({...pricing(),offers:[{...pricing().offers[0],currency:'US'}]}),null);
});
test('privacy/storage failures keep the same request key within the mounted checkout',()=>{
  const memory=new Map(); let creates=0;
  const denied=()=>{throw new Error('storage blocked');}, random=()=>`valid-key-number-${++creates}`;
  assert.equal(purchaseRequestKey('project:one',memory,denied,random),'valid-key-number-1');
  assert.equal(purchaseRequestKey('project:one',memory,denied,random),'valid-key-number-1');
  assert.equal(purchaseRequestKey('project:two',memory,denied,random),'valid-key-number-2');
  clearPurchaseRequestKey('project:one',memory,denied);
  assert.equal(purchaseRequestKey('project:one',memory,denied,random),'valid-key-number-3');
});
test('persisted retries survive remounts and terminal replies ignore a stale read-only value',()=>{
  let value='persisted-request-key-123';
  const readonly=()=>({getItem:()=>value,setItem:()=>{throw new Error('read only');},removeItem:()=>{throw new Error('read only');}});
  const memory=new Map();
  assert.equal(purchaseRequestKey('slot',memory,readonly,()=>assert.fail('must reuse persisted key')),value);
  assert.equal(purchaseRequestKey('slot',new Map(),readonly,()=>assert.fail('must reuse after remount')),value);
  clearPurchaseRequestKey('slot',memory,readonly);
  assert.equal(purchaseRequestKey('slot',memory,readonly,()=>'new-request-key-123'),'new-request-key-123');
  value='corrupt';
  assert.equal(purchaseRequestKey('slot',new Map(),readonly,()=>'recovered-request-key'),'recovered-request-key');
});
test('checkout redirects reject credentials, script URLs and production HTTP',()=>{
  assert.equal(safeCheckoutDestination('https://checkout.stripe.com/c/pay/test',false),'https://checkout.stripe.com/c/pay/test');
  for(const url of ['javascript:alert(1)','data:text/html,test','http://localhost:3000/pay','https://user:secret@checkout.stripe.com/c/pay/test','not a URL']) assert.equal(safeCheckoutDestination(url,false),null);
  assert.equal(safeCheckoutDestination('http://localhost:3000/pay',true),'http://localhost:3000/pay');
  assert.equal(safeCheckoutDestination('http://untrusted.test/pay',true),null);
});
