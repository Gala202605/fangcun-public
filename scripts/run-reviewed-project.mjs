import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Input contains local credentials: keep it outside git. Resume with the same input.
const input = process.argv[2];
if (!input) throw new Error("Usage: node scripts/run-reviewed-project.mjs <local-run.json> [--generate]");
const config = JSON.parse(await readFile(input, "utf8"));
const base = new URL(config.baseUrl || "http://127.0.0.1:3000");
if (!["127.0.0.1", "localhost"].includes(base.hostname)) throw new Error("Only local test servers are supported");
const dir = path.resolve(config.outputDirectory);
await mkdir(dir, { recursive: true });
const stateFile = path.join(dir, "run.json");
let state;
try { state = JSON.parse(await readFile(stateFile, "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; state = { projectId: config.projectId, requestKey: randomUUID(), startedAt: new Date().toISOString() }; }
if (state.projectId !== config.projectId) throw new Error("Output directory belongs to another project");
async function save() { await writeFile(`${stateFile}.tmp`, JSON.stringify(state, null, 2)); await rename(`${stateFile}.tmp`, stateFile); }
async function api(suffix = "", method = "GET", extra = {}) {
  const response = await fetch(new URL(`/api/projects/${encodeURIComponent(config.projectId)}${suffix}`, base), { method, headers: { "x-project-token": config.token, ...extra }, signal: AbortSignal.timeout(30000) });
  const body = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.message || body.code || "request failed"}`);
  return body;
}
try {
  let project = (await api()).project;
  if (!project.design.rooms.length || project.design.rooms.some(room => room.reviewed !== true)) throw new Error("请先在界面逐个核对真实房间、尺寸和门窗。执行器不会代替人工确认。");
  delete state.error;
  state.status = "reviewed";
  state.expectedViews = project.design.structureLock?.cameraPlan?.map(shot => `${shot.roomName} · ${shot.view}`) || [];
  await save();
  if (!process.argv.includes("--generate")) { console.log("Reviewed rooms found. No generation requested."); process.exit(0); }
  if (!state.jobId) {
    project = (await api("/lock", "POST")).project;
    state.expectedViews = project.design.structureLock.cameraPlan.map(shot => `${shot.roomName} · ${shot.view}`);
    await save();
    const { job } = await api("/generate", "POST", { "idempotency-key": state.requestKey });
    state.jobId = job.id;
    await save();
  }
  const deadline = Date.now() + 60 * 60 * 1000;
  while (Date.now() < deadline) {
    const { job } = await api("/jobs/latest");
    if (!job || job.id !== state.jobId) throw new Error("Latest job differs from saved run; refusing to collect unrelated results");
    state.job = job;
    state.status = job.status;
    delete state.error;
    await save();
    console.log(`${job.status} ${job.completedCount}/${job.totalCount}`);
    if (["failed", "retryable"].includes(job.status)) throw new Error(`${job.status}: ${job.error}. 已保存断点，请通过界面检查并重试同一任务。`);
    if (job.status === "complete") {
      project = (await api()).project;
      const assets = project.assets.filter(asset => asset.kind === "generated" && asset.generationId === job.generationId);
      const reports = job.qualityReports || [];
      state.accepted = state.expectedViews.length > 0 && state.expectedViews.every(angle => {
        const report = reports.find(item => item.angle === angle);
        const audits = [report?.fidelity, report?.consistency].filter(Boolean);
        return assets.filter(asset => asset.angle === angle).length === 1 && audits.length > 0 && audits.every(audit => audit.passed === true && audit.singleView !== false);
      });
      for (const [index, asset] of assets.entries()) {
        const url = new URL(asset.url, base);
        if (url.origin !== base.origin) throw new Error("Unexpected asset origin");
        const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
        if (!response.ok) throw new Error(`Asset download HTTP ${response.status}`);
        await writeFile(path.join(dir, `${String(index + 1).padStart(2, "0")}.png`), Buffer.from(await response.arrayBuffer()));
      }
      state.finishedAt = new Date().toISOString();
      state.status = state.accepted ? "automated_checks_passed_needs_visual_review" : "quality_failed";
      await save();
      console.log(state.status);
      process.exitCode = state.accepted ? 0 : 2;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  if (!state.finishedAt) throw new Error("Polling timed out; saved job can be resumed with the same input");
} catch (error) { state.error = error.message; await save(); console.error(error.message); process.exitCode = 1; }
