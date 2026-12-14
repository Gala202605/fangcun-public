import assert from "node:assert/strict";
import test from "node:test";

import { ensureUniqueRoomNames, nextRoomName, uniqueEditedRoomName } from "../lib/room-labels.ts";

const room = (id, name, kind) => ({ id, name, kind, x: 0, y: 0, width: 10, height: 10 });

test("manual bedrooms and bathrooms always receive visible ordinal labels", () => {
  assert.equal(nextRoomName("bedroom", []), "卧室 1");
  assert.equal(nextRoomName("bedroom", [room("a", "主卧", "bedroom"), room("b", "次卧", "bedroom")]), "卧室 3");
  assert.equal(nextRoomName("bathroom", [room("a", "主卫", "bathroom")]), "卫生间 2");
  assert.equal(nextRoomName("kitchen", []), "厨房");
});

test("AI duplicate labels become unique without rewriting meaningful custom labels", () => {
  const result = ensureUniqueRoomNames([
    room("a", "卧室", "bedroom"),
    room("b", "卧室", "bedroom"),
    room("c", "主卧", "bedroom"),
    room("d", "卫生间", "bathroom"),
    room("e", "卫生间", "bathroom"),
  ]);
  assert.deepEqual(result.map((item) => item.name), ["卧室 1", "卧室 2", "主卧", "卫生间 1", "卫生间 2"]);
});

test("manual rename cannot silently create an ambiguous duplicate", () => {
  const rooms = [room("a", "主卧", "bedroom"), room("b", "儿童房", "bedroom")];
  assert.equal(uniqueEditedRoomName("主卧", "b", rooms), "主卧 2");
  assert.equal(uniqueEditedRoomName("儿童房", "b", rooms), "儿童房");
});

test("long English and shared-space names keep their meaning and unique suffix", () => {
  const base = 'Open living, dining and kitchen area';
  assert.equal(uniqueEditedRoomName(base, 'new', []), base);
  assert.equal(nextRoomName('studio_kitchen', []), '单间起居卧室含开放厨房');
  const long = 'A'.repeat(64), rooms = [room('a', long, 'studio'), room('b', long, 'studio')];
  const unique = ensureUniqueRoomNames(rooms);
  assert.equal(new Set(unique.map((item) => item.name)).size, 2);
  assert.ok(unique.every((item) => item.name.length <= 64));
  assert.match(unique[1].name, / 2$/);
  assert.notEqual(uniqueEditedRoomName(long, 'new', rooms), long);
});
