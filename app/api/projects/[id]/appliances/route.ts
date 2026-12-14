import { ensureSchema, getBindings } from "@/db";
import { addEvent, getProject, saveProjectDesign } from "@/lib/project-store";
import type { AppliancePlacement, FangcunProject } from "@/lib/types";
import type { Statement } from "@/lib/runtime/storage";
import { runtimePlatform } from "@/lib/runtime";
import { UploadBatches } from "@/lib/upload-batches";
import { validateUploadDescriptors } from "@/lib/upload-policy";
import { validateUploadContent } from "@/lib/file-validation";
import { getRequestUser } from "@/lib/auth";
import { autoPlaceAppliance } from "@/lib/appliance-placement";

type RouteContext = { params: Promise<{ id: string }> };
export const maxDuration = 60;

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "方案不存在或访问凭证已失效。" }, { status: 404 });
  if (request.headers.get("content-type")?.includes("application/json")) {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (typeof body?.batchId !== "string") return Response.json({ message: "Upload session required." }, { status: 400 });
    const { db, files } = getBindings(), store = new UploadBatches(db, files);
    const batch = await store.get(body.batchId, id, user.id);
    if (!batch || batch.purpose !== "appliance") return new Response(null, { status: 404 });
    const replay = async () => Response.json({ project: await getProject(id, token, { ownerUserId: user.id }), placement: JSON.parse((await store.get(batch.id, id, user.id))?.result || "{}").placement });
    if (batch.status === "complete") return replay();
    if (batch.expires_at < Date.now()) return Response.json({ code: "upload_expired", message: "The upload expired. Reselect your files to try again." }, { status: 410 });
    if (project.updatedAt !== batch.revision || project.status === "generating") return Response.json({ code: "project_changed", message: "Your project changed during upload. Refresh it before uploading again." }, { status: 409 });
    const claim = await store.claim(batch);
    if (!claim) return Response.json({ code: "upload_processing", message: "These files are still being checked. Please retry shortly." }, { status: 409 });
    try {
      const uploaded = await store.verifiedFiles(batch.id);
      validateUploadDescriptors(uploaded.map((file) => ({ name: file.name, type: file.type, size: file.size, sha256: "0".repeat(64) })), "appliance");
      const form = new FormData();
      for (const field of ["roomId", "name", "category", "widthMm", "depthMm", "heightMm"]) if (body[field] !== undefined) form.set(field, String(body[field]));
      const response = await persistAppliance(project, token, user.id, form, uploaded[0], store.commitHooks(batch, claim));
      if (!response.ok) await store.release(batch.id, claim);
      else await store.clearStaging(batch.id).catch(() => undefined);
      return response;
    } catch (error) {
      if ((await store.get(batch.id, id, user.id))?.status === "complete") return replay();
      await store.release(batch.id, claim);
      return Response.json({ message: error instanceof Error ? error.message : "Reference image could not be saved." }, { status: 422 });
    }
  }
  if (runtimePlatform === "vercel" && process.env.NODE_ENV === "production") return Response.json({ code: "direct_upload_required", message: "Please use the secure direct upload flow." }, { status: 413 });
  if (project.status === "generating") return Response.json({ message: "Wait for generation to finish before adding a reference." }, { status: 409 });
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ message: "请选择家电或家具参考图片。" }, { status: 400 });
  if (!file.type.startsWith("image/")) return Response.json({ message: "参考资料仅支持图片格式。" }, { status: 400 });
  if (file.size > 8 * 1024 * 1024) return Response.json({ message: "参考图片不能超过 8MB。" }, { status: 413 });
  if (!await validateUploadContent(file)) return Response.json({ message: "图片内容与文件格式不匹配。" }, { status: 400 });
  return persistAppliance(project, token, user.id, form, file);
}

