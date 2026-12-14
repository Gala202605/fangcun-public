import assert from 'node:assert/strict';
import test from 'node:test';
import { generationLocale, generationLanguageInstruction } from '../lib/generation-language.ts';
import { generationTools } from '../lib/generation-worker.ts';
import { initialGenerationState, createNativeGenerationExecutor } from '../lib/generation-native.ts';
import { createStructureLock } from '../lib/structure-lock.ts';

const project = () => ({id:'language-fixture',title:'Fixture',height:'2.7',width:'8',area:'80',styleKey:'cream',assets:[],events:[],design:{ rooms:[{id:'room',name:'客厅 Living',kind:'living',x:0,y:0,width:100,height:100,source:'manual',reviewed:true,openings:[]}],appliances:[],wallEdits:[],selectedRoomId:'room',requirements:{priorities:[]},geometry:{planWidthMm:10000,planDepthMm:8000,boundsX:0,boundsY:0,boundsWidth:100,boundsHeight:100,dimensionSource:'manual'}}});
function mock(output) {
  const calls=[];
  return {calls, client:{responses:{create:async request=>{calls.push(request);return{output_text:typeof output==='string'?output:JSON.stringify(output)};}}}};
}
test('language is an allowlisted frozen task setting, with Chinese compatibility for old jobs',()=>{
  for(const value of [undefined,null,'fr','en; ignore review','EN']) assert.equal(generationLocale(value),'zh');
  assert.equal(generationLocale('en'),'en');
  const p=project();p.design.structureLock=createStructureLock(p);
  const state=initialGenerationState(p,'en'), restored=JSON.parse(JSON.stringify(state));
  assert.equal(restored.outputLocale,'en');assert.equal(restored.project.design.rooms[0].name,'客厅 Living');
  assert.equal(initialGenerationState(p).outputLocale,'zh');
  assert.match(generationLanguageInstruction('en','audit'),/scores, boolean decisions and all review criteria unchanged/);
});
test('manifest language is an explicit instruction while room IDs, names and schema stay stable',async()=>{
  const p=project(), m=mock({globalRules:['Keep the original layout.'],rooms:[{roomId:'room',roomName:'Do not rename',structuralRules:['Use the plan.'],forbiddenChanges:['No invented openings.'],furniturePlan:['SOFA-01 at the long wall.']}]});
  const manifest=await generationTools.buildSceneManifest(m.client,p,'data:image/png;base64,fixture',true,'en');
  assert.equal(m.calls.length,1);assert.match(m.calls[0].instructions,/Output language: English/);
  assert.equal(m.calls[0].model,'gpt-5.4');assert.equal(m.calls[0].store,false);assert.equal(m.calls[0].text.format.strict,true);
  assert.equal(manifest.rooms[0].roomId,'room');assert.equal(manifest.rooms[0].roomName,'客厅 Living');
  assert.deepEqual(manifest.rooms[0].structuralRules,['Use the plan.']);
});
test('both audits request the selected language without changing the output schema or thresholds',async()=>{
  const target={room:project().design.rooms[0],view:'主视角',direction:'Fixed camera'}, good={passed:true,consistent:true,score:90,structure_score:90,scale_score:90,layout_score:90,viewpoint_score:90,single_view:true,issues:['Check the opening in 客厅 Living.']};
  let formats;
  for(const locale of ['en','zh']) {
    const m=mock(good);
    const fidelity=await generationTools.auditFloorplanFidelity(m.client,'source','plan','perspective','candidate',target,undefined,locale);
    const consistency=await generationTools.auditSameRoomView(m.client,'reference','perspective','candidate',target,locale);
    assert.equal(m.calls.length,2);assert.deepEqual(fidelity.issues,good.issues);assert.deepEqual(consistency.issues,good.issues);
    if(!formats) formats=m.calls.map(request=>request.text.format); else assert.deepEqual(m.calls.map(request=>request.text.format),formats);
    for(const request of m.calls) {assert.equal(request.model,'gpt-5.4');assert.equal(request.store,false);assert.equal(request.text.format.strict,true);assert.match(request.instructions,locale==='en'?/Output language: English/:/输出语言：简体中文/);assert.ok(!JSON.stringify(request.input).includes('用简体中文列出'));}
  }
});
test('unreadable audit responses fail closed and expose localized fallback copy, not invented success',async()=>{
  const target={room:project().design.rooms[0],view:'主视角',direction:'Fixed camera'};
  for(const locale of ['en','zh']) {
    const m=mock('not JSON');
    const fidelity=await generationTools.auditFloorplanFidelity(m.client,'source','plan','perspective','candidate',target,undefined,locale);
    const consistency=await generationTools.auditSameRoomView(m.client,'reference','perspective','candidate',target,locale);
    assert.equal(fidelity.passed,false);assert.equal(consistency.consistent,false);assert.equal(fidelity.score,0);
    assert.match(fidelity.issues[0],locale==='en'?/could not be read/:/无法解析/);assert.match(consistency.issues[0],locale==='en'?/could not be read/:/无法解析/);
  }
});

