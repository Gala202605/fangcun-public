import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { Vector3 } from 'three';
import { footprintInsidePolygon, footprintsOverlap, footprintWallClearance, objectFootprint, pointInFloorPolygon, rotateFloorPoint } from '../lib/spatial-geometry.ts';
import { getSceneGraphIssues, planPointToScenePoint, projectToSceneGraph, scenePointToPlanPoint } from '../lib/scene-graph.ts';
import { autoPlaceAppliance } from '../lib/appliance-placement.ts';
import { createSceneControlPng, createPerspectiveControlPng } from '../lib/scene-control-map.ts';
import { createDxfPreviewSvg, parseDxfPolygons, parseDxfSegments } from '../lib/dxf-preview.ts';
import { supportsFloorplanGeneration, supportsFloorplanVision } from '../lib/file-validation.ts';
import { assertStructureLockCurrent, createStructureLock, isStructureLockCurrent, structureFingerprint } from '../lib/structure-lock.ts';

const near = (actual, expected, tolerance = 1e-8) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should equal ${expected}`);
const box = (x = 0, z = 0, width = 1.2, depth = .5, rotation = 0) => ({ center: { x, z }, width, depth, rotation });
const polygon = (points) => points.map(([x, z]) => ({ x, z }));
function fixture() {
  return { id: 'spatial-test', height: '2.76', area: '60', assets: [], design: {
    rooms: [{ id: 'room', name: '测试空间', kind: 'room', x: 10, y: 20, width: 80, height: 60, source: 'manual', reviewed: true, openings: [] }],
    appliances: [], wallEdits: [], selectedRoomId: 'room', requirements: {},
    geometry: { planWidthMm: 10000, planDepthMm: 6000, boundsX: 10, boundsY: 20, boundsWidth: 80, boundsHeight: 60, dimensionSource: 'manual', notes: '' },
  } };
}
const appliance = (overrides = {}) => ({ id: 'item', roomId: 'room', name: '测试冰箱', category: '家电', widthMm: 1200, depthMm: 500, heightMm: 1800, x: 50, y: 50, rotation: 0, assetId: null, ...overrides });
const hasIssue = (project, code) => getSceneGraphIssues(project).some((issue) => issue.code === code && issue.severity === 'block');

for (const rotation of [0, 30, 90, 180, 270]) test(`local dimensions and Three.js rotation agree at ${rotation} degrees`, () => {
  const project = fixture(); project.design.appliances = [appliance({ rotation })];
  const object = projectToSceneGraph(project).objects.find((item) => item.editable);
  near(object.width, 1.2); near(object.depth, .5); near(object.height, 1.8);
  const corners = objectFootprint(object);
  const locals = [[-.6, -.25], [.6, -.25], [.6, .25], [-.6, .25]];
  locals.forEach(([x, z], index) => {
    const three = new Vector3(x, 0, z).applyAxisAngle(new Vector3(0, 1, 0), -rotation * Math.PI / 180);
    near(three.x + object.center.x, corners[index].x); near(three.z + object.center.z, corners[index].z);
  });
});

test('non-square cropped drawing projects physical dimensions correctly and roundtrips', () => {
  const graph = projectToSceneGraph(fixture());
  const point = { x: 33.4, y: 72.1 };
  const result = scenePointToPlanPoint(planPointToScenePoint(point, graph), graph);
  near(result.x, point.x); near(result.y, point.y);
  const footprint = objectFootprint(box()).map((p) => scenePointToPlanPoint(p, graph));
  near(footprint[1].x - footprint[0].x, 9.6);
  near(footprint[2].y - footprint[1].y, 5);
  assert.ok(scenePointToPlanPoint({ x: 20, z: 20 }, graph).x > 100, 'diagnostic projection must not clip invalid geometry');
});

test('all corners inside is insufficient for a concave notch', () => {
  const room = polygon([[0, 0], [6, 0], [6, 6], [4, 6], [4, 2], [2, 2], [2, 6], [0, 6]]);
  const footprint = objectFootprint(box(3, 4, 4, 1));
  assert.ok(footprint.every((point) => pointInFloorPolygon(point, room)));
  assert.equal(footprintInsidePolygon(footprint, room), false);
});

test('edge touching is allowed, positive wall clearance remains measurable', () => {
  const room = polygon([[-2, -2], [2, -2], [2, 2], [-2, 2]]);
  const footprint = objectFootprint(box(0, 0, 2, 2));
  assert.equal(footprintInsidePolygon(footprint, room), true);
  near(footprintWallClearance(footprint, room), 1);
  assert.equal(footprintInsidePolygon(objectFootprint(box(0, 0, 4, 4)), room), true);
});

test('rotated narrow boxes can have overlapping AABBs without colliding', () => {
  const first = objectFootprint(box(0, 0, 3, .2, 45));
  const offset = rotateFloorPoint({ x: 0, z: .5 }, 45);
  assert.equal(footprintsOverlap(first, objectFootprint(box(offset.x, offset.z, 3, .2, 45))), false);
  assert.equal(footprintsOverlap(first, objectFootprint(box(0, 0, 3, .2, 45))), true);
  assert.equal(footprintsOverlap(objectFootprint(box(0, 0, 1, 1)), objectFootprint(box(1, 0, 1, 1))), false);
});

test('center inside but rotated footprint outside blocks generation', () => {
  const project = fixture(); project.design.appliances = [appliance({ y: 23, rotation: 90 })];
  assert.equal(hasIssue(project, 'object_outside_room'), true);
  project.design.appliances[0].rotation = 0;
  assert.equal(hasIssue(project, 'object_outside_room'), false);
});

test('collision is detected between explicitly placed items', () => {
  const project = fixture(); project.design.appliances = [appliance(), appliance({ id: 'second', x: 51, rotation: 30 })];
  assert.equal(hasIssue(project, 'objects_overlap'), true);
  project.design.appliances[1].x = 75;
  assert.equal(hasIssue(project, 'objects_overlap'), false);
});

test('invalid size and excessive height block generation', () => {
  const project = fixture(); project.design.appliances = [appliance({ heightMm: 2800 })];
  assert.equal(hasIssue(project, 'object_too_tall'), true);
  project.design.appliances[0].widthMm = NaN;
  assert.equal(hasIssue(project, 'object_invalid_size'), true);
});

test('door clearance blocks a correctly contained object', () => {
  const project = fixture();
  project.design.rooms[0].openings = [{ id: 'door', kind: 'door', edgeIndex: 0, offset: .5, widthMm: 900, sillHeightMm: 0 }];
  project.design.appliances = [appliance({ y: 23 })];
  assert.equal(hasIssue(project, 'object_outside_room'), false);
  assert.equal(hasIssue(project, 'object_blocks_door'), true);
});

for (const [name, kind, expected] of [['厨房', 'kitchen', '橱柜'], ['儿童房', 'bedroom', '床'], ['书房', 'study', null]]) test(`${name} uses the correct default furniture`, () => {
  const project = fixture(); Object.assign(project.design.rooms[0], { name, kind });
  const objects = projectToSceneGraph(project).objects;
  if (expected) assert.ok(objects.some((item) => item.name === expected));
  if (kind !== 'bedroom') assert.ok(!objects.some((item) => item.name === '床'));
});

test('wall-partition rooms must be reviewed before freezing', () => {
  const project = fixture(); Object.assign(project.design.rooms[0], { source: 'wall_edit', reviewed: false });
  assert.equal(hasIssue(project, 'room_unreviewed'), true);
});

test('default blocks outside an irregular room are omitted, not sent as valid layout', () => {
  const project = fixture(); const room = project.design.rooms[0];
  Object.assign(room, { name: '卧室', kind: 'bedroom', outline: [[10, 20], [90, 20], [90, 80], [60, 80], [60, 40], [40, 40], [40, 80], [10, 80]].map(([x, y]) => ({ x, y })) });
  const graph = projectToSceneGraph(project);
  assert.equal(graph.objects.length, 0);
});

test('a specified appliance takes priority over an overlapping default cabinet', () => {
  const project = fixture(); Object.assign(project.design.rooms[0], { name: '厨房', kind: 'kitchen' });
  const initial = projectToSceneGraph(project); const cabinet = initial.objects.find((item) => item.name === '橱柜');
  assert.ok(cabinet);
  const position = scenePointToPlanPoint(cabinet.center, initial);
  project.design.appliances = [appliance(position)];
  const updated = projectToSceneGraph(project);
  assert.ok(updated.objects.some((item) => item.editable));
  assert.ok(!updated.objects.some((item) => item.name === '橱柜'));
});

for (const shape of ['rectangle', 'concave']) test(`automatic placement in ${shape} remains valid after coordinate rounding`, () => {
  const project = fixture(); const room = project.design.rooms[0];
  if (shape === 'concave') room.outline = [[10, 20], [90, 20], [90, 80], [55, 80], [55, 45], [10, 45]].map(([x, y]) => ({ x, y }));
  room.openings = [{ id: 'door', kind: 'door', edgeIndex: 0, offset: .5, widthMm: 900, sillHeightMm: 0 }];
  project.design.appliances = [appliance({ id: 'existing', x: 75, y: 60, rotation: 30 })];
  const result = autoPlaceAppliance(project, room, appliance());
  assert.equal(result.safe, true);
  project.design.appliances.push(appliance({ x: result.x, y: result.y, rotation: result.rotation }));
  assert.deepEqual(getSceneGraphIssues(project).filter((issue) => issue.severity === 'block'), []);
});

for (const request of [{ widthMm: 20000 }, { heightMm: 3000 }, { depthMm: 0 }]) test(`unsafe automatic placement rejected: ${JSON.stringify(request)}`, () => {
  const project = fixture();
  assert.equal(autoPlaceAppliance(project, project.design.rooms[0], appliance(request)).safe, false);
});

test('new structure lock is current; changed area and old spatial versions are not', () => {
  const project = fixture(); project.design.structureLock = createStructureLock(project);
  assert.equal(isStructureLockCurrent(project), true);
  assert.doesNotThrow(() => assertStructureLockCurrent(project));
  const original = structureFingerprint(project); project.area = '85';
  assert.notEqual(structureFingerprint(project), original);
  assert.equal(isStructureLockCurrent(project), false);
  assert.throws(() => assertStructureLockCurrent(project), (error) => error.status === 422);
  project.area = '60'; project.design.structureLock.fingerprint = 'FC-LEGACY';
  assert.equal(isStructureLockCurrent(project), false);
});

function decodePng(bytes) {
  const png = Buffer.from(bytes); const width = png.readUInt32BE(16); const height = png.readUInt32BE(20); const chunks = [];
  for (let cursor = 8; cursor < png.length;) {
    const length = png.readUInt32BE(cursor);
    if (png.toString('ascii', cursor + 4, cursor + 8) === 'IDAT') chunks.push(png.subarray(cursor + 8, cursor + 8 + length));
    cursor += length + 12;
  }
  const rows = inflateSync(Buffer.concat(chunks));
  assert.equal(rows.length, height * (width * 4 + 1));
  for (let y = 0; y < height; y++) assert.equal(rows[y * (width * 4 + 1)], 0, 'encoder uses unfiltered rows');
  return { width, height, rows };
}

for (const rotation of [0, 90]) test(`top-down control PNG preserves ${rotation}-degree appliance footprint`, async () => {
  const project = fixture(); project.design.appliances = [appliance({ rotation })];
  const { width, height, rows } = decodePng(await createSceneControlPng(project));
  let minX = width, maxX = 0, minY = height, maxY = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = y * (width * 4 + 1) + 1 + x * 4;
    if (rows[index] === 225 && rows[index + 1] === 67 && rows[index + 2] === 67) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  assert.ok(maxX > minX && maxY > minY);
  const scale = Math.min((768 - 68) / 10, (512 - 68) / 6);
  near(maxX - minX, (rotation ? .5 : 1.2) * scale, 5);
  near(maxY - minY, (rotation ? 1.2 : .5) * scale, 5);
});

test('perspective control PNG is deterministic for the same locked camera', async () => {
  const project = fixture(); project.design.appliances = [appliance({ rotation: 30 })];
  const camera = { position: { x: 3, y: 3, z: 5 }, target: { x: 0, y: .5, z: 0 }, fov: 65 };
  const first = await createPerspectiveControlPng(project, 'room', '主视角', camera);
  const second = await createPerspectiveControlPng(project, 'room', '主视角', camera);
  assert.deepEqual(first, second);
  const decoded = decodePng(first); assert.ok(decoded.width > 0 && decoded.height > 0);
});

test('ASCII DXF linework becomes a bounded SVG preview without guessing rooms', () => {
  const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', 'WALL', '10', '0', '20', '0', '11', '6000', '21', '0', '0', 'LWPOLYLINE', '70', '1', '10', '0', '20', '0', '10', '6000', '20', '0', '10', '6000', '20', '4000', '0', 'ENDSEC', '0', 'EOF'].join('\n');
  const segments = parseDxfSegments(dxf);
  assert.equal(segments.length, 4);
  assert.equal(parseDxfPolygons(dxf).length, 1);
  const svg = createDxfPreviewSvg('户型.dxf', segments);
  assert.ok(svg?.startsWith('<svg '));
  assert.ok(svg?.includes('户型.dxf') || svg?.includes('&#x'));
  assert.deepEqual(parseDxfSegments('0\nSECTION\n2\nENTITIES\n0\nENDSEC'), []);
});

test('DXF SVG is interactive-only and never treated as a generation input', () => {
  assert.equal(supportsFloorplanVision('image/svg+xml'), false);
  assert.equal(supportsFloorplanVision('application/pdf'), true);
  assert.equal(supportsFloorplanGeneration('image/svg+xml'), false);
  assert.equal(supportsFloorplanGeneration('image/png'), true);
});
