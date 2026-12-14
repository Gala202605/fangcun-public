import type { SceneGraphIssue } from "./scene-graph";
import { translate, type Locale } from "./i18n";
import { formatMeasurement, type MeasurementSystem } from "./measurements";

/** Names are user data, not fragments of UI copy. Never translate or parse them. */
export function sceneIssueCopy(issue: SceneGraphIssue, locale: Locale, system: MeasurementSystem): string {
  const [name, room] = issue.names || [];
  if (locale === "zh") {
    if (system === "imperial" && name !== undefined) {
      if (issue.code === "room_too_small") return `${name}估算净尺寸不足${formatMeasurement(.9, "metres", system)}，请核对房间边界或建筑面积。`;
      if (issue.code === "object_clearance_low" && room !== undefined) return `${name}距离${room}墙边不足${formatMeasurement(80, "millimetres", system)}，请核对开门与安装空间。`;
    }
    return issue.message;
  }
  if (issue.code === "wall_too_short") return "A wall mark is too short. Undo it and draw it again.";
  if (name === undefined) return translate(issue.message, locale); // legacy callers
  const one: Record<string, () => string> = {
    room_unreviewed: () => `Check the use and boundary of ${name}.`,
    room_outline_complex: () => `Simplify ${name} to no more than 12 boundary points.`,
    room_outline_too_small: () => `${name} is too small. Adjust the boundary points.`,
    room_outline_crossed: () => `The boundary of ${name} crosses itself. Adjust its points.`,
    opening_edge_missing: () => `Reposition the openings in ${name} on valid wall edges.`,
    room_too_small: () => `${name} is estimated at less than ${formatMeasurement(.9, "metres", system)}. Check the boundary or floor area.`,
    object_room_missing: () => `Place ${name} inside a room.`,
    object_invalid_size: () => `Check the size and position of ${name}.`,
    object_too_tall: () => `${name} is taller than the ceiling. Check its dimensions.`,
    opening_without_wall: () => `${name} isn't on a wall. Choose another wall edge.`,
  };
  if (Object.hasOwn(one, issue.code)) return one[issue.code]();
  if (room !== undefined) {
    if (issue.code === "object_outside_room") return `${name} extends beyond ${room}. Move or rotate it.`;
    if (issue.code === "object_clearance_low") return `${name} is less than ${formatMeasurement(80, "millimetres", system)} from the wall in ${room}. Check installation clearance.`;
    if (issue.code === "object_blocks_door") return `${name} blocks the doorway in ${room}. Adjust its position.`;
    if (issue.code === "objects_overlap") return `${name} overlaps ${room}. Adjust their positions.`;
  }
  return translate(issue.message, locale);
}
