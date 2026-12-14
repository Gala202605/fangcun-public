import OpenAI from "openai";
import { ensureSchema, getBindings, getOpenAIBaseURL, getOpenAIKey } from "@/db";
import { designStyles } from "@/lib/catalog";
import { addEvent, getProject, setProjectStatus, updateProject } from "@/lib/project-store";
import { recordError, recordMetric } from "@/lib/telemetry";
import type { CameraPose, FangcunProject, RoomZone } from "@/lib/types";
import { sharedRoomConstraint, sharedRoomProgram } from "./room-program";
import { projectToSceneGraph } from "@/lib/scene-graph";
import { createPerspectiveControlPng, createSceneControlPng } from "@/lib/scene-control-map";
import { assertStructureLockCurrent, isStructureLockCurrent, standardCameraPlan } from "@/lib/structure-lock";
import { createWatermarkedPreviewPng } from "@/lib/image-preview";
import { supportsFloorplanGeneration } from "@/lib/file-validation";
import { shouldRetryGeneration } from "@/lib/generation-policy";
import { generationLanguageInstruction, generationLocale } from "./generation-language";
import type { Locale } from "./i18n";

type SourceRow = { r2_key: string; filename: string; mime_type: string };
type ReferenceRow = SourceRow & { id: string };
type GeneratedAssetRow = SourceRow & { id: string; angle: string };
type JobRow = { id: string; project_id: string; generation_id: string; room_id: string; status: string; attempt: number; max_attempts: number; blueprint: string; quality_report: string };
type GenerationTarget = { room: RoomZone; view: string; direction: string; camera?: CameraPose };
type RoomSceneManifest = {
  roomId: string;
  roomName: string;
  structuralRules: string[];
  forbiddenChanges: string[];
  furniturePlan: string[];
};
type SceneManifest = { globalRules: string[]; rooms: RoomSceneManifest[] };
type FidelityAudit = {
  room: string;
  view: string;
  score: number;
  structureScore: number;
  scaleScore: number;
  singleView: boolean;
  retries: number;
  passed: boolean;
  issues: string[];
};
type ConsistencyAudit = { room: string; view: string; score: number; layoutScore: number; viewpointScore: number; singleView: boolean; retries: number; passed: boolean; issues: string[] };
type ViewQualityReport = { angle: string; fidelity?: FidelityAudit; consistency?: ConsistencyAudit; savedAt: string; outputLocale?: Locale };
type GenerationBlueprint = {
  version: 1;
  outputLocale?: Locale;
  createdAt: string;
  sourceAssetId: string;
  structureFingerprint: string;
  project: FangcunProject;
  targets: GenerationTarget[];
  sceneManifest: SceneManifest;
};

class QualityGateError extends Error {
  status = 422;
  code = "quality_gate_failed";
}

function generationTargets(project: FangcunProject): GenerationTarget[] {
  const rooms = project.design.rooms;
  if (isStructureLockCurrent(project) && project.design.structureLock) return project.design.structureLock.cameraPlan.flatMap((shot) => {
    const room = rooms.find((item) => item.id === shot.roomId);
    return room ? [{ room, view: shot.view, direction: shot.direction, camera: shot.camera }] : [];
  });
  return standardCameraPlan(project).flatMap((shot) => {
    const room = rooms.find((item) => item.id === shot.roomId);
    return room ? [{ room, view: shot.view, direction: shot.direction, camera: shot.camera }] : [];
  });
}

function designBible(project: FangcunProject) {
  const style = designStyles.find((item) => item.key === project.styleKey) || designStyles[0];
  const needs = project.design.requirements;
  const wallEdits = project.design.wallEdits.map((item) => `${item.operation === "add" ? "新增" : "拆除已确认非承重"}墙体(${item.x1},${item.y1})到(${item.x2},${item.y2})`).join("；");
  return [
    `固定方案编号：${project.design.paletteId || project.id}。这是同一套住宅设计，不是多套备选方案。`,
    `冻结结构版本：${project.design.structureLock?.fingerprint || "未冻结"}。所有图片必须复用这一结构版本，不得在不同机位重新设计。`,
    `项目${project.title}，建筑面积${project.area}㎡，层高${project.height}m，关键净宽${project.width}m。`,
    `固定风格：${style.name}；${style.prompt}；固定材质：${project.material}；固定灯光：${project.light}。`,
    `全屋固定规则：${project.design.consistencyNotes || "墙面、地面、木作、柜门、五金、灯具、软装色彩和家具系列全屋统一。"}`,
    `家庭成员：${needs.household || "未填写"}；预算：${needs.budget || "未填写"}；重点：${needs.priorities.join("、") || "未填写"}；特殊需求：${needs.specialNeeds || "无"}；必须保留：${needs.existingItems || "无"}。`,
    wallEdits ? `已确认的空间调整：${wallEdits}。` : "没有墙体调整。",
  ].join("\n");
}

function sceneControlSummary(project: FangcunProject, room: RoomZone) {
  const graph = projectToSceneGraph(project);
  const sceneRoom = graph.rooms.find((item) => item.id === room.id);
  const roomObjects = graph.objects.filter((item) => item.roomId === room.id);
  const walls = graph.walls.map((wall) => `(${wall.start.x.toFixed(2)},${wall.start.z.toFixed(2)})→(${wall.end.x.toFixed(2)},${wall.end.z.toFixed(2)})`).join("；");
  const objects = roomObjects.map((item) => `${item.id}:${item.name}@(${item.center.x.toFixed(2)},${item.center.z.toFixed(2)})，宽${item.width.toFixed(2)}m×深${item.depth.toFixed(2)}m×高${item.height.toFixed(2)}m，朝向${item.rotation}°`).join("；");
  const outline = sceneRoom?.polygon.map((point, index) => `P${index + 1}(${point.x.toFixed(2)},${point.z.toFixed(2)})`).join("→");
  const openings = graph.openings.filter((item) => item.roomId === room.id).map((item) => `${item.kind === "door" ? "门" : "窗"}${item.description}@(${item.start.x.toFixed(2)},${item.start.z.toFixed(2)})→(${item.end.x.toFixed(2)},${item.end.z.toFixed(2)})`).join("；");
  return [
    `统一坐标系：户型中心为(0,0)，X向右、Z向下；全屋${graph.width.toFixed(1)}m×${graph.depth.toFixed(1)}m，墙高${graph.wallHeight.toFixed(2)}m。`,
    sceneRoom ? `目标空间体块：中心(${sceneRoom.center.x.toFixed(2)},${sceneRoom.center.z.toFixed(2)})，宽${sceneRoom.width.toFixed(2)}m×深${sceneRoom.depth.toFixed(2)}m。` : "目标空间体块以户型图为准。",
    `目标空间真实轮廓：${outline || "以原户型图为准"}。`,
    `精确门窗：${openings || "以原户型图为准"}。`,
    `固定墙段：${walls || "以原户型图为准"}。`,
    `固定体块：${objects || "无额外固定体块"}。`,
  ].join("\n");
}

