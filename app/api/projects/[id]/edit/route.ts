import OpenAI from "openai";
import { ensureSchema, getBindings, getOpenAIBaseURL, getOpenAIKey } from "@/db";
import { getRequestUser } from "@/lib/auth";
import { validateUploadContent } from "@/lib/file-validation";
import { addEvent, getProject } from "@/lib/project-store";
import { recordError, recordMetric } from "@/lib/telemetry";
import { compositeLocalEditPng, createWatermarkedPreviewPng } from "@/lib/image-preview";
import { env, runtimePlatform } from "@/lib/runtime";
import { nativeGenerationReady } from "@/lib/generation-native";
import { UploadBatches } from "@/lib/upload-batches";
import { enqueueLocalEdit } from "@/lib/local-edit";
import { pngDimensions, validateLocalEditMask } from "@/lib/local-edit-policy";
import { generationUsageLimits, generationProtectionUnavailable } from "@/lib/usage-policy";
import type { FangcunProject } from "@/lib/types";

type RouteContext = { params: Promise<{ id: string }> };
export const maxDuration = 60;

export async function GET(request: Request, context: RouteContext) {
  const user = await getRequestUser(request); if (!user) return new Response(null, { status: 401 });
  const { id } = await context.params;
  if (!await getProject(id, request.headers.get("x-project-token") || "", { ownerUserId: user.id })) return new Response(null, { status: 404 });
  const { db, files } = getBindings();
  const asset = await db.prepare("SELECT r2_key FROM assets WHERE id = ? AND project_id = ? AND kind = 'generated' AND mime_type = 'image/png'").bind(new URL(request.url).searchParams.get("assetId") || "", id).first<{ r2_key: string }>();
  if (!asset) return new Response(null, { status: 404 });
  const object = await files.get(asset.r2_key); if (!object) return new Response(null, { status: 404 });
  const reader = object.body.getReader(), header: number[] = [];
  try { while (header.length < 33) { const part = await reader.read(); if (part.done) break; header.push(...part.value.subarray(0, 33 - header.length)); } }
  finally { await reader.cancel(); reader.releaseLock(); }
  try { return Response.json(pngDimensions(new Uint8Array(header)), { headers: { "cache-control": "no-store" } }); }
  catch { return Response.json({ message: "这张图片暂不支持安全的局部编辑。" }, { status: 422 }); }
}

async function queueNativeEdit(request: Request, project: FangcunProject, token: string, userId: string, limits:{platformLimit:number;userLimit:number}) {
  if (!nativeGenerationReady() || !getOpenAIKey()) return Response.json({ code: "generation_worker_unavailable", charged: false, message: "后台生成服务尚未就绪，本次不会消耗额度。" }, { status: 503 });
  if (!request.headers.get("content-type")?.includes("application/json")) return Response.json({ code: "direct_upload_required", message: "Please use the secure mask upload flow." }, { status: 413 });
  const body = await request.json().catch(() => null) as { batchId?: unknown; assetId?: unknown; instruction?: unknown; referenceAssetId?: unknown } | null;
  if (!body || typeof body.batchId !== "string" || typeof body.assetId !== "string" || typeof body.instruction !== "string" || body.instruction.trim().length < 3 || body.instruction.length > 600) return Response.json({ message: "请填写 3–600 字的局部修改要求。" }, { status: 400 });
  const { db, files } = getBindings(), store = new UploadBatches(db, files), id = project.id;
  const batch = await store.get(body.batchId, id, userId);
  if (!batch || batch.purpose !== "edit_mask") return new Response(null, { status: 404 });
  const replay = async () => {
    const result = JSON.parse((await store.get(batch.id, id, userId))?.result || "{}");
    const job = await db.prepare("SELECT id, status, progress FROM generation_jobs WHERE id = ? AND project_id = ?").bind(result.jobId || "", id).first();
    return Response.json({ job, project: await getProject(id, token, { ownerUserId: userId }) }, { status: 202 });
  };
  if (batch.status === "complete") return replay();
  if (batch.expires_at < Date.now()) return Response.json({ code: "upload_expired", message: "The upload expired. Reselect your files to try again." }, { status: 410 });
  if (project.updatedAt !== batch.revision || project.status === "generating") return Response.json({ code: "project_changed", message: "Your project changed during upload. Refresh it before uploading again." }, { status: 409 });
  const claim = await store.claim(batch);
  if (!claim) return Response.json({ code: "upload_processing", message: "These files are still being checked. Please retry shortly." }, { status: 409 });
  try {
    const masks = await store.verifiedFiles(batch.id);
    if (masks.length !== 1 || masks[0].type !== "image/png") throw new Error("PNG 蒙版必须小于 4MB。");
    const job = await enqueueLocalEdit({ db, files, store, batch, claim, project, userId, mask: masks[0], assetId: body.assetId, instruction: body.instruction.trim(), referenceAssetId: typeof body.referenceAssetId === "string" ? body.referenceAssetId : "", ...limits });
    await store.clearStaging(batch.id).catch(() => undefined);
    return Response.json({ job, project: await getProject(id, token, { ownerUserId: userId }) }, { status: 202 });
  } catch (error) {
    if ((await store.get(batch.id, id, userId))?.status === "complete") return replay();
    await store.release(batch.id, claim);
    const message = error instanceof Error && /[\u3400-\u9fff]/.test(error.message) ? error.message : "局部修改暂时无法排队，请刷新后重试。";
    return Response.json({ message }, { status: 422 });
  }
}
type AssetRow = { id: string; generation_id: string | null; r2_key: string; filename: string; mime_type: string; angle: string | null };

