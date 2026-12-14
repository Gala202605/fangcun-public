import assert from 'node:assert/strict';
import test from 'node:test';
import { reportMeasurement, reportViewLabel } from '../lib/report-presentation.ts';

test('report dimensions share canonical conversions and explicitly label units', () => {
  assert.equal(reportMeasurement('89', 'area', 'imperial', 'en'), '957.99 sq ft');
  assert.equal(reportMeasurement('2.75', 'metres', 'imperial', 'en'), '9.02 ft');
  assert.equal(reportMeasurement(914.4, 'millimetres', 'imperial', 'en'), '36 in');
  assert.equal(reportMeasurement(914.4, 'millimetres', 'metric', 'zh'), '914.4 mm');
  for (const value of ['', '  ', 'invalid', 0, -1, Infinity]) assert.equal(reportMeasurement(value, 'metres', 'metric', 'en'), 'Not confirmed');
  assert.equal(reportMeasurement('', 'area', 'metric', 'zh'), '待确认');
});

test('view labels translate only known system suffixes, not names or filenames', () => {
  const name = '客厅 · 主视角 <test>';
  assert.equal(reportViewLabel(`${name} · 共享空间主视角`, 'en'), `${name} · Shared space — main`);
  assert.equal(reportViewLabel(`${name} · 卧室次视角 · 局部修改`, 'en'), `${name} · Bedroom alternate view · Detail edit`);
  assert.equal(reportViewLabel('我的客厅.png', 'en'), '我的客厅.png');
  assert.equal(reportViewLabel('Studio · 厨房主视角', 'en'), 'Studio · Kitchen — main');
  assert.equal(reportViewLabel('Studio · 卫生间主视角', 'en'), 'Studio · Bathroom — main');
  assert.equal(reportViewLabel('客厅 · 自定义视角', 'en'), '客厅 · 自定义视角');
  assert.equal(reportViewLabel('客厅 · 主视角', 'zh'), '客厅 · 主视角');
});
