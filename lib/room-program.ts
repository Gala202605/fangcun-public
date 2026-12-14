// Each entry is ONE physical RoomZone with several uses, not extra polygons
// or permission to invent partitions. Keep kinds stable across UI languages.
export const sharedRoomPrograms = [
  { kind: "studio", label: "单间起居卧室", uses: ["living", "bedroom"] },
  { kind: "studio_kitchen", label: "单间起居卧室含开放厨房", uses: ["living", "bedroom", "kitchen"] },
  { kind: "living_kitchen", label: "开放式客厨", uses: ["living", "kitchen"] },
  { kind: "living_dining_kitchen", label: "开放式客餐厨", uses: ["living", "dining", "kitchen"] },
] as const;

export function sharedRoomProgram(kind: string) { return sharedRoomPrograms.find((program) => program.kind === kind); }
export function sharedRoomConstraint(room: { kind: string }) {
  const program = sharedRoomProgram(room.kind);
  return program ? `这是一个真实的共享空间，功能为 ${program.uses.join(" + ")}。所有功能共用同一轮廓、门窗、机位坐标和陈设基准；不得为了分开起居、睡眠或餐厨用途虚构隔墙、房门或独立房间。` : "";
}
