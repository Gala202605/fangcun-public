import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    accessToken: text("access_token").notNull().unique(),
    ownerUserId: text("owner_user_id"),
    title: text("title").notNull(),
    city: text("city").notNull().default(""),
    area: text("area").notNull().default("89"),
    height: text("height").notNull().default("2.75"),
    width: text("width").notNull().default("3.80"),
    styleKey: text("style_key").notNull().default("cream"),
    material: text("material").notNull().default("米灰布艺"),
    light: text("light").notNull().default("暖光 3000K"),
    selectedObject: text("selected_object").notNull().default("沙发"),
    activeStep: integer("active_step").notNull().default(0),
    status: text("status").notNull().default("draft"),
    sourceAssetId: text("source_asset_id"),
    latestGenerationId: text("latest_generation_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
  },
  (table) => [
    index("idx_projects_access_token").on(table.accessToken),
    index("idx_projects_updated_at").on(table.updatedAt),
    index("idx_projects_owner_updated").on(table.ownerUserId, table.updatedAt),
  ],
);

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().default(""),
  name: text("name").notNull().default(""),
  createdAt: text("created_at").notNull(),
  lastSeenAt: text("last_seen_at").notNull(),
  deletedAt: text("deleted_at"),
});

export const userEntitlements = sqliteTable("user_entitlements", {
  userId: text("user_id").primaryKey(),
  lifetime: integer("lifetime", { mode: "boolean" }).notNull().default(false),
  projectCreditsTotal: integer("project_credits_total").notNull().default(0),
  projectCreditsUsed: integer("project_credits_used").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
});

export const generations = sqliteTable(
  "generations",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    status: text("status").notNull().default("queued"),
    prompt: text("prompt").notNull(),
    error: text("error"),
    createdAt: text("created_at").notNull(),
    completedAt: text("completed_at"),
  },
  (table) => [index("idx_generations_project_created").on(table.projectId, table.createdAt)],
);

export const assets = sqliteTable(
  "assets",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    generationId: text("generation_id"),
    kind: text("kind").notNull(),
    angle: text("angle"),
    r2Key: text("r2_key").notNull().unique(),
    previewR2Key: text("preview_r2_key"),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("idx_assets_project_created").on(table.projectId, table.createdAt),
    index("idx_assets_generation").on(table.generationId),
  ],
);

export const projectEvents = sqliteTable(
  "project_events",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    kind: text("kind").notNull(),
    summary: text("summary").notNull(),
    payload: text("payload").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("idx_project_events_project_created").on(table.projectId, table.createdAt)],
);

export const projectDesigns = sqliteTable("project_designs", {
  projectId: text("project_id").primaryKey(),
  selectedRoomId: text("selected_room_id").notNull().default("living"),
  rooms: text("rooms").notNull().default("[]"),
  appliances: text("appliances").notNull().default("[]"),
  wallEdits: text("wall_edits").notNull().default("[]"),
  paletteId: text("palette_id"),
  consistencyNotes: text("consistency_notes").notNull().default(""),
    geometry: text("geometry").notNull().default("{}"),
    structureLock: text("structure_lock").notNull().default("{}"),
    floorplanAssessment: text("floorplan_assessment").notNull().default("{}"),
  requirements: text("requirements").notNull().default("{}"),
  updatedAt: text("updated_at").notNull(),
});

export const productPlans = sqliteTable("product_plans", {
  code: text("code").primaryKey(),
  title: text("title").notNull(),
  billingMode: text("billing_mode").notNull(),
  listPriceCents: integer("list_price_cents").notNull(),
  salePriceCents: integer("sale_price_cents").notNull(),
  renderCredits: integer("render_credits").notNull(),
  lifetime: integer("lifetime", { mode: "boolean" }).notNull().default(false),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
});

export const orders = sqliteTable(
  "orders",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    userId: text("user_id"),
    planCode: text("plan_code").notNull(),
    amountCents: integer("amount_cents").notNull(),
    status: text("status").notNull().default("pending"),
    paymentProvider: text("payment_provider"),
    providerOrderId: text("provider_order_id"),
    checkoutUrl: text("checkout_url"),
    idempotencyKey: text("idempotency_key"),
    currency: text("currency").notNull().default("CNY"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at"),
    paidAt: text("paid_at"),
    refundedAt: text("refunded_at"),
  },
  (table) => [
    index("idx_orders_project_created").on(table.projectId, table.createdAt),
    index("idx_orders_user_created").on(table.userId, table.createdAt),
    uniqueIndex("idx_orders_user_idempotency").on(table.userId, table.idempotencyKey),
  ],
);

export const projectEntitlements = sqliteTable("project_entitlements", {
  projectId: text("project_id").primaryKey(),
  planCode: text("plan_code").notNull().default("preview"),
  renderCreditsTotal: integer("render_credits_total").notNull().default(1),
  renderCreditsUsed: integer("render_credits_used").notNull().default(0),
  lifetime: integer("lifetime", { mode: "boolean" }).notNull().default(false),
  generationBudgetTotal: integer("generation_budget_total").notNull().default(1),
  generationBudgetUsed: integer("generation_budget_used").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
});

