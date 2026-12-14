import type { Database } from "./runtime/storage";

export const analysisUsageSchema = [
  `CREATE TABLE IF NOT EXISTS floorplan_analysis_usage (id TEXT PRIMARY KEY NOT NULL, day TEXT NOT NULL, user_key TEXT NOT NULL, project_key TEXT NOT NULL, reserved_at INTEGER NOT NULL, allowed INTEGER NOT NULL CONSTRAINT floorplan_analysis_usage_allowed CHECK(allowed = 1))`,
  `CREATE INDEX IF NOT EXISTS idx_analysis_usage_day_user ON floorplan_analysis_usage(day, user_key)`,
  `CREATE INDEX IF NOT EXISTS idx_analysis_usage_day_project ON floorplan_analysis_usage(day, project_key)`,
];

export class AnalysisUsageError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 503, public readonly retryAfter = 0) { super(message); }
}

export function analysisUsageLimits(environment: { ANALYSIS_PLATFORM_DAILY_LIMIT?: string; ANALYSIS_USER_DAILY_LIMIT?: string; ANALYSIS_PROJECT_DAILY_LIMIT?: string }) {
  function limit(value: string | undefined, fallback: number, maximum: number) {
    if (value === undefined || value === "") return fallback;
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > maximum) {
      throw new AnalysisUsageError("analysis_budget_unavailable", "识别次数保护尚未就绪，可以先手动添加房间。");
    }
    return Number(value);
  }
  return { platform: limit(environment.ANALYSIS_PLATFORM_DAILY_LIMIT, 100, 10000), user: limit(environment.ANALYSIS_USER_DAILY_LIMIT, 10, 1000), project: limit(environment.ANALYSIS_PROJECT_DAILY_LIMIT, 5, 100) };
}

async function subject(day: string, kind: string, id: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${day}:${kind}:${id}`)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function purgeAnalysisUsage(db: Database, now = Date.now()) {
  return db.prepare("DELETE FROM floorplan_analysis_usage WHERE day < ?").bind(new Date(now - 2 * 86400000).toISOString().slice(0, 10)).run();
}

// Reserve once before a provider request. Never release on timeout, unknown
// result, failed extraction or deleted/archived projects: they may still cost.
export async function reserveAnalysisUsage(db: Database, input: { analysisId: string; userId: string; projectId: string; limits: ReturnType<typeof analysisUsageLimits> }, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  await purgeAnalysisUsage(db, now);
  const [userKey, projectKey] = await Promise.all([subject(day, "user", input.userId), subject(day, "project", input.projectId)]);
  const known = () => db.prepare("SELECT day, user_key, project_key FROM floorplan_analysis_usage WHERE id = ?").bind(input.analysisId).first<{ day: string; user_key: string; project_key: string }>();
  async function wasReserved() {
    const previous = await known();
    if (!previous) return false;
    if (previous.day !== day || previous.user_key !== userKey || previous.project_key !== projectKey) throw new AnalysisUsageError("analysis_budget_conflict", "暂时无法确认识别请求，请刷新项目后再试。", 409);
    return true;
  }
  if (await wasReserved()) return { created: false };
  if (![input.limits.platform, input.limits.user, input.limits.project].every((value) => Number.isSafeInteger(value) && value >= 0)) throw new AnalysisUsageError("analysis_budget_unavailable", "识别次数保护尚未就绪，可以先手动添加房间。");
  if (!input.limits.platform || !input.limits.user || !input.limits.project) throw new AnalysisUsageError("analysis_paused", "自动识别暂时暂停，文件和标注已保留，可以手动继续。");
  // No foreign keys: removing a project/account must not reset today's budget.
  try {
    await db.prepare(`INSERT INTO floorplan_analysis_usage (id, day, user_key, project_key, reserved_at, allowed)
      VALUES (?, ?, ?, ?, ?, CASE WHEN
        (SELECT COUNT(*) FROM floorplan_analysis_usage WHERE day = ?) < ? AND
        (SELECT COUNT(*) FROM floorplan_analysis_usage WHERE day = ? AND user_key = ?) < ? AND
        (SELECT COUNT(*) FROM floorplan_analysis_usage WHERE day = ? AND project_key = ?) < ?
      THEN 1 ELSE 0 END)`)
      .bind(input.analysisId, day, userKey, projectKey, now, day, input.limits.platform, day, userKey, input.limits.user, day, projectKey, input.limits.project).run();
    return { created: true };
  } catch (error) {
    // Lost responses or simultaneous reservations for the SAME attempt must
    // never authorize a second provider call or another debit.
    if (await wasReserved()) return { created: false };
    if (/CHECK constraint failed: floorplan_analysis_usage_allowed/i.test(String(error))) {
      const nextDay = Date.parse(`${day}T00:00:00.000Z`) + 86400000;
      throw new AnalysisUsageError("analysis_daily_limit", "今天的户型识别次数已达保护上限。文件和标注仍然保留，可以手动继续；请在次数重置后再试。", 429, Math.max(1, Math.ceil((nextDay - now) / 1000)));
    }
    throw error; // Unavailable counters fail closed, before any provider call.
  }
}
