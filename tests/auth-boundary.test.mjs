import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublicAuthReady, resolveRequestIdentity } from "../lib/auth-policy.ts";

test("trusted proxy rejects Sites headers and development fallback", () => {
  const headers = new Headers({ "oai-authenticated-user-id": "attacker" });
  for (const development of [true, false]) {
    assert.equal(resolveRequestIdentity(headers, "trusted_proxy", "secret", development), null);
    assert.equal(resolveRequestIdentity(headers, "trusted_proxy", "", development), null);
  }
});
test("trusted identity wins over conflicting Sites identity", () => {
  const headers = new Headers({ "oai-authenticated-user-id": "attacker", "x-fangcun-user-id": "owner", "x-fangcun-auth-secret": "secret" });
  assert.equal(resolveRequestIdentity(headers, "trusted_proxy", "secret", false).id, "owner");
  assert.equal(resolveRequestIdentity(headers, "trusted_proxy", "wrong", false), null);
});
test("Sites mode keeps local preview identity but production requires identity", () => {
  assert.equal(resolveRequestIdentity(new Headers(), "sites", "", false), null);
  assert.equal(resolveRequestIdentity(new Headers(), "sites", "", true).id, "sites-local-user");
});

test("only a fully configured trusted proxy is public-login ready", () => {
  assert.equal(isPublicAuthReady("sites", "", ""), false);
  assert.equal(isPublicAuthReady("trusted_proxy", "https://login.example.cn/start", "secret"), true);
  assert.equal(isPublicAuthReady("trusted_proxy", "http://login.example.cn/start", "secret"), false);
  assert.equal(isPublicAuthReady("trusted_proxy", "https://login.example.cn/start", ""), false);
});
