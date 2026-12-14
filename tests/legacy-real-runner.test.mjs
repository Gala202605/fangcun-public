import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const legacyRunner = path.join(repositoryRoot, "scripts", "retired-real-test-runner.mjs");

test("legacy paid batch runner fails closed before starting work", async () => {
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [legacyRunner, "18", "18"], {
      cwd: repositoryRoot,
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });

  assert.equal(result.signal, null);
  assert.equal(result.code, 64);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /旧的真实户型批量脚本已停用/);
  assert.match(result.stderr, /run-reviewed-project\.mjs/);
});
