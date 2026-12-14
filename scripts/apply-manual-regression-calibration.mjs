import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const [runPath, calibrationPath] = process.argv.slice(2);
if (!runPath || !calibrationPath) throw new Error("Usage: node scripts/apply-manual-regression-calibration.mjs <local-run.json> <calibration.json>");
const run = JSON.parse(await readFile(runPath, "utf8"));
const calibration = JSON.parse(await readFile(calibrationPath, "utf8"));
const base = new URL(run.baseUrl || "http://127.0.0.1:3000");
if (!["127.0.0.1", "localhost"].includes(base.hostname)) throw new Error("Only local test servers are supported");
async function api(suffix = "", method = "GET", body) {
  const response = await fetch(new URL(`/api/projects/${encodeURIComponent(run.projectId)}${suffix}`, base), {
    method,
    headers: { "x-project-token": run.token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${result.message || "request failed"}`);
  return result;
}
let project = (await api()).project;
if (!project.sourceAssetId) throw new Error("Project has no source floorplan");
const rooms = calibration.rooms.map((room, index) => {
  const id = room.id || `manual-room-${index + 1}`;
  return {
    ...room,
    id,
    shape: room.outline?.length > 4 ? "polygon" : "rect",
    aspectRatio: Number((room.width / room.height).toFixed(2)),
    confidence: 1,
    source: "manual",
    reviewed: true,
    outline: room.outline || [
      { x: room.x, y: room.y }, { x: room.x + room.width, y: room.y },
      { x: room.x + room.width, y: room.y + room.height }, { x: room.x, y: room.y + room.height },
    ],
    openings: (room.openings || []).map((opening, openingIndex) => ({ id: `${id}-opening-${openingIndex + 1}`, sillHeightMm: opening.kind === "window" ? 900 : 0, ...opening })),
  };
});
const design = {
  ...project.design,
  selectedRoomId: rooms.find((room) => room.kind === "living")?.id || rooms[0].id,
  rooms,
  geometry: calibration.geometry,
  floorplanAssessment: {
    documentType: "floorplan",
    suitableForRoomExtraction: true,
    confidence: 1,
    evidence: calibration.evidence,
    recommendedAction: "已依据原始户型图人工核对房间、尺寸和主要门窗。",
    sourceAssetId: project.sourceAssetId,
    assessedAt: new Date().toISOString(),
    manualOverride: true,
  },
};
project = (await api("", "PATCH", { design })).project;
const output = path.join(path.dirname(path.resolve(runPath)), "manual-calibration-result.json");
await writeFile(output, JSON.stringify({ projectId: project.id, sourceAssetId: project.sourceAssetId, geometry: project.design.geometry, rooms: project.design.rooms }, null, 2));
console.log(JSON.stringify({ projectId: project.id, rooms: project.design.rooms.length, reviewed: project.design.rooms.every((room) => room.reviewed), output }, null, 2));
