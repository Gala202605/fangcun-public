import type { AppliancePlacement, FangcunProject, PlanPoint, RoomOpening, RoomZone, WallEdit } from "@/lib/types";
import { footprintInsidePolygon, footprintsOverlap, footprintWallClearance, objectFootprint, openingFootprint } from "@/lib/spatial-geometry";
import { sharedRoomProgram } from "./room-program";

export type ScenePoint = { x: number; z: number };

export type SceneRoom = {
  id: string;
  name: string;
  kind: string;
  center: ScenePoint;
  width: number;
  depth: number;
  polygon: ScenePoint[];
};

export type SceneWall = {
  id: string;
  start: ScenePoint;
  end: ScenePoint;
  height: number;
  thickness: number;
  source: "room" | "edit";
};

export type SceneObject = {
  id: string;
  roomId: string;
  name: string;
  category: string;
  center: ScenePoint;
  width: number;
  depth: number;
  height: number;
  rotation: number;
  editable: boolean;
};

export type SceneOpening = {
  id: string;
  roomId: string;
  kind: "door" | "window";
  start: ScenePoint;
  end: ScenePoint;
  confidence: number;
  description: string;
  sillHeight: number;
  openingHeight: number;
};

export type SceneGraph = {
  width: number;
  depth: number;
  sourceBounds: { x: number; y: number; width: number; height: number };
  wallHeight: number;
  rooms: SceneRoom[];
  walls: SceneWall[];
  openings: SceneOpening[];
  objects: SceneObject[];
};

export type SceneGraphIssue = { severity: "block" | "warning"; code: string; message: string; names?: string[] };

export function roomNeedsReview(room: RoomZone) { return !room.reviewed; }

function pctX(value: number, width: number, bounds: SceneGraph["sourceBounds"]) { return (value - bounds.x) / bounds.width * width - width / 2; }
function pctZ(value: number, depth: number, bounds: SceneGraph["sourceBounds"]) { return (value - bounds.y) / bounds.height * depth - depth / 2; }

export function getRoomOutline(room: RoomZone): PlanPoint[] {
  if (Array.isArray(room.outline) && room.outline.length >= 3) return room.outline.map((point) => ({
    x: Math.max(0, Math.min(100, Number(point.x) || 0)),
    y: Math.max(0, Math.min(100, Number(point.y) || 0)),
  }));
  return [
    { x: room.x, y: room.y },
    { x: room.x + room.width, y: room.y },
    { x: room.x + room.width, y: room.y + room.height },
    { x: room.x, y: room.y + room.height },
  ];
}

export function pointInRoom(point: PlanPoint, room: RoomZone) {
  const polygon = getRoomOutline(room);
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    const crosses = (currentPoint.y > point.y) !== (previousPoint.y > point.y)
      && point.x < (previousPoint.x - currentPoint.x) * (point.y - currentPoint.y) / ((previousPoint.y - currentPoint.y) || Number.EPSILON) + currentPoint.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

function polygonArea(points: PlanPoint[]) {
  return Math.abs(points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return sum + point.x * next.y - next.x * point.y;
  }, 0)) / 2;
}

function polygonSelfIntersects(points: PlanPoint[]) {
  const orientation = (a: PlanPoint, b: PlanPoint, c: PlanPoint) => Math.sign((b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y));
  for (let first = 0; first < points.length; first += 1) for (let second = first + 1; second < points.length; second += 1) {
    if (second === first || second === first + 1 || (first === 0 && second === points.length - 1)) continue;
    const a = points[first]; const b = points[(first + 1) % points.length]; const c = points[second]; const d = points[(second + 1) % points.length];
    if (orientation(a, b, c) !== orientation(a, b, d) && orientation(c, d, a) !== orientation(c, d, b)) return true;
  }
  return false;
}

function planDimensions(project: FangcunProject) {
  const rooms = project.design.rooms;
  const minX = rooms.length ? Math.min(...rooms.map((room) => room.x)) : 0;
  const maxX = rooms.length ? Math.max(...rooms.map((room) => room.x + room.width)) : 100;
  const minY = rooms.length ? Math.min(...rooms.map((room) => room.y)) : 0;
  const maxY = rooms.length ? Math.max(...rooms.map((room) => room.y + room.height)) : 100;
  const spanX = Math.max(20, maxX - minX);
  const spanY = Math.max(20, maxY - minY);
  const geometry = project.design.geometry;
  if (geometry && geometry.planWidthMm >= 1000 && geometry.planDepthMm >= 1000) return {
    width: geometry.planWidthMm / 1000,
    depth: geometry.planDepthMm / 1000,
    sourceBounds: { x: geometry.boundsX, y: geometry.boundsY, width: geometry.boundsWidth, height: geometry.boundsHeight },
  };
  const drawnAspect = Math.max(.55, Math.min(2.2, spanX / spanY));
  const usableArea = Math.max(28, Math.min(360, Number(project.area) || 89)) * .82;
  const dwellingWidth = Math.sqrt(usableArea * drawnAspect);
  const dwellingDepth = usableArea / dwellingWidth;
  return { width: dwellingWidth, depth: dwellingDepth, sourceBounds: { x: minX, y: minY, width: spanX, height: spanY } };
}

