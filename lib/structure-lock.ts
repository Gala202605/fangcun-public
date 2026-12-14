import type { CameraShot, FangcunProject, StructureLock } from "@/lib/types";
import { findLivingRoom, roomMatches } from "@/lib/room-coverage";
import { projectToSceneGraph } from "@/lib/scene-graph";
import { resolveCameraPose } from "@/lib/scene-control-map";
import { SPATIAL_MODEL_VERSION } from "@/lib/spatial-geometry";
import { sharedRoomProgram } from "./room-program";

const livingViews = [
  ["主视角", "从客厅入口看向沙发、电视墙和主要采光面"],
  ["电视墙正面", "从沙发背后正对电视墙，沙发靠背作为近景"],
  ["阳台回望", "从主要窗边回望玄关和餐厨区，窗框作为近景"],
] as const;

export function standardCameraPlan(project: FangcunProject): CameraShot[] {
  const rooms = project.design.rooms; const living = findLivingRoom(rooms); const shots: Omit<CameraShot, "id" | "sequence">[] = [];
  if (living) {
    if (sharedRoomProgram(living.kind)) {
      [["共享空间主视角", "从真实入口展示共享空间的整体功能关系"], ["共享空间反向视角", "从共享空间另一侧回望，不新增隔墙、电视墙、阳台或房门"], ["共享空间侧视角", "从共享空间侧面展示起居、睡眠或餐厨之间的通行关系"]].forEach(([view, direction]) => shots.push({ roomId: living.id, roomName: living.name, view, direction }));
    } else livingViews.forEach(([view, direction]) => shots.push({ roomId: living.id, roomName: living.name, view, direction }));
  }
  const dining = rooms.find((room) => room.id !== living?.id && roomMatches(room, ["dining", "餐厅"]));
  const kitchen = rooms.find((room) => roomMatches(room, ["kitchen", "厨房"]));
  const bathroom = rooms.find((room) => roomMatches(room, ["bath", "卫生间", "洗手间", "卫浴"]));
  const bedrooms = rooms.filter((room) => roomMatches(room, ["bedroom", "卧室", "主卧", "次卧", "儿童房", "老人房"])).slice(0, 2);
  if (dining && !sharedRoomProgram(dining.kind)) shots.push({ roomId: dining.id, roomName: dining.name, view: "餐厅主视角", direction: "从餐厅入口看餐桌、餐边柜和相邻空间" });
  if (kitchen) shots.push({ roomId: kitchen.id, roomName: kitchen.name, view: "厨房主视角", direction: sharedRoomProgram(kitchen.kind) ? "在同一共享空间内看向烹饪区域，保持与起居或睡眠区的真实开放关系，不新增厨房门或隔墙" : "从厨房入口看操作台、灶具、水槽、冰箱与通道" });
  if (bathroom) shots.push({ roomId: bathroom.id, roomName: bathroom.name, view: "卫生间主视角", direction: "从入口看洗漱、如厕和淋浴区的尺度关系" });
  bedrooms.forEach((room, index) => shots.push({ roomId: room.id, roomName: room.name, view: index ? "卧室次视角" : "卧室主视角", direction: sharedRoomProgram(room.kind) ? "在同一共享空间内展示睡眠区域及其与起居或餐厨的联系，不新增卧室门或独立卧室" : "从卧室入口看床、衣柜、窗和主要通道" }));
  const graph = projectToSceneGraph(project);
  return shots.map((shot, index) => ({ ...shot, id: `shot-${index + 1}-${shot.roomId}`, sequence: index + 1, camera: resolveCameraPose(graph, shot.roomId, shot.view) }));
}

export function structureFingerprint(project: FangcunProject) {
  const source = JSON.stringify({ spatialVersion: SPATIAL_MODEL_VERSION, height: project.height, area: project.area, geometry: project.design.geometry || null, rooms: project.design.rooms, appliances: project.design.appliances, wallEdits: project.design.wallEdits, ...(project.design.rooms.some((room) => sharedRoomProgram(room.kind)) ? { sharedRoomProgramVersion: 1 } : {}) });
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) { hash ^= source.charCodeAt(index); hash = Math.imul(hash, 16777619); }
  return `FC-${(hash >>> 0).toString(16).padStart(8, "0").toUpperCase()}`;
}

export function createStructureLock(project: FangcunProject): StructureLock {
  return { id: crypto.randomUUID(), fingerprint: structureFingerprint(project), createdAt: new Date().toISOString(), roomCount: project.design.rooms.length, openingCount: project.design.rooms.reduce((sum, room) => sum + (room.openings?.length || 0), 0), applianceCount: project.design.appliances.length, cameraPlan: standardCameraPlan(project) };
}

export function isStructureLockCurrent(project: FangcunProject) { return Boolean(project.design.structureLock && project.design.structureLock.fingerprint === structureFingerprint(project)); }

/** Reject before paid work, including retries created under older spatial rules. */
export function assertStructureLockCurrent(project: FangcunProject) {
  if (!isStructureLockCurrent(project)) throw Object.assign(new Error("空间计算规则或结构版本已更新，请核对体块并重新冻结后生成；旧图片保留，本次退回方寸额度。"), { status: 422 });
}
