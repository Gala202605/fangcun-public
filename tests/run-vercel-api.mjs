import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The runner never opens SQLite. Remove fixtures only after the test process
// exits: native libSQL statements can retain Windows file handles until exit,
// even after client.close(). Retrying deletion inside that process cannot help.
const root = fileURLToPath(new URL('../', import.meta.url));
const testFiles = { 'local-edit': 'tests/local-edit.integration.test.mjs', analysis: 'tests/floorplan-analysis.integration.test.mjs' };
const testFile = testFiles[process.argv[2]] || 'tests/vercel-api.integration.test.mjs';
const directory = await mkdtemp(path.join(tmpdir(), 'fangcun-vercel-integration-'));
let exitCode = 1;
try {
  const child = spawn(process.execPath, ['--import', './tests/register-typescript.mjs', '--test', testFile], {
    cwd: root, windowsHide: true, stdio: 'inherit', env: { ...process.env, FANGCUN_VERIFICATION_DIR: directory, STRIPE_RECONCILIATION_ENABLED: 'false' },
  });
  exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code) => resolve(code ?? 1)); });
} finally {
  const resolved = path.resolve(directory);
  if (path.dirname(resolved) !== path.resolve(tmpdir()) || !path.basename(resolved).startsWith('fangcun-vercel-integration-')) throw new Error('Refusing to remove an unverified fixture directory.');
  await rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
}
process.exitCode = exitCode;
