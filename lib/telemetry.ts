import { ensureSchema, getBindings } from "@/db";

export async function recordMetric(name: string, options: { userId?: string; projectId?: string; payload?: Record<string, unknown> } = {}) {
  try {
    await ensureSchema();
    const { db } = getBindings();
    await db.prepare(
      "INSERT INTO metric_events (id, user_id, project_id, name, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(crypto.randomUUID(), options.userId || null, options.projectId || null, name.slice(0, 80), JSON.stringify(options.payload || {}).slice(0, 4000), new Date().toISOString()).run();
  } catch (error) { console.error("metric", error); }
}

export async function recordError(route: string, error: unknown, options: { userId?: string; projectId?: string } = {}) {
  const message = error instanceof Error ? error.message : String(error);
  try {
    await ensureSchema();
    const { db } = getBindings();
    await db.prepare(
      "INSERT INTO error_events (id, user_id, project_id, route, message, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(crypto.randomUUID(), options.userId || null, options.projectId || null, route.slice(0, 120), message.slice(0, 500), new Date().toISOString()).run();
  } catch (logError) { console.error("error-log", logError); }
}