async function persistAppliance(project: FangcunProject, token: string, userId: string, form: FormData, file: File, hooks?: { before: Statement[]; after: (result: Record<string, unknown>) => Statement[] }) {
  const id = project.id;
  const roomId = String(form.get("roomId") || project.design.selectedRoomId).slice(0, 40);
  const room = project.design.rooms.find((item) => item.id === roomId);
  if (!room) return Response.json({ message: "请选择有效房间。" }, { status: 400 });
  const name = String(form.get("name") || "未命名家电").slice(0, 40);
  const category = String(form.get("category") || "家电").slice(0, 30);
  const dimension = (name: string, fallback: number) => Math.max(1, Math.min(10000, Number(form.get(name)) || fallback));
  const widthMm = dimension("widthMm", 600);
  const depthMm = dimension("depthMm", 650);
  const heightMm = dimension("heightMm", 1800);
  if (![widthMm, depthMm, heightMm].every(Number.isFinite)) return Response.json({ message: "Please enter valid dimensions." }, { status: 400 });
  if (project.design.appliances.length >= 60) return Response.json({ message: "A project can contain up to 60 reference items." }, { status: 409 });
  const automatic = autoPlaceAppliance(project, room, { name, category, widthMm, depthMm, heightMm });
  if (!automatic.safe) return Response.json({ code: "appliance_no_safe_position", message: automatic.note }, { status: 422 });
  const assetId = crypto.randomUUID();
  const placementId = crypto.randomUUID();
  const now = new Date().toISOString();
  const safeName = file.name.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(-100) || "reference.jpg";
  const key = `projects/${id}/appliances/${assetId}-${safeName}`;
  await ensureSchema();
  const { db, files } = getBindings();
  const placement: AppliancePlacement = {
    id: placementId,
    roomId,
    name,
    category,
    widthMm, depthMm, heightMm,
    x: automatic.x,
    y: automatic.y,
    rotation: automatic.rotation,
    assetId,
    placementMode: "auto",
    placementConfidence: automatic.confidence,
    placementNote: automatic.note,
    clearanceMm: automatic.clearanceMm,
  };
  await files.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type }, customMetadata: { projectId: id, roomId, placementId } });
  let next;
  try {
    const assetStatement = db.prepare(
      `INSERT INTO assets (id, project_id, generation_id, kind, angle, r2_key, filename, mime_type, size, created_at)
       VALUES (?, ?, NULL, 'appliance', ?, ?, ?, ?, ?, ?)`,
    ).bind(assetId, id, roomId, key, file.name.slice(0, 120), file.type, file.size, now);
    next = await saveProjectDesign(id, token, { appliances: [...project.design.appliances, placement] }, userId, {
      before: [...(hooks?.before || []), assetStatement], after: hooks?.after({ placement }) || [],
    });
    if (!next) throw new Error("Project changed. Please refresh before retrying.");
  } catch (error) {
    // A post-commit response failure must not delete an already committed asset.
    const committed = await db.prepare("SELECT appliances FROM project_designs WHERE project_id = ?").bind(id).first<{ appliances: string }>();
    if (committed && (JSON.parse(committed.appliances) as AppliancePlacement[]).some((item) => item.assetId === assetId)) throw error;
    await db.prepare("DELETE FROM assets WHERE id = ? AND project_id = ?").bind(assetId, id).run();
    await files.delete(key);
    throw error;
  }
  await addEvent(id, "appliance_auto_placed", `${name}已自动放入${room.name}`, { placementId, roomId, widthMm, depthMm, heightMm, rotation: placement.rotation, clearanceMm: placement.clearanceMm, confidence: placement.placementConfidence }).catch(() => undefined);
  return Response.json({ project: next, placement }, { status: 201 });
}

