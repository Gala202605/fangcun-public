import type { Database, FileStore, Statement } from "./runtime/storage";
import { validGenerationCapacity } from "./usage-policy";

export const STEP_LEASE_MS = 7 * 60 * 1000; // Longer than the 300s function, including shutdown margin.
export const generationQueueSchema = [
  `CREATE TABLE IF NOT EXISTS generation_dispatch (job_id TEXT PRIMARY KEY, state TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', revision INTEGER NOT NULL DEFAULT 0, lease_token TEXT, lease_until INTEGER, available_at INTEGER NOT NULL, failure_count INTEGER NOT NULL DEFAULT 0, error TEXT, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_generation_dispatch_due ON generation_dispatch(status, available_at, lease_until)`,
  `CREATE TABLE IF NOT EXISTS generation_step_calls (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, result_key TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(job_id, revision))`,
  `CREATE TABLE IF NOT EXISTS generation_commit_checks (job_id TEXT PRIMARY KEY, valid INTEGER NOT NULL CHECK(valid = 1))`,
  `CREATE TABLE IF NOT EXISTS generation_inputs (object_key TEXT PRIMARY KEY, job_id TEXT NOT NULL, project_id TEXT NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS generation_temp_cleanup (job_id TEXT PRIMARY KEY, checkpoint_cursor TEXT NOT NULL DEFAULT '', input_cursor TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', lease_token TEXT, lease_until INTEGER, available_at INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_generation_temp_cleanup_due ON generation_temp_cleanup(status, available_at, lease_until)`,
];
export type Dispatch = { job_id: string; state: string; status: string; revision: number; lease_token: string; lease_until: number; available_at: number; failure_count: number };
export type StepAsset = { id: string; angle: string; key: string; previewKey: string; filename: string; size: number; generationId?: string };
export type StepResult = { state: unknown; progress: number; currentView?: string | null; blueprint?: unknown; qualityReports?: unknown[]; output?: unknown; asset?: StepAsset; complete?: { snapshot: unknown; roomId: string; kind?: "local_edit" } };
export type StepExecutor = { external(state: unknown): boolean; execute(task: Dispatch, resultKey: string): Promise<StepResult> };

