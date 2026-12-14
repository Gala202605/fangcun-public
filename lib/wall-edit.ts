import type { AppliancePlacement, PlanPoint, RoomOpening, RoomZone } from "@/lib/types";

type Segment = { roomId: string; roomName: string; edgeIndex: number; start: PlanPoint; end: PlanPoint };
type PartitionResult = { rooms: [RoomZone, RoomZone]; appliances: AppliancePlacement[]; start: PlanPoint; end: PlanPoint };
type WallRemovalResult = { start: PlanPoint; end: PlanPoint; affectedRoomIds: string[]; label: string };

function distance(a: PlanPoint, b: PlanPoint) { return Math.hypot(a.x - b.x, a.y - b.y); }

function getRoomOutline(room: RoomZone): PlanPoint[] {
  if (Array.isArray(room.outline) && room.outline.length >= 3) return room.outline;
  return [{ x: room.x, y: room.y }, { x: room.x + room.width, y: room.y }, { x: room.x + room.width, y: room.y + room.height }, { x: room.x, y: room.y + room.height }];
}

function pointInRoom(point: PlanPoint, room: RoomZone) {
  const polygon = getRoomOutline(room);
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const current = polygon[index]; const before = polygon[previous];
    if ((current.y > point.y) !== (before.y > point.y) && point.x < (before.x - current.x) * (point.y - current.y) / ((before.y - current.y) || Number.EPSILON) + current.x) inside = !inside;
  }
  return inside;
}

function closestOnSegment(point: PlanPoint, start: PlanPoint, end: PlanPoint) {
  const dx = end.x - start.x; const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const amount = lengthSquared ? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared)) : 0;
  const projected = { x: start.x + dx * amount, y: start.y + dy * amount };
  return { point: projected, amount, distance: distance(point, projected) };
}

function roomSegments(room: RoomZone): Segment[] {
  const outline = getRoomOutline(room);
  return outline.map((start, edgeIndex) => ({ roomId: room.id, roomName: room.name, edgeIndex, start, end: outline[(edgeIndex + 1) % outline.length] }));
}

function nearestSegment(point: PlanPoint, segments: Segment[]) {
  return segments.map((segment) => ({ segment, ...closestOnSegment(point, segment.start, segment.end) })).sort((a, b) => a.distance - b.distance)[0];
}

function signedSide(point: PlanPoint, start: PlanPoint, end: PlanPoint) {
  return (end.x - start.x) * (point.y - start.y) - (end.y - start.y) * (point.x - start.x);
}

function clipHalfPlane(polygon: PlanPoint[], start: PlanPoint, end: PlanPoint, keepPositive: boolean) {
  const output: PlanPoint[] = [];
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index]; const next = polygon[(index + 1) % polygon.length];
    const currentSide = signedSide(current, start, end); const nextSide = signedSide(next, start, end);
    const currentInside = keepPositive ? currentSide >= -.001 : currentSide <= .001;
    const nextInside = keepPositive ? nextSide >= -.001 : nextSide <= .001;
    if (currentInside) output.push(current);
    if (currentInside !== nextInside) {
      const ratio = currentSide / (currentSide - nextSide);
      output.push({ x: current.x + (next.x - current.x) * ratio, y: current.y + (next.y - current.y) * ratio });
    }
  }
  return cleanPolygon(output);
}

function cleanPolygon(points: PlanPoint[]) {
  const unique = points.filter((point, index) => !index || distance(point, points[index - 1]) > .01);
  if (unique.length > 1 && distance(unique[0], unique.at(-1)!) < .01) unique.pop();
  let changed = true;
  while (changed && unique.length > 3) {
    changed = false;
    for (let index = 0; index < unique.length; index += 1) {
      const previous = unique[(index - 1 + unique.length) % unique.length]; const current = unique[index]; const next = unique[(index + 1) % unique.length];
      if (Math.abs(signedSide(current, previous, next)) < .015) { unique.splice(index, 1); changed = true; break; }
    }
  }
  return unique.map((point) => ({ x: Number(point.x.toFixed(3)), y: Number(point.y.toFixed(3)) }));
}

function polygonArea(points: PlanPoint[]) {
  return Math.abs(points.reduce((sum, point, index) => { const next = points[(index + 1) % points.length]; return sum + point.x * next.y - next.x * point.y; }, 0) / 2);
}

function roomFromPolygon(base: RoomZone, polygon: PlanPoint[], suffix: "A" | "B") {
  const x = Math.min(...polygon.map((point) => point.x)); const y = Math.min(...polygon.map((point) => point.y));
  const right = Math.max(...polygon.map((point) => point.x)); const bottom = Math.max(...polygon.map((point) => point.y));
  const width = right - x; const height = bottom - y;
  return {
    ...base,
    id: `${base.id}-${suffix.toLowerCase()}-${crypto.randomUUID()}`,
    name: `${base.name} ${suffix}`,
    x, y, width, height,
    outline: polygon,
    shape: "由新增隔墙划分，请核对用途与门窗",
    aspectRatio: Math.max(.2, Math.min(8, width / Math.max(.01, height))),
    doors: [], windows: [], openings: [],
    reviewed: false,
    source: "wall_edit" as const,
  };
}