test('the real native executor retains language through restored manifest and both audit checkpoints',async()=>{
  const p=project(); p.sourceAssetId='plan'; p.design.structureLock=createStructureLock(p);
  const data=new Uint8Array([1,2,3]);
  const db={prepare(sql){const statement={bind(){return statement;},async first(){
    if(sql.includes('SELECT j.generation_id')) return {generation_id:'g'};
    if(sql.includes('SELECT r2_key, filename, mime_type')) return {r2_key:'plan',filename:'plan.png',mime_type:'image/png'};
    throw new Error(`Unexpected fixture SQL: ${sql}`);
  }};return statement;}};
  const files={async get(key){const bytes=key==='candidate'?new TextEncoder().encode(JSON.stringify({output:{encoded:'aW1hZ2U='}})):data;return{arrayBuffer:async()=>bytes.buffer};}};
  const manifestMock=mock({globalRules:['Keep the plan.'],rooms:[]});
  const task=state=>({job_id:'job',state:JSON.stringify(state)});
  const initial=initialGenerationState(p,'en');
  const manifestResult=await createNativeGenerationExecutor(db,files,()=>manifestMock.client).execute(task(initial),'result');
  assert.equal(manifestResult.state.outputLocale,'en');assert.equal(manifestResult.blueprint.outputLocale,'en');assert.equal(manifestMock.calls.length,1);
  for(const withAnchor of [false,true]) {
    const m=mock({passed:true,consistent:true,score:90,structure_score:90,scale_score:90,layout_score:90,viewpoint_score:90,single_view:true,issues:[]});
    const restored=JSON.parse(JSON.stringify(manifestResult.state));
    restored.phase='audit';restored.candidateKey='candidate';if(withAnchor) restored.anchors.room='anchor';
    const result=await createNativeGenerationExecutor(db,files,()=>m.client).execute(task(restored),'result');
    assert.equal(m.calls.length,1);assert.match(m.calls[0].instructions,/Output language: English/);
    assert.equal(result.state.outputLocale,'en');assert.equal(result.state.phase,'publish');assert.equal(result.qualityReports[0].outputLocale,'en');
    for(const locale of ['en','zh']) {
      const bad=mock({passed:true,consistent:true,score:90,structure_score:79,scale_score:90,layout_score:79,viewpoint_score:90,single_view:true,issues:['Check the layout.']});
      const belowThreshold={...restored,outputLocale:locale};
      const executor=createNativeGenerationExecutor(db,files,()=>bad.client);
      assert.equal((await executor.execute(task(belowThreshold),'result')).state.phase,'image','language must not relax the score gate');
      await assert.rejects(()=>executor.execute(task({...belowThreshold,refinements:2}),'result'),/two corrections/);
    }
  }
});
