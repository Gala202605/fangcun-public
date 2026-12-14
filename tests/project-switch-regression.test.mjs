import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";

test("switching projects clears stale generation quality and cancels the old watcher", () => {
  const source = fs.readFileSync(new URL("../components/Workspace.tsx", import.meta.url), "utf8");
  assert.ok((source.match(/generationWatcher\.current\.cancelled = true/g) || []).length >= 2);
  assert.ok((source.match(/setQualitySummary\(null\)/g) || []).length >= 2);
  assert.ok((source.match(/setGenerationProgress\(null\)/g) || []).length >= 2);
});

test("only a missing project removes its credential; connection and session failures offer recovery", () => {
  const source = fs.readFileSync(new URL("../components/Workspace.tsx", import.meta.url), "utf8");
  const restore = source.slice(source.indexOf("const restoreProject ="), source.indexOf("}, [applyProject, createProject])"));
  const missingBranch = restore.indexOf("if (status === 404)");
  assert.ok(missingBranch > 0);
  assert.ok(restore.indexOf("localStorage.setItem") > missingBranch);
  assert.ok(restore.indexOf("await createProject()") > missingBranch);
  assert.match(source, /status: response.status/);
  assert.match(source, /entryNeedsLogin \? <a className="primary-button" href=\{path\("\/login"\)\}/);
  assert.match(source, /onClick=\{\(\) => window.location.reload\(\)\}/);
  assert.doesNotMatch(source, /className="tag">已自动保存/);
});
