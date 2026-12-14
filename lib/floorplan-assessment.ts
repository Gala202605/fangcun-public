import type { FloorplanAssessment, FloorplanGeometry, ProjectDesign, RoomZone } from "@/lib/types";
import { getRoomCoverage } from "@/lib/room-coverage";
import { roomNeedsReview } from "@/lib/scene-graph";

export const FLOORPLAN_DOCUMENT_TYPES = [
  "floorplan",
  "ceiling_plan",
  "electrical_plan",
  "plumbing_plan",
  "elevation",
  "rendering",
  "unknown",
] as const;

export function normalizeModelConfidence(value: unknown) {
  const numeric = Number(value) || 0;
  return Math.max(0, Math.min(1, numeric > 1 ? numeric / 100 : numeric));
}

const labels: Record<FloorplanAssessment["documentType"], string> = {
  floorplan: "户型平面图",
  ceiling_plan: "吊顶或标高图",
  electrical_plan: "电气点位图",
  plumbing_plan: "给排水图",
  elevation: "立面或剖面图",
  rendering: "效果图",
  unknown: "无法判断的图纸",
};

export function normalizeFloorplanAssessment(value: unknown, sourceAssetId: string, now = new Date().toISOString()): FloorplanAssessment {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const documentType = FLOORPLAN_DOCUMENT_TYPES.includes(raw.documentType as FloorplanAssessment["documentType"])
    ? raw.documentType as FloorplanAssessment["documentType"]
    : "unknown";
  const confidence = normalizeModelConfidence(raw.confidence);
  const suitableForRoomExtraction = documentType === "floorplan" && Boolean(raw.suitableForRoomExtraction);
  return {
    documentType,
    suitableForRoomExtraction,
    confidence,
    evidence: Array.isArray(raw.evidence) ? raw.evidence.map(String).map((item) => item.slice(0, 120)).slice(0, 6) : [],
    recommendedAction: String(raw.recommendedAction || (suitableForRoomExtraction
      ? "继续核对房间名称、边界和门窗。"
      : "请上传同一套住宅的原始户型平面图或清晰平面布置图。" )).slice(0, 300),
    sourceAssetId,
    assessedAt: now,
    manualOverride: Boolean(raw.manualOverride),
  };
}

export function floorplanAssessmentMessage(assessment: FloorplanAssessment) {
  if (assessment.suitableForRoomExtraction) return `已确认这是${labels[assessment.documentType]}，可以继续识别房间。`;
  return `当前资料判断为${labels[assessment.documentType]}，不适合直接生成空间效果图。${assessment.recommendedAction}`;
}

export function isCurrentFloorplanSuitable(assessment: FloorplanAssessment | undefined, sourceAssetId: string | null) {
  return !assessment || assessment.sourceAssetId !== sourceAssetId || assessment.suitableForRoomExtraction;
}

export function isFloorplanReadyForGeneration(assessment: FloorplanAssessment | undefined, sourceAssetId: string | null, rooms: RoomZone[]) {
  if (isCurrentFloorplanSuitable(assessment, sourceAssetId)) return true;
  if (!assessment?.manualOverride || !["floorplan", "unknown"].includes(assessment.documentType)) return false;
  return getRoomCoverage(rooms).complete && rooms.length > 0 && rooms.every((room) => !roomNeedsReview(room));
}

export function floorplanAnalysisDesignUpdate(assessment: FloorplanAssessment, rooms: RoomZone[], geometry: FloorplanGeometry): Partial<ProjectDesign> {
  if (!assessment.suitableForRoomExtraction) return { floorplanAssessment: assessment };
  return { rooms, geometry, selectedRoomId: rooms[0]?.id || "", floorplanAssessment: assessment };
}
