import assert from "node:assert/strict";
import test from "node:test";
import { validateCadPreview } from "../lib/file-validation.ts";

test("CAD converter output must match its declared file signature", () => {
  assert.equal(validateCadPreview(Uint8Array.from([137,80,78,71,13,10,26,10,0]), "image/png"), true);
  assert.equal(validateCadPreview(new TextEncoder().encode("%PDF-1.7"), "application/pdf"), true);
  assert.equal(validateCadPreview(new TextEncoder().encode("<html>error</html>"), "application/pdf"), false);
  assert.equal(validateCadPreview(Uint8Array.from([137,80,78,71]), "image/png"), false);
});
