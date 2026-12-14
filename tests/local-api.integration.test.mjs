import { test } from "node:test";
import assert from "node:assert/strict";

// Explicit opt-in suite. Uses the running local D1/R2-backed app, never paid AI.
const base = "http://127.0.0.1:3000";
test("real project persistence, token boundary and empty-structure gate", async () => {
  const created = await fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: `接口回归 ${new Date().toISOString()}`, city: "自动测试" }) });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const endpoint = `${base}/api/projects/${project.id}`;
  const headers = { "x-project-token": project.accessToken };
  const denied = await fetch(endpoint, { headers: { "x-project-token": "invalid-token" } });
  assert.equal(denied.status, 404);
  const fetched = await fetch(endpoint, { headers });
  assert.equal(fetched.status, 200);
  assert.equal((await fetched.json()).project.id, project.id);
  const locked = await fetch(`${endpoint}/lock`, { method: "POST", headers });
  assert.equal(locked.status, 422);
  assert.equal((await locked.json()).charged, false);
  const again = await fetch(endpoint, { headers });
  assert.equal((await again.json()).project.entitlement.generationBudgetUsed, project.entitlement.generationBudgetUsed);
  console.log(`Preserved integration test project: ${project.id}`);
});

test("real R2 upload is private and available with the project token", async () => {
  const created = await fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: `文件接口回归 ${new Date().toISOString()}`, city: "自动测试" }) });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXsAAAAASUVORK5CYII=", "base64");
  const form = new FormData();
  form.set("file", new File([bytes], "integration-floorplan.png", { type: "image/png" }));
  const upload = await fetch(`${base}/api/projects/${project.id}/upload`, { method: "POST", headers: { "x-project-token": project.accessToken }, body: form });
  assert.equal(upload.status, 200);
  const uploaded = await upload.json();
  const source = uploaded.project.assets.find(asset => asset.id === uploaded.project.sourceAssetId);
  assert.ok(source?.url);
  const signedAssetUrl = new URL(source.url, base);
  const unsignedAssetUrl = new URL(signedAssetUrl);
  unsignedAssetUrl.search = "";
  assert.equal((await fetch(unsignedAssetUrl)).status, 404);
  const asset = await fetch(signedAssetUrl);
  // The signed URL already contains the project token.
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await asset.arrayBuffer()).byteLength, bytes.byteLength);
  console.log(`Preserved upload integration project: ${project.id}`);
});

test("share rotation revokes the old link and preview projects cannot download originals", async () => {
  const created = await fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: `分享接口回归 ${new Date().toISOString()}`, city: "自动测试" }) });
  assert.equal(created.status, 201);
  const { project } = await created.json();
  const endpoint = `${base}/api/projects/${project.id}`;
  const headers = { "x-project-token": project.accessToken };
  const originalShare = new URL(project.shareUrl, base);
  assert.equal((await fetch(originalShare)).status, 200);
  const rotated = await fetch(`${endpoint}/share`, { method: "POST", headers });
  assert.equal(rotated.status, 200);
  const rotatedProject = (await rotated.json()).project;
  assert.notEqual(rotatedProject.shareUrl, project.shareUrl);
  assert.equal((await fetch(originalShare)).status, 404);
  assert.equal((await fetch(new URL(rotatedProject.shareUrl, base))).status, 200);
  const lockedDownload = await fetch(`${endpoint}/download?token=${encodeURIComponent(project.accessToken)}`);
  assert.equal(lockedDownload.status, 402);
  assert.match((await lockedDownload.json()).message, /付款后/);
  const deniedDownload = await fetch(`${endpoint}/download?token=invalid-token`);
  assert.equal(deniedDownload.status, 404);
  console.log(`Preserved share integration project: ${project.id}`);
});

test("ops can acknowledge and reopen a historical generation failure", async () => {
  const before = await fetch(`${base}/api/ops/summary`);
  assert.equal(before.status, 200);
  const summary = await before.json();
  const target = summary.failedJobItems[0];
  if (!target) {
    console.log("No historical generation failure available for acknowledgement regression.");
    return;
  }
  const endpoint = `${base}/api/ops/jobs/${target.id}/resolve`;
  try {
    const resolved = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resolved: true }) });
    assert.equal(resolved.status, 200);
    assert.equal((await resolved.json()).resolved, true);
    const afterResolve = await (await fetch(`${base}/api/ops/summary`)).json();
    assert.equal(afterResolve.failedJobItems.some(job => job.id === target.id), false);
    assert.equal(afterResolve.resolvedJobItems.some(job => job.id === target.id), true);
  } finally {
    const reopened = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resolved: false }) });
    assert.equal(reopened.status, 200);
  }
  const afterReopen = await (await fetch(`${base}/api/ops/summary`)).json();
  assert.equal(afterReopen.failedJobItems.some(job => job.id === target.id), true);
});
