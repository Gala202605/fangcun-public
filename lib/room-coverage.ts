import type { RoomZone } from "@/lib/types";
import { sharedRoomProgram } from "./room-program";

type RequiredRoom = "living" | "kitchen" | "bathroom" | "bedroom";

const rules: Array<{ key: RequiredRoom; label: string; words: string[] }> = [
  { key: "living", label: "客厅或客餐厅", words: ["living", "客厅", "客餐厅", "起居室"] },
  { key: "kitchen", label: "厨房", words: ["kitchen", "厨房", "厨餐厅"] },
  { key: "bathroom", label: "卫生间", words: ["bath", "卫生间", "洗手间", "卫浴", "主卫", "客卫"] },
  { key: "bedroom", label: "卧室", words: ["bedroom", "卧室", "主卧", "次卧", "儿童房", "老人房", "客卧"] },
];

export function roomMatches(room: RoomZone, words: string[]) {
  const program = sharedRoomProgram(room.kind);
  const value = (program ? program.uses.join(" ") : `${room.kind || ""} ${room.name || ""}`).toLowerCase();
  return words.some((word) => value.includes(word));
}

export function getRoomCoverage(rooms: RoomZone[]) {
  const present = Object.fromEntries(rules.map((rule) => [rule.key, rooms.some((room) => roomMatches(room, rule.words))])) as Record<RequiredRoom, boolean>;
  const missing = rules.filter((rule) => !present[rule.key]);
  return { present, missing, complete: missing.length === 0, missingLabels: missing.map((item) => item.label) };
}

export function findLivingRoom(rooms: RoomZone[]) {
  return rooms.find((room) => roomMatches(room, rules[0].words));
}
