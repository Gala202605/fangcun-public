import { ensureSchema, getBindings } from "@/db";
import { getRequestUser, isAdminUser } from "@/lib/auth";

type RouteContext = { params: Promise<{ jobId: string }> };

export async function POST(request: Request, context: RouteContext) {
  const user = await getRequestUser(request);
  if (!user || !isAdminUser(user)) return Response.json({ message: "无权执行维护操作。" }, { status: 403 });
  const { jobId } = await context.params;
  const body = await request.json().catch(() => ({})) as { resolved?: boolean };
  const resolved = body.resolved !== false;
  await ensureSchema();
  const { db } = getBindings();
  const job = await db.prepare("SELECT id, status FROM generation_jobs WHERE id = ? LIMIT 1")
    .bind(jobId).first<{ id: string; status: string }>();
  if (!job || !["failed", "retryable"].includes(job.status)) return Response.json({ message: "任务不存在或当前无需人工处置。" }, { status: 409 });
  await db.prepare("UPDATE generation_jobs SET resolved_at = ?, resolved_by = ? WHERE id = ?")
    .bind(resolved ? new Date().toISOString() : null, resolved ? user.id : null, jobId).run();
  return Response.json({ resolved });
}
