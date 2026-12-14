import type { Database } from "./runtime/storage";
import type { FangcunProject, ProjectDesign } from "./types";
import { saveProjectDesign } from "./project-store";

export class FloorplanAnalysisConflict extends Error {
  constructor() { super("识别期间项目已更新，本次结果未覆盖新内容。请刷新项目后核对，再决定是否重新识别。"); }
}

export async function commitFloorplanAnalysis(db: Database, project: FangcunProject, ownerId: string, analysisId: string, result: unknown, design: Partial<ProjectDesign>) {
  try {
    const next = await saveProjectDesign(project.id, project.accessToken, design, ownerId, {
      before: [db.prepare(`INSERT INTO floorplan_analyses (id, project_id, asset_id, status, result, created_at, updated_at)
        VALUES (?, ?, ?, 'complete', CASE WHEN EXISTS (
          SELECT 1 FROM projects p JOIN floorplan_analyses a ON a.project_id = p.id JOIN project_designs d ON d.project_id = p.id
          WHERE p.id = ? AND p.access_token = ? AND p.owner_user_id = ? AND p.updated_at = ?
            AND p.source_asset_id = ? AND p.deleted_at IS NULL AND p.status != 'generating'
            AND a.id = ? AND a.status = 'running'
            AND d.rooms = ? AND d.appliances = ? AND d.wall_edits = ?
        ) THEN ? ELSE NULL END, ?, ?)
        ON CONFLICT(id) DO UPDATE SET status = excluded.status, result = excluded.result, error = NULL, updated_at = excluded.updated_at`)
        .bind(analysisId, project.id, project.sourceAssetId, project.id, project.accessToken, ownerId, project.updatedAt, project.sourceAssetId, analysisId, JSON.stringify(project.design.rooms), JSON.stringify(project.design.appliances), JSON.stringify(project.design.wallEdits), JSON.stringify(result), new Date().toISOString(), new Date().toISOString())],
      after: [],
    });
    // result is NOT NULL in both supported schemas. The conditional INSERT
    // aborts the entire design-write batch if its source/revision disappeared,
    // including a deletion between the pre-read and the transaction.
    if (!next) throw new FloorplanAnalysisConflict();
    return next;
  } catch (error) {
    if (/NOT NULL constraint failed: floorplan_analyses\.result/i.test(String(error))) throw new FloorplanAnalysisConflict();
    throw error;
  }
}
