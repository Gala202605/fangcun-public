import test from 'node:test';
import assert from 'node:assert/strict';
import { getRoomCoverage } from '../lib/room-coverage.ts';
import { projectToSceneGraph, getSceneGraphIssues } from '../lib/scene-graph.ts';
import { createStructureLock, standardCameraPlan, isStructureLockCurrent, structureFingerprint } from '../lib/structure-lock.ts';
import { generationTools } from '../lib/generation-worker.ts';
import { footprintInsidePolygon, objectFootprint, pointInFloorPolygon } from '../lib/spatial-geometry.ts';
import { translate } from '../lib/i18n.ts';

const room = (id, kind, x, width) => ({ id, name: id, kind, x, y: 0, width, height: 100, source: 'manual', reviewed: true, openings: [] });
function fixture(kind = 'studio_kitchen') {
  return { id: 'shared-test', height: '2.7', area: '70', width: '8', styleKey: 'cream', title: 'Shared test', material: '', light: '', assets: [], design: { rooms: [room('Studio with kitchenette', kind, 0, 75), room('Bathroom', 'bathroom', 75, 25)], appliances: [], wallEdits: [], selectedRoomId: 'Studio with kitchenette', requirements: { household: '', budget: '', priorities: [], specialNeeds: '', existingItems: '' }, geometry: { planWidthMm: 10000, planDepthMm: 8000, boundsX: 0, boundsY: 0, boundsWidth: 100, boundsHeight: 100, dimensionSource: 'manual' } } };
}
test('two physical rooms can cover a studio home; an unknown missing function is not invented', () => {
  assert.equal(getRoomCoverage(fixture().design.rooms).complete, true);
  const withoutKitchen = fixture('studio');
  assert.deepEqual(getRoomCoverage(withoutKitchen.design.rooms).missing.map((item) => item.key), ['kitchen']);
  withoutKitchen.design.rooms.push(room('Kitchen', 'kitchen', 50, 25));
  assert.equal(getRoomCoverage(withoutKitchen.design.rooms).complete, true);
});
test('an open living/kitchen home with separate bedroom and bath is covered', () => {
  const p = fixture('living_dining_kitchen');
  p.design.rooms.push({ ...room('Bedroom', 'bedroom', 0, 50), y: 50, height: 50 });
  assert.equal(getRoomCoverage(p.design.rooms).complete, true);
  assert.equal(standardCameraPlan(p).filter((shot) => shot.view === '餐厅主视角').length, 0);
});
test('shared functions add furniture hints, never additional rooms or partition walls', () => {
  const p = fixture(), graph = projectToSceneGraph(p), ordinary = projectToSceneGraph({ ...p, design: { ...p.design, rooms: p.design.rooms.map((item, index) => index ? item : { ...item, kind: 'living' }) } });
  assert.equal(graph.rooms.length, 2); assert.equal(graph.walls.length, ordinary.walls.length);
  const shared = graph.objects.filter((item) => item.roomId === p.design.rooms[0].id);
  for (const suffix of ['-sofa', '-bed', '-cabinet']) assert.ok(shared.some((item) => item.id.endsWith(suffix)), suffix);
  assert.ok(shared.every((item) => footprintInsidePolygon(objectFootprint(item), graph.rooms[0].polygon)));
  assert.equal(getSceneGraphIssues(p).filter((issue) => issue.severity === 'block').length, 0);
});
test('shared-space hints omit an adult bed that cannot fit instead of shrinking it to toy scale', () => {
  const p = fixture(); p.design.geometry.planWidthMm = 5000; p.design.geometry.planDepthMm = 4000;
  const beds = projectToSceneGraph(p).objects.filter((item) => item.id.endsWith('-bed'));
  assert.equal(beds.length, 0);
});
test('locked and fallback targets share one camera policy and reuse the same physical studio ID', () => {
  const p = fixture(), shots = standardCameraPlan(p), graph = projectToSceneGraph(p);
  assert.equal(shots.length, 6);
  const studioShots = shots.filter((shot) => shot.roomId === p.design.rooms[0].id);
  assert.equal(studioShots.length, 5);
  assert.equal(new Set(studioShots.map((shot) => JSON.stringify(shot.camera.position))).size, 5);
  assert.ok(studioShots.every((shot) => pointInFloorPolygon(shot.camera.position, graph.rooms[0].polygon)));
  const before = generationTools.generationTargets(p);
  p.design.structureLock = createStructureLock(p); assert.equal(isStructureLockCurrent(p), true);
  assert.deepEqual(generationTools.generationTargets(p), before);
  const prompt = generationTools.targetPrompt(p, before[0], 'establish');
  assert.match(prompt, /不得.*虚构隔墙/); assert.doesNotMatch(prompt, /符合中国住宅常用尺寸/);
  p.design.rooms[0].kind = 'studio'; assert.equal(isStructureLockCurrent(p), false);
});
test('new shared-space labels, views and missing-use copy are translated', () => {
  for (const value of ['单间起居卧室', '单间起居卧室含开放厨房', '开放式客厨', '开放式客餐厨', '共享空间主视角', '共享空间反向视角', '共享空间侧视角', '类居住功能', '同一房间可兼多种功能；按真实隔墙标注，不必拆分开放区域。']) assert.doesNotMatch(translate(value, 'en'), /[\u3400-\u9fff]/);
});
test('ordinary locks retain their version while old shared-room locks require confirmation', () => {
  const legacy = (p) => {
    const text = JSON.stringify({ spatialVersion: 2, height: p.height, area: p.area, geometry: p.design.geometry || null, rooms: p.design.rooms, appliances: p.design.appliances, wallEdits: p.design.wallEdits });
    let hash = 2166136261; for (let index = 0; index < text.length; index++) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 16777619); }
    return `FC-${(hash >>> 0).toString(16).padStart(8, '0').toUpperCase()}`;
  };
  const ordinary = fixture('living'); assert.equal(structureFingerprint(ordinary), legacy(ordinary));
  const shared = fixture(); assert.notEqual(structureFingerprint(shared), legacy(shared));
  shared.design.structureLock = { ...createStructureLock(shared), fingerprint: legacy(shared) };
  assert.equal(isStructureLockCurrent(shared), false);
});
