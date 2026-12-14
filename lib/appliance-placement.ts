import { planPointToScenePoint, projectToSceneGraph, scenePointToPercent } from "@/lib/scene-graph";
import type { AppliancePlacement, FangcunProject, RoomZone } from "@/lib/types";
import { footprintInsidePolygon, footprintsOverlap, footprintWallClearance, objectFootprint, openingFootprint } from "@/lib/spatial-geometry";

type PlacementRequest = Pick<AppliancePlacement, "name" | "category" | "widthMm" | "depthMm" | "heightMm">;
type Candidate = { x: number; y: number; rotation: number; score: number; clearanceMm: number };

function preferredRoom(request: PlacementRequest) {
  const value = `${request.name} ${request.category}`;
  if (/冰箱|洗碗|烤箱|蒸箱|油烟|灶|厨/.test(value)) return "厨房";
  if (/洗衣|烘干/.test(value)) return "卫生间、生活阳台或厨房";
  if (/马桶|花洒|浴室|洁具/.test(value)) return "卫生间";
  if (/床|衣柜|梳妆/.test(value)) return "卧室";
  if (/电视|沙发|茶几/.test(value)) return "客厅";
  return "当前房间";
}

function roomIsCompatible(request: PlacementRequest, room: RoomZone) {
  const item = `${request.name} ${request.category}`;
  const place = `${room.kind} ${room.name}`;
  if (/冰箱|洗碗|烤箱|蒸箱|油烟|灶|厨/.test(item)) return /厨/.test(place);
  if (/洗衣|烘干/.test(item)) return /卫生|卫浴|阳台|厨/.test(place);
  if (/马桶|花洒|浴室|洁具/.test(item)) return /卫生|卫浴|浴/.test(place);
  if (/床|衣柜|梳妆/.test(item)) return /卧|儿童房|老人房|客房/.test(place);
  if (/电视|沙发|茶几/.test(item)) return /客厅|起居|living/.test(place.toLowerCase());
  return true;
}

export function autoPlaceAppliance(project: FangcunProject, room: RoomZone, request: PlacementRequest) {
  const graph = projectToSceneGraph(project);
  const xMmPerPercent = graph.width * 1000 / graph.sourceBounds.width;
  const yMmPerPercent = graph.depth * 1000 / graph.sourceBounds.height;
  const sceneRoom = graph.rooms.find((item) => item.id === room.id);
  const openings = graph.openings.filter((opening) => opening.roomId === room.id).map((opening) => ({
    center: scenePointToPercent({ x: (opening.start.x + opening.end.x) / 2, z: (opening.start.z + opening.end.z) / 2 }, graph),
    widthMm: Math.hypot(opening.end.x - opening.start.x, opening.end.z - opening.start.z) * 1000,
  }));
  const obstacles = graph.objects.filter((item) => item.editable).map((item) => objectFootprint(item));
  const doorZones = graph.openings.filter((opening) => opening.roomId === room.id && opening.kind === "door").map((opening) => openingFootprint(opening.start, opening.end, .45));
  const wallSeeking = /冰箱|洗衣|烘干|洗碗|烤箱|蒸箱|电视|柜|床|马桶|浴室|沙发/.test(`${request.name} ${request.category}`);
  const centerSeeking = /餐桌|茶几|岛台|吊灯|地毯/.test(`${request.name} ${request.category}`);
  const candidates: Candidate[] = [];
  for (const rotation of [0, 90]) {
    if (!sceneRoom || ![request.widthMm, request.depthMm, request.heightMm].every((value) => Number.isFinite(value) && value > 0) || request.heightMm > graph.wallHeight * 1000) continue;
    const widthMm = rotation ? request.depthMm : request.widthMm;
    const depthMm = rotation ? request.widthMm : request.depthMm;
    const w = widthMm / xMmPerPercent; const h = depthMm / yMmPerPercent;
    const halfW = w / 2 + Math.max(.6, 80 / xMmPerPercent);
    const halfH = h / 2 + Math.max(.6, 80 / yMmPerPercent);
    for (let ix = 0; ix < 7; ix += 1) for (let iy = 0; iy < 7; iy += 1) {
      // Validate the rounded coordinates that will actually be persisted.
      const x = Number((room.x + halfW + (Math.max(0, room.width - halfW * 2) * ix / 6)).toFixed(1));
      const y = Number((room.y + halfH + (Math.max(0, room.height - halfH * 2) * iy / 6)).toFixed(1));
      const box = { center: planPointToScenePoint({ x, y }, graph), width: request.widthMm / 1000, depth: request.depthMm / 1000, rotation };
      const footprint = objectFootprint(box);
      if (!footprintInsidePolygon(objectFootprint(box, .08), sceneRoom.polygon)) continue;
      if (obstacles.some((item) => footprintsOverlap(objectFootprint(box, .45), item))) continue;
      if (doorZones.some((zone) => footprintsOverlap(footprint, zone))) continue;
      const openingDistance = openings.length ? Math.min(...openings.map((item) => Math.hypot((x - item.center.x) * xMmPerPercent, (y - item.center.y) * yMmPerPercent) - item.widthMm / 2)) : 5000;
      if (openingDistance < Math.max(500, Math.hypot(widthMm, depthMm) / 2)) continue;
      const wallDistanceMm = footprintWallClearance(footprint, sceneRoom.polygon) * 1000;
      const centerDistance = Math.hypot(x - (room.x + room.width / 2), y - (room.y + room.height / 2));
      const clearanceMm = Math.max(0, wallSeeking ? Math.min(openingDistance, 900) : Math.min(openingDistance, wallDistanceMm + 80));
      const score = (wallSeeking ? -wallDistanceMm / 25 : centerSeeking ? -centerDistance * 8 : -centerDistance * 3) + Math.min(80, openingDistance / 50) + Math.min(60, clearanceMm / 20) - (rotation === 90 ? 1 : 0);
      candidates.push({ x, y, rotation, score, clearanceMm: Math.round(clearanceMm) });
    }
  }
  const best = candidates.sort((a, b) => b.score - a.score)[0];
  const roomHint = preferredRoom(request);
  const matchesHint = roomIsCompatible(request, room);
  if (!best) return { safe: false as const, x: room.x + room.width / 2, y: room.y + room.height / 2, rotation: 0, clearanceMm: 0, confidence: "low" as const, note: `${request.name}按当前尺寸无法在${room.name}内避开门窗和已有物品，请核对尺寸或先调整空间。` };
  const confidence = best.clearanceMm >= 450 && matchesHint ? "high" as const : "medium" as const;
  return {
    safe: true as const,
    x: Number(best.x.toFixed(1)), y: Number(best.y.toFixed(1)), rotation: best.rotation,
    clearanceMm: best.clearanceMm, confidence,
    note: matchesHint ? `已根据${room.name}的墙边、门窗和通行空间自动落位。` : `${request.name}通常放在${roomHint}，当前先按${room.name}的安全空间落位，请确认房间选择。`,
  };
}
