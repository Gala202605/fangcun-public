import assert from "node:assert/strict";
import test from "node:test";

import { shouldForwardUpstreamHeader } from "../scripts/openai-local-proxy.mjs";

test("local proxy removes headers invalidated by transparent decompression", () => {
  assert.equal(shouldForwardUpstreamHeader("content-encoding"), false);
  assert.equal(shouldForwardUpstreamHeader("Content-Length"), false);
  assert.equal(shouldForwardUpstreamHeader("transfer-encoding"), false);
  assert.equal(shouldForwardUpstreamHeader("content-type"), true);
  assert.equal(shouldForwardUpstreamHeader("x-request-id"), true);
});