export const generationJobs = sqliteTable(
  "generation_jobs",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").notNull(),
    generationId: text("generation_id"),
    roomId: text("room_id"),
    status: text("status").notNull().default("queued"),
    progress: integer("progress").notNull().default(0),
    error: text("error"),
    attempt: integer("attempt").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    requestKey: text("request_key"),
    costUnits: integer("cost_units").notNull().default(1),
    blueprint: text("blueprint").notNull().default("{}"),
    qualityReport: text("quality_report").notNull().default("[]"),
    currentView: text("current_view"),
    resolvedAt: text("resolved_at"),
    resolvedBy: text("resolved_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_generation_jobs_project_created").on(table.projectId, table.createdAt),
    uniqueIndex("idx_generation_jobs_project_request").on(table.projectId, table.requestKey),
  ],
);

export const projectVersions = sqliteTable("project_versions", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  generationId: text("generation_id"),
  roomId: text("room_id"),
  kind: text("kind").notNull().default("generation"),
  label: text("label").notNull(),
  snapshot: text("snapshot").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
}, (table) => [index("idx_project_versions_project_created").on(table.projectId, table.createdAt)]);

export const floorplanAnalyses = sqliteTable("floorplan_analyses", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  assetId: text("asset_id").notNull(),
  status: text("status").notNull(),
  result: text("result").notNull().default("{}"),
  error: text("error"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [index("idx_floorplan_analyses_project_created").on(table.projectId, table.createdAt)]);

export const metricEvents = sqliteTable("metric_events", {
  id: text("id").primaryKey(),
  userId: text("user_id"),
  projectId: text("project_id"),
  name: text("name").notNull(),
  payload: text("payload").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
}, (table) => [index("idx_metric_events_name_created").on(table.name, table.createdAt)]);

export const errorEvents = sqliteTable("error_events", {
  id: text("id").primaryKey(),
  userId: text("user_id"),
  projectId: text("project_id"),
  route: text("route").notNull(),
  message: text("message").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [index("idx_error_events_created").on(table.createdAt)]);

export const supportRequests = sqliteTable("support_requests", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  projectId: text("project_id"),
  category: text("category").notNull(),
  message: text("message").notNull(),
  status: text("status").notNull().default("open"),
  createdAt: text("created_at").notNull(),
}, (table) => [index("idx_support_requests_status_created").on(table.status, table.createdAt),index("idx_support_owner_created").on(table.userId,table.createdAt)]);

export const supportRequestKeys = sqliteTable("support_request_keys", {
  userId:text("user_id").notNull(), requestKey:text("request_key").notNull(), ticketId:text("ticket_id").notNull().unique(), orderId:text("order_id"),
}, (table)=>[primaryKey({columns:[table.userId,table.requestKey]})]);

export const projectShares = sqliteTable("project_shares", {
  projectId: text("project_id").primaryKey(),
  token: text("token").notNull().unique(),
  expiresAt: text("expires_at"),
  revokedAt: text("revoked_at"),
  createdAt: text("created_at").notNull(),
});

export const authLinks = sqliteTable("auth_links", {
  tokenHash: text("token_hash").primaryKey(), email: text("email").notNull(), nonceHash: text("nonce_hash").notNull(),
  returnPath: text("return_path").notNull(), expiresAt: integer("expires_at").notNull(), claim: text("claim"),
});
export const authSessions = sqliteTable("auth_sessions", {
  tokenHash: text("token_hash").primaryKey(), userId: text("user_id").notNull(), expiresAt: integer("expires_at").notNull(),
}, (table) => [index("idx_auth_sessions_user").on(table.userId)]);
export const authRateLimits = sqliteTable("auth_rate_limits", {
  bucket: text("bucket").primaryKey(), count: integer("count").notNull(), expiresAt: integer("expires_at").notNull(),
});
export const paymentEvents = sqliteTable("payment_events", {
  eventKey: text("event_key").primaryKey(), orderId: text("order_id").notNull(), action: text("action").notNull(), createdAt: text("created_at").notNull(),
});
export const paymentGrants = sqliteTable("payment_grants", {
  orderId: text("order_id").primaryKey(), projectId: text("project_id").notNull(), userId: text("user_id").notNull(),
  lifetime: integer("lifetime").notNull(), accountCredits: integer("account_credits").notNull(), state: text("state").notNull(), claim: text("claim").notNull(), createdAt: text("created_at").notNull(), reversedAt: text("reversed_at"),
});
export const stripeOrders = sqliteTable("stripe_orders", {
  orderId: text("order_id").primaryKey(), priceId: text("price_id").notNull(), sessionId: text("session_id").unique(), paymentIntentId: text("payment_intent_id").unique(), mode: text("mode").notNull(), locale: text("locale").notNull(), siteOrigin: text("site_origin").notNull(),
});
export const checkoutLocks = sqliteTable("checkout_locks", {
  scope: text("scope").primaryKey(), orderId: text("order_id").notNull(), expiresAt: integer("expires_at").notNull(),
});
export const checkoutConsents = sqliteTable("checkout_consents", {
  orderId: text("order_id").primaryKey(), policyVersion: text("policy_version").notNull(), locale: text("locale").notNull(), acceptedAt: text("accepted_at").notNull(),
});

export const uploadBatches = sqliteTable("upload_batches", {
  purpose: text("purpose").notNull().default("floorplan"),
  id: text("id").primaryKey(), projectId: text("project_id").notNull(), userId: text("user_id").notNull(), revision: text("revision").notNull(),
  status: text("status").notNull(), totalSize: integer("total_size").notNull(), createdAt: integer("created_at").notNull(), expiresAt: integer("expires_at").notNull(),
  claim: text("claim"), leaseUntil: integer("lease_until"), result: text("result"),
}, (table) => [index("idx_upload_batches_user_created").on(table.userId, table.createdAt)]);
export const uploadItems = sqliteTable("upload_items", {
  id: text("id").primaryKey(), batchId: text("batch_id").notNull(), objectKey: text("object_key").notNull().unique(), filename: text("filename").notNull(), mimeType: text("mime_type").notNull(), size: integer("size").notNull(), sha256: text("sha256").notNull(),
}, (table) => [index("idx_upload_items_batch").on(table.batchId)]);
export const uploadCommitChecks = sqliteTable("upload_commit_checks", {
  batchId: text("batch_id").primaryKey(), valid: integer("valid").notNull(),
}, (table) => [check("upload_commit_checks_valid", sql`${table.valid} = 1`)]);

export const generationDispatch = sqliteTable("generation_dispatch", {
  jobId: text("job_id").primaryKey(), state: text("state").notNull(), status: text("status").notNull().default("queued"), revision: integer("revision").notNull().default(0),
  leaseToken: text("lease_token"), leaseUntil: integer("lease_until"), availableAt: integer("available_at").notNull(), failureCount: integer("failure_count").notNull().default(0), error: text("error"), updatedAt: integer("updated_at").notNull(),
}, (table) => [index("idx_generation_dispatch_due").on(table.status, table.availableAt, table.leaseUntil)]);
export const generationStepCalls = sqliteTable("generation_step_calls", {
  id: text("id").primaryKey(), jobId: text("job_id").notNull(), revision: integer("revision").notNull(), status: text("status").notNull(), resultKey: text("result_key").notNull(), createdAt: integer("created_at").notNull(),
}, (table) => [uniqueIndex("idx_generation_step_job_revision").on(table.jobId, table.revision)]);
export const generationCommitChecks = sqliteTable("generation_commit_checks", {
  jobId: text("job_id").primaryKey(), valid: integer("valid").notNull(),
}, (table) => [check("generation_commit_checks_valid", sql`${table.valid} = 1`)]);
export const generationInputs = sqliteTable("generation_inputs", {
  objectKey: text("object_key").primaryKey(), jobId: text("job_id").notNull(), projectId: text("project_id").notNull(), createdAt: integer("created_at").notNull(),
});

export const floorplanAnalysisUsage = sqliteTable("floorplan_analysis_usage", {
  id: text("id").primaryKey(), day: text("day").notNull(), userKey: text("user_key").notNull(), projectKey: text("project_key").notNull(), reservedAt: integer("reserved_at").notNull(), allowed: integer("allowed").notNull(),
}, (table) => [check("floorplan_analysis_usage_allowed", sql`${table.allowed} = 1`), index("idx_analysis_usage_day_user").on(table.day, table.userKey), index("idx_analysis_usage_day_project").on(table.day, table.projectKey)]);

export const paymentReviews = sqliteTable("payment_reviews", {
  id: text("id").primaryKey(), orderId: text("order_id").notNull(), kind: text("kind").notNull(), providerObjectId: text("provider_object_id").notNull(), providerStatus: text("provider_status").notNull(),
  amountCents: integer("amount_cents").notNull(), currency: text("currency").notNull(), dueAt: integer("due_at"), observedAt: integer("observed_at").notNull(), fingerprint: text("fingerprint").notNull(), state: text("state").notNull().default("open"),
  createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(), resolvedAt: text("resolved_at"), resolvedBy: text("resolved_by"), resolutionNote: text("resolution_note"),
}, (table) => [index("idx_payment_reviews_open_due").on(table.state, table.dueAt, table.updatedAt)]);
export const paymentReviewActions = sqliteTable("payment_review_actions", {
  id: text("id").primaryKey(), reviewId: text("review_id").notNull(), actorId: text("actor_id").notNull(), note: text("note").notNull(), fingerprint: text("fingerprint").notNull(), createdAt: text("created_at").notNull(),
});
export const paymentReconciliation = sqliteTable("payment_reconciliation", {
  orderId: text("order_id").primaryKey(), nextCheckAt: integer("next_check_at").notNull(), lastCheckedAt: integer("last_checked_at"), failureCount: integer("failure_count").notNull().default(0), leaseToken: text("lease_token"), leaseUntil: integer("lease_until"), errorCode: text("error_code"),
}, (table) => [index("idx_payment_reconciliation_due").on(table.nextCheckAt, table.leaseUntil)]);
