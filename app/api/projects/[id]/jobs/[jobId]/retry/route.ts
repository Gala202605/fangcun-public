import { waitUntil, runtimePlatform } from "@/lib/runtime";
import { nativeGenerationReady } from "@/lib/generation-native";
import { ensureSchema, getBindings } from "@/db";
import { getRequestUser } from "@/lib/auth";
import { processGenerationJob } from "@/lib/generation-worker";
import { getProject } from "@/lib/project-store";

type RouteContext = { params: Promise<{ id: string; jobId: string }> };

export async function POST(request: Request, context: RouteContext) {
  const { id, jobId } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = request.headers.get("x-project-token") || "";
  if (!await getProject(id, token, { ownerUserId: user.id })) return Response.json({ message: "方案不存在。" }, { status: 404 });
  await ensureSchema();
  const { db } = getBindings();
  if (runtimePlatform === "vercel") {
    if (!nativeGenerationReady()) return Response.json({ message: "后台生成服务尚未就绪。" }, { status: 503 });
    const dispatch = await db.prepare("SELECT d.status FROM generation_dispatch d JOIN generation_jobs j ON j.id = d.job_id WHERE d.job_id = ? AND j.project_id = ?").bind(jobId, id).first<{ status: string }>();
    if (!dispatch || !["queued", "running"].includes(dispatch.status)) return Response.json({ message: "本次任务不能自动重试。已完成图片会保留；结果不确定的调用请联系客服核实。" }, { status: 409 });
    return Response.json({ job: { id: jobId, status: "running" } }, { status: 202 });
  }
  const job = await db.prepare("SELECT id, status, attempt, max_attempts FROM generation_jobs WHERE id = ? AND project_id = ?")
    .bind(jobId, id).first<{ id: string; status: string; attempt: number; max_attempts: number }>();
  if (!job || !["retryable", "queued"].includes(job.status) || job.attempt >= job.max_attempts) return Response.json({ message: "这个任务当前不能重试。" }, { status: 409 });
  if (job.status === "retryable") await db.prepare("UPDATE generation_jobs SET status = 'queued', updated_at = ? WHERE id = ?").bind(new Date().toISOString(), jobId).run();
  waitUntil(processGenerationJob(jobId));
  return Response.json({ job: { ...job, status: "queued" } }, { status: 202 });
}