export async function PATCH(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "方案不存在或访问凭证已失效。" }, { status: 404 });
  const body = await request.json().catch(() => ({})) as {
    placementId?: unknown;
    roomId?: unknown;
    name?: unknown;
    category?: unknown;
    widthMm?: unknown;
    depthMm?: unknown;
    heightMm?: unknown;
  };
  const current = project.design.appliances.find((item) => item.id === body.placementId);
  if (!current) return Response.json({ message: "没有找到这件家电。" }, { status: 404 });

  const roomId = typeof body.roomId === "string" ? body.roomId.slice(0, 40) : current.roomId;
  const room = project.design.rooms.find((item) => item.id === roomId);
  if (!room) return Response.json({ message: "请选择有效房间。" }, { status: 400 });
  const name = body.name === undefined ? current.name : String(body.name).trim().slice(0, 40);
  const category = body.category === undefined ? current.category : String(body.category).trim().slice(0, 30);
  if (!name || !category) return Response.json({ message: "请填写物品名称和类别。" }, { status: 400 });
  const dimension = (value: unknown, fallback: number) => value === undefined ? fallback : Number(value);
  const widthMm = dimension(body.widthMm, current.widthMm);
  const depthMm = dimension(body.depthMm, current.depthMm);
  const heightMm = dimension(body.heightMm, current.heightMm);
  if (![widthMm, depthMm, heightMm].every((value) => Number.isFinite(value) && value >= 1 && value <= 10000)) {
    return Response.json({ message: "宽、深、高需要填写 1–10000mm 之间的有效尺寸。" }, { status: 400 });
  }
  const candidate: AppliancePlacement = { ...current, roomId, name, category, widthMm, depthMm, heightMm };
  const withoutCurrent = { ...project, design: { ...project.design, appliances: project.design.appliances.filter((item) => item.id !== current.id) } };
  const automatic = autoPlaceAppliance(withoutCurrent, room, candidate);
  if (!automatic.safe) return Response.json({ code: "appliance_no_safe_position", message: automatic.note }, { status: 422 });
  const placement: AppliancePlacement = { ...candidate, x: automatic.x, y: automatic.y, rotation: automatic.rotation, placementMode: "auto", placementConfidence: automatic.confidence, placementNote: automatic.note, clearanceMm: automatic.clearanceMm };
  const appliances = project.design.appliances.map((item) => item.id === current.id ? placement : item);
  const next = await saveProjectDesign(id, token, { appliances }, user.id);
  if (!next) return Response.json({ message: "物品资料更新失败，请刷新后重试。" }, { status: 409 });
  await addEvent(id, "appliance_updated", `${placement.name}已在${room.name}更新并重新自动摆放`, { placementId: placement.id, roomId: room.id, widthMm, depthMm, heightMm, rotation: placement.rotation, clearanceMm: placement.clearanceMm, confidence: placement.placementConfidence }).catch(() => undefined);
  return Response.json({ project: next, placement });
}

export async function DELETE(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "方案不存在或访问凭证已失效。" }, { status: 404 });
  const placementId = new URL(request.url).searchParams.get("placementId") || "";
  const current = project.design.appliances.find((item) => item.id === placementId);
  if (!current) return Response.json({ message: "没有找到这件家电。" }, { status: 404 });

  const appliances = project.design.appliances.filter((item) => item.id !== current.id);
  const next = await saveProjectDesign(id, token, { appliances }, user.id);
  if (!next) return Response.json({ message: "删除失败，请刷新后重试。" }, { status: 409 });

  if (current.assetId && !appliances.some((item) => item.assetId === current.assetId)) {
    await (async () => {
      await ensureSchema();
      const { db, files } = getBindings();
      const asset = await db.prepare("SELECT r2_key FROM assets WHERE id = ? AND project_id = ? AND kind = 'appliance'")
        .bind(current.assetId, id).first<{ r2_key: string }>();
      if (!asset) return;
      await db.prepare("DELETE FROM assets WHERE id = ? AND project_id = ? AND kind = 'appliance'").bind(current.assetId, id).run();
      await files.delete(asset.r2_key);
    })().catch(() => undefined);
  }
  await addEvent(id, "appliance_deleted", `${current.name}及其参考资料已删除`, { placementId: current.id, assetId: current.assetId }).catch(() => undefined);
  return Response.json({ project: next });
}
