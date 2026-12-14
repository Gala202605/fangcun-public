import type { Database, FileStore } from "./runtime/storage";

type Cleanup = { job_id: string; project_id: string; checkpoint_cursor: string; input_cursor: string; lease_token: string; failures: number };
const safeId = (value: string) => /^[a-zA-Z0-9_-]{1,100}$/.test(value);

/** Opt-in housekeeping for redundant copies of COMPLETE jobs only. No paid calls. */
export async function cleanupCompletedGeneration(db: Database, files: FileStore, clock = Date.now, maximum = 10) {
  const now = clock(), limit = Math.max(1, Math.min(20, Math.floor(maximum) || 10));
  await db.prepare(`INSERT OR IGNORE INTO generation_temp_cleanup (job_id,updated_at)
    SELECT j.id, ? FROM generation_jobs j JOIN generation_dispatch d ON d.job_id=j.id JOIN projects p ON p.id=j.project_id
    WHERE j.status='complete' AND d.status='complete' AND p.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM generation_temp_cleanup c WHERE c.job_id=j.id) ORDER BY j.created_at LIMIT 25`).bind(now).run();
  const token = crypto.randomUUID();
  const claimed = await db.prepare(`UPDATE generation_temp_cleanup SET status='running',lease_token=?,lease_until=?,updated_at=?
    WHERE job_id=(SELECT c.job_id FROM generation_temp_cleanup c JOIN generation_jobs j ON j.id=c.job_id JOIN generation_dispatch d ON d.job_id=j.id JOIN projects p ON p.id=j.project_id
      WHERE c.status IN ('pending','running') AND c.available_at<=? AND (c.lease_until IS NULL OR c.lease_until<=?)
      AND j.status='complete' AND d.status='complete' AND p.deleted_at IS NULL ORDER BY c.available_at,c.job_id LIMIT 1)
    RETURNING job_id,checkpoint_cursor,input_cursor,lease_token,failures`).bind(token,now+120000,now,now,now).first<Omit<Cleanup,"project_id">>();
  if (!claimed) return { processed: false };
  const job = await db.prepare("SELECT project_id FROM generation_jobs WHERE id=? AND status='complete'").bind(claimed.job_id).first<{project_id:string}>();
  const task = { ...claimed, project_id: job?.project_id || "" };
  let deleted = 0;
  const owned = async () => Boolean(await db.prepare(`SELECT c.job_id FROM generation_temp_cleanup c JOIN generation_jobs j ON j.id=c.job_id JOIN generation_dispatch d ON d.job_id=j.id JOIN projects p ON p.id=j.project_id
    WHERE c.job_id=? AND c.status='running' AND c.lease_token=? AND c.lease_until>? AND j.status='complete' AND d.status='complete' AND p.deleted_at IS NULL`).bind(task.job_id,token,clock()).first());
  const update = async (column: "checkpoint_cursor" | "input_cursor", key: string) => {
    const result=await db.prepare(`UPDATE generation_temp_cleanup SET ${column}=?,updated_at=? WHERE job_id=? AND status='running' AND lease_token=? AND lease_until>?`).bind(key,clock(),task.job_id,token,clock()).run();
    if (!result.meta.changes) throw new Error("Cleanup lease was lost.");
    task[column]=key;
  };
  const block = async () => {
    const result=await db.prepare("UPDATE generation_temp_cleanup SET status='blocked',lease_token=NULL,lease_until=NULL,updated_at=? WHERE job_id=? AND lease_token=? AND lease_until>?").bind(clock(),task.job_id,token,clock()).run();
    return result.meta.changes ? { processed:true,blocked:true,deleted } : { processed:true,deferred:true,deleted };
  };
  try {
    if (!safeId(task.job_id) || !safeId(task.project_id)) return await block();
    while(deleted<limit && clock()-now<40000) {
      if (!await owned()) return { processed:true,deferred:true,deleted };
      const checkpoint=await db.prepare("SELECT result_key,revision FROM generation_step_calls WHERE job_id=? AND result_key>? ORDER BY result_key LIMIT 1").bind(task.job_id,task.checkpoint_cursor).first<{result_key:string;revision:number}>();
      const input = checkpoint ? null : await db.prepare("SELECT object_key,project_id FROM generation_inputs WHERE job_id=? AND object_key>? ORDER BY object_key LIMIT 1").bind(task.job_id,task.input_cursor).first<{object_key:string;project_id:string}>();
      if (!checkpoint && !input) {
        const result=await db.prepare("UPDATE generation_temp_cleanup SET status='complete',lease_token=NULL,lease_until=NULL,updated_at=? WHERE job_id=? AND lease_token=? AND lease_until>?").bind(clock(),task.job_id,token,clock()).run();
        return result.meta.changes ? { processed:true,complete:true,deleted } : { processed:true,deferred:true,deleted };
      }
      const key=checkpoint?.result_key || input!.object_key;
      const valid=checkpoint
        ? Number.isSafeInteger(checkpoint.revision) && checkpoint.revision>=0 && key===`generation-checkpoints/${task.job_id}/${checkpoint.revision}.json`
        : input!.project_id===task.project_id && ["source.png","mask.png","reference.bin"].some(name=>key===`generation-inputs/${task.job_id}/${name}`);
      // A corrupt receipt must never widen deletion to canonical files or another job.
      if (!valid || await db.prepare("SELECT id FROM assets WHERE r2_key=? OR preview_r2_key=? LIMIT 1").bind(key,key).first()) return await block();
      if (!await owned()) return { processed:true,deferred:true,deleted };
      await files.delete(key);
      await update(checkpoint ? "checkpoint_cursor" : "input_cursor",key);
      deleted++;
    }
    await db.prepare("UPDATE generation_temp_cleanup SET status='pending',lease_token=NULL,lease_until=NULL,available_at=?,updated_at=? WHERE job_id=? AND lease_token=?").bind(clock(),clock(),task.job_id,token).run();
    return {processed:true,deleted};
  } catch {
    await db.prepare("UPDATE generation_temp_cleanup SET status='pending',lease_token=NULL,lease_until=NULL,failures=failures+1,available_at=?,updated_at=? WHERE job_id=? AND lease_token=?").bind(clock()+Math.min(3600000,60000*2**Math.min(task.failures,5)),clock(),task.job_id,token).run();
    return {processed:true,retry:true,deleted};
  }
}
