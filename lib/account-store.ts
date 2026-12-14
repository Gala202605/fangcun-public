import { ensureSchema, getBindings } from "@/db";
import { isAdminUser, type AuthenticatedUser } from "@/lib/auth";
import { runtimePlatform } from "@/lib/runtime";
import { ensureAuthSchema } from "@/lib/email-auth-store";
import type { ConsumerAccount, ConsumerOrderSummary, ProjectSummary } from "@/lib/types";

export async function touchAccount(user: AuthenticatedUser): Promise<ConsumerAccount> {
  await ensureSchema();
  const { db } = getBindings();
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(
      `INSERT INTO users (id, email, name, created_at, last_seen_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)
       ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name, last_seen_at = excluded.last_seen_at, deleted_at = NULL`,
    ).bind(user.id, user.email, user.name, now, now),
    db.prepare(
      `INSERT INTO user_entitlements (user_id, lifetime, project_credits_total, project_credits_used, updated_at)
       VALUES (?, 0, 0, 0, ?) ON CONFLICT(user_id) DO NOTHING`,
    ).bind(user.id, now),
  ]);
  const ent = await db.prepare(
    "SELECT lifetime, project_credits_total, project_credits_used FROM user_entitlements WHERE user_id = ?",
  ).bind(user.id).first<{ lifetime: number; project_credits_total: number; project_credits_used: number }>();
  return {
    id: user.id,
    email: user.email,
    name: user.name || user.email.split("@")[0] || "方寸用户",
    isAdmin: isAdminUser(user),
    lifetime: Boolean(ent?.lifetime),
    projectCreditsTotal: ent?.project_credits_total || 0,
    projectCreditsUsed: ent?.project_credits_used || 0,
  };
}

export async function listUserProjects(userId: string): Promise<ProjectSummary[]> {
  await ensureSchema();
  const { db } = getBindings();
  let result = await db.prepare(
    `SELECT id, access_token, title, status, updated_at FROM projects
     WHERE owner_user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 50`,
  ).bind(userId).all<{ id: string; access_token: string; title: string; status: ProjectSummary["status"]; updated_at: string }>();
  if (!result.results?.length && runtimePlatform === "cloudflare" && process.env.NODE_ENV !== "production") {
    const userCount = await db.prepare("SELECT COUNT(*) AS count FROM users WHERE deleted_at IS NULL").first<{ count: number }>();
    if ((userCount?.count || 0) <= 1) {
      await db.prepare("UPDATE projects SET owner_user_id = ? WHERE owner_user_id IS NULL AND deleted_at IS NULL").bind(userId).run();
      result = await db.prepare(
        `SELECT id, access_token, title, status, updated_at FROM projects
         WHERE owner_user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 50`,
      ).bind(userId).all();
    }
  }
  return (result.results || []).map((row) => ({
    id: row.id, token: row.access_token, title: row.title, status: row.status, updatedAt: row.updated_at,
  }));
}

export async function listArchivedProjects(userId: string): Promise<ProjectSummary[]> {
  await ensureSchema();
  const { db } = getBindings();
  const result = await db.prepare(
    `SELECT id, access_token, title, status, updated_at, deleted_at FROM projects
     WHERE owner_user_id = ? AND deleted_at IS NOT NULL AND title != '已删除方案'
     ORDER BY deleted_at DESC LIMIT 50`,
  ).bind(userId).all<{ id: string; access_token: string; title: string; status: ProjectSummary["status"]; updated_at: string; deleted_at: string }>();
  return (result.results || []).map((row) => ({ id: row.id, token: row.access_token, title: row.title, status: row.status, updatedAt: row.updated_at, archivedAt: row.deleted_at }));
}

export async function setProjectArchived(projectId: string, userId: string, archived: boolean) {
  await ensureSchema();
  const { db } = getBindings();
  const row = await db.prepare("SELECT status, deleted_at, title FROM projects WHERE id = ? AND owner_user_id = ? LIMIT 1")
    .bind(projectId, userId).first<{ status: string; deleted_at: string | null; title: string }>();
  if (!row || row.title === "已删除方案") return { ok: false as const, code: "not_found" as const };
  if (archived && row.status === "generating") return { ok: false as const, code: "generating" as const };
  const now = new Date().toISOString();
  await db.prepare("UPDATE projects SET deleted_at = ?, updated_at = ? WHERE id = ? AND owner_user_id = ?")
    .bind(archived ? now : null, now, projectId, userId).run();
  return { ok: true as const };
}

