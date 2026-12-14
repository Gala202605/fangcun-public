import type { RoomZone } from "@/lib/types";
import { sharedRoomProgram } from "./room-program";

const roomKindLabels: Record<string, string> = {
  living: "客厅",
  dining: "餐厅",
  kitchen: "厨房",
  bedroom: "卧室",
  bathroom: "卫生间",
  study: "书房",
  balcony: "阳台",
  storage: "储物间",
  room: "其他房间",
};

const alwaysNumberedKinds = new Set(["bedroom", "bathroom"]);
const MAX_NAME = 64;
const numberedName = (base: string, index: number) => { const suffix = ` ${index}`; return `${base.slice(0, MAX_NAME - suffix.length)}${suffix}`; };

export function nextRoomName(kind: string, rooms: RoomZone[]) {
  const base = sharedRoomProgram(kind)?.label || roomKindLabels[kind] || "房间";
  const sameKindCount = rooms.filter((room) => room.kind === kind).length;
  return alwaysNumberedKinds.has(kind) ? `${base} ${sameKindCount + 1}` : sameKindCount ? `${base} ${sameKindCount + 1}` : base;
}

/** Keeps custom labels such as 主卧/儿童房, but disambiguates exact AI duplicates. */
export function ensureUniqueRoomNames(rooms: RoomZone[]) {
  const totals = new Map<string, number>();
  for (const room of rooms) {
    const name = (room.name.trim() || sharedRoomProgram(room.kind)?.label || roomKindLabels[room.kind] || "房间").slice(0, MAX_NAME);
    totals.set(name, (totals.get(name) || 0) + 1);
  }
  const seen = new Map<string, number>();
  const used = new Set([...totals].filter(([, count]) => count === 1).map(([name]) => name));
  return rooms.map((room) => {
    const name = (room.name.trim() || sharedRoomProgram(room.kind)?.label || roomKindLabels[room.kind] || "房间").slice(0, MAX_NAME);
    if ((totals.get(name) || 0) < 2) return { ...room, name };
    let occurrence = (seen.get(name) || 0) + 1;
    while (used.has(numberedName(name, occurrence))) occurrence += 1;
    seen.set(name, occurrence);
    const unique = numberedName(name, occurrence); used.add(unique);
    return { ...room, name: unique };
  });
}

export function uniqueEditedRoomName(requestedName: string, currentId: string, rooms: RoomZone[]) {
  const base = (requestedName.trim() || "房间").slice(0, MAX_NAME);
  const used = new Set(rooms.filter((room) => room.id !== currentId).map((room) => room.name.trim()));
  if (!used.has(base)) return base;
  let index = 2;
  while (used.has(numberedName(base, index))) index += 1;
  return numberedName(base, index);
}
