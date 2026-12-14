import type { CameraPose, FangcunProject } from "@/lib/types";
import { projectToSceneGraph, type SceneGraph, type ScenePoint } from "@/lib/scene-graph";
import { objectFootprint, pointInFloorPolygon, rotateFloorPoint } from "@/lib/spatial-geometry";
import { sharedRoomProgram } from "./room-program";

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u32(value: number) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
}

function concat(parts: Uint8Array[]) {
  const output = new Uint8Array(parts.reduce((sum, item) => sum + item.byteLength, 0));
  let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.byteLength; }
  return output;
}

function chunk(type: string, data: Uint8Array) {
  const typeBytes = new TextEncoder().encode(type);
  return concat([u32(data.byteLength), typeBytes, data, u32(crc32(concat([typeBytes, data])))]);
}

function semanticColor(value: string) {
  const key = value.toLowerCase();
  if (/客厅|living/.test(key)) return [250, 192, 99, 255] as const;
  if (/厨房|kitchen/.test(key)) return [114, 188, 213, 255] as const;
  if (/卫生|浴|bath/.test(key)) return [141, 211, 199, 255] as const;
  if (/卧|bed/.test(key)) return [190, 157, 220, 255] as const;
  if (/餐|dining/.test(key)) return [244, 143, 177, 255] as const;
  return [208, 207, 199, 255] as const;
}

function rasterScene(graph: SceneGraph, targetRoomId?: string) {
  const width = 768;
  const height = 512;
  const pixels = new Uint8Array(width * height * 4);
  for (let index = 0; index < pixels.length; index += 4) pixels.set([248, 247, 243, 255], index);
  const margin = 34;
  const usableWidth = width - margin * 2;
  const usableHeight = height - margin * 2;
  const scale = Math.min(usableWidth / graph.width, usableHeight / graph.depth);
  const offsetX = (width - graph.width * scale) / 2;
  const offsetY = (height - graph.depth * scale) / 2;
  const point = (x: number, z: number) => ({ x: Math.round(offsetX + (x + graph.width / 2) * scale), y: Math.round(offsetY + (z + graph.depth / 2) * scale) });
  const setPixel = (x: number, y: number, color: readonly number[]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const index = (y * width + x) * 4;
    pixels[index] = color[0]; pixels[index + 1] = color[1]; pixels[index + 2] = color[2]; pixels[index + 3] = color[3];
  };
  const fillRect = (left: number, top: number, right: number, bottom: number, color: readonly number[]) => {
    for (let y = Math.max(0, top); y <= Math.min(height - 1, bottom); y += 1) for (let x = Math.max(0, left); x <= Math.min(width - 1, right); x += 1) setPixel(x, y, color);
  };
  const line = (x1: number, y1: number, x2: number, y2: number, color: readonly number[], thickness: number) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1)));
    for (let step = 0; step <= steps; step += 1) {
      const x = Math.round(x1 + (x2 - x1) * step / steps);
      const y = Math.round(y1 + (y2 - y1) * step / steps);
      fillRect(x - thickness, y - thickness, x + thickness, y + thickness, color);
    }
  };
  const fillPolygon = (polygon: Array<{ x: number; y: number }>, color: readonly number[]) => {
    if (polygon.length < 3) return;
    const minY = Math.max(0, Math.floor(Math.min(...polygon.map((item) => item.y))));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(...polygon.map((item) => item.y))));
    for (let y = minY; y <= maxY; y += 1) {
      const intersections: number[] = [];
      for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
        const a = polygon[previous]; const b = polygon[index];
        if ((a.y > y) === (b.y > y)) continue;
        intersections.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
      }
      intersections.sort((a, b) => a - b);
      for (let index = 0; index + 1 < intersections.length; index += 2) fillRect(Math.ceil(intersections[index]), y, Math.floor(intersections[index + 1]), y, color);
    }
  };

  for (const room of graph.rooms) {
    const color = semanticColor(`${room.kind} ${room.name}`);
    fillPolygon(room.polygon.map((item) => point(item.x, item.z)), room.id === targetRoomId ? [255, 216, 112, 255] : color);
  }
  for (const wall of graph.walls) {
    const start = point(wall.start.x, wall.start.z);
    const end = point(wall.end.x, wall.end.z);
    line(start.x, start.y, end.x, end.y, [25, 28, 31, 255], Math.max(2, Math.round(wall.thickness * scale / 2)));
  }
  for (const opening of graph.openings) {
    const start = point(opening.start.x, opening.start.z);
    const end = point(opening.end.x, opening.end.z);
    line(start.x, start.y, end.x, end.y, opening.kind === "door" ? [45, 184, 108, 255] : [34, 211, 238, 255], 4);
  }
  for (const object of graph.objects) {
    const corners = objectFootprint(object).map((corner) => point(corner.x, corner.z));
    fillPolygon(corners, object.category === "家电" ? [225, 67, 67, 255] : [59, 113, 202, 255]);
    line(corners[0].x, corners[0].y, corners[1].x, corners[1].y, [255, 255, 255, 255], 1);
  }
  return { width, height, pixels };
}

