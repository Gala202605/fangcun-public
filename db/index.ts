import { env } from "@/lib/runtime";
import { pricingPlans } from "@/lib/catalog";
import { paymentSchema } from "@/lib/payment-ledger";
import { supportSchema } from "@/lib/support-store";
import { uploadSchema } from "@/lib/upload-batches";
import { generationQueueSchema } from "@/lib/generation-queue";
import { analysisUsageSchema } from "@/lib/floorplan-analysis-usage";

const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    access_token TEXT NOT NULL UNIQUE,
    owner_user_id TEXT,
    title TEXT NOT NULL,
    city TEXT NOT NULL DEFAULT '',
    area TEXT NOT NULL DEFAULT '89',
    height TEXT NOT NULL DEFAULT '2.75',
    width TEXT NOT NULL DEFAULT '3.80',
    style_key TEXT NOT NULL DEFAULT 'cream',
    material TEXT NOT NULL DEFAULT '米灰布艺',
    light TEXT NOT NULL DEFAULT '暖光 3000K',
    selected_object TEXT NOT NULL DEFAULT '沙发',
    active_step INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft',
    source_asset_id TEXT,
    latest_generation_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_access_token ON projects(access_token)`,
  `CREATE INDEX IF NOT EXISTS idx_projects_updated_at ON projects(updated_at)`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    deleted_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS user_entitlements (
    user_id TEXT PRIMARY KEY,
    lifetime INTEGER NOT NULL DEFAULT 0,
    project_credits_total INTEGER NOT NULL DEFAULT 0,
    project_credits_used INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS generations (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    prompt TEXT NOT NULL,
    error TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_generations_project_created ON generations(project_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    generation_id TEXT,
    kind TEXT NOT NULL,
    angle TEXT,
    r2_key TEXT NOT NULL UNIQUE,
    preview_r2_key TEXT,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_assets_project_created ON assets(project_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_assets_generation ON assets(generation_id)`,
  `CREATE TABLE IF NOT EXISTS project_events (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_events_project_created ON project_events(project_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS project_designs (
    project_id TEXT PRIMARY KEY,
    selected_room_id TEXT NOT NULL DEFAULT 'living',
    rooms TEXT NOT NULL DEFAULT '[]',
    appliances TEXT NOT NULL DEFAULT '[]',
    wall_edits TEXT NOT NULL DEFAULT '[]',
    palette_id TEXT,
    consistency_notes TEXT NOT NULL DEFAULT '',
    geometry TEXT NOT NULL DEFAULT '{}',
    structure_lock TEXT NOT NULL DEFAULT '{}',
    floorplan_assessment TEXT NOT NULL DEFAULT '{}',
    requirements TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS product_plans (
    code TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    billing_mode TEXT NOT NULL,
    list_price_cents INTEGER NOT NULL,
    sale_price_cents INTEGER NOT NULL,
    render_credits INTEGER NOT NULL,
    lifetime INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    user_id TEXT,
    plan_code TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    payment_provider TEXT,
    provider_order_id TEXT,
    checkout_url TEXT,
    idempotency_key TEXT,
    currency TEXT NOT NULL DEFAULT 'CNY',
    created_at TEXT NOT NULL,
    updated_at TEXT,
    paid_at TEXT,
    refunded_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_orders_project_created ON orders(project_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS project_entitlements (
    project_id TEXT PRIMARY KEY,
    plan_code TEXT NOT NULL DEFAULT 'preview',
    render_credits_total INTEGER NOT NULL DEFAULT 1,
    render_credits_used INTEGER NOT NULL DEFAULT 0,
    lifetime INTEGER NOT NULL DEFAULT 0,
    generation_budget_total INTEGER NOT NULL DEFAULT 1,
    generation_budget_used INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS generation_jobs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    generation_id TEXT,
    room_id TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    attempt INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    request_key TEXT,
    cost_units INTEGER NOT NULL DEFAULT 1,
    blueprint TEXT NOT NULL DEFAULT '{}',
    quality_report TEXT NOT NULL DEFAULT '[]',
    current_view TEXT,
    resolved_at TEXT,
    resolved_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_generation_jobs_project_created ON generation_jobs(project_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS project_versions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    generation_id TEXT,
    room_id TEXT,
    kind TEXT NOT NULL DEFAULT 'generation',
    label TEXT NOT NULL,
    snapshot TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_versions_project_created ON project_versions(project_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS floorplan_analyses (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    status TEXT NOT NULL,
    result TEXT NOT NULL DEFAULT '{}',
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_floorplan_analyses_project_created ON floorplan_analyses(project_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS metric_events (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    project_id TEXT,
    name TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_metric_events_name_created ON metric_events(name, created_at)`,
  `CREATE TABLE IF NOT EXISTS error_events (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    project_id TEXT,
    route TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_error_events_created ON error_events(created_at)`,
  `CREATE TABLE IF NOT EXISTS support_requests (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    project_id TEXT,
    category TEXT NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_support_requests_status_created ON support_requests(status, created_at)`,
  `CREATE TABLE IF NOT EXISTS project_shares (
    project_id TEXT PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    expires_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_shares_token ON project_shares(token)`,
];