function wallKey(a: ScenePoint, b: ScenePoint) {
  const first = `${a.x.toFixed(3)},${a.z.toFixed(3)}`;
  const second = `${b.x.toFixed(3)},${b.z.toFixed(3)}`;
  return first < second ? `${first}|${second}` : `${second}|${first}`;
}

function roomWalls(room: RoomZone, height: number, planWidth: number, planDepth: number, bounds: SceneGraph["sourceBounds"]): SceneWall[] {
  const points = getRoomOutline(room).map((point) => ({ x: pctX(point.x, planWidth, bounds), z: pctZ(point.y, planDepth, bounds) }));
  return points.map((start, index) => ({
    id: `room-wall-${room.id}-${index}`,
    start,
    end: points[(index + 1) % points.length],
    height,
    thickness: 0.12,
    source: "room" as const,
  }));
}

function distanceToSegment(point: ScenePoint, start: ScenePoint, end: ScenePoint) {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const lengthSquared = dx * dx + dz * dz;
  if (!lengthSquared) return Math.hypot(point.x - start.x, point.z - start.z);
  const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared));
  return Math.hypot(point.x - (start.x + t * dx), point.z - (start.z + t * dz));
}

function applyWallEdits(walls: SceneWall[], edits: WallEdit[], height: number, planWidth: number, planDepth: number, bounds: SceneGraph["sourceBounds"]) {
  let next = walls;
  for (const edit of edits) {
    const start = { x: pctX(edit.x1, planWidth, bounds), z: pctZ(edit.y1, planDepth, bounds) };
    const end = { x: pctX(edit.x2, planWidth, bounds), z: pctZ(edit.y2, planDepth, bounds) };
    if (edit.operation === "add") {
      next = [...next, { id: `edited-wall-${edit.id}`, start, end, height, thickness: edit.thicknessMm / 1000, source: "edit" }];
      continue;
    }
    const midpoint = { x: (start.x + end.x) / 2, z: (start.z + end.z) / 2 };
    next = next.filter((wall) => distanceToSegment(midpoint, wall.start, wall.end) > 0.38);
  }
  return next;
}

function inferredObjects(room: SceneRoom): SceneObject[] {
  const shared = sharedRoomProgram(room.kind);
  if (shared) {
    const columns = 2, rows = shared.uses.length > 2 ? 2 : 1;
    // These subareas only allocate furniture hints. They never enter graph.rooms
    // or graph.walls; the source room remains one physical polygon.
    return shared.uses.flatMap((kind, index) => {
      const zone = { ...room, kind, name: kind,
        width: Math.max(.1, room.width / columns - .2), depth: Math.max(.1, room.depth / rows - .2),
        center: { x: room.center.x + ((index % columns + .5) / columns - .5) * room.width, z: room.center.z + ((Math.floor(index / columns) + .5) / rows - .5) * room.depth },
      };
      const polygon = objectFootprint({ ...zone, rotation: 0 });
      return inferredObjects(zone).map((item) => item.id.endsWith('-bed') ? { ...item, width: Math.max(.9, item.width), depth: Math.max(1.9, item.depth) } : item)
        .filter((item) => footprintInsidePolygon(objectFootprint(item), polygon));
    });
  }
  const kind = `${room.kind} ${room.name}`.toLowerCase();
  const base = { roomId: room.id, center: room.center, editable: false, rotation: 0 };
  if (/客厅|living/.test(kind)) return [
    { ...base, id: `default-${room.id}-sofa`, name: "沙发", category: "家具", center: { x: room.center.x, z: room.center.z + room.depth * .2 }, width: Math.min(2.4, room.width * .58), depth: .88, height: .82 },
    { ...base, id: `default-${room.id}-tv`, name: "电视柜", category: "家具", center: { x: room.center.x, z: room.center.z - room.depth * .32 }, width: Math.min(2.1, room.width * .55), depth: .42, height: .55 },
  ];
  if (/卧|bed|儿童房|老人房|客房/.test(kind)) return [
    { ...base, id: `default-${room.id}-bed`, name: "床", category: "家具", width: Math.min(1.8, room.width * .7), depth: Math.min(2, room.depth * .72), height: .55 },
  ];
  if (/厨房|kitchen/.test(kind)) return [
    { ...base, id: `default-${room.id}-cabinet`, name: "橱柜", category: "家具", center: { x: room.center.x, z: room.center.z - room.depth * .32 }, width: Math.min(2.8, room.width * .8), depth: .6, height: .9 },
  ];
  if (/餐|dining/.test(kind)) return [
    { ...base, id: `default-${room.id}-table`, name: "餐桌", category: "家具", width: Math.min(1.6, room.width * .65), depth: .85, height: .75 },
  ];
  if (/卫生|卫浴|bath/.test(kind)) return [
    { ...base, id: `default-${room.id}-vanity`, name: "浴室柜", category: "洁具", center: { x: room.center.x, z: room.center.z - room.depth * .28 }, width: Math.min(1, room.width * .55), depth: .5, height: .82 },
  ];
  return [];
}

