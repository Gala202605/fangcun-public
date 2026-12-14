export type ProjectStatus = "draft" | "ready" | "generating" | "complete" | "failed";

export type ProjectAsset = {
  id: string;
  generationId: string | null;
  kind: "floorplan" | "generated" | "appliance";
  angle: string | null;
  filename: string;
  mimeType: string;
  size: number;
  createdAt: string;
  url: string;
};

export type PlanPoint = { x: number; y: number };

export type RoomOpening = {
  id: string;
  kind: "door" | "window";
  edgeIndex: number;
  offset: number;
  widthMm: number;
  sillHeightMm: number;
};

export type RoomZone = {
  id: string;
  name: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  height: number;
  shape?: string;
  aspectRatio?: number;
  windows?: string[];
  doors?: string[];
  adjacentTo?: string[];
  geometryNotes?: string;
  confidence?: number;
  source?: "default" | "ai" | "manual" | "wall_edit";
  reviewed?: boolean;
  outline?: PlanPoint[];
  openings?: RoomOpening[];
};

export type FloorplanGeometry = {
  planWidthMm: number;
  planDepthMm: number;
  boundsX: number;
  boundsY: number;
  boundsWidth: number;
  boundsHeight: number;
  dimensionSource: "drawing" | "estimated" | "manual";
  notes: string;
};

export type FloorplanAssessment = {
  documentType: "floorplan" | "ceiling_plan" | "electrical_plan" | "plumbing_plan" | "elevation" | "rendering" | "unknown";
  suitableForRoomExtraction: boolean;
  confidence: number;
  evidence: string[];
  recommendedAction: string;
  sourceAssetId: string;
  assessedAt: string;
  manualOverride?: boolean;
};

export type AppliancePlacement = {
  id: string;
  roomId: string;
  name: string;
  category: string;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  x: number;
  y: number;
  rotation: number;
  assetId: string | null;
  placementMode?: "auto" | "manual";
  placementConfidence?: "high" | "medium" | "low";
  placementNote?: string;
  clearanceMm?: number;
};

export type WallEdit = {
  id: string;
  operation: "add" | "remove";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thicknessMm: number;
  structuralStatus: "unknown" | "non_bearing_confirmed";
  roomsBefore?: RoomZone[];
  appliancesBefore?: AppliancePlacement[];
  affectedRoomIds?: string[];
  label?: string;
};

export type ProjectDesign = {
  selectedRoomId: string;
  rooms: RoomZone[];
  appliances: AppliancePlacement[];
  wallEdits: WallEdit[];
  paletteId?: string;
  consistencyNotes?: string;
  geometry?: FloorplanGeometry;
  structureLock?: StructureLock;
  floorplanAssessment?: FloorplanAssessment;
  requirements: ProjectRequirements;
};

export type CameraPose = { position: { x: number; y: number; z: number }; target: { x: number; y: number; z: number }; fov: number };

export type CameraShot = { id: string; roomId: string; roomName: string; view: string; direction: string; sequence: number; camera?: CameraPose };

export type StructureLock = {
  id: string;
  fingerprint: string;
  createdAt: string;
  roomCount: number;
  openingCount: number;
  applianceCount: number;
  cameraPlan: CameraShot[];
};

export type ProjectRequirements = {
  household: string;
  budget: string;
  priorities: string[];
  specialNeeds: string;
  existingItems: string;
};

export type ProjectEntitlement = {
  planCode: string;
  renderCreditsTotal: number;
  renderCreditsUsed: number;
  lifetime: boolean;
  generationBudgetTotal: number;
  generationBudgetUsed: number;
};

export type ConsumerAccount = {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  lifetime: boolean;
  projectCreditsTotal: number;
  projectCreditsUsed: number;
};

export type ProjectSummary = {
  id: string;
  token: string;
  title: string;
  status: ProjectStatus;
  updatedAt: string;
  archivedAt?: string | null;
};

export type ConsumerOrderSummary = {
  id: string;
  projectId: string;
  projectTitle: string;
  planCode: string;
  planTitle: string;
  amountCents: number;
  currency: string;
  status: string;
  provider: string | null;
  createdAt: string;
  paidAt: string | null;
  refundedAt: string | null;
};

export type ProjectEvent = {
  id: string;
  kind: string;
  summary: string;
  payload: Record<string, unknown>;
  createdAt: string;
};

export type FangcunProject = {
  id: string;
  accessToken: string;
  title: string;
  city: string;
  area: string;
  height: string;
  width: string;
  styleKey: string;
  material: string;
  light: string;
  selectedObject: string;
  activeStep: number;
  status: ProjectStatus;
  sourceAssetId: string | null;
  latestGenerationId: string | null;
  generationError: string | null;
  createdAt: string;
  updatedAt: string;
  assets: ProjectAsset[];
  events: ProjectEvent[];
  shareUrl: string;
  design: ProjectDesign;
  entitlement: ProjectEntitlement;
};

export type ProjectCredential = { id: string; token: string; title: string; updatedAt: string };