async function encodePng(width: number, height: number, pixels: Uint8Array) {
  const scanlines = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) scanlines.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const compressed = new Uint8Array(await new Response(new Blob([scanlines]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  return concat([PNG_SIGNATURE, chunk("IHDR", header), chunk("IDAT", compressed), chunk("IEND", new Uint8Array())]);
}

type Point3 = { x: number; y: number; z: number };
type RasterFace = { points: Point3[]; color: readonly [number, number, number, number]; outline: readonly [number, number, number, number] };

function distanceToSegment(point: ScenePoint, start: ScenePoint, end: ScenePoint) {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const lengthSquared = dx * dx + dz * dz;
  if (!lengthSquared) return Math.hypot(point.x - start.x, point.z - start.z);
  const amount = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared));
  return Math.hypot(point.x - (start.x + amount * dx), point.z - (start.z + amount * dz));
}

export function resolveCameraPose(graph: SceneGraph, roomId: string, view: string): CameraPose {
  const room = graph.rooms.find((item) => item.id === roomId) || graph.rooms[0];
  if (!room) return { position: { x: 3, y: 1.55, z: 3 }, target: { x: 0, y: 1.05, z: 0 }, fov: 64 };
  const doors = graph.openings.filter((item) => item.roomId === room.id && item.kind === "door");
  const windows = graph.openings.filter((item) => item.roomId === room.id && item.kind === "window");
  const fromOpening = (opening: typeof doors[number] | undefined) => {
    if (!opening) return null;
    const midpoint = { x: (opening.start.x + opening.end.x) / 2, z: (opening.start.z + opening.end.z) / 2 };
    const dx = room.center.x - midpoint.x;
    const dz = room.center.z - midpoint.z;
    const length = Math.max(.001, Math.hypot(dx, dz));
    return { x: midpoint.x + dx / length * .42, y: 1.55, z: midpoint.z + dz / length * .42 };
  };
  let position = fromOpening(doors[0]);
  if (sharedRoomProgram(room.kind)) {
    const offset = /厨房/.test(view) ? [-.4, -.35] : /卧室/.test(view) ? [.4, .35] : /反向/.test(view) ? [.35, -.35] : /侧视角/.test(view) ? [0, .4] : [-.4, .4];
    const desired = { x: room.center.x + offset[0] * room.width, z: room.center.z + offset[1] * room.depth };
    const candidates = [-.4, -.2, 0, .2, .4].flatMap((x) => [-.4, -.2, 0, .2, .4].map((z) => ({ x: room.center.x + x * room.width, z: room.center.z + z * room.depth })))
      .filter((point) => pointInFloorPolygon(point, room.polygon))
      .sort((a, b) => Math.hypot(a.x - desired.x, a.z - desired.z) - Math.hypot(b.x - desired.x, b.z - desired.z));
    if (candidates[0]) return { position: { ...candidates[0], y: 1.55 }, target: { x: room.center.x, y: 1.02, z: room.center.z }, fov: room.width < 2.5 || room.depth < 2.5 ? 76 : 66 };
  }
  if (/阳台回望/.test(view)) position = fromOpening(windows[0]) || { x: room.center.x, y: 1.55, z: room.center.z - room.depth * .42 };
  else if (/电视墙正面/.test(view)) position = { x: room.center.x, y: 1.55, z: room.center.z + room.depth * .42 };
  else if (/次视角/.test(view)) position = { x: room.center.x + room.width * .4, y: 1.55, z: room.center.z - room.depth * .38 };
  position ||= { x: room.center.x - room.width * .4, y: 1.55, z: room.center.z + room.depth * .4 };
  const target = /电视墙正面/.test(view)
    ? { x: room.center.x, y: 1.05, z: room.center.z - room.depth * .34 }
    : { x: room.center.x, y: 1.02, z: room.center.z };
  return { position, target, fov: room.width < 2.5 || room.depth < 2.5 ? 76 : 66 };
}