export async function listUserOrders(userId: string): Promise<ConsumerOrderSummary[]> {
  await ensureSchema();
  const { db } = getBindings();
  const result = await db.prepare(
    `SELECT o.id, o.project_id, COALESCE(p.title, '已删除方案') AS project_title,
            o.plan_code, COALESCE(pp.title, o.plan_code) AS plan_title,
            o.amount_cents, o.currency, o.status, o.payment_provider,
            o.created_at, o.paid_at, o.refunded_at
     FROM orders o
     LEFT JOIN projects p ON p.id = o.project_id
     LEFT JOIN product_plans pp ON pp.code = o.plan_code
     WHERE o.user_id = ? ORDER BY o.created_at DESC LIMIT 50`,
  ).bind(userId).all<{ id: string; project_id: string; project_title: string; plan_code: string; plan_title: string; amount_cents: number; currency: string; status: string; payment_provider: string | null; created_at: string; paid_at: string | null; refunded_at: string | null }>();
  return (result.results || []).map((row) => ({ id: row.id, projectId: row.project_id, projectTitle: row.project_title, planCode: row.plan_code, planTitle: row.plan_title, amountCents: row.amount_cents, currency: row.currency, status: row.status, provider: row.payment_provider, createdAt: row.created_at, paidAt: row.paid_at, refundedAt: row.refunded_at }));
}

export async function deleteAccountData(userId: string) {
  await ensureSchema();
  const { db, files } = getBindings();
  await ensureAuthSchema(db);
  const inputs = await db.prepare("SELECT object_key FROM generation_inputs WHERE project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)").bind(userId).all<{ object_key: string }>();
  for (const input of inputs.results) await files.delete(input.object_key);
  const checkpoints = await db.prepare("SELECT c.result_key, c.revision, j.project_id, j.generation_id FROM generation_step_calls c JOIN generation_jobs j ON j.id = c.job_id JOIN projects p ON p.id = j.project_id WHERE p.owner_user_id = ?").bind(userId).all<{ result_key: string; revision: number; project_id: string; generation_id: string }>();
  for (const checkpoint of checkpoints.results) {
    await files.delete(checkpoint.result_key);
    const key = `projects/${checkpoint.project_id}/generations/${checkpoint.generation_id}/steps/${checkpoint.revision}.png`;
    await files.delete(key);
    await files.delete(`${key}-preview.png`);
  }
  const staging = await db.prepare("SELECT i.object_key FROM upload_items i JOIN upload_batches b ON b.id = i.batch_id WHERE b.user_id = ?").bind(userId).all<{ object_key: string }>();
  for (const item of staging.results) await files.delete(item.object_key);
  const assets = await db.prepare(
    "SELECT r2_key, preview_r2_key FROM assets WHERE project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)",
  ).bind(userId).all<{ r2_key: string; preview_r2_key: string | null }>();
  for (const asset of assets.results || []) {
    await files.delete(asset.r2_key);
    if (asset.preview_r2_key) await files.delete(asset.preview_r2_key);
  }
  const projectRows = await db.prepare("SELECT id FROM projects WHERE owner_user_id = ?").bind(userId).all<{ id: string }>();
  const now = new Date().toISOString();
  for (const project of projectRows.results || []) {
    await db.batch([
      db.prepare("DELETE FROM assets WHERE project_id = ?").bind(project.id),
      db.prepare("DELETE FROM generations WHERE project_id = ?").bind(project.id),
      db.prepare("DELETE FROM generation_dispatch WHERE job_id IN (SELECT id FROM generation_jobs WHERE project_id = ?)").bind(project.id),
      db.prepare("DELETE FROM generation_inputs WHERE project_id = ?").bind(project.id),
      db.prepare("DELETE FROM generation_temp_cleanup WHERE job_id IN (SELECT id FROM generation_jobs WHERE project_id = ?)").bind(project.id),
      db.prepare("DELETE FROM generation_step_calls WHERE job_id IN (SELECT id FROM generation_jobs WHERE project_id = ?)").bind(project.id),
      db.prepare("DELETE FROM generation_jobs WHERE project_id = ?").bind(project.id),
      db.prepare("DELETE FROM project_events WHERE project_id = ?").bind(project.id),
      db.prepare("DELETE FROM project_designs WHERE project_id = ?").bind(project.id),
      db.prepare("DELETE FROM project_entitlements WHERE project_id = ?").bind(project.id),
      db.prepare("DELETE FROM project_shares WHERE project_id = ?").bind(project.id),
      db.prepare("DELETE FROM project_versions WHERE project_id = ?").bind(project.id),
      db.prepare("DELETE FROM floorplan_analyses WHERE project_id = ?").bind(project.id),
      db.prepare("UPDATE projects SET access_token = ?, title = '已删除方案', deleted_at = ?, updated_at = ? WHERE id = ?")
        .bind(crypto.randomUUID().replaceAll("-", ""), now, now, project.id),
    ]);
  }
  await db.batch([
    db.prepare("UPDATE orders SET user_id = NULL WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM support_request_keys WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM support_requests WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM upload_items WHERE batch_id IN (SELECT id FROM upload_batches WHERE user_id = ?)").bind(userId),
    db.prepare("DELETE FROM upload_batches WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM auth_links WHERE email IN (SELECT email FROM users WHERE id = ?)").bind(userId),
    db.prepare("UPDATE users SET email = '', name = '', deleted_at = ?, last_seen_at = ? WHERE id = ?").bind(now, now, userId),
    db.prepare("DELETE FROM user_entitlements WHERE user_id = ?").bind(userId),
  ]);
}