function remapOpenings(base: RoomZone, children: [RoomZone, RoomZone]) {
  const baseOutline = getRoomOutline(base);
  for (const opening of base.openings || []) {
    const start = baseOutline[Math.max(0, Math.min(baseOutline.length - 1, opening.edgeIndex))];
    const end = baseOutline[(Math.max(0, Math.min(baseOutline.length - 1, opening.edgeIndex)) + 1) % baseOutline.length];
    const point = { x: start.x + (end.x - start.x) * opening.offset, y: start.y + (end.y - start.y) * opening.offset };
    const matches = children.flatMap((room, childIndex) => roomSegments(room).map((segment) => ({ childIndex, segment, ...closestOnSegment(point, segment.start, segment.end) }))).sort((a, b) => a.distance - b.distance);
    const match = matches[0];
    if (!match || match.distance > .75) continue;
    const mapped: RoomOpening = { ...opening, edgeIndex: match.segment.edgeIndex, offset: Math.max(.05, Math.min(.95, match.amount)) };
    children[match.childIndex].openings = [...(children[match.childIndex].openings || []), mapped];
  }
}

export function partitionRoom(room: RoomZone, appliances: AppliancePlacement[], requestedStart: PlanPoint, requestedEnd: PlanPoint): PartitionResult | { error: string } {
  const segments = roomSegments(room);
  const startMatch = nearestSegment(requestedStart, segments); const endMatch = nearestSegment(requestedEnd, segments);
  if (!startMatch || !endMatch || startMatch.segment.edgeIndex === endMatch.segment.edgeIndex) return { error: "隔墙两端需要分别落在房间的两面不同墙边上。" };
  const start = startMatch.point; const end = endMatch.point;
  if (distance(start, end) < 3) return { error: "这段隔墙太短，请重新选择两个更远的端点。" };
  const outline = getRoomOutline(room);
  const first = clipHalfPlane(outline, start, end, true); const second = clipHalfPlane(outline, start, end, false);
  if (first.length < 3 || second.length < 3 || polygonArea(first) < 8 || polygonArea(second) < 8) return { error: "这条线没有把当前房间有效分成两个空间，请从一面墙画到另一面墙。" };
  if (first.length > 12 || second.length > 12) return { error: "拆分后的轮廓过于复杂，请先简化房间轮廓后再加墙。" };
  const children: [RoomZone, RoomZone] = [roomFromPolygon(room, first, "A"), roomFromPolygon(room, second, "B")];
  remapOpenings(room, children);
  children[0].adjacentTo = [...(room.adjacentTo || []), children[1].name];
  children[1].adjacentTo = [...(room.adjacentTo || []), children[0].name];
  const nextAppliances = appliances.map((item) => {
    if (item.roomId !== room.id) return item;
    const owner = children.find((child) => pointInRoom({ x: item.x, y: item.y }, child)) || [...children].sort((a, b) => distance({ x: item.x, y: item.y }, { x: a.x + a.width / 2, y: a.y + a.height / 2 }) - distance({ x: item.x, y: item.y }, { x: b.x + b.width / 2, y: b.y + b.height / 2 }))[0];
    return { ...item, roomId: owner.id, placementNote: `新增隔墙后已自动归入${owner.name}，请核对位置。`, placementConfidence: "low" as const };
  });
  return { rooms: children, appliances: nextAppliances, start, end };
}

function segmentSameWall(a: Segment, b: Segment) {
  const direct = distance(a.start, b.start) + distance(a.end, b.end);
  const reversed = distance(a.start, b.end) + distance(a.end, b.start);
  return Math.min(direct, reversed) < 5;
}

export function snapSharedWallRemoval(rooms: RoomZone[], requestedStart: PlanPoint, requestedEnd: PlanPoint): WallRemovalResult | { error: string } {
  const all = rooms.flatMap(roomSegments);
  const midpoint = { x: (requestedStart.x + requestedEnd.x) / 2, y: (requestedStart.y + requestedEnd.y) / 2 };
  const nearest = nearestSegment(midpoint, all);
  if (!nearest || nearest.distance > 4.5) return { error: "没有在标记附近找到房间墙线，请沿着要拆的墙再画一次。" };
  const shared = all.filter((segment) => segment.roomId !== nearest.segment.roomId && segmentSameWall(segment, nearest.segment));
  if (!shared.length) return { error: "这里只识别到外墙。方寸仅允许标记两个房间之间、已确认非承重的内墙。" };
  const affectedRoomIds = [nearest.segment.roomId, shared[0].roomId];
  return { start: nearest.segment.start, end: nearest.segment.end, affectedRoomIds, label: `${nearest.segment.roomName}与${shared[0].roomName}之间` };
}
