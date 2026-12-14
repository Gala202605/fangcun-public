import assert from 'node:assert/strict';
import test from 'node:test';
import { sceneIssueCopy } from '../lib/scene-issue-copy.ts';
import { getSceneGraphIssues } from '../lib/scene-graph.ts';

const issue = (code, names = ['客厅 Living，门', '厨房 Kitchen']) => ({ code, severity: 'block', names, message: '原始提示' });

test('structured issue templates preserve names, punctuation and markup as text', () => {
  const name = '客厅 Living，与窗 <b>床</b>';
  assert.equal(sceneIssueCopy(issue('room_unreviewed', [name]), 'en', 'metric'), `Check the use and boundary of ${name}.`);
  assert.equal(sceneIssueCopy(issue('object_outside_room'), 'en', 'metric'), '客厅 Living，门 extends beyond 厨房 Kitchen. Move or rotate it.');
  assert.equal(sceneIssueCopy(issue('objects_overlap'), 'en', 'metric'), '客厅 Living，门 overlaps 厨房 Kitchen. Adjust their positions.');
});

test('thresholds follow display units without changing metric validation rules', () => {
  const small = issue('room_too_small', ['Studio']);
  assert.match(sceneIssueCopy(small, 'en', 'metric'), /0\.9 m\./);
  assert.match(sceneIssueCopy(small, 'en', 'imperial'), /2\.95 ft\./);
  assert.match(sceneIssueCopy(issue('object_clearance_low'), 'en', 'imperial'), /3\.15 in/);
  assert.match(sceneIssueCopy(small, 'zh', 'imperial'), /Studio估算净尺寸不足2\.95 ft/);
  assert.equal(sceneIssueCopy(small, 'zh', 'metric'), small.message);
  assert.equal(small.message, '原始提示');
});

test('every current scene issue code has an English template', () => {
  for (const code of ['room_unreviewed', 'room_outline_complex', 'room_outline_too_small', 'room_outline_crossed', 'opening_edge_missing', 'room_too_small', 'object_room_missing', 'object_invalid_size', 'object_outside_room', 'object_too_tall', 'object_clearance_low', 'object_blocks_door', 'objects_overlap', 'opening_without_wall', 'wall_too_short']) {
    assert.doesNotMatch(sceneIssueCopy(issue(code, ['Item', 'Room']), 'en', 'metric'), /[\u3400-\u9fff]/, code);
  }
  assert.equal(sceneIssueCopy({ ...issue('__proto__'), message: 'Unknown check' }, 'en', 'metric'), 'Unknown check');
});

test('actual validator emits structured names and retains the original API message', () => {
  const name = '客厅 Living，门';
  const project = { width: 8, height: 2.8, area: 80, design: {
    rooms: [{ id: 'r', name, kind: 'living', x: 5, y: 5, width: 90, height: 90, reviewed: false, source: 'manual', openings: [] }],
    appliances: [], wallEdits: [], geometry: { planWidthMm: 10000, planDepthMm: 8000, boundsX: 0, boundsY: 0, boundsWidth: 100, boundsHeight: 100 },
  } };
  const result = getSceneGraphIssues(project).find(item => item.code === 'room_unreviewed');
  assert.deepEqual(result.names, [name]);
  assert.equal(result.message, `${name}的用途和边界尚未人工确认。`);
  assert.equal(sceneIssueCopy(result, 'en', 'metric'), `Check the use and boundary of ${name}.`);
});
