import { ensureSchema, getBindings } from "@/db";
import { getProject } from "@/lib/project-store";
import { getRequestUser } from "@/lib/auth";
import { runtimePlatform } from "@/lib/runtime";
import { generationRecoveryMessage, isQualityReportPassed } from "@/lib/generation-policy";
import { generationUsageLimits } from "@/lib/usage-policy";

type RouteContext = { params: Promise<{ id: string }> };
type JobRow = { id: string; generation_id: string | null; room_id: string | null; status: string; progress: number; error: string | null; attempt: number; max_attempts: number; blueprint: string; quality_report: string; current_view: string | null; created_at: string; updated_at: string };

function parseJson(value: string, fallback: unknown) {
  try { return JSON.parse(value) as unknown; } catch { return fallback; }
}

export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = new URL(request.url).searchParams.get("token") || request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "方案不存在或访问凭证已失效。" }, { status: 404 });
  await ensureSchema();
  const { db } = getBindings();
  const row = await db.prepare(
    `SELECT id, generation_id, room_id, status, progress, error, attempt, max_attempts, blueprint, quality_report, current_view, created_at, updated_at
     FROM generation_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1`,
  ).bind(id).first<JobRow>();
  // A single image generation or vision consistency pass can legitimately take up to five minutes.
  // Keep the stale threshold above that bound so an active job is never duplicated and charged twice.
  const dispatch = row && runtimePlatform === "vercel" ? await db.prepare("SELECT status, json_extract(state, '$.kind') AS kind, json_extract(state, '$.angle') AS angle FROM generation_dispatch WHERE job_id = ?").bind(row.id).first<{ status: string; kind?: string; angle?: string }>() : null;
  const recoveryMessage = row && !dispatch ? generationRecoveryMessage({ status: row.status, updatedAt: row.updated_at, attempt: row.attempt, maxAttempts: row.max_attempts }) : null;
  if (row && recoveryMessage) {
    const interruptedStatus = row.status;
    await db.prepare("UPDATE generation_jobs SET status = 'retryable', error = ?, updated_at = ? WHERE id = ? AND status = ?")
      .bind(recoveryMessage, new Date().toISOString(), row.id, interruptedStatus).run();
    row.status = "retryable";
    row.error = recoveryMessage;
  }
  const completedAssets = row?.generation_id && dispatch?.kind === "local_edit" ? await db.prepare("SELECT angle FROM assets WHERE project_id = ? AND id = ? AND kind = 'generated'").bind(id, `${row.generation_id}-local`).all<{ angle: string }>() : row?.generation_id ? await db.prepare(
    "SELECT angle FROM assets WHERE project_id = ? AND generation_id = ? AND kind = 'generated' ORDER BY created_at ASC",
  ).bind(id, row.generation_id).all<{ angle: string }>() : null;
  const blueprint = parseJson(row?.blueprint || "{}", {}) as { structureFingerprint?: string; targets?: Array<{ room?: { name?: string }; view?: string }> };
  const frozenViews = Array.isArray(blueprint.targets) ? blueprint.targets.map((target) => `${target.room?.name || ""} · ${target.view || ""}`).filter((value) => value !== " · ") : [];
  const expectedViews = new Set(dispatch?.kind === "local_edit" ? [dispatch.angle || "局部修改"] : frozenViews.length ? frozenViews : (project.design.structureLock?.cameraPlan || []).map((shot) => `${shot.roomName} · ${shot.view}`));
  const completedViews = [...new Set((completedAssets?.results || []).map((asset) => asset.angle).filter((angle) => !expectedViews.size || expectedViews.has(angle)))];
  const totalCount = expectedViews.size;
  const rawQuality = parseJson(row?.quality_report || "[]", []);
  const qualityReports = Array.isArray(rawQuality) ? rawQuality : [];
  const latestQuality = qualityReports.at(-1) || null;
  return Response.json({ job: row ? {
    id: row.id,
    kind: dispatch?.kind === "local_edit" ? "local_edit" : "whole_home",
    generationId: row.generation_id,
    roomId: row.room_id,
    status: row.status,
    pauseReason: dispatch && ["queued","running","retryable"].includes(row.status) && !generationUsageLimits() ? "usage_protection" : null,
    progress: row.progress,
    error: row.error,
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    completedCount: completedViews.length,
    totalCount,
    completedViews,
    currentView: row.current_view,
    structureFingerprint: blueprint.structureFingerprint || null,
    qualityPassedCount: qualityReports.filter(isQualityReportPassed).length,
    qualityReports,
    latestQuality,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  } : null },{headers:{"cache-control":"no-store"}});
}
