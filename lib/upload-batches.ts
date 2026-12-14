import type { Database, FileStore, Statement } from "./runtime/storage";
import { readUploadBody, sha256Bytes, validateUploadDescriptors, type UploadPurpose } from "./upload-policy";
import { validateUploadContent } from "./file-validation";

export const uploadSchema = [
  `CREATE TABLE IF NOT EXISTS upload_batches (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, user_id TEXT NOT NULL, revision TEXT NOT NULL, purpose TEXT NOT NULL DEFAULT 'floorplan', status TEXT NOT NULL, total_size INTEGER NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, claim TEXT, lease_until INTEGER, result TEXT)`,
  `CREATE INDEX IF NOT EXISTS idx_upload_batches_user_created ON upload_batches(user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS upload_items (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE, filename TEXT NOT NULL, mime_type TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_upload_items_batch ON upload_items(batch_id)`,
  `CREATE TABLE IF NOT EXISTS upload_commit_checks (batch_id TEXT PRIMARY KEY, valid INTEGER NOT NULL CHECK(valid = 1))`,
];
export type UploadBatch = { id: string; project_id: string; user_id: string; revision: string; purpose: UploadPurpose; status: string; expires_at: number; claim: string | null; lease_until: number | null; result: string | null };
export type UploadItem = { id: string; batch_id: string; object_key: string; filename: string; mime_type: string; size: number; sha256: string };
export class UploadBatches {
  constructor(readonly db: Database, readonly files: FileStore) {}
  async create(projectId: string, userId: string, revision: string, input: unknown, now = Date.now(), purpose: UploadPurpose = "floorplan") {
    const descriptors = validateUploadDescriptors(input, purpose);
    const id = crypto.randomUUID();
    await this.db.batch([
      this.db.prepare(`INSERT INTO upload_batches (id, project_id, user_id, revision, purpose, status, total_size, created_at, expires_at)
        SELECT ?, ?, ?, ?, ?, 'pending', ?, ?, ? WHERE
        EXISTS (SELECT 1 FROM projects WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL AND updated_at = ? AND status != 'generating')
        AND (SELECT COUNT(*) FROM upload_batches WHERE user_id = ? AND ((status = 'pending' AND expires_at > ?) OR (status = 'processing' AND lease_until > ?))) < 3
        AND (SELECT COALESCE(SUM(total_size),0) FROM upload_batches WHERE user_id = ? AND created_at > ?) + ? <= ?`)
        .bind(id, projectId, userId, revision, purpose, descriptors.reduce((sum, file) => sum + file.size, 0), now, now + 10 * 60000, projectId, userId, revision, userId, now, now, userId, now - 86400000, descriptors.reduce((sum, file) => sum + file.size, 0), 200 * 1024 * 1024),
      ...descriptors.map((file) => {
        const itemId = crypto.randomUUID();
        return this.db.prepare("INSERT INTO upload_items (id, batch_id, object_key, filename, mime_type, size, sha256) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM upload_batches WHERE id = ?)")
          .bind(itemId, id, `uploads-staging/${userId}/${id}/${itemId}`, file.name, file.type, file.size, file.sha256, id);
      }),
    ]);
    const batch = await this.get(id, projectId, userId);
    if (!batch) throw new Error("Upload limit reached or the project changed. Refresh the project or try again later.");
    return { batch, items: await this.items(id) };
  }
  get(id: string, projectId: string, userId: string) {
    return this.db.prepare("SELECT * FROM upload_batches WHERE id = ? AND project_id = ? AND user_id = ?").bind(id, projectId, userId).first<UploadBatch>();
  }
  async items(id: string) { return (await this.db.prepare("SELECT * FROM upload_items WHERE batch_id = ? ORDER BY rowid").bind(id).all<UploadItem>()).results; }
  async claim(batch: UploadBatch, now = Date.now()) {
    const claim = crypto.randomUUID();
    const claimed = await this.db.prepare("UPDATE upload_batches SET status = 'processing', claim = ?, lease_until = ? WHERE id = ? AND expires_at > ? AND (status = 'pending' OR (status = 'processing' AND lease_until < ?))")
      .bind(claim, now + 5 * 60000, batch.id, now, now).run();
    return claimed.meta.changes ? claim : null;
  }
  async verifiedFiles(id: string) {
    const result: File[] = [];
    for (const item of await this.items(id)) {
      const head = await this.files.head(item.object_key);
      if (!head || head.size !== item.size) throw new Error("A file is missing or its size changed. Reselect the files and upload again.");
      const object = await this.files.get(item.object_key);
      const bytes = await readUploadBody(object?.body || null, item.size);
      if (bytes.byteLength !== item.size || await sha256Bytes(bytes) !== item.sha256) throw new Error("A file changed during upload. Reselect the files and upload again.");
      const file = new File([bytes], item.filename, { type: item.mime_type });
      if (!await validateUploadContent(file)) throw new Error("File contents do not match the declared format.");
      result.push(file);
    }
    return result;
  }
  commitHooks(batch: UploadBatch, claim: string): { before: Statement[]; after: (result: Record<string, unknown>) => Statement[] } {
    return {
      before: [this.db.prepare(`INSERT INTO upload_commit_checks (batch_id, valid)
        SELECT ?, CASE WHEN EXISTS (SELECT 1 FROM upload_batches b JOIN projects p ON p.id = b.project_id
        WHERE b.id = ? AND b.claim = ? AND b.status = 'processing' AND b.lease_until > ?
        AND p.owner_user_id = b.user_id AND p.updated_at = b.revision AND p.deleted_at IS NULL AND p.status != 'generating') THEN 1 ELSE 0 END`)
        .bind(batch.id, batch.id, claim, Date.now())],
      after: (result) => [
        this.db.prepare("UPDATE upload_batches SET status = 'complete', result = ?, lease_until = NULL WHERE id = ? AND claim = ?").bind(JSON.stringify(result), batch.id, claim),
        this.db.prepare("DELETE FROM upload_commit_checks WHERE batch_id = ?").bind(batch.id),
      ],
    };
  }
  async release(id: string, claim: string) {
    await this.db.prepare("UPDATE upload_batches SET status = 'pending', claim = NULL, lease_until = NULL WHERE id = ? AND claim = ? AND status = 'processing'").bind(id, claim).run();
  }
  async clearStaging(id: string) { await Promise.all((await this.items(id)).map((item) => this.files.delete(item.object_key))); }
}
