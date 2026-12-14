import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMeasurement, measurementInput, measurementUnit, parseMeasurement } from '../lib/measurements.ts';

test('imperial inputs convert to the existing metric storage contract', () => {
  assert.equal(parseMeasurement('10', 'metres', 'imperial'), '3.048');
  assert.equal(parseMeasurement('36', 'millimetres', 'imperial'), '914.4');
  assert.equal(parseMeasurement('1,000', 'area', 'imperial'), '92.90304');
  assert.equal(parseMeasurement('100 sq ft', 'area', 'metric'), '9.290304');
  assert.equal(parseMeasurement('2.75m', 'metres', 'imperial'), '2.75');
  assert.equal(parseMeasurement('900mm', 'millimetres', 'imperial'), '900');
  assert.equal(parseMeasurement('30', 'planMillimetres', 'imperial'), '9144');
  assert.equal(measurementUnit('planMillimetres', 'imperial'), 'ft');
});
test('feet/inches, inch fractions and typographic marks are fully parsed', () => {
  for (const value of ['8\' 6"', '8ft 6in', '8′ 6″']) assert.equal(parseMeasurement(value, 'metres', 'imperial'), '2.5908');
  assert.equal(parseMeasurement('8′ 6½″', 'millimetres', 'imperial'), '2603.5');
  assert.equal(parseMeasurement('36 1/2 in', 'millimetres', 'imperial'), '927.1');
  assert.equal(parseMeasurement('½″', 'millimetres', 'imperial'), '12.7');
  assert.equal(parseMeasurement('9ft', 'millimetres', 'metric'), '2743.2');
});
test('ambiguous numbers, invalid suffixes and out-of-range dimensions are rejected', () => {
  for (const value of ['', 'NaN', 'Infinity', '-1', '2,75', '1.2e3', '10 yards', '10mm rubbish', '1/0', '5/4', '8\' 12"', '8\' six"']) assert.equal(parseMeasurement(value, 'metres', 'imperial'), null, value);
  assert.equal(parseMeasurement('10m', 'area', 'metric'), null);
  assert.equal(parseMeasurement('10sqft', 'metres', 'imperial'), null);
  assert.equal(parseMeasurement('40', 'millimetres', 'imperial', 1, 1000), null);
  assert.equal(parseMeasurement('0', 'millimetres', 'imperial', 0, 2500), '0');
});
test('formatting is display-only and keeps the original metric source untouched', () => {
  const source = Object.freeze({ area: '89', height: '2.75', width: 900 });
  assert.equal(measurementInput(source.height, 'metres', 'imperial'), '9.0223');
  assert.equal(measurementInput(source.height, 'metres', 'metric'), '2.75');
  assert.equal(formatMeasurement(source.width, 'millimetres', 'imperial'), '35.43 in');
  assert.equal(measurementUnit('area', 'imperial'), 'sq ft');
  assert.equal(source.height, '2.75');
});