function decodeBase64(value: string) {
  const raw = atob(value); const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "方案不存在。" }, { status: 404 });
  const limits=generationUsageLimits({DAILY_GENERATION_COST_LIMIT:env.DAILY_GENERATION_COST_LIMIT,USER_DAILY_GENERATION_LIMIT:env.USER_DAILY_GENERATION_LIMIT},process.env);
  if(!limits)return Response.json(generationProtectionUnavailable,{status:503,headers:{"cache-control":"no-store"}});
  if (runtimePlatform === "vercel") return queueNativeEdit(request, project, token, user.id, limits);
  const form = await request.formData();
  const assetId = String(form.get("assetId") || "");
  const instruction = String(form.get("instruction") || "").trim().slice(0, 600);
  const referenceAssetId = String(form.get("referenceAssetId") || "");
  const mask = form.get("mask");
  if (!assetId || instruction.length < 3 || !(mask instanceof File)) return Response.json({ message: "请选择效果图、圈选区域并填写修改要求。" }, { status: 400 });
  if (mask.type !== "image/png" || mask.size >= 4_000_000 || !await validateUploadContent(mask)) return Response.json({ message: "局部蒙版必须是小于 4MB 的 PNG。" }, { status: 400 });
  if (!getOpenAIKey()) return Response.json({ message: "图片编辑服务尚未配置。" }, { status: 503 });
  await ensureSchema();
  const { db, files } = getBindings();
  const target = await db.prepare("SELECT id, generation_id, r2_key, filename, mime_type, angle FROM assets WHERE id = ? AND project_id = ? AND kind = 'generated'")
    .bind(assetId, id).first<AssetRow>();
  if (!target) return Response.json({ message: "找不到要修改的效果图。" }, { status: 404 });
  if (!target.generation_id) return Response.json({ message: "这张效果图缺少所属方案版本，请先重新生成全屋方案。" }, { status: 409 });
  const original = await files.get(target.r2_key);
  if (!original) return Response.json({ message: "原效果图文件已丢失。" }, { status: 404 });
  try { await validateLocalEditMask(new Uint8Array(await original.arrayBuffer()), new Uint8Array(await mask.arrayBuffer())); }
  catch (error) { return Response.json({ message: error instanceof Error ? error.message : "局部蒙版无效。" }, { status: 422 }); }
  const reserved = await db.prepare("UPDATE project_entitlements SET generation_budget_used = generation_budget_used + 1, updated_at = ? WHERE project_id = ? AND generation_budget_used < generation_budget_total")
    .bind(new Date().toISOString(), id).run();
  if (!reserved.meta.changes) return Response.json({ message: "当前方案的生成额度已用完。" }, { status: 402 });
  const generationId = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.prepare("INSERT INTO generations (id, project_id, status, prompt, created_at) VALUES (?, ?, 'running', ?, ?)")
    .bind(generationId, id, instruction, now).run();
  try {
    const object = await files.get(target.r2_key);
    if (!object) throw new Error("原效果图文件已丢失。");
    const sourceBytes = new Uint8Array(await object.arrayBuffer());
    const sourceFile = new File([sourceBytes], target.filename, { type: target.mime_type });
    const imageFiles: File[] = [sourceFile];
    if (referenceAssetId) {
      const reference = await db.prepare("SELECT id, r2_key, filename, mime_type, angle FROM assets WHERE id = ? AND project_id = ? AND kind = 'appliance'")
        .bind(referenceAssetId, id).first<AssetRow>();
      const referenceObject = reference ? await files.get(reference.r2_key) : null;
      if (!reference || !referenceObject) throw new Error("选择的家具或家电参考图已失效，请重新上传。");
      imageFiles.push(new File([await referenceObject.arrayBuffer()], reference.filename, { type: reference.mime_type }));
    }
    const maskBytes = new Uint8Array(await mask.arrayBuffer());
    const maskFile = new File([maskBytes], "mask.png", { type: "image/png" });
    const prompt = `只修改第一张图片透明蒙版圈出的区域，蒙版之外必须逐像素保持原图的结构、门窗、家具、材质、灯光、阴影、相机和构图。${referenceAssetId ? "第二张图片是必须准确复现的家具或家电产品参考，保持其外观、颜色、把手、门体和比例。" : ""}用户要求：${instruction}。只输出一张完整单图，禁止拼贴、四宫格、文字和水印。`;
    const baseURL = getOpenAIBaseURL();
    const result = await new OpenAI({ apiKey: getOpenAIKey(), ...(baseURL ? { baseURL } : {}), maxRetries: 1, timeout: 300_000 }).images.edit({ model: "gpt-image-2", image: imageFiles, mask: maskFile, prompt, n: 1, size: "auto", quality: "medium" });
    const encoded = result.data?.[0]?.b64_json;
    if (!encoded) throw new Error("图片编辑服务没有返回结果。");
    const generatedBytes = decodeBase64(encoded);
    const composite = await compositeLocalEditPng(sourceBytes, generatedBytes, maskBytes);
    const bytes = composite.bytes;
    const newAssetId = crypto.randomUUID();
    const key = `projects/${id}/generations/${generationId}/local-edit.png`;
    const previewKey = `projects/${id}/generations/${generationId}/local-edit-preview.png`;
    const preview = await createWatermarkedPreviewPng(bytes);
    const finished = new Date().toISOString();
    const angle = `${target.angle?.split(" · ")[0] || "当前房间"} · 局部修改`;
    await files.put(key, bytes, { httpMetadata: { contentType: "image/png" }, customMetadata: { projectId: id, generationId, sourceAssetId: assetId } });
    try {
      await files.put(previewKey, preview.bytes, { httpMetadata: { contentType: "image/png" }, customMetadata: { projectId: id, generationId, sourceKey: key, preview: "watermarked" } });
      await db.batch([
        // Keep the edited image in the active whole-home generation so the original
        // views remain visible and downloadable alongside this local revision.
        db.prepare("INSERT INTO assets (id, project_id, generation_id, kind, angle, r2_key, preview_r2_key, filename, mime_type, size, created_at) VALUES (?, ?, ?, 'generated', ?, ?, ?, '局部修改.png', 'image/png', ?, ?)")
          .bind(newAssetId, id, target.generation_id, angle, key, previewKey, bytes.byteLength, finished),
        db.prepare("UPDATE generations SET status = 'complete', completed_at = ? WHERE id = ?").bind(finished, generationId),
        db.prepare("INSERT INTO project_versions (id, project_id, generation_id, room_id, kind, label, snapshot, created_at) VALUES (?, ?, ?, ?, 'local_edit', ?, ?, ?)")
          .bind(crypto.randomUUID(), id, generationId, project.design.selectedRoomId, "局部修改", JSON.stringify({ sourceAssetId: assetId, referenceAssetId: referenceAssetId || null, instruction, protectedOutsideMask: true, editablePixels: composite.editablePixels }), finished),
        db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(finished, id),
      ]);
    } catch (storageError) {
      await Promise.all([files.delete(key), files.delete(previewKey)]);
      throw storageError;
    }
    await addEvent(id, "local_edit_complete", `局部修改：${instruction.slice(0, 60)}`, { sourceAssetId: assetId, assetId: newAssetId, generationId });
    await recordMetric("local_edit_complete", { userId: user.id, projectId: id });
    return Response.json({ project: await getProject(id, token, { ownerUserId: user.id }) });
  } catch (error) {
    await db.batch([
      db.prepare("UPDATE generations SET status = 'failed', error = ?, completed_at = ? WHERE id = ?").bind(error instanceof Error ? error.message.slice(0, 500) : "局部修改失败", new Date().toISOString(), generationId),
      db.prepare("UPDATE project_entitlements SET generation_budget_used = MAX(0, generation_budget_used - 1), updated_at = ? WHERE project_id = ?").bind(new Date().toISOString(), id),
    ]);
    await recordError("local-edit", error, { userId: user.id, projectId: id });
    return Response.json({ message: error instanceof Error ? error.message : "局部修改失败，额度已退回。" }, { status: 502 });
  }
}
