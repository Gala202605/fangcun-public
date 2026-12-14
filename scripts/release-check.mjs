#!/usr/bin/env node

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
let ownedServer = null;

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      env: process.env,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} 失败（${signal || `exit ${code}`}）`));
    });
  });
}

function runNpmScript(script) {
  // Windows cannot always spawn a .cmd shim directly from Node. npm exposes
  // the JavaScript entry that launched this script, which is portable.
  if (process.env.npm_execpath) return run(process.execPath, [process.env.npm_execpath, "run", script]);
  return run(npm, ["run", script]);
}

async function appIsReady() {
  try {
    const response = await fetch("http://127.0.0.1:3000/api/auth/status", {
      signal: AbortSignal.timeout(1500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function ensureLocalApp() {
  if (await appIsReady()) {
    process.stdout.write("复用已运行的方寸本地服务。\n");
    return;
  }

  const pkg = JSON.parse(await readFile(new URL("../node_modules/vinext/package.json", import.meta.url), "utf8"));
  const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin.vinext;
  ownedServer = spawn(process.execPath, [fileURLToPath(new URL(`../node_modules/vinext/${bin}`, import.meta.url)), "dev"], {
    cwd: root,
    env: process.env,
    stdio: "inherit",
    windowsHide: true,
  });

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (ownedServer.exitCode !== null) throw new Error(`本地服务提前退出（exit ${ownedServer.exitCode}）。`);
    if (await appIsReady()) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("等待方寸本地服务启动超时。");
}

function stopOwnedServer() {
  if (ownedServer && ownedServer.exitCode === null) ownedServer.kill("SIGTERM");
  ownedServer = null;
}

process.once("SIGINT", () => { stopOwnedServer(); process.exitCode = 130; });
process.once("SIGTERM", () => { stopOwnedServer(); process.exitCode = 143; });

try {
  for (const script of ["typecheck", "lint", "test:unit"]) await runNpmScript(script);
  await ensureLocalApp();
  for (const script of ["test:integration", "test:e2e", "build"]) await runNpmScript(script);
  process.stdout.write("\n方寸发布门禁通过：静态检查、自动化测试与生产构建均成功。\n");
} catch (error) {
  process.stderr.write(`\n方寸发布门禁失败：${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  stopOwnedServer();
}