function explicitOpening(room: RoomZone, opening: RoomOpening, sceneRoom: SceneRoom): SceneOpening | null {
  const polygon = sceneRoom.polygon;
  if (polygon.length < 3) return null;
  const edgeIndex = Math.max(0, Math.min(polygon.length - 1, Math.round(opening.edgeIndex)));
  const start = polygon[edgeIndex];
  const end = polygon[(edgeIndex + 1) % polygon.length];
  const edgeLength = Math.hypot(end.x - start.x, end.z - start.z);
  if (edgeLength < .2) return null;
  const center = Math.max(.05, Math.min(.95, opening.offset));
  const width = Math.max(.45, Math.min(edgeLength * .9, opening.widthMm / 1000));
  const ux = (end.x - start.x) / edgeLength;
  const uz = (end.z - start.z) / edgeLength;
  const cx = start.x + (end.x - start.x) * center;
  const cz = start.z + (end.z - start.z) * center;
  return {
    id: opening.id,
    roomId: room.id,
    kind: opening.kind,
    start: { x: cx - ux * width / 2, z: cz - uz * width / 2 },
    end: { x: cx + ux * width / 2, z: cz + uz * width / 2 },
    confidence: room.reviewed ? 1 : room.confidence || .5,
    description: `${opening.kind === "door" ? "门" : "窗"} · 边 ${edgeIndex + 1} · ${opening.widthMm}mm`,
    sillHeight: opening.kind === "window" ? opening.sillHeightMm / 1000 : 0,
    openingHeight: opening.kind === "door" ? 2.1 : 1.25,
  };
}

function inferredOpenings(room: RoomZone, sceneRoom: SceneRoom): SceneOpening[] {
  if (Array.isArray(room.openings) && room.openings.length) return room.openings.flatMap((opening) => {
    const result = explicitOpening(room, opening, sceneRoom);
    return result ? [result] : [];
  });
  const entries = [
    ...(room.doors || []).map((description, index) => ({ kind: "door" as const, description, index })),
    ...(room.windows || []).map((description, index) => ({ kind: "window" as const, description, index })),
  ];
  return entries.flatMap((entry) => {
    const side = /上墙|顶部|北侧/.test(entry.description) ? "top" : /下墙|底部|南侧/.test(entry.description) ? "bottom" : /左墙|左侧|西侧/.test(entry.description) ? "left" : /右墙|右侧|东侧/.test(entry.description) ? "right" : "";
    if (!side) return [];
    const shift = /偏左|靠左|上部/.test(entry.description) ? -.24 : /偏右|靠右|下部/.test(entry.description) ? .24 : 0;
    const length = entry.kind === "door" ? .9 : 1.4;
    if (side === "top" || side === "bottom") {
      const centerX = sceneRoom.center.x + sceneRoom.width * shift;
      const z = sceneRoom.center.z + (side === "top" ? -sceneRoom.depth / 2 : sceneRoom.depth / 2);
      return [{ id: `${room.id}-${entry.kind}-${entry.index}-${side}`, roomId: room.id, kind: entry.kind, start: { x: centerX - Math.min(length, sceneRoom.width * .6) / 2, z }, end: { x: centerX + Math.min(length, sceneRoom.width * .6) / 2, z }, confidence: room.confidence || .5, description: entry.description, sillHeight: entry.kind === "window" ? .9 : 0, openingHeight: entry.kind === "door" ? 2.1 : 1.25 }];
    }
    const centerZ = sceneRoom.center.z + sceneRoom.depth * shift;
    const x = sceneRoom.center.x + (side === "left" ? -sceneRoom.width / 2 : sceneRoom.width / 2);
    return [{ id: `${room.id}-${entry.kind}-${entry.index}-${side}`, roomId: room.id, kind: entry.kind, start: { x, z: centerZ - Math.min(length, sceneRoom.depth * .6) / 2 }, end: { x, z: centerZ + Math.min(length, sceneRoom.depth * .6) / 2 }, confidence: room.confidence || .5, description: entry.description, sillHeight: entry.kind === "window" ? .9 : 0, openingHeight: entry.kind === "door" ? 2.1 : 1.25 }];
  });
}

