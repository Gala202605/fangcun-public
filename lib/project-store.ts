import { ensureSchema, getBindings } from "@/db";
import type { Statement } from "@/lib/runtime/storage";
import type { AppliancePlacement, FangcunProject, FloorplanAssessment, FloorplanGeometry, ProjectDesign, ProjectEntitlement, ProjectEvent, ProjectRequirements, ProjectStatus, RoomZone, StructureLock, WallEdit } from "@/lib/types";

type ProjectRow = {
  id: string;
  access_token: string;
  owner_user_id: string | null;
  title: string;
  city: string;
  area: string;
  height: string;
  width: string;
  style_key: string;
  material: string;
  light: string;
  selected_object: string;
  active_step: number;
  status: ProjectStatus;
  source_asset_id: string | null;
  latest_generation_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

type AssetRow = {
  id: string;
  generation_id: string | null;
  kind: "floorplan" | "generated" | "appliance";
  angle: string | null;
  filename: string;
  mime_type: string;
  size: number;
  created_at: string;
};

type DesignRow = {
  selected_room_id: string;
  rooms: string;
  appliances: string;
  wall_edits: string;
  palette_id: string | null;
  consistency_notes: string;
  geometry: string;
  structure_lock: string;
  floorplan_assessment: string;
  requirements: string;
};

type EntitlementRow = {
  plan_code: string;
  render_credits_total: number;
  render_credits_used: number;
  lifetime: number;
  generation_budget_total: number;
  generation_budget_used: number;
};

type EventRow = {
  id: string;
  kind: string;
  summary: string;
  payload: string;
  created_at: string;
};

const editableFields = new Map([
  ["title", "title"],
  ["city", "city"],
  ["area", "area"],
  ["height", "height"],
  ["width", "width"],
  ["styleKey", "style_key"],
  ["material", "material"],
  ["light", "light"],
  ["selectedObject", "selected_object"],
  ["activeStep", "active_step"],
]);

const emptyRequirements: ProjectRequirements = {
  household: "",
  budget: "",
  priorities: [],
  specialNeeds: "",
  existingItems: "",
};

function safePayload(value: string) {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function safeArray<T>(value: string, fallback: T[]): T[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed as T[] : fallback;
  } catch {
    return fallback;
  }
}

function safeGeometry(value: string): FloorplanGeometry | undefined {
  const raw = safePayload(value);
  const planWidthMm = Number(raw.planWidthMm || 0);
  const planDepthMm = Number(raw.planDepthMm || 0);
  if (planWidthMm < 1000 || planDepthMm < 1000) return undefined;
  return {
    planWidthMm,
    planDepthMm,
    boundsX: Number(raw.boundsX || 0),
    boundsY: Number(raw.boundsY || 0),
    boundsWidth: Number(raw.boundsWidth || 100),
    boundsHeight: Number(raw.boundsHeight || 100),
    dimensionSource: raw.dimensionSource === "drawing" || raw.dimensionSource === "manual" ? raw.dimensionSource : "estimated",
    notes: String(raw.notes || ""),
  };
}

function safeStructureLock(value: string): StructureLock | undefined {
  const raw = safePayload(value);
  if (!raw.fingerprint || !Array.isArray(raw.cameraPlan)) return undefined;
  return raw as unknown as StructureLock;
}

function safeFloorplanAssessment(value: string): FloorplanAssessment | undefined {
  const raw = safePayload(value);
  const supported = ["floorplan", "ceiling_plan", "electrical_plan", "plumbing_plan", "elevation", "rendering", "unknown"];
  if (!supported.includes(String(raw.documentType)) || !raw.sourceAssetId) return undefined;
  return {
    documentType: raw.documentType as FloorplanAssessment["documentType"],
    suitableForRoomExtraction: Boolean(raw.suitableForRoomExtraction),
    confidence: Math.max(0, Math.min(1, Number(raw.confidence) || 0)),
    evidence: Array.isArray(raw.evidence) ? raw.evidence.map(String).map((item) => item.slice(0, 120)).slice(0, 6) : [],
    recommendedAction: String(raw.recommendedAction || "").slice(0, 300),
    sourceAssetId: String(raw.sourceAssetId).slice(0, 80),
    assessedAt: String(raw.assessedAt || "").slice(0, 40),
    manualOverride: Boolean(raw.manualOverride),
  };
}

function sanitizedRooms(value: RoomZone[]) {
  const clamp = (input: unknown, minimum = 0, maximum = 100) => Math.max(minimum, Math.min(maximum, Number(input) || 0));
  return value.slice(0, 30).map((room, index): RoomZone => {
    const x = clamp(room.x); const y = clamp(room.y); const width = clamp(room.width, 1); const height = clamp(room.height, 1);
    const outline = Array.isArray(room.outline) ? room.outline.slice(0, 12).map((point) => ({ x: clamp(point.x), y: clamp(point.y) })) : undefined;
    const openings = Array.isArray(room.openings) ? room.openings.slice(0, 12).map((opening, openingIndex) => ({
      id: String(opening.id || `${room.id}-opening-${openingIndex}`).slice(0, 80),
      kind: opening.kind === "window" ? "window" as const : "door" as const,
      edgeIndex: Math.max(0, Math.min(11, Math.round(Number(opening.edgeIndex) || 0))),
      offset: clamp(opening.offset, .05, .95),
      widthMm: clamp(opening.widthMm, 450, 6000),
      sillHeightMm: clamp(opening.sillHeightMm, 0, 2500),
    })) : undefined;
    return { ...room, id: String(room.id || `room-${index}`).slice(0, 80), name: String(room.name || `房间 ${index + 1}`).slice(0, 64), kind: String(room.kind || "room").slice(0, 30), x, y, width, height,
      shape: String(room.shape || "").slice(0, 80), aspectRatio: clamp(room.aspectRatio, .2, 8), windows: Array.isArray(room.windows) ? room.windows.map(String).map((item) => item.slice(0, 60)).slice(0, 8) : [], doors: Array.isArray(room.doors) ? room.doors.map(String).map((item) => item.slice(0, 60)).slice(0, 8) : [], adjacentTo: Array.isArray(room.adjacentTo) ? room.adjacentTo.map(String).map((item) => item.slice(0, 30)).slice(0, 12) : [], geometryNotes: String(room.geometryNotes || "").slice(0, 300), confidence: clamp(room.confidence, 0, 1), reviewed: Boolean(room.reviewed), outline: outline && outline.length >= 3 ? outline : undefined, openings };
  });
}

export async function addEvent(projectId: string, kind: string, summary: string, payload: Record<string, unknown> = {}) {
  await ensureSchema();
  const { db } = getBindings();
  await db.prepare(
    "INSERT INTO project_events (id, project_id, kind, summary, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(crypto.randomUUID(), projectId, kind, summary, JSON.stringify(payload), new Date().toISOString()).run();
}

export async function createProject(input: { title?: string; city?: string } = {}, ownerUserId?: string) {
  await ensureSchema();
  const { db } = getBindings();
  const id = crypto.randomUUID();
  const accessToken = crypto.randomUUID().replaceAll("-", "");
  const now = new Date().toISOString();
  const title = String(input.title || `我的新家 · ${new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date())}`).slice(0, 80);
  const city = String(input.city || "").slice(0, 40);
  await db.prepare(
    `INSERT INTO projects (id, access_token, owner_user_id, title, city, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, accessToken, ownerUserId || null, title, city, now, now).run();
  await db.batch([
    db.prepare(
      `INSERT INTO project_designs (project_id, selected_room_id, rooms, appliances, wall_edits, requirements, updated_at)
       VALUES (?, '', '[]', '[]', '[]', '{}', ?)`,
    ).bind(id, now),
    db.prepare(
      `INSERT INTO project_entitlements (project_id, plan_code, render_credits_total, render_credits_used, lifetime, updated_at)
       VALUES (?, 'preview', 1, 0, 0, ?)`,
    ).bind(id, now),
    db.prepare(
      `INSERT INTO project_shares (project_id, token, expires_at, revoked_at, created_at)
       VALUES (?, ?, NULL, NULL, ?)`,
    ).bind(id, crypto.randomUUID().replaceAll("-", ""), now),
  ]);
  if (ownerUserId) {
    const allocated = await db.prepare(
      `UPDATE user_entitlements SET project_credits_used = project_credits_used + 1, updated_at = ?
       WHERE user_id = ? AND lifetime = 1 AND project_credits_used < project_credits_total`,
    ).bind(now, ownerUserId).run();
    if (allocated.meta.changes) {
      await db.prepare(
        `UPDATE project_entitlements SET plan_code = 'lifetime_founder', render_credits_total = 1,
         lifetime = 1, generation_budget_total = 8, updated_at = ? WHERE project_id = ?`,
      ).bind(now, id).run();
    }
  }
  await addEvent(id, "created", "创建方寸方案");
  return getProject(id, accessToken, { ownerUserId });
}

export async function getProject(id: string, token: string, options: { share?: boolean; shareToken?: string; ownerUserId?: string } = {}): Promise<FangcunProject | null> {
  await ensureSchema();
  const { db } = getBindings();
  const row = await db.prepare(
    "SELECT * FROM projects WHERE id = ? AND access_token = ? AND deleted_at IS NULL LIMIT 1",
  ).bind(id, token).first<ProjectRow>();
  if (!row) return null;
  if (!options.share && options.ownerUserId) {
    if (row.owner_user_id && row.owner_user_id !== options.ownerUserId) return null;
    if (!row.owner_user_id) {
      await db.prepare("UPDATE projects SET owner_user_id = ? WHERE id = ? AND owner_user_id IS NULL")
        .bind(options.ownerUserId, id).run();
    }
  }

  const assetResult = await db.prepare(
    "SELECT id, generation_id, kind, angle, filename, mime_type, size, created_at FROM assets WHERE project_id = ? ORDER BY created_at ASC",
  ).bind(id).all<AssetRow>();
  const eventResult = await db.prepare(
    "SELECT id, kind, summary, payload, created_at FROM project_events WHERE project_id = ? ORDER BY created_at DESC LIMIT 30",
  ).bind(id).all<EventRow>();
  const generation = row.latest_generation_id
    ? await db.prepare("SELECT error FROM generations WHERE id = ? LIMIT 1").bind(row.latest_generation_id).first<{ error: string | null }>()
    : null;
  const designRow = await db.prepare(
    "SELECT selected_room_id, rooms, appliances, wall_edits, palette_id, consistency_notes, geometry, structure_lock, floorplan_assessment, requirements FROM project_designs WHERE project_id = ? LIMIT 1",
  ).bind(id).first<DesignRow>();
  const entitlementRow = await db.prepare(
    "SELECT plan_code, render_credits_total, render_credits_used, lifetime, generation_budget_total, generation_budget_used FROM project_entitlements WHERE project_id = ? LIMIT 1",
  ).bind(id).first<EntitlementRow>();
  let shareRow = await db.prepare(
    "SELECT token FROM project_shares WHERE project_id = ? AND revoked_at IS NULL LIMIT 1",
  ).bind(id).first<{ token: string }>();
  if (!shareRow) {
    const shareToken = crypto.randomUUID().replaceAll("-", "");
    await db.prepare(
      `INSERT INTO project_shares (project_id, token, expires_at, revoked_at, created_at) VALUES (?, ?, NULL, NULL, ?)
       ON CONFLICT(project_id) DO UPDATE SET token = excluded.token, expires_at = NULL, revoked_at = NULL, created_at = excluded.created_at`,
    ).bind(id, shareToken, new Date().toISOString()).run();
    shareRow = { token: shareToken };
  }
  const design: ProjectDesign = designRow ? {
    selectedRoomId: designRow.selected_room_id,
    rooms: safeArray<RoomZone>(designRow.rooms, []),
    appliances: safeArray<AppliancePlacement>(designRow.appliances, []),
    wallEdits: safeArray<WallEdit>(designRow.wall_edits, []),
    paletteId: designRow.palette_id || row.id,
    consistencyNotes: designRow.consistency_notes || "",
    geometry: safeGeometry(designRow.geometry || "{}"),
    structureLock: safeStructureLock(designRow.structure_lock || "{}"),
    floorplanAssessment: safeFloorplanAssessment(designRow.floorplan_assessment || "{}"),
    requirements: { ...emptyRequirements, ...safePayload(designRow.requirements || "{}") },
  } : { selectedRoomId: "", rooms: [], appliances: [], wallEdits: [], paletteId: row.id, consistencyNotes: "", geometry: undefined, structureLock: undefined, floorplanAssessment: undefined, requirements: emptyRequirements };
  const entitlement: ProjectEntitlement = entitlementRow ? {
    planCode: entitlementRow.plan_code,
    renderCreditsTotal: entitlementRow.render_credits_total,
    renderCreditsUsed: entitlementRow.render_credits_used,
    lifetime: Boolean(entitlementRow.lifetime),
    generationBudgetTotal: entitlementRow.generation_budget_total,
    generationBudgetUsed: entitlementRow.generation_budget_used,
  } : { planCode: "preview", renderCreditsTotal: 1, renderCreditsUsed: 0, lifetime: false, generationBudgetTotal: 1, generationBudgetUsed: 0 };

  const assetToken = options.share ? (options.shareToken || token) : row.access_token;
  return {
    id: row.id,
    accessToken: options.share ? "" : row.access_token,
    title: row.title,
    city: row.city,
    area: row.area,
    height: row.height,
    width: row.width,
    styleKey: row.style_key,
    material: row.material,
    light: row.light,
    selectedObject: row.selected_object,
    activeStep: row.active_step,
    status: row.status,
    sourceAssetId: row.source_asset_id,
    latestGenerationId: row.latest_generation_id,
    generationError: generation?.error || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    assets: (assetResult.results || []).map((asset) => ({
      id: asset.id,
      generationId: asset.generation_id,
      kind: asset.kind,
      angle: asset.angle,
      filename: asset.filename,
      mimeType: asset.mime_type,
      size: asset.size,
      createdAt: asset.created_at,
      url: `/api/assets/${asset.id}?token=${encodeURIComponent(assetToken)}`,
    })),
    events: (eventResult.results || []).map((event): ProjectEvent => ({
      id: event.id,
      kind: event.kind,
      summary: event.summary,
      payload: safePayload(event.payload),
      createdAt: event.created_at,
    })),
    shareUrl: `/share/${shareRow.token}`,
    design,
    entitlement,
  };
}

export async function getProjectByToken(token: string) {
  await ensureSchema();
  const { db } = getBindings();
  const row = await db.prepare(
    `SELECT p.id, p.access_token FROM project_shares s JOIN projects p ON p.id = s.project_id
     WHERE s.token = ? AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?) LIMIT 1`,
  ).bind(token, new Date().toISOString()).first<{ id: string; access_token: string }>();
  return row ? getProject(row.id, row.access_token, { share: true, shareToken: token }) : null;
}

export async function rotateProjectShare(id: string, token: string, ownerUserId?: string) {
  await ensureSchema();
  const { db } = getBindings();
  const exists = await getProject(id, token, { ownerUserId });
  if (!exists) return null;
  const shareToken = crypto.randomUUID().replaceAll("-", "");
  await db.prepare(
    `INSERT INTO project_shares (project_id, token, expires_at, revoked_at, created_at) VALUES (?, ?, NULL, NULL, ?)
     ON CONFLICT(project_id) DO UPDATE SET token = excluded.token, expires_at = NULL, revoked_at = NULL, created_at = excluded.created_at`,
  ).bind(id, shareToken, new Date().toISOString()).run();
  await addEvent(id, "share_rotated", "重新生成分享链接");
  return getProject(id, token);
}

export async function updateProject(id: string, token: string, input: Record<string, unknown>, ownerUserId?: string) {
  await ensureSchema();
  const { db } = getBindings();
  const exists = await getProject(id, token, { ownerUserId });
  if (!exists) return null;

  const assignments: string[] = [];
  const values: unknown[] = [];
  for (const [inputName, column] of editableFields) {
    if (!(inputName in input)) continue;
    const raw = input[inputName];
    const value = inputName === "activeStep"
      ? Math.max(0, Math.min(4, Number(raw) || 0))
      : String(raw ?? "").slice(0, inputName === "title" ? 80 : 40);
    assignments.push(`${column} = ?`);
    values.push(value);
  }
  if (assignments.length) {
    assignments.push("updated_at = ?");
    values.push(new Date().toISOString(), id);
    await db.prepare(`UPDATE projects SET ${assignments.join(", ")} WHERE id = ?`).bind(...values).run();
    await addEvent(id, "saved", "保存方案修改", Object.fromEntries(Object.keys(input).map((key) => [key, input[key]])));
  }
  return getProject(id, token);
}

export async function setProjectStatus(id: string, status: ProjectStatus, generationId?: string | null) {
  await ensureSchema();
  const { db } = getBindings();
  const now = new Date().toISOString();
  await db.prepare(
    "UPDATE projects SET status = ?, latest_generation_id = COALESCE(?, latest_generation_id), updated_at = ? WHERE id = ?",
  ).bind(status, generationId ?? null, now, id).run();
}

export async function saveProjectDesign(id: string, token: string, input: Partial<ProjectDesign>, ownerUserId?: string, transaction?: { before: Statement[]; after: Statement[] }) {
  await ensureSchema();
  const { db } = getBindings();
  const project = await getProject(id, token, { ownerUserId });
  if (!project) return null;
  const rooms = sanitizedRooms(Array.isArray(input.rooms) ? input.rooms : project.design.rooms);
  const appliances = Array.isArray(input.appliances) ? input.appliances.slice(0, 60) : project.design.appliances;
  const wallEdits = Array.isArray(input.wallEdits) ? input.wallEdits.slice(0, 80) : project.design.wallEdits;
  const paletteId = typeof input.paletteId === "string" ? input.paletteId.slice(0, 80) : (project.design.paletteId || id);
  const consistencyNotes = typeof input.consistencyNotes === "string" ? input.consistencyNotes.slice(0, 500) : (project.design.consistencyNotes || "");
  const geometryWasProvided = Object.prototype.hasOwnProperty.call(input, "geometry");
  const rawGeometry = input.geometry && typeof input.geometry === "object" ? input.geometry : geometryWasProvided ? undefined : project.design.geometry;
  const geometry: FloorplanGeometry | undefined = rawGeometry ? {
    planWidthMm: Math.max(0, Math.min(100000, Number(rawGeometry.planWidthMm) || 0)),
    planDepthMm: Math.max(0, Math.min(100000, Number(rawGeometry.planDepthMm) || 0)),
    boundsX: Math.max(0, Math.min(100, Number(rawGeometry.boundsX) || 0)),
    boundsY: Math.max(0, Math.min(100, Number(rawGeometry.boundsY) || 0)),
    boundsWidth: Math.max(1, Math.min(100, Number(rawGeometry.boundsWidth) || 100)),
    boundsHeight: Math.max(1, Math.min(100, Number(rawGeometry.boundsHeight) || 100)),
    dimensionSource: ["drawing", "estimated", "manual"].includes(rawGeometry.dimensionSource) ? rawGeometry.dimensionSource : "estimated",
    notes: String(rawGeometry.notes || "").slice(0, 500),
  } : undefined;
  const structuralChange = ["rooms", "appliances", "wallEdits", "geometry"].some((field) => Object.prototype.hasOwnProperty.call(input, field));
  const structureLock = input.structureLock && typeof input.structureLock === "object" ? input.structureLock : structuralChange ? undefined : project.design.structureLock;
  const floorplanAssessment = input.floorplanAssessment && typeof input.floorplanAssessment === "object"
    ? input.floorplanAssessment
    : project.design.floorplanAssessment;
  const incomingRequirements = input.requirements && typeof input.requirements === "object" ? input.requirements as Partial<ProjectRequirements> : {};
  const requirements: ProjectRequirements = {
    household: String(incomingRequirements.household ?? project.design.requirements.household).slice(0, 120),
    budget: String(incomingRequirements.budget ?? project.design.requirements.budget).slice(0, 80),
    priorities: Array.isArray(incomingRequirements.priorities)
      ? incomingRequirements.priorities.map(String).map((item) => item.slice(0, 40)).slice(0, 12)
      : project.design.requirements.priorities,
    specialNeeds: String(incomingRequirements.specialNeeds ?? project.design.requirements.specialNeeds).slice(0, 500),
    existingItems: String(incomingRequirements.existingItems ?? project.design.requirements.existingItems).slice(0, 500),
  };
  const selectedRoomId = rooms.length === 0 ? "" : typeof input.selectedRoomId === "string" && rooms.some((room) => room.id === input.selectedRoomId)
    ? input.selectedRoomId.slice(0, 40)
    : rooms.some((room) => room.id === project.design.selectedRoomId) ? project.design.selectedRoomId : rooms[0].id;
  const now = new Date().toISOString();
  const designStatement = db.prepare(
    `INSERT INTO project_designs (project_id, selected_room_id, rooms, appliances, wall_edits, palette_id, consistency_notes, geometry, structure_lock, floorplan_assessment, requirements, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET selected_room_id = excluded.selected_room_id, rooms = excluded.rooms,
       appliances = excluded.appliances, wall_edits = excluded.wall_edits, palette_id = excluded.palette_id,
       consistency_notes = excluded.consistency_notes, geometry = excluded.geometry, structure_lock = excluded.structure_lock,
       floorplan_assessment = excluded.floorplan_assessment, requirements = excluded.requirements, updated_at = excluded.updated_at`,
  ).bind(id, selectedRoomId, JSON.stringify(rooms), JSON.stringify(appliances), JSON.stringify(wallEdits), paletteId, consistencyNotes, JSON.stringify(geometry || {}), JSON.stringify(structureLock || {}), JSON.stringify(floorplanAssessment || {}), JSON.stringify(requirements), now);
  await db.batch([...(transaction?.before || []), designStatement, db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(now, id), ...(transaction?.after || [])]);
  await addEvent(id, "design_saved", "保存空间、家电或墙体方案", {
    selectedRoomId,
    roomCount: rooms.length,
    applianceCount: appliances.length,
    wallEditCount: wallEdits.length,
  }).catch(() => undefined);
  return getProject(id, token);
}