function targetPrompt(project: FangcunProject, target: GenerationTarget, referenceMode: "establish" | "novel-view" | "refine-view", manifest?: RoomSceneManifest) {
  const appliances = project.design.appliances.filter((item) => item.roomId === target.room.id);
  const geometry = [
    `房间真实形状：${target.room.shape || "以户型图为准"}`,
    `长短边比例约${target.room.aspectRatio || "以户型图为准"}`,
    `门：${target.room.doors?.join("、") || "只按户型图可见门洞"}`,
    `窗：${target.room.windows?.join("、") || "只按户型图可见窗洞"}`,
    `直接相邻：${target.room.adjacentTo?.join("、") || "以户型图为准"}`,
    target.room.geometryNotes ? `结构备注：${target.room.geometryNotes}` : "",
  ].filter(Boolean).join("；");
  return [
    "只输出一张完整的室内摄影效果图。禁止四宫格、拼贴、多视角合辑、分镜、平面图、文字、水印和尺寸标注。",
    "输入中包含两张方寸SceneGraph控制图：一张是全屋俯视结构图，另一张是本机位的三维透视控制图。黑灰色为固定墙体，绿色为门洞，青色为窗洞，红色为指定家电，蓝色为固定家具体块。两张图只用于锁定几何、遮挡和相对位置，最终输出必须是写实室内摄影，不能画成控制图或保留控制色块。",
    designBible(project),
    `本张目标房间：${target.room.name}；单一视角：${target.view}；镜头位置：${target.direction}。`,
    sharedRoomConstraint(target.room),
    target.camera ? `冻结相机：位置(${target.camera.position.x.toFixed(2)},${target.camera.position.y.toFixed(2)},${target.camera.position.z.toFixed(2)})，看向(${target.camera.target.x.toFixed(2)},${target.camera.target.y.toFixed(2)},${target.camera.target.z.toFixed(2)})，垂直视场角${target.camera.fov}°。必须遵守随附透视控制图的消失点和遮挡关系。` : "相机参数由当前房间与机位名称确定，必须遵守随附透视控制图的消失点和遮挡关系。",
    `户型定位：房间区域为左${target.room.x}%、上${target.room.y}%、宽${target.room.width}%、高${target.room.height}%。严格保留墙体、门窗、柱体、开口、空间比例与动线。`,
    `逐房间结构锁定：${geometry}。图纸的上/下/左/右方向不可互换；禁止把刀把形、L形或多边形房间拉直成常见矩形，禁止擅自增加落地窗、阳台、三分离卫生间或U形厨房。`,
    `SceneGraph结构控制（所有视角使用同一坐标与物体编号）：\n${sceneControlSummary(project, target.room)}`,
    manifest
      ? `本房间固定场景清单（所有视角逐字遵守）：\n结构：${manifest.structuralRules.join("；")}\n禁改：${manifest.forbiddenChanges.join("；")}\n固定陈设编号与位置：${manifest.furniturePlan.join("；")}`
      : "本房间没有额外场景清单，必须完全以原户型图和上述结构信息为准。",
    appliances.length
      ? `必须使用随附产品参考图，并按固定尺寸位置放入：${appliances.map((item) => `${item.name}，${item.widthMm}×${item.depthMm}×${item.heightMm}mm，坐标${item.x}%,${item.y}%，旋转${item.rotation}度`).join("；")}。产品外观、颜色、把手、门体和比例不得更换。`
      : "这个房间没有指定产品参考图，不要擅自增加大型家电。",
    referenceMode === "refine-view"
      ? "输入图中同时包含本次候选机位和同房间固定方案。保留候选图的相机位置和朝向，只把墙体、门窗、家具家电身份、外观、数量、颜色、朝向和相互位置校正为固定方案；严禁退回主视角构图。"
      : referenceMode === "novel-view"
        ? "第一张输入是原户型图，第二张是SceneGraph结构控制图，第三张是同房间固定方案基准。以第三张锁定墙体、门窗、家具家电身份和位置，再按指定机位重建同一空间；镜头构图必须与基准显著不同，不能复刻、裁切、缩放或轻微平移。"
        : "第一张输入是原户型图，第二张是SceneGraph结构控制图。为这个房间建立唯一固定方案；家具数量和摆位必须可被后续视角原样复用。",
    "写实，尺度以本项目已核对的尺寸和图纸为准，不按某个国家的典型住宅补造结构。这是概念沟通图，不替代施工图和现场复尺。",
  ].join("\n");
}

