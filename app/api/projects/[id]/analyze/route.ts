import { ensureSchema, getBindings, getOpenAIBaseURL, getOpenAIKey } from "@/db";
import { getRequestUser } from "@/lib/auth";
import { getProject } from "@/lib/project-store";
import { commitFloorplanAnalysis, FloorplanAnalysisConflict } from "@/lib/floorplan-analysis-commit";
import { floorplanAnalysisError } from "@/lib/floorplan-analysis-policy";
import { AnalysisUsageError, analysisUsageLimits, reserveAnalysisUsage } from "@/lib/floorplan-analysis-usage";
import { env } from "@/lib/runtime";
import { recordError, recordMetric } from "@/lib/telemetry";
import { supportsFloorplanVision } from "@/lib/file-validation";
import { floorplanAnalysisDesignUpdate, floorplanAssessmentMessage, normalizeFloorplanAssessment, normalizeModelConfidence } from "@/lib/floorplan-assessment";
import { ensureUniqueRoomNames } from "@/lib/room-labels";
import type { FloorplanGeometry, RoomZone } from "@/lib/types";

type RouteContext = { params: Promise<{ id: string }> };
type AssetRow = { id: string; r2_key: string; filename: string; mime_type: string };

export const maxDuration = 120;

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

function normalizedRooms(value: unknown): RoomZone[] {
  if (!value || typeof value !== "object" || !("rooms" in value) || !Array.isArray(value.rooms)) return [];
  return ensureUniqueRoomNames(value.rooms.slice(0, 24).map((raw, index) => {
    const room = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const clamp = (input: unknown, minimum = 0) => Math.max(minimum, Math.min(100, Number(input) || 0));
    const outline = Array.isArray(room.outline) ? room.outline.slice(0, 12).map((item) => {
      const point = item && typeof item === "object" ? item as Record<string, unknown> : {};
      return { x: clamp(point.x), y: clamp(point.y) };
    }) : [];
    const openings = Array.isArray(room.openings) ? room.openings.slice(0, 12).map((item, openingIndex) => {
      const opening = item && typeof item === "object" ? item as Record<string, unknown> : {};
      const kind = opening.kind === "window" ? "window" as const : "door" as const;
      return { id: `ai-room-${index + 1}-opening-${openingIndex + 1}`, kind, edgeIndex: Math.max(0, Math.round(Number(opening.edgeIndex) || 0)), offset: Math.max(.05, Math.min(.95, Number(opening.offset) || .5)), widthMm: Math.max(450, Math.min(6000, Number(opening.widthMm) || (kind === "door" ? 900 : 1400))), sillHeightMm: kind === "window" ? Math.max(0, Math.min(2500, Number(opening.sillHeightMm) || 900)) : 0 };
    }) : [];
    return {
      id: `ai-room-${index + 1}`,
      name: String(room.name || `房间 ${index + 1}`).slice(0, 64),
      kind: String(room.kind || "room").slice(0, 30),
      x: clamp(room.x), y: clamp(room.y), width: clamp(room.width, 4), height: clamp(room.height, 4),
      shape: String(room.shape || "无法确定").slice(0, 80),
      aspectRatio: Math.max(0.2, Math.min(8, Number(room.aspectRatio) || 1)),
      windows: Array.isArray(room.windows) ? room.windows.map((item) => String(item).slice(0, 60)).slice(0, 8) : [],
      doors: Array.isArray(room.doors) ? room.doors.map((item) => String(item).slice(0, 60)).slice(0, 8) : [],
      adjacentTo: Array.isArray(room.adjacentTo) ? room.adjacentTo.map((item) => String(item).slice(0, 30)).slice(0, 12) : [],
      geometryNotes: String(room.geometryNotes || "").slice(0, 300),
      confidence: normalizeModelConfidence(room.confidence),
      source: "ai" as const,
      reviewed: false,
      outline: outline.length >= 3 ? outline : undefined,
      openings,
    };
  }).filter((room) => room.width >= 4 && room.height >= 4 && room.x + room.width <= 104 && room.y + room.height <= 104));
}

function normalizedGeometry(value: unknown): FloorplanGeometry {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const clamp = (input: unknown, fallback: number, minimum = 0, maximum = 100000) => Math.max(minimum, Math.min(maximum, Number(input) || fallback));
  const planWidthMm = clamp(raw.planWidthMm, 0);
  const planDepthMm = clamp(raw.planDepthMm, 0);
  return {
    planWidthMm,
    planDepthMm,
    boundsX: clamp(raw.boundsX, 0, 0, 100),
    boundsY: clamp(raw.boundsY, 0, 0, 100),
    boundsWidth: clamp(raw.boundsWidth, 100, 1, 100),
    boundsHeight: clamp(raw.boundsHeight, 100, 1, 100),
    dimensionSource: planWidthMm > 0 && planDepthMm > 0 ? "drawing" : "estimated",
    notes: String(raw.notes || "").slice(0, 500),
  };
}