/** Database is the durable outbox. Cron is a wake-up, never the source of truth. */
export class GenerationQueue {
  constructor(readonly db: Database, readonly files: FileStore, readonly clock = () => Date.now()) {}
  async enqueue(input: { id: string; generationId: string; projectId: string; ownerId: string; roomId: string; requestKey: string; revision: string; costUnits: number; state: unknown; platformLimit: number; userLimit: number; requireMatchingRequest?: boolean; hooks?: { before: Statement[]; after: Statement[] } }) {
    if (![input.platformLimit,input.userLimit,input.costUnits].every(validGenerationCapacity)) throw new Error("Generation usage protection is unavailable.");
    const now = new Date(this.clock()).toISOString(), day = `${now.slice(0, 10)}T00:00:00.000Z`;
    const existing = () => this.db.prepare("SELECT id, status, progress, request_key FROM generation_jobs WHERE project_id = ? AND (request_key = ? OR status IN ('queued','running','retryable')) ORDER BY created_at DESC LIMIT 1").bind(input.projectId, input.requestKey).first<{ id: string; status: string; progress: number; request_key: string }>();
    const accept = (job: { id: string; status: string; progress: number; request_key: string }) => {
      if (input.requireMatchingRequest && job.request_key !== input.requestKey) throw new Error("Another task is already active for this project.");
      return { id: job.id, status: job.status, progress: job.progress };
    };
    const prior = await existing(); if (prior) return accept(prior);
    try {
      await this.db.batch([
        ...(input.hooks?.before || []),
        this.db.prepare(`INSERT INTO generation_commit_checks (job_id, valid) SELECT ?, CASE WHEN
          EXISTS (SELECT 1 FROM projects p JOIN project_entitlements e ON e.project_id = p.id WHERE p.id = ? AND p.owner_user_id = ? AND p.updated_at = ? AND p.deleted_at IS NULL AND p.status != 'generating' AND e.generation_budget_used < e.generation_budget_total)
          AND NOT EXISTS (SELECT 1 FROM generation_jobs WHERE project_id = ? AND status IN ('queued','running','retryable'))
          AND NOT EXISTS (SELECT 1 FROM generation_dispatch d JOIN generation_jobs review ON review.id = d.job_id WHERE review.project_id = ? AND d.status = 'manual_review' AND review.resolved_at IS NULL)
          AND (SELECT COALESCE(SUM(cost_units),0) FROM generation_jobs WHERE created_at >= ? AND (status != 'failed' OR EXISTS (SELECT 1 FROM generation_step_calls c WHERE c.job_id = generation_jobs.id))) + ? <= ?
          AND (SELECT COALESCE(SUM(j.cost_units),0) FROM generation_jobs j JOIN projects p ON p.id = j.project_id WHERE p.owner_user_id = ? AND j.created_at >= ? AND (j.status != 'failed' OR EXISTS (SELECT 1 FROM generation_step_calls c WHERE c.job_id = j.id))) + ? <= ?
          THEN 1 ELSE 0 END`).bind(input.id, input.projectId, input.ownerId, input.revision, input.projectId, input.projectId, day, input.costUnits, input.platformLimit, input.ownerId, day, input.costUnits, input.userLimit),
        this.db.prepare("UPDATE project_entitlements SET generation_budget_used = generation_budget_used + 1, updated_at = ? WHERE project_id = ?").bind(now, input.projectId),
        this.db.prepare("INSERT INTO generations (id, project_id, status, prompt, created_at) VALUES (?, ?, 'queued', '', ?)").bind(input.generationId, input.projectId, now),
        this.db.prepare("INSERT INTO generation_jobs (id, project_id, generation_id, room_id, status, progress, attempt, max_attempts, request_key, cost_units, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', 0, 0, 3, ?, ?, ?, ?)").bind(input.id, input.projectId, input.generationId, input.roomId, input.requestKey, input.costUnits, now, now),
        this.db.prepare("INSERT INTO generation_dispatch (job_id, state, available_at, updated_at) VALUES (?, ?, ?, ?)").bind(input.id, JSON.stringify(input.state), this.clock(), this.clock()),
        this.db.prepare("UPDATE projects SET status = 'generating', latest_generation_id = ?, updated_at = ? WHERE id = ?").bind(input.generationId, now, input.projectId),
        this.db.prepare("DELETE FROM generation_commit_checks WHERE job_id = ?").bind(input.id),
        ...(input.hooks?.after || []),
      ]);
      return { id: input.id, status: "queued", progress: 0 };
    } catch (error) { const raced = await existing(); if (raced) return accept(raced); throw error; }
  }
  claim() {
    const now = this.clock();
    return this.db.prepare(`UPDATE generation_dispatch SET status = 'running', lease_token = ?, lease_until = ?, updated_at = ? WHERE job_id = (
      SELECT d.job_id FROM generation_dispatch d JOIN generation_jobs j ON j.id = d.job_id
      WHERE (d.status = 'queued' AND d.available_at <= ? OR d.status = 'running' AND d.lease_until <= ?)
      AND j.status IN ('queued','running','retryable') ORDER BY d.available_at, d.job_id LIMIT 1) RETURNING *`)
      .bind(crypto.randomUUID(), now + STEP_LEASE_MS, now, now, now).first<Dispatch>();
  }
  guard(task: Dispatch) {
    return this.db.prepare(`INSERT INTO generation_commit_checks (job_id, valid) SELECT ?, CASE WHEN EXISTS
      (SELECT 1 FROM generation_dispatch WHERE job_id = ? AND status = 'running' AND lease_token = ? AND revision = ? AND lease_until > ?) THEN 1 ELSE 0 END`)
      .bind(task.job_id, task.job_id, task.lease_token, task.revision, this.clock());
  }
  async commit(task: Dispatch, result: StepResult) {
    const now = new Date(this.clock()).toISOString(), statements: Statement[] = [this.guard(task)];
    const job = await this.db.prepare("SELECT project_id, generation_id FROM generation_jobs WHERE id = ?").bind(task.job_id).first<{ project_id: string; generation_id: string }>();
    if (!job) throw new Error("Generation job is missing.");
    const state = JSON.parse(task.state) as { kind?: string; parentGenerationId?: string; previousLatestGenerationId?: string | null; previousStatus?: string; previousActiveStep?: number };
    if (result.asset) {
      const a = result.asset;
      if (a.generationId && (state.kind !== "local_edit" || a.generationId !== state.parentGenerationId)) throw new Error("Output generation mismatch.");
      statements.push(this.db.prepare("INSERT INTO assets (id, project_id, generation_id, kind, angle, r2_key, preview_r2_key, filename, mime_type, size, created_at) VALUES (?, ?, ?, 'generated', ?, ?, ?, ?, 'image/png', ?, ?)").bind(a.id, job.project_id, a.generationId || job.generation_id, a.angle, a.key, a.previewKey, a.filename, a.size, now));
    }
    statements.push(
      this.db.prepare("UPDATE generation_jobs SET status = ?, progress = MAX(progress, ?), current_view = ?, blueprint = COALESCE(?, blueprint), quality_report = COALESCE(?, quality_report), error = NULL, updated_at = ? WHERE id = ?").bind(result.complete ? "complete" : "running", result.complete ? 100 : result.progress, result.currentView || null, result.blueprint ? JSON.stringify(result.blueprint) : null, result.qualityReports ? JSON.stringify(result.qualityReports) : null, now, task.job_id),
      this.db.prepare("UPDATE generations SET status = ?, error = NULL, completed_at = ? WHERE id = ?").bind(result.complete ? "complete" : "running", result.complete ? now : null, job.generation_id),
      this.db.prepare("UPDATE generation_dispatch SET state = ?, status = ?, revision = revision + 1, lease_token = NULL, lease_until = NULL, failure_count = 0, error = NULL, available_at = ?, updated_at = ? WHERE job_id = ?").bind(JSON.stringify(result.state), result.complete ? "complete" : "queued", this.clock(), this.clock(), task.job_id),
      this.db.prepare("UPDATE generation_step_calls SET status = 'complete' WHERE job_id = ? AND revision = ?").bind(task.job_id, task.revision),
    );
    if (result.complete) statements.push(
      this.db.prepare("INSERT INTO project_versions (id, project_id, generation_id, room_id, kind, label, snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(task.job_id, job.project_id, job.generation_id, result.complete.roomId, result.complete.kind || "generation", result.complete.kind === "local_edit" ? "Local edit" : "Whole-home design", JSON.stringify(result.complete.snapshot), now),
      state.kind === "local_edit" ? this.db.prepare("UPDATE projects SET status = ?, active_step = ?, latest_generation_id = ?, updated_at = ? WHERE id = ? AND latest_generation_id = ?").bind(state.previousStatus || "complete", state.previousActiveStep ?? 4, state.previousLatestGenerationId ?? null, now, job.project_id, job.generation_id) : this.db.prepare("UPDATE projects SET status = 'complete', active_step = 4, updated_at = ? WHERE id = ? AND latest_generation_id = ?").bind(now, job.project_id, job.generation_id),
    );
    statements.push(this.db.prepare("DELETE FROM generation_commit_checks WHERE job_id = ?").bind(task.job_id));
    await this.db.batch(statements);
  }
  async fail(task: Dispatch, message: string, ambiguous: boolean) {
    const now = new Date(this.clock()).toISOString();
    const state = JSON.parse(task.state) as { kind?: string; previousLatestGenerationId?: string | null; previousStatus?: string };
    await this.db.batch([
      this.guard(task),
      this.db.prepare("UPDATE project_entitlements SET generation_budget_used = MAX(0, generation_budget_used - 1), updated_at = ? WHERE project_id = (SELECT project_id FROM generation_jobs WHERE id = ?)").bind(now, task.job_id),
      this.db.prepare("UPDATE generations SET status = 'failed', error = ?, completed_at = ? WHERE id = (SELECT generation_id FROM generation_jobs WHERE id = ?)").bind(message, now, task.job_id),
      state.kind === "local_edit" ? this.db.prepare("UPDATE projects SET status = ?, latest_generation_id = ?, updated_at = ? WHERE latest_generation_id = (SELECT generation_id FROM generation_jobs WHERE id = ?)").bind(state.previousStatus || "complete", state.previousLatestGenerationId ?? null, now, task.job_id) : this.db.prepare("UPDATE projects SET status = 'failed', updated_at = ? WHERE latest_generation_id = (SELECT generation_id FROM generation_jobs WHERE id = ?)").bind(now, task.job_id),
      this.db.prepare("UPDATE generation_jobs SET status = 'failed', error = ?, current_view = NULL, updated_at = ? WHERE id = ?").bind(message, now, task.job_id),
      this.db.prepare("UPDATE generation_dispatch SET status = ?, error = ?, lease_token = NULL, lease_until = NULL, updated_at = ? WHERE job_id = ?").bind(ambiguous ? "manual_review" : "failed", message, this.clock(), task.job_id),
      this.db.prepare("UPDATE generation_step_calls SET status = ? WHERE job_id = ? AND revision = ?").bind(ambiguous ? "ambiguous" : "failed", task.job_id, task.revision),
      this.db.prepare("DELETE FROM generation_commit_checks WHERE job_id = ?").bind(task.job_id),
    ]);
  }
  async retry(jobId: string, confirmAmbiguous = false) {
    const now = new Date(this.clock()).toISOString();
    await this.db.batch([
      this.db.prepare(`INSERT INTO generation_commit_checks (job_id, valid) SELECT ?, CASE WHEN EXISTS
        (SELECT 1 FROM generation_dispatch d JOIN generation_jobs j ON j.id = d.job_id JOIN projects p ON p.id = j.project_id JOIN project_entitlements e ON e.project_id = p.id
        WHERE d.job_id = ? AND (d.status = 'failed' OR d.status = 'manual_review' AND ? = 1) AND j.status = 'failed'
        AND p.deleted_at IS NULL AND (p.latest_generation_id = j.generation_id OR (json_extract(d.state, '$.kind') = 'local_edit' AND p.latest_generation_id IS json_extract(d.state, '$.previousLatestGenerationId') AND p.updated_at = j.updated_at)) AND e.generation_budget_used < e.generation_budget_total
        AND NOT EXISTS (SELECT 1 FROM generation_jobs active WHERE active.project_id = p.id AND active.status IN ('queued','running','retryable'))) THEN 1 ELSE 0 END`).bind(jobId, jobId, confirmAmbiguous ? 1 : 0),
      this.db.prepare("UPDATE project_entitlements SET generation_budget_used = generation_budget_used + 1, updated_at = ? WHERE project_id = (SELECT project_id FROM generation_jobs WHERE id = ?)").bind(now, jobId),
      this.db.prepare("UPDATE generation_jobs SET status = 'queued', error = NULL, resolved_at = NULL, resolved_by = NULL, updated_at = ? WHERE id = ?").bind(now, jobId),
      this.db.prepare("UPDATE generations SET status = 'queued', error = NULL, completed_at = NULL WHERE id = (SELECT generation_id FROM generation_jobs WHERE id = ?)").bind(jobId),
      this.db.prepare("UPDATE projects SET status = 'generating', latest_generation_id = (SELECT generation_id FROM generation_jobs WHERE id = ?), updated_at = ? WHERE id = (SELECT project_id FROM generation_jobs WHERE id = ?)").bind(jobId, now, jobId),
      this.db.prepare("UPDATE generation_step_calls SET status = 'retry_authorized' WHERE job_id = ? AND revision = (SELECT revision FROM generation_dispatch WHERE job_id = ?) AND status IN ('failed','ambiguous')").bind(jobId, jobId),
      this.db.prepare("UPDATE generation_dispatch SET status = 'queued', lease_token = NULL, lease_until = NULL, error = NULL, failure_count = 0, available_at = ?, updated_at = ? WHERE job_id = ?").bind(this.clock(), this.clock(), jobId),
      this.db.prepare("DELETE FROM generation_commit_checks WHERE job_id = ?").bind(jobId),
    ]);
  }
  async runOne(executor: StepExecutor) {
    const task = await this.claim(); if (!task) return { processed: false };
    const callId = `${task.job_id}:${task.revision}`, key = `generation-checkpoints/${task.job_id}/${task.revision}.json`;
    let external = false, calling = false, resultStored = false, responseReceived = false;
    try {
      const state = JSON.parse(task.state);
      external = executor.external(state);
      const prior = await this.db.prepare("SELECT status FROM generation_step_calls WHERE id = ?").bind(callId).first<{ status: string }>();
      const saved = prior ? await this.files.get(key) : null;
      if (saved) { const result = JSON.parse(new TextDecoder().decode(await saved.arrayBuffer())) as StepResult; await this.commit(task, result); return { processed: true, recovered: true }; }
      if (prior && external && prior.status !== "retry_authorized") {
        await this.fail(task, "生成服务中断，无法确认该步骤的结果。已保留完成图片并退回本次额度，请联系客服核实后再试。", true);
        return { processed: true, review: true };
      }
      await this.db.batch([
        this.guard(task),
        this.db.prepare("INSERT INTO generation_step_calls (id, job_id, revision, status, result_key, created_at) VALUES (?, ?, ?, 'calling', ?, ?) ON CONFLICT(id) DO UPDATE SET status = 'calling'").bind(callId, task.job_id, task.revision, key, this.clock()),
        this.db.prepare("UPDATE generation_jobs SET status = 'running', attempt = MAX(attempt, 1), updated_at = ? WHERE id = ?").bind(new Date(this.clock()).toISOString(), task.job_id),
        this.db.prepare("DELETE FROM generation_commit_checks WHERE job_id = ?").bind(task.job_id),
      ]);
      calling = true;
      const result = await executor.execute(task, key);
      responseReceived = true;
      await this.files.put(key, JSON.stringify(result), { httpMetadata: { contentType: "application/json" } });
      resultStored = true;
      await this.commit(task, result);
      return { processed: true, complete: Boolean(result.complete) };
    } catch (error) {
      // Never issue another paid request after an unknown outcome, or discard a
      // saved response after a DB/network failure. The next lease recovers it.
      if (resultStored || responseReceived || !calling) throw error;
      const raw = error as { status?: number; code?: string; type?: string };
      const status = Number(raw?.status || 0);
      const rejected = status >= 400 && status < 500 && status !== 408;
      const transientRejection = rejected && (status === 429 || status === 409) && raw.code !== "credit_balance_exhausted" && raw.type !== "insufficient_quota";
      if (((!external && !rejected) || transientRejection) && task.failure_count < 2) {
        await this.db.batch([
          this.guard(task),
          this.db.prepare("DELETE FROM generation_step_calls WHERE id = ?").bind(callId),
          this.db.prepare("UPDATE generation_dispatch SET status = 'queued', lease_token = NULL, lease_until = NULL, failure_count = failure_count + 1, available_at = ?, updated_at = ? WHERE job_id = ?").bind(this.clock() + 60000 * 2 ** task.failure_count, this.clock(), task.job_id),
          this.db.prepare("DELETE FROM generation_commit_checks WHERE job_id = ?").bind(task.job_id),
        ]);
        return { processed: true, retry: true };
      }
      const ambiguous = external && !rejected;
      await this.fail(task, ambiguous ? "生成响应暂时无法确认。已保留完成图片并退回本次额度，请联系客服核实后再试。" : "本次生成未能完成，已保留完成图片并退回额度，请检查方案后重试。", ambiguous);
      return { processed: true, review: ambiguous, failed: true };
    }
  }
}
