import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const configPath = process.argv[2];
if (!configPath) throw new Error("Usage: node scripts/prepare-real-regression.mjs <case.json>");
const config = JSON.parse(await readFile(configPath, "utf8"));
const base = new URL(config.baseUrl || "http://127.0.0.1:3000");
if (!["127.0.0.1", "localhost"].includes(base.hostname)) throw new Error("Only local test servers are supported");
const sourcePath = path.resolve(config.sourceFile);
const outputDirectory = path.resolve(config.outputDirectory);
await mkdir(outputDirectory, { recursive: true });
async function json(url, init = {}) {
  const response = await fetch(new URL(url, base), { ...init, signal: AbortSignal.timeout(120_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.message || "request failed"}`);
  return body;
}
const account = await json("/api/account");
const existing = (account.projects || []).find((item) => item.title === config.title);
let project;
if (existing) {
  project = (await json(`/api/projects/${existing.id}`, { headers: { "x-project-token": existing.token } })).project;
} else {
  project = (await json("/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: config.title, city: config.city || "真实回归" }) })).project;
  project = (await json(`/api/projects/${project.id}`, { method: "PATCH", headers: { "content-type": "application/json", "x-project-token": project.accessToken }, body: JSON.stringify({ area: config.area, height: config.height, width: config.width, styleKey: config.styleKey, material: config.material, light: config.light }) })).project;
  const bytes = await readFile(sourcePath);
  const extension = path.extname(sourcePath).toLowerCase();
  const mime = extension === ".png" ? "image/png" : extension === ".webp" ? "image/webp" : "image/jpeg";
  const form = new FormData();
  form.set("file", new File([bytes], path.basename(sourcePath), { type: mime }));
  project = (await json(`/api/projects/${project.id}/upload`, { method: "POST", headers: { "x-project-token": project.accessToken }, body: form })).project;
}
await writeFile(path.join(outputDirectory, "local-run.json"), JSON.stringify({ baseUrl: base.origin, projectId: project.id, token: project.accessToken || existing.token, outputDirectory }, null, 2));
try {
  const analysis = await json(`/api/projects/${project.id}/analyze`, { method: "POST", headers: { "x-project-token": project.accessToken || existing.token } });
  project = analysis.project;
  await writeFile(path.join(outputDirectory, "analysis-candidate.json"), JSON.stringify({ sourceFile: sourcePath, project, analysis: analysis.analysis }, null, 2));
  console.log(JSON.stringify({ projectId: project.id, rooms: project.design.rooms.length, outputDirectory, analysis: "complete" }, null, 2));
} catch (error) {
  await writeFile(path.join(outputDirectory, "analysis-error.json"), JSON.stringify({ sourceFile: sourcePath, projectId: project.id, message: error.message, savedAt: new Date().toISOString() }, null, 2));
  console.log(JSON.stringify({ projectId: project.id, rooms: project.design.rooms.length, outputDirectory, analysis: "unavailable", message: error.message }, null, 2));
}