function responseText(value: unknown) {
  if (!value || typeof value !== "object" || !("output" in value) || !Array.isArray(value.output)) return "";
  for (const item of value.output) {
    if (!item || typeof item !== "object" || !("content" in item) || !Array.isArray(item.content)) continue;
    for (const content of item.content) {
      if (content && typeof content === "object" && "text" in content && typeof content.text === "string") return content.text;
    }
  }
  return "";
}

export async function POST(request: Request, context: RouteContext) {
  const language = request.headers.get("x-fangcun-locale") === "en" ? "English" : "简体中文";
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "找不到方案。" }, { status: 404 });
  if (!project.sourceAssetId) return Response.json({ message: "请先上传户型资料。" }, { status: 400 });
  if (project.status === "generating") return Response.json({ code: "analysis_project_busy", retryable: false, canContinueManually: false, message: "方案正在生成，请等待任务结束后再修改户型。" }, { status: 409 });
  if (!getOpenAIKey()) return Response.json({ code: "analysis_not_configured", retryable: false, canContinueManually: true, message: "自动识别服务尚未配置。" }, { status: 503 });
  await ensureSchema();
  const { db, files } = getBindings();
  const asset = await db.prepare("SELECT id, r2_key, filename, mime_type FROM assets WHERE id = ? AND project_id = ?")
    .bind(project.sourceAssetId, id).first<AssetRow>();
  if (!asset || !supportsFloorplanVision(asset.mime_type)) {
    return Response.json({ message: "自动识别支持 JPG、PNG、WebP 和 PDF；DXF 线稿预览只能用于手动校准，请上传同一户型的截图或 PDF。" }, { status: 400 });
  }
  const analysisId = crypto.randomUUID();
  const now = new Date().toISOString();
  const cutoff = new Date(Date.now() - 120000).toISOString();
  const [, started] = await db.batch([
    db.prepare("UPDATE floorplan_analyses SET status = 'failed', error = ?, updated_at = ? WHERE project_id = ? AND status = 'running' AND updated_at <= ?")
      .bind("识别未能在有效期内完成，旧结果不会覆盖项目。", now, id, cutoff),
    db.prepare(`INSERT INTO floorplan_analyses (id, project_id, asset_id, status, result, created_at, updated_at)
      SELECT ?, ?, ?, 'running', '{}', ?, ? WHERE NOT EXISTS
        (SELECT 1 FROM floorplan_analyses WHERE project_id = ? AND status = 'running')`)
      .bind(analysisId, id, asset.id, now, now, id),
  ]);
  if (!started.meta?.changes) return Response.json({ code: "analysis_in_progress", retryable: true, canContinueManually: true, message: "这个项目正在识别房间，请稍后查看或重试。已有标注仍然保留。" }, { status: 409, headers: { "retry-after": "120" } });
  try {
    const object = await files.get(asset.r2_key);
    if (!object) throw new Error("户型文件已丢失。");
    const data = base64(new Uint8Array(await object.arrayBuffer()));
    const filePart = asset.mime_type === "application/pdf"
      ? { type: "input_file" as const, filename: asset.filename, file_data: `data:application/pdf;base64,${data}` }
      : { type: "input_image" as const, image_url: `data:${asset.mime_type};base64,${data}`, detail: "high" as const };
    const limits = analysisUsageLimits({
      ANALYSIS_PLATFORM_DAILY_LIMIT: env.ANALYSIS_PLATFORM_DAILY_LIMIT ?? process.env.ANALYSIS_PLATFORM_DAILY_LIMIT,
      ANALYSIS_USER_DAILY_LIMIT: env.ANALYSIS_USER_DAILY_LIMIT ?? process.env.ANALYSIS_USER_DAILY_LIMIT,
      ANALYSIS_PROJECT_DAILY_LIMIT: env.ANALYSIS_PROJECT_DAILY_LIMIT ?? process.env.ANALYSIS_PROJECT_DAILY_LIMIT,
    });
    const reservation = await reserveAnalysisUsage(db, { analysisId, userId: user.id, projectId: id, limits });
    if (!reservation.created) throw new AnalysisUsageError("analysis_budget_conflict", "暂时无法确认识别请求，请刷新项目后再试。", 409);
    const baseURL = getOpenAIBaseURL() || "https://api.openai.com/v1";
    const apiResponse = await fetch(`${baseURL}/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${getOpenAIKey()}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(75_000),
      body: JSON.stringify({ model: "gpt-5.4", store: false, input: [{ role: "user", content: [
        { type: "input_text", text: "先按‘能否支持面向普通业主的全屋效果图’这一严格目标独立判断资料类型，再决定是否识别房间。assessment.documentType只能是floorplan、ceiling_plan、electrical_plan、plumbing_plan、elevation、rendering或unknown。suitableForRoomExtraction=true必须同时满足：1完整住宅外墙和室内分隔墙；2大部分门洞有门扇/开启方向或明确开口；3外窗位置可辨；4能凭房间文字、家具、橱柜、洁具等确认真实用途；允许单间或开放式空间共享起居、睡眠和餐厨用途，不强求四个独立房间。只有墙线、总尺寸、H=400/H+2760等高度标注，或只有少量门洞但没有房间用途证据，不足以支持效果图，必须设为false并优先归为unknown；高度标注不是窗户或房间用途证据。吊顶标高、灯具点位、强弱电、给排水、立面、剖面和效果图一律为false，禁止勉强推断。evidence写2到6条可见证据，recommendedAction给普通装修用户一句明确操作建议。如果不适合，rooms必须返回空数组，geometry尺寸填0。适合时再识别住宅户型图：无隔墙的起居睡眠一体使用kind=studio，含可见厨房使用studio_kitchen，开放客厨使用living_kitchen，开放客餐厨使用living_dining_kitchen；每个共享空间只输出一个轮廓，不得凭空补出缺失功能。坐标使用整张图0到100百分比；外轮廓尺寸没有明确证据填0；逐房间输出包围盒、顺时针真实内轮廓和墙边门窗。每一个物理房间必须单独输出；多个卧室、卫生间或阳台不得合并，name必须互不相同，例如主卧、次卧 1、次卧 2或卫生间 1、卫生间 2。不要推断承重属性。" }, filePart,
        { type: "input_text", text: `所有面向用户的房间名称、形状、门窗说明、evidence、recommendedAction、geometryNotes和notes都用${language}。kind必须使用规范英文类型；共享空间只在图纸有用途证据时使用，不要根据国家、面积或房间名称猜测缺失功能。` },
      ] }], text: { format: { type: "json_schema", name: "floorplan_rooms", strict: true, schema: {
        type: "object", additionalProperties: false, required: ["assessment", "geometry", "rooms", "notes"], properties: {
          assessment: { type: "object", additionalProperties: false, required: ["documentType", "suitableForRoomExtraction", "confidence", "evidence", "recommendedAction"], properties: {
            documentType: { type: "string", enum: ["floorplan", "ceiling_plan", "electrical_plan", "plumbing_plan", "elevation", "rendering", "unknown"] }, suitableForRoomExtraction: { type: "boolean" }, confidence: { type: "number", minimum: 0, maximum: 100 }, evidence: { type: "array", minItems: 1, maxItems: 6, items: { type: "string" } }, recommendedAction: { type: "string" },
          } },
          geometry: { type: "object", additionalProperties: false, required: ["planWidthMm", "planDepthMm", "boundsX", "boundsY", "boundsWidth", "boundsHeight", "notes"], properties: {
            planWidthMm: { type: "number", minimum: 0, maximum: 100000 }, planDepthMm: { type: "number", minimum: 0, maximum: 100000 }, boundsX: { type: "number", minimum: 0, maximum: 100 }, boundsY: { type: "number", minimum: 0, maximum: 100 }, boundsWidth: { type: "number", minimum: 1, maximum: 100 }, boundsHeight: { type: "number", minimum: 1, maximum: 100 }, notes: { type: "string" },
          } },
          rooms: { type: "array", maxItems: 24, items: { type: "object", additionalProperties: false, required: ["name", "kind", "x", "y", "width", "height", "shape", "aspectRatio", "outline", "openings", "windows", "doors", "adjacentTo", "geometryNotes", "confidence"], properties: {
            name: { type: "string" }, kind: { type: "string" }, x: { type: "number", minimum: 0, maximum: 100 }, y: { type: "number", minimum: 0, maximum: 100 }, width: { type: "number", minimum: 1, maximum: 100 }, height: { type: "number", minimum: 1, maximum: 100 }, confidence: { type: "number", minimum: 0, maximum: 100 },
            outline: { type: "array", minItems: 4, maxItems: 12, items: { type: "object", additionalProperties: false, required: ["x", "y"], properties: { x: { type: "number", minimum: 0, maximum: 100 }, y: { type: "number", minimum: 0, maximum: 100 } } } },
            openings: { type: "array", maxItems: 12, items: { type: "object", additionalProperties: false, required: ["kind", "edgeIndex", "offset", "widthMm", "sillHeightMm"], properties: { kind: { type: "string", enum: ["door", "window"] }, edgeIndex: { type: "integer", minimum: 0, maximum: 11 }, offset: { type: "number", minimum: .05, maximum: .95 }, widthMm: { type: "number", minimum: 450, maximum: 6000 }, sillHeightMm: { type: "number", minimum: 0, maximum: 2500 } } } },
            shape: { type: "string" }, aspectRatio: { type: "number", minimum: 0.2, maximum: 8 }, windows: { type: "array", items: { type: "string" }, maxItems: 8 }, doors: { type: "array", items: { type: "string" }, maxItems: 8 }, adjacentTo: { type: "array", items: { type: "string" }, maxItems: 12 }, geometryNotes: { type: "string" },
          } } }, notes: { type: "string" },
        },
      } } } }),
    });
    const payload = await apiResponse.json().catch(() => ({})) as Record<string, unknown>;
    if (!apiResponse.ok) {
      const apiError = payload.error && typeof payload.error === "object" ? payload.error as Record<string, unknown> : {};
      throw Object.assign(new Error(String(apiError.message || "户型识别服务返回错误。")), { status: apiResponse.status, code: apiError.code, type: apiError.type });
    }
    const parsed = JSON.parse(responseText(payload) || "{}") as { assessment?: unknown; geometry?: unknown; rooms?: unknown[]; notes?: string };
    const assessment = normalizeFloorplanAssessment({
      ...(parsed.assessment && typeof parsed.assessment === "object" ? parsed.assessment as Record<string, unknown> : {}),
      manualOverride: project.design.floorplanAssessment?.sourceAssetId === asset.id && project.design.floorplanAssessment.manualOverride,
    }, asset.id);
    const rooms = normalizedRooms(parsed);
    const geometry = normalizedGeometry(parsed.geometry);
    if (!assessment.suitableForRoomExtraction) {
      const next = await commitFloorplanAnalysis(db, project, user.id, analysisId, { ...parsed, assessment }, floorplanAnalysisDesignUpdate(assessment, rooms, geometry));
      await recordMetric("floorplan_rejected_wrong_document", { userId: user.id, projectId: id, payload: { documentType: assessment.documentType, confidence: assessment.confidence } });
      return Response.json({ project: next, analysis: { id: analysisId, rooms: [], geometry, assessment, notes: String(parsed.notes || ""), requiresReview: false }, message: `${floorplanAssessmentMessage(assessment)} 已有的人工房间标注已完整保留。`, code: "floorplan_document_unsuitable", preservedRooms: project.design.rooms.length }, { status: 422 });
    }
    if (rooms.length < 1) throw new Error("没有识别到可靠的房间区域，请改用手动校准。");
    const next = await commitFloorplanAnalysis(db, project, user.id, analysisId, parsed, floorplanAnalysisDesignUpdate(assessment, rooms, geometry));
    await recordMetric("floorplan_analyzed", { userId: user.id, projectId: id, payload: { roomCount: rooms.length } });
    return Response.json({ project: next, analysis: { id: analysisId, rooms, geometry, assessment, notes: String(parsed.notes || ""), requiresReview: true } });
  } catch (error) {
    const failure = error instanceof AnalysisUsageError
      ? { status: error.status, code: error.code, retryable: error.retryAfter > 0, message: error.message }
      : error instanceof FloorplanAnalysisConflict
      ? { status: 409, code: "analysis_project_changed", retryable: false, message: error.message }
      : floorplanAnalysisError(error);
    await db.prepare("UPDATE floorplan_analyses SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
      .bind(failure.message.slice(0, 500), new Date().toISOString(), analysisId).run();
    await recordError("floorplan-analysis", error, { userId: user.id, projectId: id });
    return Response.json({ message: failure.message, code: failure.code, retryable: failure.retryable, canContinueManually: true }, { status: failure.status, ...(error instanceof AnalysisUsageError && error.retryAfter ? { headers: { "retry-after": String(error.retryAfter) } } : {}) });
  }
}
