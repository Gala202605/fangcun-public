import assert from "node:assert/strict";
import test from "node:test";
import { normalizeModelConfidence } from "../lib/floorplan-assessment.ts";
test("room confidence accepts both fractional and percentage model output", () => {
  assert.equal(normalizeModelConfidence(.84), .84);
  assert.equal(normalizeModelConfidence(84), .84);
  assert.equal(normalizeModelConfidence(150), 1);
});
