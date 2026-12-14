import type { ProjectCredential } from "@/lib/types";

function timestamp(value: string) {
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

export function mergeProjectCredentials(...groups: ProjectCredential[][]) {
  const byId = new Map<string, ProjectCredential>();
  for (const item of groups.flat()) {
    if (!item?.id || !item.token) continue;
    const current = byId.get(item.id);
    if (!current || timestamp(item.updatedAt) >= timestamp(current.updatedAt)) byId.set(item.id, item);
  }
  return [...byId.values()].sort((left, right) => timestamp(right.updatedAt) - timestamp(left.updatedAt)).slice(0, 50);
}
