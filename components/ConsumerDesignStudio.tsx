"use client";
/* eslint-disable @next/next/no-img-element */

import { ChangeEvent, lazy, MouseEvent, PointerEvent, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { designStyles } from "@/lib/catalog";
import { PurchasePlans } from "@/components/PurchasePlans";
import { uploadApplianceImage, uploadErrorMessage, uploadLocalEdit } from "@/lib/upload-client";
import type { FangcunProject, ProjectAsset, ProjectDesign, RoomOpening, RoomZone, WallEdit } from "@/lib/types";
import { getRoomCoverage } from "@/lib/room-coverage";
import { getRoomOutline, getSceneGraphIssues, pointInRoom, projectToSceneGraph, roomNeedsReview, scenePointToPercent, scenePointToPlanPoint } from "@/lib/scene-graph";
import { objectFootprint } from "@/lib/spatial-geometry";
import { isStructureLockCurrent } from "@/lib/structure-lock";
import { supportsFloorplanGeneration, supportsFloorplanVision } from "@/lib/file-validation";
import { partitionRoom, snapSharedWallRemoval } from "@/lib/wall-edit";
import { nextRoomName, uniqueEditedRoomName } from "@/lib/room-labels";
import { Localized, useLocale, type LanguageChangeDetail } from "@/components/LocaleProvider";
import { MeasurementInput, useMeasurements } from "@/components/Measurements";
import { sharedRoomPrograms } from "@/lib/room-program";
import { sceneIssueCopy } from "@/lib/scene-issue-copy";

const BoxSceneStudio = lazy(() => import("@/components/BoxSceneStudio").then((module) => ({ default: module.BoxSceneStudio })));

type StudioMode = "rooms" | "appliances" | "walls" | "context" | "generation" | "edits" | "pricing";

const roomKindOptions = [
  ["living", "客厅 / 客餐厅"], ["dining", "独立餐厅"], ["kitchen", "厨房"], ["bedroom", "卧室"],
  ...sharedRoomPrograms.map((program) => [program.kind, program.label] as const),
  ["bathroom", "卫生间"], ["study", "书房"], ["balcony", "阳台"], ["storage", "储物间"], ["room", "其他房间"],
] as const;

type Props = {
  project: FangcunProject;
  busy: boolean;
  activeStep: number;
  canGenerate: boolean;
  onGenerate: () => Promise<void>;
  onAnalyze: () => Promise<void>;
  onProject: (project: FangcunProject) => void;
  onSaveDesign: (design: Partial<ProjectDesign>, message: string) => Promise<boolean>;
  onNotice: (message: string, error?: boolean) => void;
};

export function ConsumerDesignStudio({ project, busy, activeStep, canGenerate, onGenerate, onAnalyze, onProject, onSaveDesign, onNotice }: Props) {
  const { locale, dateLocale, t } = useLocale();
  const { format, unit, system } = useMeasurements();
  const modeForStep = (step: number): StudioMode => step === 0 ? "rooms" : step === 3 ? "generation" : step === 4 ? "edits" : "context";
  const [mode, setMode] = useState<StudioMode>(() => modeForStep(activeStep));
  const [surfaceView, setSurfaceView] = useState<"plan" | "box">("plan");
  const [wallOperation, setWallOperation] = useState<"add" | "remove">("add");
  const [wallStart, setWallStart] = useState<{ x: number; y: number } | null>(null);
  const [nonBearingConfirmed, setNonBearingConfirmed] = useState(false);
  const [selectedApplianceId, setSelectedApplianceId] = useState("");
  const [referenceUploading, setReferenceUploading] = useState(false);
  const referenceUploadRef = useRef(false);
  const [editAssetId, setEditAssetId] = useState("");
  const [editStart, setEditStart] = useState<{ x: number; y: number } | null>(null);
  const [editRect, setEditRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [editInstruction, setEditInstruction] = useState("");
  const [localEditUploading, setLocalEditUploading] = useState(false);
  const localEditUploadRef = useRef(false);
  const [editReferenceAssetId, setEditReferenceAssetId] = useState("");
  const [compareIds, setCompareIds] = useState<[string, string]>(["", ""]);
  const [roomDraft, setRoomDraft] = useState<RoomZone | null>(null);
  const [newRoomKind, setNewRoomKind] = useState("bedroom");
  const [addingRoom, setAddingRoom] = useState(false);
  const [roomActionMessage, setRoomActionMessage] = useState("");
  const roomGestureRef = useRef<{ id: string; mode: "move" | "resize"; pointerId: number; startX: number; startY: number; initial: RoomZone; moved: boolean } | null>(null);
  const vertexGestureRef = useRef<{ id: string; index: number; pointerId: number; initial: RoomZone; draft: RoomZone } | null>(null);
  const suppressRoomClickRef = useRef(false);
  const unsavedRoomId = useRef<string | null>(null);
  const source = project.assets.find((asset) => asset.id === project.sourceAssetId);
  const hasCadOriginal = project.assets.some((asset) => /\.(dwg|dxf)$/i.test(asset.filename));
  const selectedRoom = project.design.rooms.find((room) => room.id === project.design.selectedRoomId) || project.design.rooms[0];
  useEffect(() => {
    const guard = (event: Event) => {
      if (unsavedRoomId.current !== selectedRoom?.id) return;
      onNotice(locale === "en" ? "Save your room changes before switching languages. Your edits are still here." : "请先保存房间修改，再切换语言。刚刚填写的内容仍保留在这里。", true);
      (event as CustomEvent<LanguageChangeDetail>).detail.tasks.push(Promise.resolve(false));
    };
    window.addEventListener("fangcun:before-language-change", guard);
    return () => window.removeEventListener("fangcun:before-language-change", guard);
  }, [selectedRoom?.id, locale, onNotice]);
  const roomAppliances = project.design.appliances.filter((item) => item.roomId === selectedRoom?.id);
  const roomHistory = useMemo(() => project.assets.filter((asset) => asset.kind === "generated" && asset.angle?.startsWith(`${selectedRoom?.name} ·`)).reverse(), [project.assets, selectedRoom?.name]);
  const editAsset = project.assets.find((asset) => asset.id === editAssetId) || roomHistory[0];
  const clearanceWarnings = roomAppliances.filter((item) => item.placementConfidence === "low" || (typeof item.clearanceMm === "number" && item.clearanceMm < 450)).map((item) => `${item.name}需要人工核对安装与通行空间`);
  const roomCoverage = getRoomCoverage(project.design.rooms);
  const sceneGraph = useMemo(() => projectToSceneGraph(project), [project]);
  const sceneIssues = useMemo(() => getSceneGraphIssues(project), [project]);
  const structureCurrent = isStructureLockCurrent(project);
  const sourceCanAnalyze = Boolean(source && supportsFloorplanVision(source.mimeType));
  const sourceCanGenerate = Boolean(source && supportsFloorplanGeneration(source.mimeType));
  const roomsNeedReview = project.design.rooms.filter(roomNeedsReview).length;
  const blockingIssueCount = sceneIssues.filter((issue) => issue.severity === "block").length;
  const generationChecklist = [
    { label: "户型图片", ready: sourceCanGenerate, detail: sourceCanGenerate ? "图片清楚，可以使用" : "请补充同户型 JPG、PNG 或 WebP 截图" },
    { label: "房间是否齐全", ready: roomCoverage.complete && roomsNeedReview === 0, detail: !roomCoverage.complete ? `缺少${roomCoverage.missingLabels.join("、")}` : roomsNeedReview ? `还有 ${roomsNeedReview} 个房间待确认` : `${project.design.rooms.length} 个房间已确认` },
    { label: "家具能否放下", ready: blockingIssueCount === 0, detail: blockingIssueCount ? `还有 ${blockingIssueCount} 个问题要处理` : "尺寸和通行空间没有明显问题" },
    { label: "户型位置已确认", ready: structureCurrent, detail: structureCurrent ? "所有效果图会沿用这套位置" : "完成上面核对后，点击确认" },
  ];

  async function selectRoom(roomId: string) {
    await onSaveDesign({ selectedRoomId: roomId }, "已切换房间，后续生成和家电摆放都针对这个空间。");
  }

  async function addRoom() {
    const index = project.design.rooms.length + 1;
    const x = 15 + ((index - 1) % 3) * 8; const y = 15 + ((index - 1) % 3) * 8; const width = 30; const height = 24;
    const room: RoomZone = { id: `manual-room-${crypto.randomUUID()}`, name: uniqueEditedRoomName(t(nextRoomName(newRoomKind, project.design.rooms)), "", project.design.rooms), kind: newRoomKind, x, y, width, height, outline: [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }], openings: [], source: "manual", reviewed: false };
    setAddingRoom(true);
    setRoomActionMessage(`正在添加“${room.name}”…`);
    try {
      const saved = await onSaveDesign({ rooms: [...project.design.rooms, room], selectedRoomId: room.id }, `已添加“${room.name}”。请在户型图上调整位置，再确认这个房间。`);
      setRoomActionMessage(saved
        ? `已添加“${room.name}”。现在在左侧户型图上把橙色区域拖到对应位置，然后点“确认这个房间”。`
        : `“${room.name}”没有保存成功，请再试一次。`);
    } finally {
      setAddingRoom(false);
    }
  }

  async function removeRoom(roomId: string) {
    const rooms = project.design.rooms.filter((room) => room.id !== roomId);
    const appliances = project.design.appliances.filter((item) => item.roomId !== roomId);
    await onSaveDesign({ rooms, appliances, selectedRoomId: rooms[0]?.id || "" }, "房间区域已删除，关联的家电标记也已移除。");
  }

  async function calibrateRoom(event: ChangeEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedRoom) return;
    const form = new FormData(event.currentTarget);
    const number = (name: string, fallback: number) => Math.max(0, Math.min(100, Number(form.get(name)) || fallback));
    const rooms = project.design.rooms.map((room) => {
      if (room.id !== selectedRoom.id) return room;
      const x = number("x", room.x); const y = number("y", room.y);
      const width = Math.max(5, number("width", room.width)); const height = Math.max(5, number("height", room.height));
      const outline = getRoomOutline(room).map((point) => ({ x: x + (point.x - room.x) * width / room.width, y: y + (point.y - room.y) * height / room.height }));
      return { ...room, name: uniqueEditedRoomName(String(form.get("roomName") || room.name), room.id, project.design.rooms), kind: String(form.get("roomKind") || room.kind).slice(0, 30), x, y, width, height, outline,
        shape: String(form.get("shape") || room.shape || "以户型图为准").slice(0, 80),
        aspectRatio: Math.max(.2, Math.min(8, Number(form.get("aspectRatio")) || room.aspectRatio || 1)),
        doors: String(form.get("doors") || "").split(/[，,；;\n]/).map((item) => item.trim()).filter(Boolean).slice(0, 8),
        windows: String(form.get("windows") || "").split(/[，,；;\n]/).map((item) => item.trim()).filter(Boolean).slice(0, 8),
        geometryNotes: String(form.get("geometryNotes") || "").slice(0, 300), reviewed: true };
    });
    if (await onSaveDesign({ rooms }, "房间边界、门窗和结构约束已保存，2D、3D 与后续效果图会共同使用。")) unsavedRoomId.current = null;
  }

  async function calibratePlanGeometry(event: ChangeEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const current = project.design.geometry || { boundsX: 0, boundsY: 0, boundsWidth: 100, boundsHeight: 100, notes: "" };
    const geometry = {
      ...current,
      planWidthMm: Math.max(1000, Math.min(100000, Number(form.get("planWidthMm")) || 0)),
      planDepthMm: Math.max(1000, Math.min(100000, Number(form.get("planDepthMm")) || 0)),
      dimensionSource: "manual" as const,
    };
    await onSaveDesign({ geometry }, "户型总尺寸已确认，3D体块、家电尺寸和结构控制图已同步更新。");
  }

  function startRoomGesture(event: PointerEvent<HTMLElement>, room: RoomZone, gestureMode: "move" | "resize") {
    if (mode !== "rooms" || room.id !== selectedRoom?.id) return;
    event.preventDefault();
    event.stopPropagation();
    const zone = event.currentTarget.closest(".room-zone") as HTMLElement | null;
    if (!zone) return;
    zone.setPointerCapture(event.pointerId);
    roomGestureRef.current = { id: room.id, mode: gestureMode, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, initial: room, moved: false };
    setRoomDraft(room);
  }

  function adjustRoomGesture(event: PointerEvent<HTMLButtonElement>) {
    const gesture = roomGestureRef.current;
    if (!gesture || gesture.id !== event.currentTarget.dataset.roomId) return;
    const surface = event.currentTarget.parentElement;
    if (!surface) return;
    const rect = surface.getBoundingClientRect();
    const dx = (event.clientX - gesture.startX) / rect.width * 100;
    const dy = (event.clientY - gesture.startY) / rect.height * 100;
    if (Math.abs(event.clientX - gesture.startX) > 2 || Math.abs(event.clientY - gesture.startY) > 2) gesture.moved = true;
    if (gesture.mode === "move") {
      const x = Math.max(0, Math.min(100 - gesture.initial.width, gesture.initial.x + dx));
      const y = Math.max(0, Math.min(100 - gesture.initial.height, gesture.initial.y + dy));
      setRoomDraft({ ...gesture.initial, x, y, outline: getRoomOutline(gesture.initial).map((point) => ({ x: point.x + x - gesture.initial.x, y: point.y + y - gesture.initial.y })) });
    } else {
      const width = Math.max(4, Math.min(100 - gesture.initial.x, gesture.initial.width + dx));
      const height = Math.max(4, Math.min(100 - gesture.initial.y, gesture.initial.height + dy));
      setRoomDraft({ ...gesture.initial, width, height, outline: getRoomOutline(gesture.initial).map((point) => ({ x: gesture.initial.x + (point.x - gesture.initial.x) * width / gesture.initial.width, y: gesture.initial.y + (point.y - gesture.initial.y) * height / gesture.initial.height })) });
    }
  }

  function finishRoomGesture(event: PointerEvent<HTMLButtonElement>) {
    const gesture = roomGestureRef.current;
    if (!gesture || gesture.id !== event.currentTarget.dataset.roomId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    roomGestureRef.current = null;
    const draft = roomDraft;
    setRoomDraft(null);
    if (!draft || !gesture.moved) return;
    suppressRoomClickRef.current = true;
    const rooms = project.design.rooms.map((room) => room.id === draft.id ? { ...draft, reviewed: true } : room);
    void onSaveDesign({ rooms, selectedRoomId: draft.id }, `${draft.name}的边界已直接在户型图上校准。`);
  }

  function startVertexGesture(event: PointerEvent<SVGCircleElement>, room: RoomZone, index: number) {
    event.preventDefault(); event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const draft = { ...room, outline: getRoomOutline(room) };
    vertexGestureRef.current = { id: room.id, index, pointerId: event.pointerId, initial: room, draft };
    setRoomDraft(draft);
  }

  function moveVertexGesture(event: PointerEvent<SVGCircleElement>) {
    const gesture = vertexGestureRef.current;
    if (!gesture || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const surface = event.currentTarget.closest(".interactive-plan") as HTMLElement | null;
    if (!surface) return;
    const rect = surface.getBoundingClientRect();
    const x = Math.max(0, Math.min(100, (event.clientX - rect.left) / rect.width * 100));
    const y = Math.max(0, Math.min(100, (event.clientY - rect.top) / rect.height * 100));
    const outline = getRoomOutline(gesture.draft).map((point, index) => index === gesture.index ? { x, y } : point);
    const minX = Math.min(...outline.map((point) => point.x)); const maxX = Math.max(...outline.map((point) => point.x));
    const minY = Math.min(...outline.map((point) => point.y)); const maxY = Math.max(...outline.map((point) => point.y));
    const draft = { ...gesture.initial, x: minX, y: minY, width: maxX - minX, height: maxY - minY, outline, reviewed: true };
    gesture.draft = draft;
    setRoomDraft(draft);
  }

  function finishVertexGesture(event: PointerEvent<SVGCircleElement>) {
    const gesture = vertexGestureRef.current;
    if (!gesture) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    const draft = gesture.draft;
    vertexGestureRef.current = null; setRoomDraft(null);
    if (!draft) return;
    const rooms = project.design.rooms.map((room) => room.id === draft.id ? draft : room);
    void onSaveDesign({ rooms, selectedRoomId: draft.id }, `${draft.name}的异形轮廓已保存，并同步到3D墙体。`);
  }

  async function addOpening(event: ChangeEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedRoom) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const kind = form.get("openingKind") === "window" ? "window" as const : "door" as const;
    const opening: RoomOpening = { id: crypto.randomUUID(), kind, edgeIndex: Number(form.get("edgeIndex")) || 0, offset: (Number(form.get("offset")) || 50) / 100, widthMm: Number(form.get("openingWidth")) || (kind === "door" ? 900 : 1400), sillHeightMm: kind === "window" ? Number(form.get("sillHeight")) : 0 };
    const rooms = project.design.rooms.map((room) => room.id === selectedRoom.id ? { ...room, openings: [...(room.openings || []), opening], reviewed: true } : room);
    await onSaveDesign({ rooms }, `${selectedRoom.name}的${kind === "door" ? "门" : "窗"}已定位到墙边，2D、3D与效果图会同步使用。`);
    formElement.reset();
  }

  async function removeOpening(openingId: string) {
    if (!selectedRoom) return;
    const rooms = project.design.rooms.map((room) => room.id === selectedRoom.id ? { ...room, openings: (room.openings || []).filter((opening) => opening.id !== openingId) } : room);
    await onSaveDesign({ rooms }, `${selectedRoom.name}的门窗标记已删除。`);
  }

  async function undoWallEdit(editId: string) {
    const index = project.design.wallEdits.findIndex((item) => item.id === editId);
    if (index < 0) return;
    const edit = project.design.wallEdits[index];
    const removedCount = project.design.wallEdits.length - index;
    const rooms = edit.roomsBefore || project.design.rooms;
    await onSaveDesign({
      wallEdits: project.design.wallEdits.slice(0, index),
      rooms,
      appliances: edit.appliancesBefore || project.design.appliances,
      selectedRoomId: rooms[0]?.id || "",
    }, removedCount > 1 ? `这一步及之后的 ${removedCount - 1} 次墙体调整已撤销，房间与家电归属已恢复。` : "墙体意向、房间边界和家电归属已完整撤销。");
  }

  async function lockStructure() {
    onNotice("正在确认全部房间、门窗和家具位置…");
    try {
      const response = await fetch(`/api/projects/${project.id}/lock`, { method: "POST", headers: { "x-project-token": project.accessToken } });
      const body = await response.json().catch(() => ({})) as { project?: FangcunProject; message?: string };
      if (!response.ok || !body.project) throw new Error(body.message || "户型位置确认失败。");
      onProject(body.project); onNotice("户型和家具位置已确认。后续所有图片都会沿用同一套位置。");
    } catch (error) { onNotice(error instanceof Error ? error.message : "户型位置确认失败。", true); }
  }

  function openingPlanLine(room: RoomZone, opening: RoomOpening) {
    const outline = getRoomOutline(room);
    const edgeIndex = Math.max(0, Math.min(outline.length - 1, opening.edgeIndex));
    const start = outline[edgeIndex]; const end = outline[(edgeIndex + 1) % outline.length];
    const geometry = project.design.geometry;
    const xScale = geometry ? geometry.planWidthMm / 1000 / geometry.boundsWidth : 1;
    const yScale = geometry ? geometry.planDepthMm / 1000 / geometry.boundsHeight : 1;
    const physicalLength = Math.hypot((end.x - start.x) * xScale, (end.y - start.y) * yScale) || 1;
    const half = Math.min(.45, opening.widthMm / 1000 / physicalLength / 2);
    const center = Math.max(.05, Math.min(.95, opening.offset));
    const at = (ratio: number) => ({ x: start.x + (end.x - start.x) * ratio, y: start.y + (end.y - start.y) * ratio });
    return { start: at(Math.max(0, center - half)), end: at(Math.min(1, center + half)) };
  }

  async function uploadAppliance(event: ChangeEvent<HTMLFormElement>) {
    event.preventDefault();
    if (referenceUploadRef.current) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    if (!form.get("file") || !selectedRoom) return;
    form.set("roomId", selectedRoom.id);
    referenceUploadRef.current = true;
    setReferenceUploading(true);
    onNotice("正在保存家电图片和真实尺寸…");
    try {
      const next = await uploadApplianceImage(project, form, ({ phase }) => onNotice(phase === "prepare" ? "正在检查参考图…" : phase === "transfer" ? "正在安全上传参考图…" : "正在核验图片并摆放物品…"));
      onProject(next.project);
      const added = next.project.design.appliances.filter((item) => item.roomId === selectedRoom.id).at(-1);
      if (added) setSelectedApplianceId(added.id);
      formElement.reset();
      onNotice(next.placement?.placementNote || "家电已自动放入当前房间，可继续微调位置。");
    } catch (error) {
      onNotice(uploadErrorMessage(error, locale), true);
    } finally {
      referenceUploadRef.current = false;
      setReferenceUploading(false);
    }
  }

  async function moveAppliance(id: string, dx: number, dy: number) {
    const appliances = project.design.appliances.map((item) => item.id === id ? {
      ...item,
      x: Math.max(4, Math.min(96, item.x + dx)),
      y: Math.max(4, Math.min(96, item.y + dy)),
      placementMode: "manual" as const, placementConfidence: undefined, placementNote: "已由你手动调整位置。", clearanceMm: undefined,
    } : item);
    await onSaveDesign({ appliances }, "家电位置已保存，生成时会按真实尺寸和这个位置呈现。");
  }

  async function rotateAppliance(id: string) {
    const appliances = project.design.appliances.map((item) => item.id === id ? { ...item, rotation: (item.rotation + 90) % 360, placementMode: "manual" as const, placementConfidence: undefined, placementNote: "已由你手动调整方向。", clearanceMm: undefined } : item);
    await onSaveDesign({ appliances }, "家电方向已旋转 90°，生成时会沿用这个朝向。");
  }

  async function autoPlaceExisting(id: string) {
    onNotice("正在重新计算墙边、门窗和通行空间…");
    try {
      const response = await fetch(`/api/projects/${project.id}/appliances`, { method: "PATCH", headers: { "content-type": "application/json", "x-project-token": project.accessToken }, body: JSON.stringify({ placementId: id }) });
      const body = await response.json().catch(() => ({})) as { project?: FangcunProject; placement?: { placementNote?: string }; message?: string };
      if (!response.ok || !body.project) throw new Error(body.message || "自动落位失败。");
      onProject(body.project); setSelectedApplianceId(id); onNotice(body.placement?.placementNote || "已重新自动落位。");
    } catch (error) { onNotice(error instanceof Error ? error.message : "自动落位失败。", true); }
  }

  async function editAppliance(event: ChangeEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onNotice("正在按新资料重新核对尺寸、房间和安全位置…");
    try {
      const response = await fetch(`/api/projects/${project.id}/appliances`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-project-token": project.accessToken },
        body: JSON.stringify({
          placementId: id,
          name: form.get("name"),
          category: form.get("category"),
          roomId: form.get("roomId"),
          widthMm: form.get("widthMm"),
          depthMm: form.get("depthMm"),
          heightMm: form.get("heightMm"),
        }),
      });
      const body = await response.json().catch(() => ({})) as { project?: FangcunProject; placement?: { placementNote?: string }; message?: string };
      if (!response.ok || !body.project) throw new Error(body.message || "物品资料更新失败。");
      onProject(body.project);
      setSelectedApplianceId(id);
      onNotice(body.placement?.placementNote || "物品资料已更新，并已按新尺寸和房间重新自动摆放。");
    } catch (error) { onNotice(error instanceof Error ? error.message : "物品资料更新失败。", true); }
  }

  async function deleteAppliance(id: string, name: string) {
    if (!window.confirm(locale === "en" ? `Remove “${name}” and its product reference image?` : `确定删除“${name}”吗？删除后，它的产品参考图也会一并移除。`)) return;
    onNotice(`正在删除${name}和产品参考图…`);
    try {
      const response = await fetch(`/api/projects/${project.id}/appliances?placementId=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "x-project-token": project.accessToken },
      });
      const body = await response.json().catch(() => ({})) as { project?: FangcunProject; message?: string };
      if (!response.ok || !body.project) throw new Error(body.message || "删除失败。");
      onProject(body.project);
      setSelectedApplianceId((current) => current === id ? "" : current);
      onNotice(`${name}和产品参考图已删除。`);
    } catch (error) { onNotice(error instanceof Error ? error.message : "删除失败。", true); }
  }

  async function moveApplianceInScene(id: string, point: { x: number; z: number }) {
    const position = scenePointToPercent(point, sceneGraph);
    const destination = project.design.rooms.find((room) => pointInRoom(position, room));
    const appliances = project.design.appliances.map((item) => item.id === id ? { ...item, ...position, roomId: destination?.id || item.roomId, placementMode: "manual" as const, placementConfidence: undefined, placementNote: "已由你在三维场景中调整位置。", clearanceMm: undefined } : item);
    setSelectedApplianceId(id);
    await onSaveDesign({ appliances, ...(destination ? { selectedRoomId: destination.id } : {}) }, destination ? `家电已移动到${destination.name}，2D、3D和后续效果图会使用同一位置。` : "家电的三维体块位置已同步回户型图。生成时会沿用这个位置。");
  }

  async function handlePlanClick(event: MouseEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const point = { x: Number((((event.clientX - rect.left) / rect.width) * 100).toFixed(1)), y: Number((((event.clientY - rect.top) / rect.height) * 100).toFixed(1)) };
    if (mode === "appliances") {
      const applianceId = selectedApplianceId || roomAppliances.at(-1)?.id;
      if (!applianceId) {
        onNotice("请先在右侧加入一件家电，再直接点击户型确定摆放位置。", true);
        return;
      }
      const destination = project.design.rooms.find((room) => pointInRoom(point, room));
      if (!destination) {
        onNotice("这个位置不在已确认的房间范围内，请点到一个房间内部。", true);
        return;
      }
      const appliances = project.design.appliances.map((item) => item.id === applianceId ? { ...item, x: point.x, y: point.y, roomId: destination.id, placementMode: "manual" as const, placementConfidence: undefined, placementNote: "已由你在户型图中指定位置。", clearanceMm: undefined } : item);
      setSelectedApplianceId(applianceId);
      await onSaveDesign({ appliances, selectedRoomId: destination.id }, `家电已放入${destination.name}，生成时会按真实尺寸和当前位置呈现。`);
      return;
    }
    if (mode !== "walls") return;
    if (wallOperation === "remove" && !nonBearingConfirmed) {
      onNotice("删除墙体前必须确认已由物业、原始结构图或专业人员核实为非承重墙。", true);
      return;
    }
    if (!wallStart) {
      setWallStart(point);
      onNotice("已确定起点，请再点击一次确定墙体终点。");
      return;
    }
    let rooms = project.design.rooms;
    let appliances = project.design.appliances;
    let start = wallStart;
    let end = point;
    let affectedRoomIds: string[] = selectedRoom ? [selectedRoom.id] : [];
    let label = selectedRoom?.name || "当前空间";
    if (wallOperation === "add") {
      if (!selectedRoom) { setWallStart(null); onNotice("请先选择需要新增隔墙的房间。", true); return; }
      const result = partitionRoom(selectedRoom, appliances, wallStart, point);
      if ("error" in result) { setWallStart(null); onNotice(result.error, true); return; }
      start = result.start; end = result.end; appliances = result.appliances;
      rooms = project.design.rooms.flatMap((room) => room.id === selectedRoom.id ? result.rooms : [room]);
      affectedRoomIds = result.rooms.map((room) => room.id);
      label = `${selectedRoom.name}新增隔墙`;
    } else {
      const result = snapSharedWallRemoval(project.design.rooms, wallStart, point);
      if ("error" in result) { setWallStart(null); onNotice(result.error, true); return; }
      start = result.start; end = result.end; affectedRoomIds = result.affectedRoomIds; label = result.label;
    }
    const edit: WallEdit = {
      id: crypto.randomUUID(),
      operation: wallOperation,
      x1: start.x,
      y1: start.y,
      x2: end.x,
      y2: end.y,
      thicknessMm: 120,
      structuralStatus: wallOperation === "remove" ? "non_bearing_confirmed" : "unknown",
      roomsBefore: project.design.rooms,
      appliancesBefore: project.design.appliances,
      affectedRoomIds,
      label,
    };
    setWallStart(null);
    const selectedRoomId = wallOperation === "add" ? affectedRoomIds[0] : selectedRoom?.id;
    await onSaveDesign({ wallEdits: [...project.design.wallEdits, edit], rooms, appliances, selectedRoomId }, wallOperation === "add" ? "隔墙已贴合房间边界并拆分为两个真实轮廓；家电归属已同步，请逐个核对新空间用途。" : "已沿两个房间的共用内墙记录拆除意向；原房间用途和异形轮廓保持不变。" );
  }

  function editPoint(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100)), y: Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100)) };
  }

  function startEditArea(event: PointerEvent<HTMLDivElement>) {
    if (!editAsset) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = editPoint(event);
    setEditStart(point);
    setEditRect({ ...point, width: 0, height: 0 });
  }

  function moveEditArea(event: PointerEvent<HTMLDivElement>) {
    if (!editStart || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const point = editPoint(event);
    setEditRect({ x: Math.min(editStart.x, point.x), y: Math.min(editStart.y, point.y), width: Math.abs(point.x - editStart.x), height: Math.abs(point.y - editStart.y) });
  }

  function finishEditArea(event: PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setEditStart(null);
  }

  async function submitLocalEdit() {
    if (localEditUploadRef.current || busy || project.status === "generating") return;
    if (!editAsset || !editRect || editRect.width < 2 || editRect.height < 2 || editInstruction.trim().length < 3) { onNotice("请先在图片上圈出区域，并填写具体修改要求。", true); return; }
    onNotice("正在修改圈选区域；圈外内容会用原图像素锁定…");
    localEditUploadRef.current = true; setLocalEditUploading(true);
    try {
      const metadata = await fetch(`/api/projects/${project.id}/edit?assetId=${encodeURIComponent(editAsset.id)}`, { headers: { "x-project-token": project.accessToken } });
      const dimensions = await metadata.json() as { width?: number; height?: number; message?: string };
      if (!metadata.ok || !dimensions.width || !dimensions.height) throw new Error(dimensions.message || "无法读取原图尺寸，请刷新方案后重试。");
      const canvas = document.createElement("canvas"); canvas.width = dimensions.width; canvas.height = dimensions.height;
      const context = canvas.getContext("2d"); if (!context) throw new Error("浏览器无法创建局部蒙版。");
      context.fillStyle = "#000"; context.fillRect(0, 0, canvas.width, canvas.height); context.clearRect(editRect.x / 100 * canvas.width, editRect.y / 100 * canvas.height, editRect.width / 100 * canvas.width, editRect.height / 100 * canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png")); if (!blob) throw new Error("无法生成局部蒙版。");
      const form = new FormData(); form.set("assetId", editAsset.id); form.set("instruction", editInstruction.trim()); form.set("mask", new File([blob], "mask.png", { type: "image/png" })); if (editReferenceAssetId) form.set("referenceAssetId", editReferenceAssetId);
      const body = await uploadLocalEdit(project, form, ({ phase }) => onNotice(phase === "prepare" ? "正在检查局部蒙版…" : phase === "transfer" ? "正在安全上传局部蒙版…" : "正在保存局部修改任务…"));
      onProject(body.project); setEditRect(null); setEditInstruction(""); setEditReferenceAssetId(""); onNotice(body.job ? "局部修改已排队，可以离开页面；稍后打开方案查看结果。" : "局部修改已保存；圈选范围之外保持原图不变。");
    } catch (error) { const message = error instanceof Error ? error.message : "局部修改失败。"; onNotice(/[\u3400-\u9fff]/.test(message) ? t(message) : uploadErrorMessage(error, locale), true); }
    finally { localEditUploadRef.current = false; setLocalEditUploading(false); }
  }


  return (
    <Localized><section className="consumer-studio" aria-busy={localEditUploading}>
      <div className="consumer-toolbar">
        <div className="consumer-tabs" role="tablist" aria-label="户型交互工具">
          {activeStep === 0 && <><button role="tab" aria-selected={mode === "rooms"} className={mode === "rooms" ? "active" : ""} onClick={() => setMode("rooms")}>房间核对</button>
          <button role="tab" aria-selected={mode === "appliances"} className={mode === "appliances" ? "active" : ""} onClick={() => setMode("appliances")} disabled={!selectedRoom}>家电家具</button>
          <button role="tab" aria-selected={mode === "walls"} className={mode === "walls" ? "active" : ""} onClick={() => setMode("walls")} disabled={!selectedRoom}>墙体调整</button></>}
          {activeStep === 1 && <a className="workflow-mode-label" href="#step-settings">打开需求填写 <span aria-hidden="true">↓</span></a>}
          {activeStep === 2 && <a className="workflow-mode-label" href="#style-settings">打开风格设置 <span aria-hidden="true">↓</span></a>}
          {activeStep === 3 && <span className="workflow-mode-label">生成前核对 · 锁定同一套空间</span>}
          {activeStep === 4 && <label className="edit-room-switch"><span>修改房间</span><select value={selectedRoom?.id || ""} onChange={(event) => void selectRoom(event.target.value)}>{project.design.rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}</select></label>}
        </div>
        <div className="consumer-file"><span><span translate="no">{source?.filename}</span>{!source && "尚未上传户型资料"}{hasCadOriginal ? " · 已含CAD原件" : ""}</span>{activeStep === 3 && <button className={mode === "pricing" ? "active" : ""} onClick={() => { setMode(mode === "pricing" ? "generation" : "pricing"); void fetch("/api/metrics", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "pricing_view", projectId: project.id }) }); }}>{mode === "pricing" ? "返回生成" : "价格方案"}</button>}</div>
      </div>

      {mode !== "pricing" && <div className="consumer-grid">
        <div className="consumer-surface-column">
        {mode !== "edits" && mode !== "context" && <div className="surface-view-switch" role="tablist" aria-label="户型视图">
          <button role="tab" aria-selected={surfaceView === "plan"} className={surfaceView === "plan" ? "active" : ""} onClick={() => setSurfaceView("plan")}>2D 户型</button>
          <button role="tab" aria-selected={surfaceView === "box"} className={surfaceView === "box" ? "active" : ""} onClick={() => setSurfaceView("box")} disabled={!project.design.rooms.length}>3D 空间预览</button>
          <span>{project.design.rooms.length ? `${project.design.rooms.length} ${locale === "en" ? "rooms" : "个空间"} · ${format(sceneGraph.width, "metres")} × ${format(sceneGraph.depth, "metres")} · ${locale === "en" ? "height" : "层高"} ${format(project.height, "metres")}` : "识别房间后自动建模"}</span>
        </div>}
        {mode === "edits" ? <div className="interactive-plan edit-plan" onPointerDown={startEditArea} onPointerMove={moveEditArea} onPointerUp={finishEditArea}>
          {editAsset ? <img src={editAsset.url} alt="待局部修改的效果图" /> : <div className="plan-paper">先选择一个有生成结果的房间，再在这里圈选要修改的位置。</div>}
          {editRect && <span className="edit-selection" style={{ left: `${editRect.x}%`, top: `${editRect.y}%`, width: `${editRect.width}%`, height: `${editRect.height}%` }} />}
          <span className="surface-hint">{editStart ? "拖动到另一角后松开" : "在效果图上按住并拖动，圈出要修改的区域"}</span>
        </div> : surfaceView === "box" ? <Suspense fallback={<div className="box-scene-shell panel-empty">正在载入 3D 体块…</div>}><BoxSceneStudio graph={sceneGraph} selectedObjectId={selectedApplianceId} onSelectObject={(id) => { if (project.design.appliances.some((item) => item.id === id)) setSelectedApplianceId(id); }} onMoveObject={(id, point) => void moveApplianceInScene(id, point)} onNotice={onNotice} /></Suspense> : <div className={`interactive-plan mode-${mode}`} onClick={handlePlanClick}>
          {source?.mimeType.startsWith("image/") ? <img src={source.url} alt="可交互户型图" /> : source?.mimeType === "application/pdf" ? <object data={source.url} type="application/pdf" aria-label="可交互户型 PDF" /> : <div className="plan-paper"><strong>{source ? "CAD 交互图层已建立" : "上传户型资料后自动建立交互图层"}</strong><p>{source ? "DWG/DXF 原文件已保存；补充 PDF 或户型截图可获得准确底图和自动房间识别。" : "房间、家电和墙体都会直接叠加在这张图上。"}</p></div>}
          {source && project.design.rooms.map((room) => { const displayRoom = roomDraft?.id === room.id ? roomDraft : room; const outline = getRoomOutline(displayRoom); const clipPath = `polygon(${outline.map((point) => `${(point.x - displayRoom.x) / displayRoom.width * 100}% ${(point.y - displayRoom.y) / displayRoom.height * 100}%`).join(",")})`; return <button
            type="button"
            key={room.id}
            data-room-id={room.id}
            className={`room-zone ${room.id === selectedRoom?.id ? "selected" : ""} ${roomNeedsReview(room) ? "unreviewed" : ""}`}
            style={{ left: `${displayRoom.x}%`, top: `${displayRoom.y}%`, width: `${displayRoom.width}%`, height: `${displayRoom.height}%`, clipPath }}
            onPointerDown={(event) => startRoomGesture(event, room, "move")}
            onPointerMove={adjustRoomGesture}
            onPointerUp={finishRoomGesture}
            aria-disabled={mode === "context"}
            onClick={(event) => { event.stopPropagation(); if (suppressRoomClickRef.current) { suppressRoomClickRef.current = false; return; } if (mode === "rooms" || mode === "appliances" || mode === "generation") void selectRoom(room.id); }}
          ><span>{room.name}{roomNeedsReview(room) ? " · 待确认" : ""}</span>{room.id === selectedRoom?.id && mode === "rooms" && <i className="room-resize-handle" aria-hidden="true" onPointerDown={(event) => startRoomGesture(event, room, "resize")} />}</button>; })}
          {source && <svg className="room-outline-layer" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="房间异形轮廓与门窗">
            {project.design.rooms.flatMap((room) => (room.openings || []).map((opening) => { const line = openingPlanLine(room, opening); return <line key={opening.id} x1={line.start.x} y1={line.start.y} x2={line.end.x} y2={line.end.y} className={`plan-opening ${opening.kind}`} />; }))}
            {selectedRoom && mode === "rooms" && <polygon points={getRoomOutline(roomDraft?.id === selectedRoom.id ? roomDraft : selectedRoom).map((point) => `${point.x},${point.y}`).join(" ")} className="selected-room-outline" />}
            {selectedRoom && mode === "rooms" && getRoomOutline(roomDraft?.id === selectedRoom.id ? roomDraft : selectedRoom).map((point, index) => <circle key={`${selectedRoom.id}-${index}`} cx={point.x} cy={point.y} r="1.15" className="room-vertex" onPointerDown={(event) => startVertexGesture(event, selectedRoom, index)} onPointerMove={moveVertexGesture} onPointerUp={finishVertexGesture} />)}
          </svg>}
          {project.design.wallEdits.map((wall) => <svg className="wall-layer" viewBox="0 0 100 100" preserveAspectRatio="none" key={wall.id}><line x1={wall.x1} y1={wall.y1} x2={wall.x2} y2={wall.y2} className={wall.operation} /></svg>)}
          {wallStart && <span className="wall-start" style={{ left: `${wallStart.x}%`, top: `${wallStart.y}%` }} />}
          {source && mode !== "context" && <svg className="appliance-footprint-layer" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="家电家具真实占地范围">
            {sceneGraph.objects.filter((item) => item.editable).map((item) => {
              const corners = objectFootprint(item).map((point) => scenePointToPlanPoint(point, sceneGraph));
              return <g key={item.id} className={item.id === selectedApplianceId ? "selected" : ""}>
                <polygon points={corners.map((point) => `${point.x},${point.y}`).join(" ")} />
                <line x1={corners[0].x} y1={corners[0].y} x2={corners[1].x} y2={corners[1].y} />
              </g>;
            })}
          </svg>}
          {source && mode !== "context" && project.design.appliances.map((item) => <button type="button" key={item.id} tabIndex={mode === "appliances" ? 0 : -1} aria-label={`${locale === "en" ? "Select" : "选择"} ${item.name}, ${format(item.widthMm, "millimetres")} × ${format(item.depthMm, "millimetres")}, ${item.rotation}°`} title={`${item.name} ${format(item.widthMm, "millimetres")} × ${format(item.depthMm, "millimetres")}, ${item.rotation}°`} className={`appliance-pin ${item.id === selectedApplianceId ? "selected" : ""}`} style={{ left: `${item.x}%`, top: `${item.y}%` }} onClick={(event) => { event.stopPropagation(); setSelectedApplianceId(item.id); if (item.roomId !== selectedRoom?.id) void selectRoom(item.roomId); }}><span>{item.name}</span></button>)}
          <span className="surface-hint">{!source ? "先上传户型资料" : mode === "context" ? activeStep === 1 ? "户型保持不变；请在右侧填写居住需求" : "户型保持不变；请在右侧选择风格与材质" : mode === "generation" ? "点击不同房间核对本套方案的空间覆盖" : mode === "rooms" ? project.design.rooms.length ? "每一个色块都是独立房间；点击名称逐个核对" : "自动识别或手动添加第一个房间" : mode === "appliances" ? "选择家电后，直接点击户型确定位置" : wallStart ? "再点一下确定墙体终点" : "直接在户型上点击墙体起点和终点"}</span>
        </div>}
        </div>

        <div className="consumer-panel">
          {mode === "rooms" && <>
            <p className="eyebrow">房间核对</p><h3>{selectedRoom?.name || "还没有房间"}</h3>
            <p className="panel-lead">{selectedRoom ? roomNeedsReview(selectedRoom) ? "核对名称和范围，再确认这个房间。" : "这个房间已经确认，可以继续核对其他空间。" : "选择一种房间，添加后拖到图上的对应位置。"}</p>
            {project.design.geometry && <form className="plan-geometry-card" onSubmit={calibratePlanGeometry}><div><span>图纸总尺寸</span><strong>{format(project.design.geometry.planWidthMm / 1000, "metres")} × {format(project.design.geometry.planDepthMm / 1000, "metres")}</strong><small>{project.design.geometry.dimensionSource === "drawing" ? "从尺寸标注读取" : project.design.geometry.dimensionSource === "manual" ? "已人工确认" : "根据面积估算"} · {locale === "en" ? "height" : "层高"} {format(project.height, "metres")}</small></div><details><summary>修正总尺寸</summary><label>{locale === "en" ? "Plan width" : "总宽"} / {unit("planMillimetres")}<MeasurementInput name="planWidthMm" kind="planMillimetres" label={locale === "en" ? "Plan width" : "总宽"} min={1000} max={100000} defaultValue={project.design.geometry.planWidthMm} required /></label><label>{locale === "en" ? "Plan depth" : "总深"} / {unit("planMillimetres")}<MeasurementInput name="planDepthMm" kind="planMillimetres" label={locale === "en" ? "Plan depth" : "总深"} min={1000} max={100000} defaultValue={project.design.geometry.planDepthMm} required /></label><button disabled={busy}>保存尺寸</button></details></form>}
            {!roomCoverage.complete && <div className="missing-room-card"><strong>还缺 {roomCoverage.missingLabels.length} 类居住功能</strong><div>{roomCoverage.missingLabels.map((label) => <span key={label}>{label}</span>)}</div><small>同一房间可兼多种功能；按真实隔墙标注，不必拆分开放区域。</small></div>}
            {sceneIssues.length > 0 && <div className={sceneIssues.some((issue) => issue.severity === "block") ? "placement-warning scene-blocked" : "placement-warning"}><strong>{sceneIssues.some((issue) => issue.severity === "block") ? "生成前需要处理" : "空间校验提醒"}</strong>{sceneIssues.slice(0, 5).map((issue) => <span translate="no" key={`${issue.code}-${issue.message}`}>{sceneIssueCopy(issue, locale, system)}</span>)}</div>}
            {project.design.rooms.length > 0 && <div className="room-index-list" aria-label="已标注房间"><div><strong>已标注 {project.design.rooms.length} 个空间</strong><small>同类房间也会分别保存</small></div>{project.design.rooms.map((room, index) => <button type="button" className={room.id === selectedRoom?.id ? "active" : ""} key={room.id} onClick={() => void selectRoom(room.id)}><i>{index + 1}</i><span>{room.name}<small>{roomKindOptions.find(([value]) => value === room.kind)?.[1] || "其他空间"}</small></span></button>)}</div>}
            <div className="room-actions room-add-actions"><label><span>缺少哪个房间？</span><select value={newRoomKind} onChange={(event) => setNewRoomKind(event.target.value)}>{roomKindOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><button onClick={() => void addRoom()} disabled={!source || busy || addingRoom}>{addingRoom ? "正在添加…" : "添加到户型"}</button>{source && <button onClick={() => void onAnalyze()} disabled={busy || addingRoom || !sourceCanAnalyze}>让 AI 重新识别</button>}</div>
            {roomActionMessage && <div className="room-action-message" role="status" aria-live="polite">{roomActionMessage}</div>}
            {source?.mimeType === "image/svg+xml" && <div className="placement-warning">当前显示的是 DXF 线稿预览：可以直接确认候选空间和校准边界，但自动识别与效果图生成需要再上传同一户型的 JPG、PNG、WebP 或 PDF 底图。</div>}
            {selectedRoom && <form key={`${project.id}-${selectedRoom.id}`} className="room-calibration" onChange={() => { unsavedRoomId.current = selectedRoom.id; }} onSubmit={calibrateRoom}>
              <label><span>房间名称</span><input name="roomName" defaultValue={selectedRoom.name} aria-label="房间名称" /></label>
              <label><span>房间用途</span><select name="roomKind" defaultValue={selectedRoom.kind || "room"} aria-label="房间用途">{!roomKindOptions.some(([value]) => value === selectedRoom.kind) && <option value={selectedRoom.kind}>{selectedRoom.kind}</option>}{roomKindOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <div className="room-dimension-summary"><span>估算净尺寸</span><strong>{format(sceneGraph.rooms.find((room) => room.id === selectedRoom.id)?.width || 0, "metres")} × {format(sceneGraph.rooms.find((room) => room.id === selectedRoom.id)?.depth || 0, "metres")}</strong><small>用于体块和家具尺度校验，施工前仍需现场复尺</small></div>
              <details><summary>精确微调房间范围</summary><small>{locale === "en" ? "These are percentages of the plan, not feet or metres." : "这些数值是底图百分比，不是米或英尺。"}</small><div><label>{locale === "en" ? "From left / %" : "距离左边 / %"}<input name="x" type="number" min="0" max="95" step="0.1" defaultValue={selectedRoom.x} /></label><label>{locale === "en" ? "From top / %" : "距离顶部 / %"}<input name="y" type="number" min="0" max="95" step="0.1" defaultValue={selectedRoom.y} /></label></div><div><label>{locale === "en" ? "Width / %" : "横向大小 / %"}<input name="width" type="number" min="5" max="100" step="0.1" defaultValue={selectedRoom.width} /></label><label>{locale === "en" ? "Depth / %" : "纵向大小 / %"}<input name="height" type="number" min="5" max="100" step="0.1" defaultValue={selectedRoom.height} /></label></div></details>
              <details><summary>门窗与结构约束</summary><div><label>房间形状<input name="shape" defaultValue={selectedRoom.shape || ""} placeholder="矩形、L形、刀把形…" /></label><label>长短边比例<input name="aspectRatio" type="number" min="0.2" max="8" step="0.1" defaultValue={selectedRoom.aspectRatio || 1} /></label></div><label>门洞位置<input name="doors" defaultValue={selectedRoom.doors?.join("；") || ""} placeholder="下墙偏左；右墙中部" /></label><label>窗洞位置<input name="windows" defaultValue={selectedRoom.windows?.join("；") || ""} placeholder="上墙大窗；左墙小窗" /></label><label>不可改变的结构<textarea name="geometryNotes" defaultValue={selectedRoom.geometryNotes || ""} placeholder="凹角、柱体、开放口、阳台关系等" /></label></details>
              <div className="room-form-actions"><button disabled={busy}>{roomNeedsReview(selectedRoom) ? "确认这个房间" : "保存房间"}</button><button type="button" className="danger-text" onClick={() => void removeRoom(selectedRoom.id)}>删除房间</button></div>
            </form>}
            {selectedRoom && <details className="advanced-openings"><summary>精确门窗</summary><form className="opening-editor" onSubmit={addOpening}>
              <div><strong>精确门窗</strong><small>墙边按轮廓点顺时针编号；拖动图上的圆点可修正异形轮廓。</small></div>
              <div className="opening-fields"><select name="openingKind" defaultValue="door" aria-label="门窗类型"><option value="door">门</option><option value="window">窗</option></select><select name="edgeIndex" defaultValue="0" aria-label="所在墙边">{getRoomOutline(selectedRoom).map((_, index) => <option key={index} value={index}>墙边 {index + 1}</option>)}</select><label>位置<input name="offset" type="number" min="5" max="95" defaultValue="50" />%</label><label>{locale === "en" ? "Width" : "宽度"} / {unit("millimetres")}<MeasurementInput name="openingWidth" kind="millimetres" label={locale === "en" ? "Opening width" : "门窗宽度"} min={450} max={6000} defaultValue={900} required /></label><label>{locale === "en" ? "Sill" : "窗台"} / {unit("millimetres")}<MeasurementInput name="sillHeight" kind="millimetres" label={locale === "en" ? "Sill height" : "窗台高度"} min={0} max={2500} defaultValue={900} required /></label><button disabled={busy}>添加到墙边</button></div>
              {(selectedRoom.openings || []).length > 0 && <div className="opening-list">{(selectedRoom.openings || []).map((opening) => <span key={opening.id}><b>{opening.kind === "door" ? "门" : "窗"}</b>墙边 {opening.edgeIndex + 1} · {format(opening.widthMm, "millimetres")}<button type="button" onClick={() => void removeOpening(opening.id)}>删除</button></span>)}</div>}
            </form></details>}
          </>}
          {mode === "context" && <div className="workflow-context-card">
            <span className="eyebrow">{activeStep === 1 ? "02 / 居住需求" : "03 / 风格方案"}</span>
            <h3>{activeStep === 1 ? "这一阶段只整理生活需求" : "这一阶段只确定视觉方向"}</h3>
            <p>{activeStep === 1 ? "户型和房间标注已经保留，不会在这里反复出现编辑表单。请在右侧填写家庭成员、预算和生活重点。" : "户型结构会保持不动。请在右侧选择风格、材质与光线，生成阶段会把它们统一应用到所有房间。"}</p>
            <div className="context-summary"><span>已识别空间<strong>{project.design.rooms.length} 个</strong></span><span>当前层高<strong>{format(project.height, "metres")}</strong></span><span>{activeStep === 1 ? "已填需求" : "当前风格"}<strong>{activeStep === 1 ? `${project.design.requirements.priorities.length} 项重点` : designStyles.find((style) => style.key === project.styleKey)?.name || "待选择"}</strong></span></div>
          </div>}
          {mode === "generation" && <>
            <p className="eyebrow">生成效果图</p><h3>确认无误后开始生成</h3>
            <p>点击左侧户型中的房间，确认卧室、卫生间等同类房间都已分别标注。</p>
            <div className="generation-room-summary">{project.design.rooms.map((room, index) => <button type="button" key={room.id} className={room.id === selectedRoom?.id ? "active" : ""} onClick={() => void selectRoom(room.id)}><i>{index + 1}</i>{room.name}</button>)}</div>
            <div className="generation-checklist" role="status" aria-label="生成前核对"><div><strong>生成前核对</strong><span>{generationChecklist.filter((item) => item.ready).length} / {generationChecklist.length} 已完成</span></div><ol>{generationChecklist.map((item) => <li key={item.label} className={item.ready ? "ready" : "pending"}><i aria-hidden="true">{item.ready ? "✓" : "·"}</i><span><b>{item.label}</b><small>{item.detail}</small></span></li>)}</ol></div>
            <div className={structureCurrent ? "structure-lock-card locked" : "structure-lock-card"}><div><span>{structureCurrent ? "户型和家具位置已确认" : project.design.structureLock ? "位置有过修改，请重新确认" : "最后确认一次"}</span><strong>{structureCurrent ? "后续图片会保持一致" : "确认房间、门窗和家具都在正确位置"}</strong><small>{structureCurrent && project.design.structureLock ? `${project.design.structureLock.roomCount} 个房间、${project.design.structureLock.applianceCount} 件指定物品已固定` : "确认后，每张效果图都会沿用同一套房间和家具位置。"}</small></div><button type="button" disabled={busy || !roomCoverage.complete || sceneIssues.some((issue) => issue.severity === "block")} onClick={() => void lockStructure()}>{project.design.structureLock ? "重新确认" : "确认户型和家具位置"}</button>{project.design.structureLock && <details><summary>查看将生成哪些图片</summary>{project.design.structureLock.cameraPlan.map((shot) => <span key={shot.id}>{shot.sequence}. {shot.roomName} · {shot.view}</span>)}</details>}</div>
            <button className="primary-button room-generate" disabled={!canGenerate || busy || !structureCurrent} onClick={() => void onGenerate()}><span>{project.status === "failed" ? "重新生成全屋方案" : project.latestGenerationId ? "生成一套新的全屋方案" : "生成全屋标准方案"}</span></button>
            <small className="generation-standard-note">共享空间沿用同一真实轮廓，可安排多个功能视角；确认位置后查看具体机位，独立餐厅才增加餐厅机位。</small>
          </>}
          {mode === "appliances" && <>
            <p className="eyebrow">放入 {selectedRoom?.name}</p><h3>加入已购买的家电</h3>
            <p>户型上的色块按图纸比例表示真实占地；上方文字只是可点击的名称标签，白线标记物品朝向基准边。</p>
            {sceneIssues.length > 0 && <div className="placement-warning" role="status"><strong>当前空间校验</strong>{sceneIssues.map((issue) => <span translate="no" key={`${issue.code}-${issue.message}`}>{sceneIssueCopy(issue, locale, system)}</span>)}</div>}
            <form className="appliance-form" onSubmit={uploadAppliance} aria-busy={referenceUploading}>
              <input name="name" aria-label="产品名称" placeholder="名称，如：双开门冰箱" required />
              <select name="category" aria-label="产品类别" defaultValue="家电"><option>家电</option><option>家具</option><option>灯具</option><option>洁具</option></select>
              <div className="dimension-row"><MeasurementInput name="widthMm" kind="millimetres" label={locale === "en" ? "Width" : "宽"} min={1} max={10000} required /><MeasurementInput name="depthMm" kind="millimetres" label={locale === "en" ? "Depth" : "深"} min={1} max={10000} required /><MeasurementInput name="heightMm" kind="millimetres" label={locale === "en" ? "Height" : "高"} min={1} max={10000} required /></div>
              <label className="reference-file"><input name="file" type="file" accept="image/jpeg,image/png,image/webp" required disabled={referenceUploading} /><span>上传产品图片</span></label>
              <small>{locale === "en" ? "JPG, PNG or WebP · up to 8 MB" : "JPG、PNG 或 WebP · 不超过 8MB"}</small>
              <button className="primary-button" disabled={busy || referenceUploading}><span>{referenceUploading ? (locale === "en" ? "Uploading…" : "正在上传…") : "上传并自动落位"}</span></button>
            </form>
            <p>系统会先根据真实尺寸、房间墙边、门窗和已有物品自动安排位置与方向；你也可以在户型图或三维场景中继续微调。</p>
            {clearanceWarnings.length > 0 && <div className="placement-warning">{clearanceWarnings.join("；")}。请核对开门和通行空间。</div>}
            <div className="placement-list">{roomAppliances.map((item) => <article key={item.id} className={item.id === selectedApplianceId ? "selected" : ""} onClick={() => setSelectedApplianceId(item.id)}>
              <strong>{item.name}<em className={item.placementMode === "auto" ? "auto-placement" : item.placementMode === "manual" ? "manual-placement" : "legacy-placement"}>{item.placementMode === "auto" ? "自动落位" : item.placementMode === "manual" ? "已手调" : "待确认"}</em></strong>
              <small>{format(item.widthMm, "millimetres")} × {format(item.depthMm, "millimetres")} × {format(item.heightMm, "millimetres")} · {locale === "en" ? "rotation" : "旋转"} {item.rotation}°{item.clearanceMm ? ` · ${locale === "en" ? "clearance" : "预留约"} ${format(item.clearanceMm, "millimetres")}` : ""}</small>
              {item.placementNote && <p>{item.placementNote}</p>}
              <div className="placement-actions"><button type="button" aria-label={`${item.name}向左移动`} onClick={() => void moveAppliance(item.id, -2, 0)}>←</button><button type="button" aria-label={`${item.name}向上移动`} onClick={() => void moveAppliance(item.id, 0, -2)}>↑</button><button type="button" aria-label={`${item.name}向下移动`} onClick={() => void moveAppliance(item.id, 0, 2)}>↓</button><button type="button" aria-label={`${item.name}向右移动`} onClick={() => void moveAppliance(item.id, 2, 0)}>→</button><button type="button" aria-label={`${item.name}旋转九十度`} onClick={() => void rotateAppliance(item.id)}>旋转</button><button type="button" aria-label={`${item.name}重新自动落位`} onClick={() => void autoPlaceExisting(item.id)}>重新自动摆放</button></div>
              <details className="appliance-edit"><summary>修改资料或更换房间</summary><form onSubmit={(event) => void editAppliance(event, item.id)}>
                <input name="name" defaultValue={item.name} aria-label="物品名称" required />
                <select name="category" defaultValue={item.category} aria-label="物品类别"><option>家电</option><option>家具</option><option>灯具</option><option>洁具</option></select>
                <select name="roomId" defaultValue={item.roomId} aria-label="摆放房间">{project.design.rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}</select>
                <div className="dimension-row"><MeasurementInput name="widthMm" kind="millimetres" label={locale === "en" ? "Width" : "宽"} min={1} max={10000} defaultValue={item.widthMm} required /><MeasurementInput name="depthMm" kind="millimetres" label={locale === "en" ? "Depth" : "深"} min={1} max={10000} defaultValue={item.depthMm} required /><MeasurementInput name="heightMm" kind="millimetres" label={locale === "en" ? "Height" : "高"} min={1} max={10000} defaultValue={item.heightMm} required /></div>
                <small>保存后会按新尺寸和目标房间重新寻找安全位置；如果放不下，不会改变原数据。</small>
                <div className="appliance-edit-actions"><button type="submit" disabled={busy}>保存并重新落位</button><button type="button" className="danger-text" disabled={busy} onClick={() => void deleteAppliance(item.id, item.name)}>删除物品</button></div>
              </form></details>
            </article>)}</div>
          </>}
          {mode === "walls" && <>
            <p className="eyebrow">空间拆改模拟</p><h3>在户型上标记墙体</h3>
            <div className="wall-tools"><button className={wallOperation === "add" ? "active" : ""} onClick={() => { setWallOperation("add"); setWallStart(null); }}>新增隔墙</button><button className={wallOperation === "remove" ? "active danger" : ""} onClick={() => { setWallOperation("remove"); setWallStart(null); }}>拆除墙体</button></div>
            <p>{wallOperation === "add" ? "先选中要划分的房间，再从一面墙画到另一面墙；端点会自动贴到真实轮廓。" : "沿两个房间之间的共用内墙画线；系统不会允许标记外墙。这里记录的是设计意向，不是施工许可。"}</p>
            <div className="wall-legend"><span><i className="add" />绿色实线：新增</span><span><i className="remove" />红色虚线：拆除意向</span></div>
            {wallStart && <button className="cancel-wall" onClick={() => setWallStart(null)}>取消当前起点</button>}
            {wallOperation === "remove" && <label className="safety-check"><input type="checkbox" checked={nonBearingConfirmed} onChange={(event) => setNonBearingConfirmed(event.target.checked)} />我已通过物业、原始结构图或专业人员确认目标墙体不是承重墙、剪力墙，也不包含不可迁移管线。</label>}
            <div className="wall-history">{[...project.design.wallEdits].reverse().map((wall, reverseIndex) => <div key={wall.id}><span><b>{wall.operation === "add" ? "新增隔墙" : "拆除非承重墙"}</b><small>{wall.label || "已校准到户型墙线"}{reverseIndex > 0 ? " · 撤销时会同时撤销之后的调整" : ""}</small></span><button onClick={() => void undoWallEdit(wall.id)}>撤销</button></div>)}</div>
          </>}
          {mode === "edits" && <>
            <p className="eyebrow">{selectedRoom?.name} · 局部修改</p><h3>直接在效果图上圈选</h3>
            <div className="edit-controls">
              <select aria-label="选择要修改的效果图" disabled={localEditUploading || project.status === "generating"} value={editAsset?.id || ""} onChange={(event) => { setEditAssetId(event.target.value); setEditRect(null); }}>{roomHistory.map((asset: ProjectAsset) => <option key={asset.id} value={asset.id}>{asset.angle} · {new Date(asset.createdAt).toLocaleString(dateLocale)}</option>)}</select>
              <select aria-label="选择产品参考图" disabled={localEditUploading || project.status === "generating"} value={editReferenceAssetId} onChange={(event) => setEditReferenceAssetId(event.target.value)}><option value="">不使用产品参考图</option>{roomAppliances.filter((item) => item.assetId).map((item) => <option key={item.id} value={item.assetId || ""}>使用参考图：{item.name}</option>)}</select>
              <textarea aria-label="局部修改要求" disabled={localEditUploading || project.status === "generating"} maxLength={600} value={editInstruction} onChange={(event) => setEditInstruction(event.target.value)} placeholder="例如：把圈选区域替换成我上传的银色双开门冰箱，尺寸和位置合理。" />
              <div className="edit-action-row"><button type="button" disabled={localEditUploading || project.status === "generating"} onClick={() => { setEditRect(null); setEditStart(null); }}>重选区域</button><button className="primary-button" disabled={busy || localEditUploading || project.status === "generating" || !editAsset || !editRect} onClick={() => void submitLocalEdit()}><span>{localEditUploading ? "正在提交…" : "生成局部修改版本"}</span></button></div>
              <details><summary>局部编辑说明</summary><ul>
                <li>可选产品参考图，用于锁定家具或家电的外观。</li>
                <li>圈选之外使用原图像素重新合成，原版本也会保留。</li>
                <li>每次编辑占用一次生成额度；失败时退回。结果不确定时会先核实。</li>
              </ul></details>
            </div>
            <details className="version-compare"><summary>版本对比</summary><div className="compare-selects">{[0, 1].map((index) => <select key={index} value={compareIds[index]} onChange={(event) => setCompareIds(index === 0 ? [event.target.value, compareIds[1]] : [compareIds[0], event.target.value])}><option value="">选择版本 {index + 1}</option>{roomHistory.map((asset) => <option key={asset.id} value={asset.id}>{asset.angle} · {new Date(asset.createdAt).toLocaleString(dateLocale)}</option>)}</select>)}</div><div className="compare-images">{compareIds.map((id, index) => { const asset = project.assets.find((item) => item.id === id); return asset ? <figure key={id}><img src={asset.url} alt={`对比版本${index + 1}`} loading="lazy" decoding="async" /><figcaption>{asset.angle}</figcaption></figure> : <div className="panel-empty" key={index}>选择一个版本</div>; })}</div></details>
          </>}
        </div>
      </div>}

      {mode === "pricing" && <div className="pricing-section"><PurchasePlans project={project} onNotice={onNotice} /></div>}
    </section></Localized>
  );
}