function perspectiveScene(graph: SceneGraph, targetRoomId: string, view: string, lockedCamera?: CameraPose) {
  const width = 768;
  const height = 512;
  const pixels = new Uint8Array(width * height * 4);
  for (let index = 0; index < pixels.length; index += 4) pixels.set([238, 242, 244, 255], index);
  const room = graph.rooms.find((item) => item.id === targetRoomId);
  if (!room) return { width, height, pixels };
  const camera = lockedCamera || resolveCameraPose(graph, targetRoomId, view);
  const normalize = (point: Point3) => { const length = Math.max(.0001, Math.hypot(point.x, point.y, point.z)); return { x: point.x / length, y: point.y / length, z: point.z / length }; };
  const cross = (a: Point3, b: Point3) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
  const dot = (a: Point3, b: Point3) => a.x * b.x + a.y * b.y + a.z * b.z;
  const forward = normalize({ x: camera.target.x - camera.position.x, y: camera.target.y - camera.position.y, z: camera.target.z - camera.position.z });
  const right = normalize(cross(forward, { x: 0, y: 1, z: 0 }));
  const upward = normalize(cross(right, forward));
  const tanHalf = Math.tan(camera.fov * Math.PI / 360);
  const project = (point: Point3) => {
    const relative = { x: point.x - camera.position.x, y: point.y - camera.position.y, z: point.z - camera.position.z };
    const depth = dot(relative, forward);
    if (depth <= .08) return null;
    const horizontal = dot(relative, right) / (depth * tanHalf * (width / height));
    const vertical = dot(relative, upward) / (depth * tanHalf);
    return { x: Math.round((horizontal + 1) * width / 2), y: Math.round((1 - vertical) * height / 2), depth };
  };
  const setPixel = (x: number, y: number, color: readonly number[]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const index = (y * width + x) * 4;
    pixels[index] = color[0]; pixels[index + 1] = color[1]; pixels[index + 2] = color[2]; pixels[index + 3] = color[3];
  };
  const line = (from: { x: number; y: number }, to: { x: number; y: number }, color: readonly number[], thickness = 2) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y)));
    for (let step = 0; step <= steps; step += 1) {
      const x = Math.round(from.x + (to.x - from.x) * step / steps);
      const y = Math.round(from.y + (to.y - from.y) * step / steps);
      for (let oy = -thickness; oy <= thickness; oy += 1) for (let ox = -thickness; ox <= thickness; ox += 1) setPixel(x + ox, y + oy, color);
    }
  };
  const fillPolygon = (points: Array<{ x: number; y: number }>, color: readonly number[]) => {
    if (points.length < 3) return;
    const minY = Math.max(0, Math.floor(Math.min(...points.map((item) => item.y))));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(...points.map((item) => item.y))));
    for (let y = minY; y <= maxY; y += 1) {
      const intersections: number[] = [];
      for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
        const a = points[previous]; const b = points[index];
        if ((a.y > y) === (b.y > y)) continue;
        intersections.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
      }
      intersections.sort((a, b) => a - b);
      for (let index = 0; index + 1 < intersections.length; index += 2) for (let x = Math.max(0, Math.ceil(intersections[index])); x <= Math.min(width - 1, Math.floor(intersections[index + 1])); x += 1) setPixel(x, y, color);
    }
  };
  const faces: RasterFace[] = [];
  const addBox = (center: Point3, boxWidth: number, boxHeight: number, boxDepth: number, rotation: number, color: readonly [number, number, number, number]) => {
    const y1 = center.y - boxHeight / 2; const y2 = center.y + boxHeight / 2;
    const p = (dx: number, y: number, dz: number): Point3 => {
      const rotated = rotateFloorPoint({ x: dx, z: dz }, rotation);
      return { x: center.x + rotated.x, y, z: center.z + rotated.z };
    };
    const x1 = -boxWidth / 2; const x2 = boxWidth / 2; const z1 = -boxDepth / 2; const z2 = boxDepth / 2;
    const edge = [31, 41, 55, 255] as const;
    faces.push(
      { points: [p(x1, y1, z1), p(x2, y1, z1), p(x2, y2, z1), p(x1, y2, z1)], color, outline: edge },
      { points: [p(x2, y1, z1), p(x2, y1, z2), p(x2, y2, z2), p(x2, y2, z1)], color, outline: edge },
      { points: [p(x2, y1, z2), p(x1, y1, z2), p(x1, y2, z2), p(x2, y2, z2)], color, outline: edge },
      { points: [p(x1, y1, z2), p(x1, y1, z1), p(x1, y2, z1), p(x1, y2, z2)], color, outline: edge },
      { points: [p(x1, y2, z1), p(x2, y2, z1), p(x2, y2, z2), p(x1, y2, z2)], color: [Math.min(255, color[0] + 24), Math.min(255, color[1] + 24), Math.min(255, color[2] + 24), 255], outline: edge },
    );
  };
  faces.push({ points: room.polygon.map((point) => ({ x: point.x, y: 0, z: point.z })), color: [211, 223, 231, 255], outline: [52, 64, 77, 255] });
  const roomEdges = room.polygon.map((start, index) => ({ start, end: room.polygon[(index + 1) % room.polygon.length] }));
  const roomWalls = graph.walls.filter((wall) => wall.source === "edit" || roomEdges.some((edge) => distanceToSegment({ x: (wall.start.x + wall.end.x) / 2, z: (wall.start.z + wall.end.z) / 2 }, edge.start, edge.end) < .18));
  for (const wall of roomWalls) {
    const dx = wall.end.x - wall.start.x; const dz = wall.end.z - wall.start.z; const length = Math.hypot(dx, dz);
    if (length < .03) continue;
    const ux = dx / length; const uz = dz / length;
    const projection = (point: ScenePoint) => (point.x - wall.start.x) * ux + (point.z - wall.start.z) * uz;
    const openings = graph.openings.filter((opening) => opening.roomId === room.id && distanceToSegment(opening.start, wall.start, wall.end) < .12 && distanceToSegment(opening.end, wall.start, wall.end) < .12).map((opening) => ({ opening, from: Math.max(0, Math.min(projection(opening.start), projection(opening.end))), to: Math.min(length, Math.max(projection(opening.start), projection(opening.end))) })).sort((a, b) => a.from - b.from);
    const addWall = (from: number, to: number, bottom: number, top: number) => {
      if (to - from < .025 || top - bottom < .025) return;
      const start = { x: wall.start.x + ux * from, z: wall.start.z + uz * from };
      const end = { x: wall.start.x + ux * to, z: wall.start.z + uz * to };
      faces.push({ points: [{ ...start, y: bottom }, { ...end, y: bottom }, { ...end, y: top }, { ...start, y: top }], color: [184, 190, 198, 255], outline: [31, 41, 55, 255] });
    };
    let cursor = 0;
    for (const { opening, from, to } of openings) {
      addWall(cursor, from, 0, wall.height);
      const top = Math.min(wall.height, opening.sillHeight + opening.openingHeight);
      addWall(from, to, 0, opening.sillHeight);
      addWall(from, to, top, wall.height);
      const markerColor = opening.kind === "door" ? [45, 184, 108, 255] as const : [34, 211, 238, 255] as const;
      faces.push({ points: [{ x: opening.start.x, y: opening.sillHeight, z: opening.start.z }, { x: opening.end.x, y: opening.sillHeight, z: opening.end.z }, { x: opening.end.x, y: top, z: opening.end.z }, { x: opening.start.x, y: top, z: opening.start.z }], color: markerColor, outline: [255, 255, 255, 255] });
      cursor = Math.max(cursor, to);
    }
    addWall(cursor, length, 0, wall.height);
  }
  for (const object of graph.objects.filter((item) => item.roomId === room.id)) addBox({ x: object.center.x, y: object.height / 2, z: object.center.z }, object.width, object.height, object.depth, object.rotation, object.category === "家电" ? [225, 67, 67, 255] : [59, 113, 202, 255]);
  const visible = faces.map((face) => ({ face, projected: face.points.map(project) })).filter((entry) => entry.projected.every(Boolean)).map((entry) => ({ face: entry.face, projected: entry.projected as Array<{ x: number; y: number; depth: number }>, depth: entry.projected.reduce((sum, point) => sum + (point?.depth || 0), 0) / entry.projected.length })).sort((a, b) => b.depth - a.depth);
  for (const entry of visible) {
    fillPolygon(entry.projected, entry.face.color);
    entry.projected.forEach((point, index) => line(point, entry.projected[(index + 1) % entry.projected.length], entry.face.outline, 1));
  }
  return { width, height, pixels };
}

export async function createSceneControlPng(project: FangcunProject, targetRoomId?: string) {
  const { width, height, pixels } = rasterScene(projectToSceneGraph(project), targetRoomId);
  return encodePng(width, height, pixels);
}

export async function createPerspectiveControlPng(project: FangcunProject, targetRoomId: string, view: string, lockedCamera?: CameraPose) {
  const { width, height, pixels } = perspectiveScene(projectToSceneGraph(project), targetRoomId, view, lockedCamera);
  return encodePng(width, height, pixels);
}
