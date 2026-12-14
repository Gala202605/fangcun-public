/** Metres in the floor plane. Positive rotation is clockwise on the X/Z plan. */
export type FloorPoint = { x: number; z: number };
export type FootprintObject = { center: FloorPoint; width: number; depth: number; rotation: number };
export const SPATIAL_MODEL_VERSION = 2;
const EPSILON = 1e-7;

export function rotateFloorPoint(point: FloorPoint, rotation: number): FloorPoint {
  const angle = rotation * Math.PI / 180;
  return { x: point.x * Math.cos(angle) - point.z * Math.sin(angle), z: point.x * Math.sin(angle) + point.z * Math.cos(angle) };
}

/** Width/depth are product-local dimensions; apply rotation exactly once. */
export function objectFootprint(object: FootprintObject, padding = 0): FloorPoint[] {
  const w = object.width / 2 + padding; const d = object.depth / 2 + padding;
  return [{ x: -w, z: -d }, { x: w, z: -d }, { x: w, z: d }, { x: -w, z: d }].map((point) => {
    const rotated = rotateFloorPoint(point, object.rotation);
    return { x: object.center.x + rotated.x, z: object.center.z + rotated.z };
  });
}

export function distanceToFloorSegment(point: FloorPoint, start: FloorPoint, end: FloorPoint) {
  const dx = end.x - start.x; const dz = end.z - start.z;
  const squared = dx * dx + dz * dz;
  const t = squared ? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.z - start.z) * dz) / squared)) : 0;
  return Math.hypot(point.x - start.x - t * dx, point.z - start.z - t * dz);
}

export function pointInFloorPolygon(point: FloorPoint, polygon: FloorPoint[]) {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const a = polygon[previous]; const b = polygon[index];
    if (distanceToFloorSegment(point, a, b) < EPSILON) return true;
    if ((a.z > point.z) !== (b.z > point.z) && point.x < (b.x - a.x) * (point.z - a.z) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function cross(a: FloorPoint, b: FloorPoint) { return a.x * b.z - a.z * b.x; }
function minus(a: FloorPoint, b: FloorPoint) { return { x: a.x - b.x, z: a.z - b.z }; }

/** Corners alone can miss an edge bridging a concave room notch. */
export function footprintInsidePolygon(footprint: FloorPoint[], polygon: FloorPoint[]) {
  if (!footprint.every((point) => pointInFloorPolygon(point, polygon))) return false;
  for (let index = 0; index < footprint.length; index += 1) {
    const start = footprint[index]; const end = footprint[(index + 1) % footprint.length];
    const ray = minus(end, start); const cuts = [0, 1];
    for (let wall = 0; wall < polygon.length; wall += 1) {
      const a = polygon[wall]; const b = polygon[(wall + 1) % polygon.length];
      const edge = minus(b, a); const delta = minus(a, start); const denominator = cross(ray, edge);
      if (Math.abs(denominator) > EPSILON) {
        const t = cross(delta, edge) / denominator; const u = cross(delta, ray) / denominator;
        if (t > 0 && t < 1 && u >= -EPSILON && u <= 1 + EPSILON) cuts.push(t);
      } else if (Math.abs(cross(delta, ray)) < EPSILON) {
        const squared = ray.x * ray.x + ray.z * ray.z;
        if (squared > EPSILON) for (const point of [a, b]) {
          const t = ((point.x - start.x) * ray.x + (point.z - start.z) * ray.z) / squared;
          if (t > 0 && t < 1) cuts.push(t);
        }
      }
    }
    cuts.sort((a, b) => a - b);
    for (let part = 1; part < cuts.length; part += 1) {
      const t = (cuts[part - 1] + cuts[part]) / 2;
      if (!pointInFloorPolygon({ x: start.x + ray.x * t, z: start.z + ray.z * t }, polygon)) return false;
    }
  }
  return true;
}

/** Separating-axis test for convex footprints. Touching is not an overlap. */
export function footprintsOverlap(first: FloorPoint[], second: FloorPoint[]) {
  for (const polygon of [first, second]) for (let index = 0; index < polygon.length; index += 1) {
    const start = polygon[index]; const end = polygon[(index + 1) % polygon.length];
    const axis = { x: -(end.z - start.z), z: end.x - start.x };
    if (Math.hypot(axis.x, axis.z) < EPSILON) continue;
    const project = (point: FloorPoint) => point.x * axis.x + point.z * axis.z;
    const a = first.map(project); const b = second.map(project);
    if (Math.max(...a) <= Math.min(...b) + EPSILON || Math.max(...b) <= Math.min(...a) + EPSILON) return false;
  }
  return true;
}

/** Call after containment has been verified. */
export function footprintWallClearance(footprint: FloorPoint[], polygon: FloorPoint[]) {
  let distance = Infinity;
  for (let wall = 0; wall < polygon.length; wall += 1) for (let edge = 0; edge < footprint.length; edge += 1) {
    const a = polygon[wall]; const b = polygon[(wall + 1) % polygon.length];
    const c = footprint[edge]; const d = footprint[(edge + 1) % footprint.length];
    distance = Math.min(distance, distanceToFloorSegment(a, c, d), distanceToFloorSegment(b, c, d), distanceToFloorSegment(c, a, b), distanceToFloorSegment(d, a, b));
  }
  return distance;
}

export function openingFootprint(start: FloorPoint, end: FloorPoint, clearance: number) {
  return objectFootprint({ center: { x: (start.x + end.x) / 2, z: (start.z + end.z) / 2 }, width: Math.hypot(end.x - start.x, end.z - start.z), depth: clearance * 2, rotation: Math.atan2(end.z - start.z, end.x - start.x) * 180 / Math.PI });
}
