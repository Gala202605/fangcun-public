import { spawn, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import { fileURLToPath } from "node:url";

const values = Object.fromEntries(readFileSync(new URL("../.env.local", import.meta.url), "utf8").split(/\r?\n/).filter(line => /^[A-Z_]+=/.test(line)).map(line => { const i = line.indexOf("="); return [line.slice(0, i), line.slice(i + 1).trim().replace(/^['"]|['"]$/g, "")]; }));
const children = [];
function start(args, env = process.env) {
  const child = spawn(process.execPath, args, { stdio: "inherit", env, windowsHide: true });
  children.push(child);
  child.on("exit", code => { if (code) { shutdown(); process.exitCode = code; } });
  return child;
}
function shutdown() { for (const child of children) child.kill(); }
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
function listening(port) { return new Promise(resolve => { const socket = net.connect(port, "127.0.0.1"); socket.setTimeout(1000); socket.once("connect", () => { socket.destroy(); resolve(true); }); socket.once("error", () => resolve(false)); socket.once("timeout", () => { socket.destroy(); resolve(false); }); }); }

if (values.OPENAI_BASE_URL === "http://127.0.0.1:17892/v1" && !await listening(17892)) {
  const env = { ...process.env, NODE_USE_ENV_PROXY: "1", NO_PROXY: "localhost,127.0.0.1,::1" };
  if (!env.HTTPS_PROXY && process.platform === "win32") {
    const proxy = execFileSync("powershell.exe", ["-NoProfile", "-Command", "$p=Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'; if($p.ProxyEnable -eq 1){$p.ProxyServer}"], { encoding: "utf8", windowsHide: true }).trim();
    if (/^[\w.-]+:\d+$/.test(proxy)) env.HTTPS_PROXY = `http://${proxy}`;
  }
  start(["scripts/openai-local-proxy.mjs"], env);
}
const pkg = JSON.parse(readFileSync(new URL("../node_modules/vinext/package.json", import.meta.url), "utf8"));
const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin.vinext;
if (await listening(3000)) console.log("方寸已运行：http://127.0.0.1:3000/");
else start([fileURLToPath(new URL(`../node_modules/vinext/${bin}`, import.meta.url)), "dev"]);
