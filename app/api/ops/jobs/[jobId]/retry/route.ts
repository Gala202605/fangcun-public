import { waitUntil, runtimePlatform } from "@/lib/runtime";
import { GenerationQueue } from "@/lib/generation-queue";
import { nativeGenerationReady } from "@/lib/generation-native";
import { ensureSchema, getBindings } from "@/db";
import { getRequestUser, isAdminUser } from "@/lib/auth";
import { processGenerationJob } from "@/lib/generation-worker";

type RouteContext = { params: Promise<{ jobId: string }> };

export async function POST(request: Request, context: RouteContext) {
  const user = await getRequestUser(request);
  if (!user || !isAdminUser(user)) return Response.json({ message: "无权执行维护操作。" }, { status: 403 });
  const { jobId } = await context.params;
  await ensureSchema();
  const { db } = getBindings();
  if (runtimePlatform === "vercel") {
    if (!nativeGenerationReady()) return Response.json({ message: "后台生成服务尚未就绪。" }, { status: 503 });
    const body = await request.json().catch(() => ({})) as { confirmAmbiguous?: boolean };
    try {
      await new GenerationQueue(db, getBindings().files).retry(jobId, body.confirmAmbiguous === true);
      return Response.json({ queued: true });
    } catch {
      return Response.json({ message: "任务状态或可用额度不允许重试；结果不确定的调用需先核实，并显式确认可能产生新的模型费用。" }, { status: 409 });
    }
  }
  const job = await db.prepare("SELECT id, project_id, generation_id, status FROM generation_jobs WHERE id = ?")
    .bind(jobId).first<{ id: string; project_id: string; generation_id: string; status: string }>();
  if (!job || !["failed", "retryable"].includes(job.status)) return Response.json({ message: "任务不存在或当前不能重试。" }, { status: 409 });
  const now = new Date().toISOString();
  if (job.status === "failed") {
    await db.prepare("UPDATE project_entitlements SET generation_budget_total = generation_budget_total + 1, generation_budget_used = generation_budget_used + 1, updated_at = ? WHERE project_id = ?")
      .bind(now, job.project_id).run();
  }
  await db.batch([
    db.prepare("UPDATE generation_jobs SET status = 'queued', attempt = 0, progress = 0, error = NULL, resolved_at = NULL, resolved_by = NULL, updated_at = ? WHERE id = ?").bind(now, jobId),
    db.prepare("UPDATE generations SET status = 'queued', error = NULL, completed_at = NULL WHERE id = ?").bind(job.generation_id),
  ]);
  waitUntil(processGenerationJob(jobId));
  return Response.json({ queued: true });
}