function applianceObject(item: AppliancePlacement, planWidth: number, planDepth: number, bounds: SceneGraph["sourceBounds"]): SceneObject {
  return {
    id: item.id,
    roomId: item.roomId,
    name: item.name,
    category: item.category,
    center: { x: pctX(item.x, planWidth, bounds), z: pctZ(item.y, planDepth, bounds) },
    width: item.widthMm / 1000,
    depth: item.depthMm / 1000,
    height: item.heightMm / 1000,
    rotation: item.rotation,
    editable: true,
  };
}

export function projectToSceneGraph(project: FangcunProject): SceneGraph {
  const wallHeight = Math.max(2.2, Math.min(4.5, Number(project.height) || 2.75));
  const dimensions = planDimensions(project);
  const rooms: SceneRoom[] = project.design.rooms.map((room) => {
    const polygon = getRoomOutline(room).map((point) => ({ x: pctX(point.x, dimensions.width, dimensions.sourceBounds), z: pctZ(point.y, dimensions.depth, dimensions.sourceBounds) }));
    const minX = Math.min(...polygon.map((point) => point.x));
    const maxX = Math.max(...polygon.map((point) => point.x));
    const minZ = Math.min(...polygon.map((point) => point.z));
    const maxZ = Math.max(...polygon.map((point) => point.z));
    return { id: room.id, name: room.name, kind: room.kind, center: { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 }, width: maxX - minX, depth: maxZ - minZ, polygon };
  });
  const uniqueWalls = new Map<string, SceneWall>();
  project.design.rooms.flatMap((room) => roomWalls(room, wallHeight, dimensions.width, dimensions.depth, dimensions.sourceBounds)).forEach((wall) => uniqueWalls.set(wallKey(wall.start, wall.end), wall));
  const explicit = project.design.appliances.map((item) => applianceObject(item, dimensions.width, dimensions.depth, dimensions.sourceBounds));
  // Defaults are hints, not user placements. Never send out-of-room or conflicting hints to generation.
  const inferred = rooms.flatMap(inferredObjects).filter((item) => {
    const room = rooms.find((entry) => entry.id === item.roomId);
    const footprint = objectFootprint(item);
    return room && footprintInsidePolygon(footprint, room.polygon) && !explicit.some((placed) => footprintsOverlap(footprint, objectFootprint(placed)));
  });
  const openings = project.design.rooms.flatMap((room) => {
    const sceneRoom = rooms.find((item) => item.id === room.id);
    return sceneRoom ? inferredOpenings(room, sceneRoom) : [];
  });
  return {
    width: dimensions.width,
    depth: dimensions.depth,
    sourceBounds: dimensions.sourceBounds,
    wallHeight,
    rooms,
    walls: applyWallEdits([...uniqueWalls.values()], project.design.wallEdits, wallHeight, dimensions.width, dimensions.depth, dimensions.sourceBounds),
    openings,
    objects: [...inferred, ...explicit],
  };
}

export function planPointToScenePoint(point: PlanPoint, graph: Pick<SceneGraph, "width" | "depth" | "sourceBounds">) {
  return { x: pctX(point.x, graph.width, graph.sourceBounds), z: pctZ(point.y, graph.depth, graph.sourceBounds) };
}

/** Unclamped projection keeps out-of-plan geometry visible for diagnostics. */
export function scenePointToPlanPoint(point: ScenePoint, graph: Pick<SceneGraph, "width" | "depth" | "sourceBounds">) {
  return {
    x: graph.sourceBounds.x + (point.x + graph.width / 2) / graph.width * graph.sourceBounds.width,
    y: graph.sourceBounds.y + (point.z + graph.depth / 2) / graph.depth * graph.sourceBounds.height,
  };
}

export function scenePointToPercent(point: ScenePoint, graph: Pick<SceneGraph, "width" | "depth" | "sourceBounds">) {
  const position = scenePointToPlanPoint(point, graph);
  return { x: Math.max(0, Math.min(100, position.x)), y: Math.max(0, Math.min(100, position.y)) };
}

