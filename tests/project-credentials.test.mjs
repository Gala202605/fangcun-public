import assert from "node:assert/strict";
import test from "node:test";

import { mergeProjectCredentials } from "../lib/project-credentials.ts";

test("new cloud projects are not dropped when local history already has entries", () => {
  const local = Array.from({ length: 50 }, (_, index) => ({ id: `local-${index}`, token: `token-${index}`, title: `Local ${index}`, updatedAt: `2026-09-${String(index % 9 + 1).padStart(2, "0")}T00:00:00.000Z` }));
  const cloud = [{ id: "cloud-new", token: "cloud-token", title: "Newest cloud project", updatedAt: "2026-09-14T10:00:00.000Z" }];
  const merged = mergeProjectCredentials(local, cloud);
  assert.equal(merged.length, 50);
  assert.equal(merged[0].id, "cloud-new");
});

test("duplicate credentials keep the newest title and token", () => {
  const merged = mergeProjectCredentials(
    [{ id: "same", token: "old", title: "Old", updatedAt: "2026-09-01T00:00:00.000Z" }],
    [{ id: "same", token: "new", title: "New", updatedAt: "2026-09-02T00:00:00.000Z" }],
  );
  assert.deepEqual(merged, [{ id: "same", token: "new", title: "New", updatedAt: "2026-09-02T00:00:00.000Z" }]);
});