const legacyColumnStatements = [
  "ALTER TABLE upload_batches ADD COLUMN purpose TEXT NOT NULL DEFAULT 'floorplan'",
  "ALTER TABLE projects ADD COLUMN owner_user_id TEXT",
  "ALTER TABLE projects ADD COLUMN deleted_at TEXT",
  "ALTER TABLE orders ADD COLUMN user_id TEXT",
  "ALTER TABLE orders ADD COLUMN idempotency_key TEXT",
  "ALTER TABLE orders ADD COLUMN currency TEXT NOT NULL DEFAULT 'CNY'",
  "ALTER TABLE orders ADD COLUMN updated_at TEXT",
  "ALTER TABLE orders ADD COLUMN refunded_at TEXT",
  "ALTER TABLE orders ADD COLUMN checkout_url TEXT",
  "ALTER TABLE project_entitlements ADD COLUMN generation_budget_total INTEGER NOT NULL DEFAULT 1",
  "ALTER TABLE project_entitlements ADD COLUMN generation_budget_used INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE generation_jobs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE generation_jobs ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 3",
  "ALTER TABLE generation_jobs ADD COLUMN request_key TEXT",
  "ALTER TABLE generation_jobs ADD COLUMN cost_units INTEGER NOT NULL DEFAULT 1",
  "ALTER TABLE generation_jobs ADD COLUMN resolved_at TEXT",
  "ALTER TABLE generation_jobs ADD COLUMN resolved_by TEXT",
  "ALTER TABLE project_designs ADD COLUMN palette_id TEXT",
  "ALTER TABLE project_designs ADD COLUMN consistency_notes TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE project_designs ADD COLUMN geometry TEXT NOT NULL DEFAULT '{}'",
  "ALTER TABLE project_designs ADD COLUMN structure_lock TEXT NOT NULL DEFAULT '{}'",
  "ALTER TABLE project_designs ADD COLUMN floorplan_assessment TEXT NOT NULL DEFAULT '{}'",
  "ALTER TABLE project_designs ADD COLUMN requirements TEXT NOT NULL DEFAULT '{}'",
];

const postMigrationIndexStatements = [
  "CREATE INDEX IF NOT EXISTS idx_projects_owner_updated ON projects(owner_user_id, updated_at)",
  "CREATE INDEX IF NOT EXISTS idx_orders_user_created ON orders(user_id, created_at)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_user_idempotency ON orders(user_id, idempotency_key)",
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_generation_jobs_project_request ON generation_jobs(project_id, request_key)",
];

let schemaReady: Promise<void> | null = null;

export function getBindings() {
  if (!env.DB) {
    throw new Error("方寸的数据存储尚未绑定，请检查 Sites 的 DB 与 FILES 配置。");
  }
  return { db: env.DB, get files() { if (!env.FILES) throw new Error("文件存储暂不可用。"); return env.FILES; } };
}

export async function ensureSchema() {
  const { db } = getBindings();
  schemaReady ??= (async () => {
    await db.batch([...schemaStatements, ...paymentSchema, ...uploadSchema, ...generationQueueSchema, ...analysisUsageSchema, ...supportSchema].map((statement) => db.prepare(statement)));
    for (const statement of legacyColumnStatements) {
      try { await db.prepare(statement).run(); } catch (error) {
        if (!String(error).toLowerCase().includes("duplicate column")) throw error;
      }
    }
    await db.batch(postMigrationIndexStatements.map((statement) => db.prepare(statement)));
    await db.prepare("PRAGMA optimize").run();
    await db.batch(pricingPlans.map((plan) => db.prepare(
      `INSERT OR REPLACE INTO product_plans
       (code, title, billing_mode, list_price_cents, sale_price_cents, render_credits, lifetime, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    ).bind(plan.code, plan.title, plan.billingMode, plan.listPriceCents, plan.salePriceCents, plan.renderCredits, plan.lifetime ? 1 : 0)));
  })().catch((error) => {
    schemaReady = null;
    throw error;
  });
  await schemaReady;
}

export function getOpenAIKey() {
  return env.OPENAI_API_KEY || process.env.OPENAI_API_KEY || "";
}

export function getOpenAIBaseURL() {
  return String(process.env.OPENAI_BASE_URL || "").replace(/\/$/, "");
}