export function getSceneGraphIssues(project: FangcunProject): SceneGraphIssue[] {
  const graph = projectToSceneGraph(project);
  const issues: SceneGraphIssue[] = [];
  for (const room of project.design.rooms) {
    const outline = getRoomOutline(room);
    if (roomNeedsReview(room)) issues.push({ severity: "block", code: "room_unreviewed", names: [room.name], message: `${room.name}的用途和边界尚未人工确认。` });
    if (outline.length > 12) issues.push({ severity: "block", code: "room_outline_complex", names: [room.name], message: `${room.name}的轮廓点过多，请简化到12个以内。` });
    if (polygonArea(outline) < 8) issues.push({ severity: "block", code: "room_outline_too_small", names: [room.name], message: `${room.name}的轮廓面积过小，请拖动橙色圆点重新圈定。` });
    if (polygonSelfIntersects(outline)) issues.push({ severity: "block", code: "room_outline_crossed", names: [room.name], message: `${room.name}的轮廓线发生交叉，请调整橙色圆点。` });
    for (const opening of room.openings || []) if (opening.edgeIndex < 0 || opening.edgeIndex >= outline.length) issues.push({ severity: "block", code: "opening_edge_missing", names: [room.name], message: `${room.name}有门窗不在有效墙边上，请重新放置。` });
  }
  for (const room of graph.rooms) {
    if (room.width < .9 || room.depth < .9) issues.push({ severity: "block", code: "room_too_small", names: [room.name], message: `${room.name}估算净尺寸不足0.9米，请核对房间边界或建筑面积。` });
  }
  for (const object of graph.objects.filter((item) => item.editable)) {
    const room = graph.rooms.find((item) => item.id === object.roomId);
    if (!room) { issues.push({ severity: "block", code: "object_room_missing", names: [object.name], message: `${object.name}没有对应房间，请重新摆放。` }); continue; }
    if (![object.width, object.depth, object.height, object.center.x, object.center.z, object.rotation].every(Number.isFinite) || Math.min(object.width, object.depth, object.height) <= 0) {
      issues.push({ severity: "block", code: "object_invalid_size", names: [object.name], message: `${object.name}的尺寸或位置无效，请重新填写。` }); continue;
    }
    const footprint = objectFootprint(object);
    const outside = !footprintInsidePolygon(footprint, room.polygon);
    if (outside) issues.push({ severity: "block", code: "object_outside_room", names: [object.name, room.name], message: `${object.name}旋转后的占地超出了${room.name}轮廓，请移动或旋转物品。` });
    if (object.height > graph.wallHeight) issues.push({ severity: "block", code: "object_too_tall", names: [object.name], message: `${object.name}高度超过当前层高，请核对尺寸。` });
    if (!outside && footprintWallClearance(footprint, room.polygon) < .08) issues.push({ severity: "warning", code: "object_clearance_low", names: [object.name, room.name], message: `${object.name}距离${room.name}墙边不足8厘米，请核对开门与安装空间。` });
    if (graph.openings.some((opening) => opening.roomId === room.id && opening.kind === "door" && footprintsOverlap(footprint, openingFootprint(opening.start, opening.end, .45)))) {
      issues.push({ severity: "block", code: "object_blocks_door", names: [object.name, room.name], message: `${object.name}占用了${room.name}的门口通行区，请调整位置。` });
    }
  }
  const placed = graph.objects.filter((item) => item.editable);
  for (let first = 0; first < placed.length; first += 1) for (let second = first + 1; second < placed.length; second += 1) {
    const a = placed[first]; const b = placed[second];
    if (footprintsOverlap(objectFootprint(a), objectFootprint(b))) issues.push({ severity: "block", code: "objects_overlap", names: [a.name, b.name], message: `${a.name}与${b.name}的占地重叠，请调整位置。` });
  }
  for (const opening of graph.openings) {
    const midpoint = { x: (opening.start.x + opening.end.x) / 2, z: (opening.start.z + opening.end.z) / 2 };
    if (!graph.walls.some((wall) => distanceToSegment(midpoint, wall.start, wall.end) < .18)) issues.push({ severity: "block", code: "opening_without_wall", names: [opening.description], message: `${opening.description}没有落在现有墙体上，请重新选择墙边。` });
  }
  for (const wall of project.design.wallEdits) {
    if (Math.hypot(wall.x2 - wall.x1, wall.y2 - wall.y1) < 2) issues.push({ severity: "block", code: "wall_too_short", message: "有一段墙体标记过短，请撤销后重新绘制。" });
  }
  return issues;
}
