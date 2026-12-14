import { env, waitUntil, runtimePlatform } from "@/lib/runtime";
import { GenerationQueue } from "@/lib/generation-queue";
import { initialGenerationState, nativeGenerationReady } from "@/lib/generation-native";
import { ensureSchema, getBindings, getOpenAIKey } from "@/db";
import { getRequestUser } from "@/lib/auth";
import { processGenerationJob } from "@/lib/generation-worker";
import { addEvent, getProject, setProjectStatus } from "@/lib/project-store";
import { recordMetric } from "@/lib/telemetry";
import { getRoomCoverage } from "@/lib/room-coverage";
import { getSceneGraphIssues } from "@/lib/scene-graph";
import { isStructureLockCurrent } from "@/lib/structure-lock";
import { supportsFloorplanGeneration } from "@/lib/file-validation";
import { floorplanAssessmentMessage, isFloorplanReadyForGeneration } from "@/lib/floorplan-assessment";
import { generationUsageLimits, generationProtectionUnavailable, usageLimitDecision } from "@/lib/usage-policy";
import { generationLocale } from "@/lib/generation-language";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const outputLocale = generationLocale(request.headers.get("x-fangcun-locale"));
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "方案不存在或访问凭证已失效。" }, { status: 404 });
  if (!project.sourceAssetId) return Response.json({ message: "请先上传户型图或房间图。" }, { status: 400 });
  const limits=generationUsageLimits({DAILY_GENERATION_COST_LIMIT:env.DAILY_GENERATION_COST_LIMIT,USER_DAILY_GENERATION_LIMIT:env.USER_DAILY_GENERATION_LIMIT},process.env);
  if(!limits)return Response.json(generationProtectionUnavailable,{status:503,headers:{"cache-control":"no-store"}});
  if (runtimePlatform === "vercel" && !nativeGenerationReady()) return Response.json({ code: "generation_worker_unavailable", charged: false, message: "后台生成服务尚未就绪，本次不会消耗额度。" }, { status: 503 });
  if (!getOpenAIKey()) return Response.json({ message: "服务端尚未配置图片生成能力。" }, { status: 503 });
  if (!isFloorplanReadyForGeneration(project.design.floorplanAssessment, project.sourceAssetId, project.design.rooms)) return Response.json({ code: "floorplan_document_unsuitable", charged: false, message: `${floorplanAssessmentMessage(project.design.floorplanAssessment!)} 如果你确认它就是本套房的户型图，也可以切换为手动标注并逐个确认房间。` }, { status: 422 });
  const coverage = getRoomCoverage(project.design.rooms);
  if (!coverage.complete) {
    await addEvent(id, "generation_blocked_room_coverage", `生成前发现缺少房间：${coverage.missingLabels.join("、")}`, { missingRooms: coverage.missingLabels });
    return Response.json({ code: "room_coverage_incomplete", missingRooms: coverage.missingLabels, charged: false, message: `暂未识别到${coverage.missingLabels.join("、")}。请先在户型图上补充或修改房间区域；本次没有消耗生成次数。` }, { status: 422 });
  }
  const sceneIssues = getSceneGraphIssues(project);
  const blockingIssues = sceneIssues.filter((issue) => issue.severity === "block");
  if (blockingIssues.length) {
    await addEvent(id, "generation_blocked_scene_validation", "生成前发现空间或家电尺寸问题", { issues: blockingIssues });
    return Response.json({ code: "scene_validation_failed", issues: blockingIssues, charged: false, message: `${blockingIssues.map((issue) => issue.message).join("；")} 本次没有消耗生成次数。` }, { status: 422 });
  }
  if (!isStructureLockCurrent(project)) return Response.json({ code: "structure_lock_required", charged: false, message: "户型、门窗或家电刚刚发生变化，请先锁定当前结构版本；本次没有消耗生成次数。" }, { status: 409 });
  await ensureSchema();
  const { db } = getBindings();
  if (runtimePlatform === "vercel" && await db.prepare("SELECT d.job_id FROM generation_dispatch d JOIN generation_jobs j ON j.id = d.job_id WHERE j.project_id = ? AND d.status = 'manual_review' AND j.resolved_at IS NULL LIMIT 1").bind(id).first()) return Response.json({ code: "generation_review_required", charged: false, message: "上一次生成的服务结果仍待核实。为避免重复请求，请先联系客服处理，再继续生成。" }, { status: 409 });
  const sourceType = await db.prepare("SELECT mime_type FROM assets WHERE id = ? AND project_id = ?")
    .bind(project.sourceAssetId, id).first<{ mime_type: string }>();
  if (!sourceType || !supportsFloorplanGeneration(sourceType.mime_type)) return Response.json({ message: "PDF、DWG、DXF 或 SVG 线稿可以辅助校准房间，但生成效果图前请再上传一张清晰的 JPG、PNG 或 WebP 户型截图；本次没有消耗生成次数。" }, { status: 400 });
  const requestedUnits = Math.max(1, project.design.structureLock?.cameraPlan.length || 1);
  const startOfDay = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
  const [platformUsage, userUsage] = await Promise.all([
    db.prepare("SELECT COALESCE(SUM(cost_units), 0) AS units FROM generation_jobs WHERE created_at >= ? AND (status != 'failed' OR EXISTS (SELECT 1 FROM generation_step_calls c WHERE c.job_id = generation_jobs.id))").bind(startOfDay).first<{ units: number }>(),
    db.prepare("SELECT COALESCE(SUM(j.cost_units), 0) AS units FROM generation_jobs j JOIN projects p ON p.id = j.project_id WHERE p.owner_user_id = ? AND j.created_at >= ? AND (j.status != 'failed' OR EXISTS (SELECT 1 FROM generation_step_calls c WHERE c.job_id = j.id))").bind(user.id, startOfDay).first<{ units: number }>(),
  ]);
  const usageDecision = usageLimitDecision({
    platformUsed: Number(platformUsage?.units || 0), userUsed: Number(userUsage?.units || 0), requestedUnits,
    ...limits,
  });
  if (!usageDecision.allowed) {
    await recordMetric("generation_usage_blocked", { userId: user.id, projectId: id, payload: { code: usageDecision.code, requestedUnits } });
    return Response.json({ code: usageDecision.code, charged: false, message: usageDecision.message }, { status: usageDecision.code==="generation_limits_unavailable"?503:429 });
  }
  const requestKey = request.headers.get("idempotency-key")?.slice(0, 100) || crypto.randomUUID();
  const existing = await db.prepare("SELECT id, status, progress FROM generation_jobs WHERE project_id = ? AND request_key = ? LIMIT 1")
    .bind(id, requestKey).first<{ id: string; status: string; progress: number }>();
  if (existing) return Response.json({ job: existing, project }, { status: existing.status === "complete" ? 200 : 202 });
  const active = await db.prepare("SELECT id, status, progress FROM generation_jobs WHERE project_id = ? AND status IN ('queued', 'running', 'retryable') ORDER BY created_at DESC LIMIT 1")
    .bind(id).first<{ id: string; status: string; progress: number }>();
  if (active) return Response.json({ job: active, project }, { status: 202 });
  if (runtimePlatform === "vercel") {
    let job;
    try {
      job = await new GenerationQueue(db, getBindings().files).enqueue({ id: crypto.randomUUID(), generationId: crypto.randomUUID(), projectId: id, ownerId: user.id, roomId: project.design.selectedRoomId, requestKey, revision: project.updatedAt, costUnits: requestedUnits, state: initialGenerationState(project, outputLocale), ...limits });
    } catch {
      return Response.json({ code: "generation_reservation_failed", message: "暂时无法确认排队结果，请刷新方案并检查任务状态后再试。" }, { status: 409 });
    }
    await addEvent(id, "generation_queued", "效果图已进入可恢复生成队列", { jobId: job.id }).catch(() => undefined);
    await recordMetric("generation_requested", { userId: user.id, projectId: id, payload: { roomId: project.design.selectedRoomId, durable: true } }).catch(() => undefined);
    return Response.json({ job, project: await getProject(id, token, { ownerUserId: user.id }) }, { status: 202 });
  }
  const reserved = await db.prepare(
    `UPDATE project_entitlements SET generation_budget_used = generation_budget_used + 1, updated_at = ?
     WHERE project_id = ? AND generation_budget_used < generation_budget_total`,
  ).bind(new Date().toISOString(), id).run();
  if (!reserved.meta.changes) return Response.json({ message: "当前方案的生成额度已用完，请购买一套方案或使用买断权益。" }, { status: 402 });
  const generationId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  const now = new Date().toISOString();
  const inserted = await db.prepare(
    `INSERT INTO generation_jobs (id, project_id, generation_id, room_id, status, progress, attempt, max_attempts, request_key, cost_units, created_at, updated_at, blueprint)
     VALUES (?, ?, ?, ?, 'queued', 0, 0, 3, ?, ?, ?, ?, ?) ON CONFLICT(project_id, request_key) DO NOTHING`,
  ).bind(jobId, id, generationId, project.design.selectedRoomId, requestKey, requestedUnits, now, now, JSON.stringify({ outputLocale })).run();
  if (!inserted.meta.changes) {
    await db.prepare("UPDATE project_entitlements SET generation_budget_used = MAX(0, generation_budget_used - 1), updated_at = ? WHERE project_id = ?").bind(now, id).run();
    const raced = await db.prepare("SELECT id, status, progress FROM generation_jobs WHERE project_id = ? AND request_key = ? LIMIT 1").bind(id, requestKey).first();
    return Response.json({ job: raced, project }, { status: 202 });
  }
  await db.prepare("INSERT INTO generations (id, project_id, status, prompt, created_at) VALUES (?, ?, 'queued', '', ?)").bind(generationId, id, now).run();
  await setProjectStatus(id, "generating", generationId);
  await addEvent(id, "generation_queued", "效果图已进入生成队列", { jobId, generationId });
  await recordMetric("generation_requested", { userId: user.id, projectId: id, payload: { roomId: project.design.selectedRoomId } });
  waitUntil(processGenerationJob(jobId));
  return Response.json({ job: { id: jobId, status: "queued", progress: 0 }, project: await getProject(id, token, { ownerUserId: user.id }) }, { status: 202 });
}