function decodeBase64(value: string) {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

function encodeBase64(bytes: Uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function fileBytes(bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function openAIClient(options: { timeout?: number; maxRetries?: number } = {}) {
  const baseURL = getOpenAIBaseURL();
  return new OpenAI({ apiKey: getOpenAIKey(), ...(baseURL ? { baseURL } : {}), maxRetries: 1, timeout: 300_000, ...options });
}

function fallbackSceneManifest(project: FangcunProject): SceneManifest {
  return {
    globalRules: [
      "严格保持原户型墙体轮廓、房间数量、门窗洞口和空间相邻关系",
      "净高、通道、家具和家电尺度以已核对的项目尺寸为准",
      "所有视角复用同一套材质、灯具、柜体、家具、家电和软装",
    ],
    rooms: project.design.rooms.map((room) => ({
      roomId: room.id,
      roomName: room.name,
      structuralRules: [
        sharedRoomConstraint(room),
        `形状${room.shape || "必须以原户型图为准"}`,
        `长短边比例${room.aspectRatio || "必须以原户型图为准"}`,
        `门洞${room.doors?.join("、") || "只保留原图可见门洞"}`,
        `窗洞${room.windows?.join("、") || "只保留原图可见窗洞"}`,
        `相邻空间${room.adjacentTo?.join("、") || "必须以原户型图为准"}`,
      ],
      forbiddenChanges: ["不得改变墙体和开口", "不得虚构阳台或落地窗", "不得把其他房间功能并入本房间"],
      furniturePlan: [`${room.name}-固定家具组：数量、外观、朝向和相互位置在所有视角保持不变`],
    })),
  };
}

async function buildSceneManifest(client: OpenAI, project: FangcunProject, sourceDataUrl: string, strict = false, outputLocale: Locale = "zh"): Promise<SceneManifest> {
  const fallback = fallbackSceneManifest(project);
  const roomList = project.design.rooms.map((room) => ({
    id: room.id,
    name: room.name,
    kind: room.kind,
    sharedSpaceUses: sharedRoomProgram(room.kind)?.uses || [],
    sharedSpaceConstraint: sharedRoomConstraint(room),
    shape: room.shape || "unknown",
    aspectRatio: room.aspectRatio || 0,
    doors: room.doors || [],
    windows: room.windows || [],
    adjacentTo: room.adjacentTo || [],
    notes: room.geometryNotes || "",
  }));
  try {
    const response = await client.responses.create({
      model: "gpt-5.4",
      instructions: generationLanguageInstruction(outputLocale, "manifest"),
      store: false,
      input: [{ role: "user", content: [
        { type: "input_text", text: `你是本项目住宅户型校核员。根据户型图和已识别房间，为每个房间建立一份后续所有室内效果图都必须复用的固定场景清单。\n已识别房间：${JSON.stringify(roomList)}\n要求：\n1. roomId 必须从已识别房间中原样选取，每个房间只出现一次，不新增房间。\n2. structuralRules 只写图纸有证据的形状、门窗、开口、相邻关系和比例；每个开口必须写清“敞开无门”还是“带门扇”，客餐厅一体区域不得被误写成独立封闭房间；看不清就写“未知，以原图为准”，禁止猜测。\n3. forbiddenChanges 明确该房间最容易被生图模型错误添加或改动的结构，例如落地窗、阳台、套内卫生间、U形厨房、额外房门。\n4. furniturePlan 给主要家具家电稳定编号并描述相对墙面或门窗的位置，例如“LIVING-SOFA-01 靠无窗长墙”；数量克制，以已核对的项目尺寸为准。\n5. 不做拆墙，不改变承重结构，不把二维图中不存在的空间画出来。` },
        { type: "input_image", image_url: sourceDataUrl, detail: "high" },
      ] }],
      text: { format: { type: "json_schema", name: "scene_manifest", strict: true, schema: {
        type: "object",
        additionalProperties: false,
        required: ["globalRules", "rooms"],
        properties: {
          globalRules: { type: "array", items: { type: "string" }, maxItems: 8 },
          rooms: { type: "array", maxItems: 24, items: {
            type: "object",
            additionalProperties: false,
            required: ["roomId", "roomName", "structuralRules", "forbiddenChanges", "furniturePlan"],
            properties: {
              roomId: { type: "string" },
              roomName: { type: "string" },
              structuralRules: { type: "array", items: { type: "string" }, maxItems: 10 },
              forbiddenChanges: { type: "array", items: { type: "string" }, maxItems: 8 },
              furniturePlan: { type: "array", items: { type: "string" }, maxItems: 12 },
            },
          } },
        },
      } } },
    });
    const parsed = JSON.parse(response.output_text || "{}") as Partial<SceneManifest>;
    const returnedRooms = Array.isArray(parsed.rooms) ? parsed.rooms : [];
    return {
      globalRules: Array.isArray(parsed.globalRules) && parsed.globalRules.length ? parsed.globalRules : fallback.globalRules,
      rooms: fallback.rooms.map((base) => {
        const generated = returnedRooms.find((room) => room?.roomId === base.roomId);
        return generated && Array.isArray(generated.structuralRules) && Array.isArray(generated.forbiddenChanges) && Array.isArray(generated.furniturePlan)
          ? { ...base, ...generated, roomId: base.roomId, roomName: base.roomName, structuralRules: [...base.structuralRules.filter((rule) => rule.startsWith("这是一个真实的共享空间")), ...generated.structuralRules] }
          : base;
      }),
    };
  } catch (error) {
    if (strict) throw error;
    return fallback;
  }
}

async function auditFloorplanFidelity(client: OpenAI, sourceDataUrl: string, planControl: string, perspectiveControl: string, candidate: string, target: GenerationTarget, manifest?: RoomSceneManifest, outputLocale: Locale = "zh") {
  const response = await client.responses.create({
    model: "gpt-5.4",
    instructions: generationLanguageInstruction(outputLocale, "audit"),
    store: false,
    input: [{ role: "user", content: [
      { type: "input_text", text: `前四张依次是本项目住宅原始户型图、方寸俯视结构控制图、当前固定机位三维透视控制图，以及“${target.room.name} / ${target.view}”室内效果图。固定场景清单：${JSON.stringify(manifest || {})}\n以户型图确定全屋关系，以俯视控制图确定墙体、门窗和物体坐标，以三维透视控制图确定当前镜头的消失点、遮挡关系和必然可见的开口。只审查能由这些资料判断的内容：房间身份与形状、长短边比例、门窗数量和相对位置、相邻空间与开口、层高和家具尺度是否符合已核对的项目尺寸。位于相机背后、画外或被家具遮挡的开口不能据此扣分。若效果图明确虚构落地窗、阳台、套内卫生间、额外房门、U形厨房，或把狭长/L形空间改成长方形，必须判不通过。必须确认最后一张是单一连续摄影视角：四宫格、拼贴、分屏、多个小视角合辑、重复缩略图或带边框的多画面都判 single_view=false，并判 passed=false。不要因为无法证明的装饰细节扣分。score、structure_score、scale_score 均输出0到100整数；只有单视角、结构分不低于80、尺度分不低于70且总分不低于80时 passed=true。按指定输出语言列出可操作的具体问题。` },
      { type: "input_image", image_url: sourceDataUrl, detail: "high" },
      { type: "input_image", image_url: planControl, detail: "high" },
      { type: "input_image", image_url: perspectiveControl, detail: "high" },
      { type: "input_image", image_url: `data:image/png;base64,${candidate}`, detail: "high" },
      { type: "input_text", text: sharedRoomConstraint(target.room) || "以已确认的真实房间用途与边界为准。" },
    ] }],
    text: { format: { type: "json_schema", name: "floorplan_fidelity", strict: true, schema: {
      type: "object",
      additionalProperties: false,
      required: ["passed", "score", "structure_score", "scale_score", "single_view", "issues"],
      properties: {
        passed: { type: "boolean" },
        score: { type: "number", minimum: 0, maximum: 100 },
        structure_score: { type: "number", minimum: 0, maximum: 100 },
        scale_score: { type: "number", minimum: 0, maximum: 100 },
        single_view: { type: "boolean" },
        issues: { type: "array", items: { type: "string" }, maxItems: 8 },
      },
    } } },
  });
  try {
    return JSON.parse(response.output_text || "{}") as { passed?: boolean; score?: number; structure_score?: number; scale_score?: number; single_view?: boolean; issues?: string[] };
  } catch {
    return { passed: false, score: 0, structure_score: 0, scale_score: 0, single_view: false, issues: [outputLocale === "en" ? "The floor-plan review response could not be read." : "户型一致性审查结果无法解析"] };
  }
}

async function auditSameRoomView(client: OpenAI, reference: string, perspectiveControl: string, candidate: string, target: GenerationTarget, outputLocale: Locale = "zh") {
  const response = await client.responses.create({
    model: "gpt-5.4",
    instructions: generationLanguageInstruction(outputLocale, "audit"),
    store: false,
    input: [{ role: "user", content: [
      { type: "input_text", text: `比较同一房间的固定方案与新视角。第一张是固定方案基准，第二张是“${target.view}”的固定三维透视控制图，第三张是待审查效果图；指定镜头：${target.direction}。分别检查：(1) 两张效果图共同可见区域里的墙体、门窗、电视墙身份、家具家电外观、数量、颜色、朝向和相互位置是否一致；新机位自然露出的区域不算冲突，除非与已知空间重叠或矛盾；(2) 第三张是否遵守第二张的镜头方向、消失点、墙体开口与遮挡关系，而不是裁切、轻微缩放或复刻基准图；(3) 第三张必须是单一连续摄影视角，四宫格、拼贴、分屏、多个小视角合辑、重复缩略图或带边框多画面都判 single_view=false。只有共同可见布局一致、镜头方向明显不同且为单视角才判定consistent=true。按指定输出语言列出具体冲突。分数统一输出0到100的整数。` },
      { type: "input_image", image_url: `data:image/png;base64,${reference}`, detail: "high" },
      { type: "input_image", image_url: perspectiveControl, detail: "high" },
      { type: "input_image", image_url: `data:image/png;base64,${candidate}`, detail: "high" },
    ] }],
    text: { format: { type: "json_schema", name: "view_consistency", strict: true, schema: {
      type: "object", additionalProperties: false, required: ["consistent", "score", "layout_score", "viewpoint_score", "single_view", "issues"], properties: {
        consistent: { type: "boolean" }, score: { type: "number", minimum: 0, maximum: 100 }, layout_score: { type: "number", minimum: 0, maximum: 100 }, viewpoint_score: { type: "number", minimum: 0, maximum: 100 }, single_view: { type: "boolean" }, issues: { type: "array", items: { type: "string" }, maxItems: 8 },
      },
    } } },
  });
  try {
    return JSON.parse(response.output_text || "{}") as { consistent?: boolean; score?: number; layout_score?: number; viewpoint_score?: number; single_view?: boolean; issues?: string[] };
  } catch {
    return { consistent: false, score: 0, layout_score: 0, viewpoint_score: 0, single_view: false, issues: [outputLocale === "en" ? "The view-consistency review response could not be read." : "一致性审查结果无法解析"] };
  }
}

function normalizedAuditScore(value: unknown) {
  const number = Number(value || 0);
  return Math.round((number > 0 && number <= 1 ? number * 100 : number) * 10) / 10;
}

function parseJson<T>(value: string, fallback: T): T {
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

function frozenProject(project: FangcunProject): FangcunProject {
  return { ...project, accessToken: "", assets: [], events: [], shareUrl: "" };
}

function validBlueprint(value: unknown): value is GenerationBlueprint {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<GenerationBlueprint>;
  return item.version === 1 && Boolean(item.sourceAssetId && item.structureFingerprint && item.project && Array.isArray(item.targets) && item.sceneManifest);
}

export const generationTools = { generationTargets, frozenProject, designBible, targetPrompt, decodeBase64, encodeBase64, fileBytes, openAIClient, buildSceneManifest, auditFloorplanFidelity, auditSameRoomView, normalizedAuditScore };
export type { GenerationTarget, SceneManifest, ViewQualityReport };

export async function processGenerationJob(jobId: string) {
  await ensureSchema();
  const { db, files } = getBindings();
  const initial = await db.prepare("SELECT id, project_id, generation_id, room_id, status, attempt, max_attempts, blueprint, quality_report FROM generation_jobs WHERE id = ? LIMIT 1")
    .bind(jobId).first<JobRow>();
  if (!initial || !["queued", "retryable"].includes(initial.status) || initial.attempt >= initial.max_attempts) return;
  const claimed = await db.prepare(
    `UPDATE generation_jobs SET status = 'running', attempt = attempt + 1, progress = MAX(progress, 5), error = NULL, updated_at = ?
     WHERE id = ? AND status IN ('queued', 'retryable') AND attempt < max_attempts`,
  ).bind(new Date().toISOString(), jobId).run();
  if (!claimed.meta.changes) return;
  const job = { ...initial, attempt: initial.attempt + 1 };
  const projectRow = await db.prepare("SELECT access_token, owner_user_id, source_asset_id FROM projects WHERE id = ? AND deleted_at IS NULL")
    .bind(job.project_id).first<{ access_token: string; owner_user_id: string | null; source_asset_id: string | null }>();
  if (!projectRow) {
    const now = new Date().toISOString();
    await db.batch([
      db.prepare("UPDATE generation_jobs SET status = 'failed', error = '项目或户型资料已失效', progress = 0, updated_at = ? WHERE id = ?").bind(now, jobId),
      db.prepare("UPDATE generations SET status = 'failed', error = '项目或户型资料已失效', completed_at = ? WHERE id = ?").bind(now, job.generation_id),
      db.prepare("UPDATE project_entitlements SET generation_budget_used = MAX(0, generation_budget_used - 1), updated_at = ? WHERE project_id = ?").bind(now, job.project_id),
    ]);
    return;
  }
  const currentProject = await getProject(job.project_id, projectRow.access_token);
  if (!currentProject) return;
  const savedBlueprint = parseJson<unknown>(job.blueprint || "{}", {});
  const outputLocale = generationLocale(savedBlueprint && typeof savedBlueprint === "object" && "outputLocale" in savedBlueprint ? savedBlueprint.outputLocale : undefined);
  let blueprint = validBlueprint(savedBlueprint) ? savedBlueprint : null;
  const project = blueprint?.project || frozenProject(currentProject);
  const targets = blueprint?.targets || generationTargets(project);
  const promptSummary = targets.map((target) => `${target.room.name}:${target.view}`).join("；");
  await db.prepare("UPDATE generations SET status = 'running', prompt = ? WHERE id = ?").bind(`${designBible(project)}\n输出配置：${promptSummary}`, job.generation_id).run();
  try {
    assertStructureLockCurrent(project);
    if (!targets.length) throw new Error("没有可生成的房间，请先核对户型房间。");
    const sourceAssetId = blueprint?.sourceAssetId || projectRow.source_asset_id;
    if (!sourceAssetId) throw new Error("项目或户型资料已失效");
    const source = await db.prepare("SELECT r2_key, filename, mime_type FROM assets WHERE id = ? AND project_id = ? LIMIT 1")
      .bind(sourceAssetId, job.project_id).first<SourceRow>();
    if (!source || !supportsFloorplanGeneration(source.mime_type)) throw new Error("自动生图需要 JPG、PNG 或 WebP 户型预览图；CAD线稿只用于交互校准。");
    const sourceObject = await files.get(source.r2_key);
    if (!sourceObject) throw new Error("户型源文件已丢失，请重新上传。");
    const sourceBytes = new Uint8Array(await sourceObject.arrayBuffer());
    const applianceRows = await db.prepare("SELECT id, r2_key, filename, mime_type FROM assets WHERE project_id = ? AND kind = 'appliance' ORDER BY created_at ASC LIMIT 12")
      .bind(job.project_id).all<ReferenceRow>();
    const applianceFiles = new Map<string, { bytes: Uint8Array; filename: string; mimeType: string }>();
    for (const reference of applianceRows.results || []) {
      const object = await files.get(reference.r2_key);
      if (object) applianceFiles.set(reference.id, { bytes: new Uint8Array(await object.arrayBuffer()), filename: reference.filename, mimeType: reference.mime_type });
    }
    const existingAssets = await db.prepare(
      "SELECT id, angle, r2_key, filename, mime_type FROM assets WHERE project_id = ? AND generation_id = ? AND kind = 'generated' ORDER BY created_at ASC",
    ).bind(job.project_id, job.generation_id).all<GeneratedAssetRow>();
    const existingByAngle = new Map((existingAssets.results || []).map((asset) => [asset.angle, asset]));
    const roomAnchors = new Map<string, Uint8Array>();
    const roomAnchorEncoded = new Map<string, string>();
    for (const target of targets) {
      if (roomAnchors.has(target.room.id)) continue;
      const asset = existingByAngle.get(`${target.room.name} · ${target.view}`);
      if (!asset) continue;
      const object = await files.get(asset.r2_key);
      if (!object) {
        await db.prepare("DELETE FROM assets WHERE id = ? AND project_id = ?").bind(asset.id, job.project_id).run();
        existingByAngle.delete(asset.angle);
        continue;
      }
      const bytes = new Uint8Array(await object.arrayBuffer());
      roomAnchors.set(target.room.id, bytes);
      roomAnchorEncoded.set(target.room.id, encodeBase64(bytes));
    }
    const client = openAIClient();
    const sourceDataUrl = `data:${source.mime_type};base64,${encodeBase64(sourceBytes)}`;
    const sceneManifest = blueprint?.sceneManifest || await buildSceneManifest(client, project, sourceDataUrl, false, outputLocale);
    if (!blueprint) {
      blueprint = {
        version: 1,
        outputLocale,
        createdAt: new Date().toISOString(),
        sourceAssetId,
        structureFingerprint: project.design.structureLock?.fingerprint || "unlocked",
        project,
        targets,
        sceneManifest,
      };
      await db.prepare("UPDATE generation_jobs SET blueprint = ?, progress = MAX(progress, 12), updated_at = ? WHERE id = ?")
        .bind(JSON.stringify(blueprint), new Date().toISOString(), jobId).run();
    }
    const controlMaps = new Map<string, Uint8Array>();
    const perspectiveMaps = new Map<string, Uint8Array>();
    let qualityReports = parseJson<ViewQualityReport[]>(job.quality_report || "[]", []);
    if (!Array.isArray(qualityReports)) qualityReports = [];
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index];
      const targetStart = Math.min(90, 15 + Math.round((index / targets.length) * 75));
      const targetEnd = Math.min(92, 15 + Math.round(((index + 1) / targets.length) * 75));
      const targetMid = Math.round((targetStart + targetEnd) / 2);
      const angle = `${target.room.name} · ${target.view}`;
      if (existingByAngle.has(angle)) {
        await db.prepare("UPDATE generation_jobs SET progress = MAX(progress, ?), current_view = NULL, updated_at = ? WHERE id = ?")
          .bind(targetEnd, new Date().toISOString(), jobId).run();
        continue;
      }
      await db.prepare("UPDATE generation_jobs SET progress = ?, current_view = ?, updated_at = ? WHERE id = ?").bind(targetStart, angle, new Date().toISOString(), jobId).run();
      const roomAnchor = roomAnchors.get(target.room.id);
      let controlBytes = controlMaps.get(target.room.id);
      if (!controlBytes) { controlBytes = await createSceneControlPng(project, target.room.id); controlMaps.set(target.room.id, controlBytes); }
      const perspectiveKey = `${target.room.id}:${target.view}`;
      let perspectiveBytes = perspectiveMaps.get(perspectiveKey);
      if (!perspectiveBytes) { perspectiveBytes = await createPerspectiveControlPng(project, target.room.id, target.view, target.camera); perspectiveMaps.set(perspectiveKey, perspectiveBytes); }
      const planControlDataUrl = `data:image/png;base64,${encodeBase64(controlBytes)}`;
      const perspectiveControlDataUrl = `data:image/png;base64,${encodeBase64(perspectiveBytes)}`;
      const applianceInputs: File[] = [];
      for (const placement of project.design.appliances.filter((item) => item.roomId === target.room.id && item.assetId)) {
        const reference = placement.assetId ? applianceFiles.get(placement.assetId) : undefined;
        if (reference) applianceInputs.push(new File([fileBytes(reference.bytes)], reference.filename, { type: reference.mimeType }));
      }
      const imageInputs: File[] = [
        new File([fileBytes(sourceBytes)], source.filename, { type: source.mime_type }),
        new File([fileBytes(controlBytes)], `${target.room.name}-SceneGraph俯视结构图.png`, { type: "image/png" }),
        new File([fileBytes(perspectiveBytes)], `${target.room.name}-${target.view}-三维透视控制图.png`, { type: "image/png" }),
        ...(roomAnchor ? [new File([fileBytes(roomAnchor)], `${target.room.name}-固定方案基准.png`, { type: "image/png" })] : []),
        ...applianceInputs,
      ];
      const roomManifest = sceneManifest.rooms.find((item) => item.roomId === target.room.id);
      const prompt = `${targetPrompt(project, target, roomAnchor ? "novel-view" : "establish", roomManifest)}\n全屋固定规则：${sceneManifest.globalRules.join("；")}`;
      const result = await client.images.edit({ model: "gpt-image-2", image: imageInputs, prompt, n: 1, size: "1536x1024", quality: "medium" });
      let encoded = result.data?.[0]?.b64_json;
      if (!encoded) throw new Error(`${target.room.name} ${target.view}没有返回图片。`);
      await db.prepare("UPDATE generation_jobs SET progress = ?, updated_at = ? WHERE id = ?").bind(targetMid, new Date().toISOString(), jobId).run();
      const qualityFailures: string[] = [];
      let targetFidelity: FidelityAudit | undefined;
      let targetConsistency: ConsistencyAudit | undefined;
      if (!roomAnchor) {
        let fidelityRetries = 0;
        let fidelity;
        try {
          fidelity = await auditFloorplanFidelity(client, sourceDataUrl, planControlDataUrl, perspectiveControlDataUrl, encoded, target, roomManifest, outputLocale);
          let score = normalizedAuditScore(fidelity.score);
          let structureScore = normalizedAuditScore(fidelity.structure_score);
          let scaleScore = normalizedAuditScore(fidelity.scale_score);
          while ((fidelity.single_view === false || score < 80 || structureScore < 80 || scaleScore < 70) && fidelityRetries < 2) {
            const issues = Array.isArray(fidelity.issues) ? fidelity.issues : [];
            const correctionInputs: File[] = [
              new File([fileBytes(decodeBase64(encoded))], `${target.room.name}-待修正.png`, { type: "image/png" }),
              ...imageInputs,
            ];
            const retry = await client.images.edit({
              model: "gpt-image-2",
              image: correctionInputs,
              prompt: `${targetPrompt(project, target, "refine-view", roomManifest)}\n户型结构审查未通过：${issues.join("；") || "房间结构或住宅尺度与原图不一致"}。第一张输入图是待修正效果图，第二张是原户型图，第三张是SceneGraph俯视结构图，第四张是当前机位三维透视控制图${roomAnchor ? "，第五张是同房间固定方案基准" : ""}。保留第一张的摄影风格，但必须逐项改正结构。原户型图和两张SceneGraph控制图是最高优先级：不得改变房间轮廓、比例、门窗、开口、相邻空间和通道；不得虚构图纸中不存在的落地窗、阳台、套内卫生间、额外房门或U形厨房。若审查指出U形厨房，必须实际删除错误一侧柜体并恢复L形或一字形，不得只改变装饰。家具与家电使用已核对的项目真实尺度。`,
              n: 1,
              size: "1536x1024",
              quality: "medium",
            });
            if (!retry.data?.[0]?.b64_json) break;
            encoded = retry.data[0].b64_json;
            fidelityRetries += 1;
            const fidelityProgress = Math.min(targetEnd - 1, targetMid + fidelityRetries);
            await db.prepare("UPDATE generation_jobs SET progress = ?, updated_at = ? WHERE id = ?").bind(fidelityProgress, new Date().toISOString(), jobId).run();
            fidelity = await auditFloorplanFidelity(client, sourceDataUrl, planControlDataUrl, perspectiveControlDataUrl, encoded, target, roomManifest, outputLocale);
            score = normalizedAuditScore(fidelity.score);
            structureScore = normalizedAuditScore(fidelity.structure_score);
            scaleScore = normalizedAuditScore(fidelity.scale_score);
          }
          const passed = fidelity.single_view !== false && score >= 80 && structureScore >= 80 && scaleScore >= 70;
          targetFidelity = {
            room: target.room.name,
            view: target.view,
            score,
            structureScore,
            scaleScore,
            singleView: fidelity.single_view !== false,
            retries: fidelityRetries,
            passed,
            issues: Array.isArray(fidelity.issues) ? fidelity.issues : [],
          };
          if (!passed) qualityFailures.push(`${fidelity.single_view === false ? "不是单一视角" : `户型结构 ${structureScore} 分、住宅尺度 ${scaleScore} 分`}`);
        } catch (auditError) {
          await recordError("generation-fidelity-audit", auditError, { userId: projectRow.owner_user_id || undefined, projectId: job.project_id });
          throw new Error(`${target.room.name} ${target.view}的结构审查服务暂时不可用，系统将从当前视角安全重试。`);
        }
      }
      const anchorEncoded = roomAnchorEncoded.get(target.room.id);
      if (anchorEncoded) {
        let audit = await auditSameRoomView(client, anchorEncoded, perspectiveControlDataUrl, encoded, target, outputLocale);
        let retries = 0;
        let score = normalizedAuditScore(audit.score);
        let layoutScore = normalizedAuditScore(audit.layout_score);
        let viewpointScore = normalizedAuditScore(audit.viewpoint_score);
        while ((audit.single_view === false || score < 75 || layoutScore < 80 || viewpointScore < 70) && retries < 2) {
          const issues = Array.isArray(audit.issues) ? audit.issues : [];
          const refinementInputs: File[] = [
            new File([fileBytes(decodeBase64(encoded))], `${target.room.name}-${target.view}-候选机位.png`, { type: "image/png" }),
            new File([fileBytes(roomAnchor!)], `${target.room.name}-固定方案.png`, { type: "image/png" }),
            new File([fileBytes(sourceBytes)], source.filename, { type: source.mime_type }),
            new File([fileBytes(controlBytes)], `${target.room.name}-SceneGraph俯视结构图.png`, { type: "image/png" }),
            new File([fileBytes(perspectiveBytes)], `${target.room.name}-${target.view}-三维透视控制图.png`, { type: "image/png" }),
            ...applianceInputs,
          ];
          const retry = await client.images.edit({ model: "gpt-image-2", image: refinementInputs, prompt: `${targetPrompt(project, target, "refine-view", roomManifest)}\n审查发现：${issues.join("；") || "固定布局或相机位置不合格"}。第一张输入图是需要保留的候选新机位，第二张是固定方案基准，第三张是原户型图，第四张是SceneGraph俯视结构图，第五张是当前机位三维透视控制图。保留第一张明显不同的相机位置和构图，只修正其墙体与家具家电，使共同可见布局和第二张完全一致，并遵守第五张控制图的相机方向与遮挡关系。严禁退回、复刻、裁切或缩放第二张主视角。`, n: 1, size: "1536x1024", quality: "medium" });
          if (!retry.data?.[0]?.b64_json) break;
          encoded = retry.data[0].b64_json;
          retries += 1;
          const retryProgress = Math.min(targetEnd - 1, targetMid + Math.max(1, Math.round(((targetEnd - targetMid) * retries) / 3)));
          await db.prepare("UPDATE generation_jobs SET progress = ?, updated_at = ? WHERE id = ?").bind(retryProgress, new Date().toISOString(), jobId).run();
          audit = await auditSameRoomView(client, anchorEncoded, perspectiveControlDataUrl, encoded, target, outputLocale);
          score = normalizedAuditScore(audit.score);
          layoutScore = normalizedAuditScore(audit.layout_score);
          viewpointScore = normalizedAuditScore(audit.viewpoint_score);
        }
        const passed = audit.single_view !== false && score >= 75 && layoutScore >= 80 && viewpointScore >= 70;
        targetConsistency = {
          room: target.room.name,
          view: target.view,
          score,
          layoutScore,
          viewpointScore,
          singleView: audit.single_view !== false,
          retries,
          passed,
          issues: Array.isArray(audit.issues) ? audit.issues : [],
        };
        if (!passed) qualityFailures.push(`${audit.single_view === false ? "不是单一视角" : `同房间布局 ${layoutScore} 分、机位差异 ${viewpointScore} 分`}`);
      }
      if (qualityFailures.length) throw new QualityGateError(`${target.room.name} ${target.view}经过两轮自动修正仍未达到交付标准（${qualityFailures.join("；")}）。已停止本套方案并保留此前合格视角，本次额度将退回。`);
      const bytes = decodeBase64(encoded);
      if (!roomAnchor) {
        roomAnchors.set(target.room.id, bytes);
        roomAnchorEncoded.set(target.room.id, encoded);
      }
      const assetId = crypto.randomUUID();
      const filename = `${String(index + 1).padStart(2, "0")}-${angle}.png`;
      const key = `projects/${job.project_id}/generations/${job.generation_id}/${String(index + 1).padStart(2, "0")}.png`;
      const previewKey = `projects/${job.project_id}/generations/${job.generation_id}/${String(index + 1).padStart(2, "0")}-preview.png`;
      const preview = await createWatermarkedPreviewPng(bytes);
      const nextQualityReports = [...qualityReports.filter((item) => item.angle !== angle), { angle, outputLocale, ...(targetFidelity ? { fidelity: targetFidelity } : {}), ...(targetConsistency ? { consistency: targetConsistency } : {}), savedAt: new Date().toISOString() }];
      await files.put(key, bytes, { httpMetadata: { contentType: "image/png" }, customMetadata: { projectId: job.project_id, generationId: job.generation_id, roomId: target.room.id, angle } });
      try {
        await files.put(previewKey, preview.bytes, { httpMetadata: { contentType: "image/png" }, customMetadata: { projectId: job.project_id, generationId: job.generation_id, sourceKey: key, preview: "watermarked" } });
        await db.batch([
          db.prepare(`INSERT INTO assets (id, project_id, generation_id, kind, angle, r2_key, preview_r2_key, filename, mime_type, size, created_at) VALUES (?, ?, ?, 'generated', ?, ?, ?, ?, 'image/png', ?, ?)`)
            .bind(assetId, job.project_id, job.generation_id, angle, key, previewKey, filename, bytes.byteLength, new Date().toISOString()),
          db.prepare("UPDATE generation_jobs SET progress = ?, quality_report = ?, current_view = NULL, updated_at = ? WHERE id = ?")
            .bind(targetEnd, JSON.stringify(nextQualityReports), new Date().toISOString(), jobId),
        ]);
      } catch (assetError) {
        await Promise.all([files.delete(key), files.delete(previewKey)]);
        throw assetError;
      }
      qualityReports = nextQualityReports;
      existingByAngle.set(angle, { id: assetId, angle, r2_key: key, filename, mime_type: "image/png" });
      const completedCount = targets.filter((item) => existingByAngle.has(`${item.room.name} · ${item.view}`)).length;
      await addEvent(job.project_id, "generation_view_complete", `已保存 ${target.room.name} ${target.view}`, { generationId: job.generation_id, jobId, angle, completedCount, totalCount: targets.length });
    }
    const completedAt = new Date().toISOString();
    const fidelityAudits = qualityReports.flatMap((item) => item.fidelity ? [item.fidelity] : []);
    const consistencyAudits = qualityReports.flatMap((item) => item.consistency ? [item.consistency] : []);
    await db.batch([
      db.prepare("UPDATE generations SET status = 'complete', completed_at = ? WHERE id = ?").bind(completedAt, job.generation_id),
      db.prepare("UPDATE generation_jobs SET status = 'complete', progress = 100, current_view = NULL, updated_at = ? WHERE id = ?").bind(completedAt, jobId),
      db.prepare("INSERT INTO project_versions (id, project_id, generation_id, room_id, kind, label, snapshot, created_at) VALUES (?, ?, ?, ?, 'generation', ?, ?, ?)")
        .bind(crypto.randomUUID(), job.project_id, job.generation_id, project.design.selectedRoomId, "全屋标准方案", JSON.stringify({ design: project.design, styleKey: project.styleKey, material: project.material, light: project.light, outputTargets: promptSummary, structureFingerprint: blueprint?.structureFingerprint, blueprintCreatedAt: blueprint?.createdAt, sceneManifest, resumedViews: (existingAssets.results || []).map((asset) => asset.angle), fidelityAudits, consistencyAudits }), completedAt),
    ]);
    await updateProject(job.project_id, projectRow.access_token, { activeStep: 4 });
    await setProjectStatus(job.project_id, "complete", job.generation_id);
    await addEvent(job.project_id, "generation_complete", `完成全屋 ${targets.length} 张单视角效果图`, { generationId: job.generation_id, jobId, targets: promptSummary, sceneManifest, fidelityAudits, consistencyAudits });
    await recordMetric("generation_complete", { userId: projectRow.owner_user_id || undefined, projectId: job.project_id, payload: { imageCount: targets.length, attempt: job.attempt } });
  } catch (error) {
    const raw = error && typeof error === "object" ? error as Record<string, unknown> : {};
    const nested = raw.error && typeof raw.error === "object" ? raw.error as Record<string, unknown> : {};
    const code = String(raw.code || nested.code || "");
    const type = String(raw.type || nested.type || "");
    const message = code === "credit_balance_exhausted" || type === "insufficient_quota" ? "图片生成额度暂不可用，本次没有消耗方寸额度。请在服务恢复后重试。" : error instanceof Error ? error.message : "生成失败，请稍后重试。";
    const status = error && typeof error === "object" && "status" in error ? Number((error as { status?: unknown }).status) : 0;
    const retryable = shouldRetryGeneration({ attempt: job.attempt, maxAttempts: job.max_attempts, status, code, type });
    const now = new Date().toISOString();
    const completed = await db.prepare("SELECT COUNT(*) AS count FROM assets WHERE project_id = ? AND generation_id = ? AND kind = 'generated'")
      .bind(job.project_id, job.generation_id).first<{ count: number }>();
    const completedCount = Number(completed?.count || 0);
    await db.batch([
      db.prepare("UPDATE generations SET status = ?, error = ?, completed_at = ? WHERE id = ?").bind(retryable ? "retryable" : "failed", message.slice(0, 500), retryable ? null : now, job.generation_id),
      db.prepare("UPDATE generation_jobs SET status = ?, error = ?, current_view = NULL, updated_at = ? WHERE id = ?").bind(retryable ? "retryable" : "failed", message.slice(0, 500), now, jobId),
    ]);
    if (!retryable) {
      await db.prepare("UPDATE project_entitlements SET generation_budget_used = MAX(0, generation_budget_used - 1), updated_at = ? WHERE project_id = ?").bind(now, job.project_id).run();
      await setProjectStatus(job.project_id, "failed", job.generation_id);
    }
    await addEvent(job.project_id, retryable ? "generation_retryable" : "generation_failed", retryable ? `生成中断，已保留 ${completedCount} 张，可从断点重试` : `整套生成未完成，已保留 ${completedCount} 张并退回额度`, { jobId, message, completedCount, totalCount: targets.length });
    await recordError("generation-worker", error, { userId: projectRow.owner_user_id || undefined, projectId: job.project_id });
  }
}
