import type { Database, FileStore } from "./runtime/storage";
import type { FangcunProject } from "./types";
import { GenerationQueue, type Dispatch, type StepExecutor } from "./generation-queue";
import type { UploadBatch, UploadBatches } from "./upload-batches";
import { validateLocalEditMask } from "./local-edit-policy";
import { compositeLocalEditPng, createWatermarkedPreviewPng } from "./image-preview";
import { generationTools } from "./generation-worker";

type EditAsset = { id: string; generation_id: string; r2_key: string; filename: string; mime_type: string; angle: string };
export type LocalEditState = {
  kind: "local_edit"; phase: "edit" | "publish"; projectId: string; sourceAssetId: string; parentGenerationId: string;
  sourceKey: string; maskKey: string; referenceKey?: string; referenceMime?: string; instruction: string; roomId: string; angle: string;
  previousLatestGenerationId: string | null; previousStatus: string; previousActiveStep: number; width: number; height: number; candidateKey?: string;
};
const permanent = (message: string): never => { throw Object.assign(new Error(message), { status: 422 }); };
async function requiredBytes(files: FileStore, key: string) {
  const object = await files.get(key); if (!object) return permanent("局部编辑资料已失效，请重新提交。");
  return new Uint8Array(await object.arrayBuffer());
}

export async function enqueueLocalEdit(input: { db: Database; files: FileStore; store: UploadBatches; batch: UploadBatch; claim: string; project: FangcunProject; userId: string; mask: File; assetId: string; referenceAssetId: string; instruction: string; platformLimit: number; userLimit: number }) {
  const { db, files, project } = input;
  if (input.instruction.length < 3 || input.instruction.length > 600) return permanent("请填写 3–600 字的局部修改要求。");
  const source = await db.prepare("SELECT a.* FROM assets a JOIN generations g ON g.id = a.generation_id AND g.project_id = a.project_id WHERE a.id = ? AND a.project_id = ? AND a.kind = 'generated' AND a.mime_type = 'image/png'").bind(input.assetId, project.id).first<EditAsset>();
  if (!source) return permanent("找不到可编辑的 PNG 效果图或所属方案版本。");
  const sourceBytes = await requiredBytes(files, source.r2_key), maskBytes = new Uint8Array(await input.mask.arrayBuffer());
  const dimensions = await validateLocalEditMask(sourceBytes, maskBytes);
  const reference = input.referenceAssetId ? await db.prepare("SELECT * FROM assets WHERE id = ? AND project_id = ? AND kind = 'appliance'").bind(input.referenceAssetId, project.id).first<EditAsset>() : null;
  if (input.referenceAssetId && (!reference || !["image/png", "image/jpeg", "image/webp"].includes(reference.mime_type))) return permanent("产品参考图片已失效，请重新选择。");
  const referenceBytes = reference ? await requiredBytes(files, reference.r2_key) : null;
  const jobId = crypto.randomUUID(), generationId = crypto.randomUUID();
  const inputs = [
    { key: `generation-inputs/${jobId}/source.png`, bytes: sourceBytes, type: "image/png" },
    { key: `generation-inputs/${jobId}/mask.png`, bytes: maskBytes, type: "image/png" },
    ...(referenceBytes ? [{ key: `generation-inputs/${jobId}/reference.bin`, bytes: referenceBytes, type: reference!.mime_type }] : []),
  ];
  // Register before writing, so account deletion can remove even an interrupted
  // preparation. These are canonical private inputs, not expiring staging URLs.
  await db.batch(inputs.map((item) => db.prepare("INSERT INTO generation_inputs (object_key, job_id, project_id, created_at) VALUES (?, ?, ?, ?)").bind(item.key, jobId, project.id, Date.now())));
  try {
    for (const item of inputs) await files.put(item.key, item.bytes, { httpMetadata: { contentType: item.type } });
    const state: LocalEditState = { kind: "local_edit", phase: "edit", projectId: project.id, sourceAssetId: source.id, parentGenerationId: source.generation_id, sourceKey: inputs[0].key, maskKey: inputs[1].key, ...(reference ? { referenceKey: inputs[2].key, referenceMime: reference.mime_type } : {}), instruction: input.instruction, roomId: project.design.selectedRoomId, angle: `${source.angle?.split(" · ")[0] || "当前房间"} · 局部修改`, previousLatestGenerationId: project.latestGenerationId, previousStatus: project.status, previousActiveStep: project.activeStep, width: dimensions.width, height: dimensions.height };
    const hooks = input.store.commitHooks(input.batch, input.claim);
    const job = await new GenerationQueue(db, files).enqueue({ id: jobId, generationId, projectId: project.id, ownerId: input.userId, roomId: state.roomId, revision: input.batch.revision, requestKey: `local-edit:${input.batch.id}`, costUnits: 1, state, platformLimit: input.platformLimit, userLimit: input.userLimit, requireMatchingRequest: true, hooks: { before: hooks.before, after: hooks.after({ jobId, generationId }) } });
    if (job.id !== jobId) {
      for (const item of inputs) await files.delete(item.key);
      await db.prepare("DELETE FROM generation_inputs WHERE job_id = ?").bind(jobId).run();
    }
    return job;
  } catch (error) {
    // An uncertain DB acknowledgement may already have queued this job. Never
    // delete inputs unless a successful read proves it was not committed.
    const committed = await db.prepare("SELECT id FROM generation_jobs WHERE id = ?").bind(jobId).first();
    if (!committed) { for (const item of inputs) await files.delete(item.key); await db.prepare("DELETE FROM generation_inputs WHERE job_id = ?").bind(jobId).run(); }
    throw error;
  }
}

export function createLocalEditExecutor(db: Database, files: FileStore, clientFactory = (timeout: number) => generationTools.openAIClient({ maxRetries: 0, timeout })): StepExecutor {
  const deadline = Date.now() + 240000;
  return {
    external: (state) => (state as LocalEditState).phase === "edit",
    async execute(task: Dispatch, resultKey: string) {
      const state = JSON.parse(task.state) as LocalEditState;
      const job = await db.prepare("SELECT j.generation_id FROM generation_jobs j JOIN projects p ON p.id = j.project_id WHERE j.id = ? AND p.id = ? AND p.deleted_at IS NULL").bind(task.job_id, state.projectId).first<{ generation_id: string }>();
      if (!job || state.kind !== "local_edit") return permanent("局部修改任务或方案已失效。");
      const source = await requiredBytes(files, state.sourceKey), mask = await requiredBytes(files, state.maskKey);
      if (state.phase === "edit") {
        await validateLocalEditMask(source, mask);
        const asFile = (bytes: Uint8Array, name: string, type: string) => new File([generationTools.fileBytes(bytes)], name, { type });
        const image = [asFile(source, "source.png", "image/png")];
        if (state.referenceKey) image.push(asFile(await requiredBytes(files, state.referenceKey), `product-reference.${state.referenceMime === "image/jpeg" ? "jpg" : state.referenceMime === "image/webp" ? "webp" : "png"}`, state.referenceMime || "image/png"));
        const remaining = deadline - Date.now();
        if (remaining < 15000) throw Object.assign(new Error("The current worker deadline is too close."), { status: 429 });
        const result = await clientFactory(Math.min(210000, remaining)).images.edit({ model: "gpt-image-2", image, mask: asFile(mask, "mask.png", "image/png"), prompt: `只修改第一张图片透明蒙版圈出的区域，蒙版之外保持原图结构、门窗、家具、材质、灯光、阴影、相机和构图。${state.referenceKey ? "第二张图片是必须准确复现的产品外观参考。" : ""}用户要求：${state.instruction}。只输出一张完整单图，禁止拼贴、文字和水印。`, n: 1, size: `${state.width}x${state.height}`, output_format: "png", quality: "medium" });
        const encoded = result.data?.[0]?.b64_json;
        if (!encoded) throw new Error("The edit service did not return an image.");
        return { state: { ...state, phase: "publish", candidateKey: resultKey }, progress: 65, currentView: state.angle, output: { encoded } };
      }
      if (state.phase !== "publish" || !state.candidateKey) return permanent("局部修改检查点无效。");
      const candidate = JSON.parse(new TextDecoder().decode(await requiredBytes(files, state.candidateKey))) as { output?: { encoded?: string } };
      if (!candidate.output?.encoded) return permanent("局部修改结果检查点已失效。");
      let composite;
      try { composite = await compositeLocalEditPng(source, generationTools.decodeBase64(candidate.output.encoded), mask); }
      catch (error) { return permanent(error instanceof Error ? error.message : "局部修改校验未通过。"); }
      const key = `projects/${state.projectId}/generations/${job.generation_id}/steps/${task.revision}.png`, previewKey = `${key}-preview.png`;
      const preview = await createWatermarkedPreviewPng(composite.bytes);
      await files.put(key, composite.bytes, { httpMetadata: { contentType: "image/png" } });
      await files.put(previewKey, preview.bytes, { httpMetadata: { contentType: "image/png" } });
      return { state, progress: 100, asset: { id: `${job.generation_id}-local`, generationId: state.parentGenerationId, angle: state.angle, key, previewKey, filename: "local-edit.png", size: composite.bytes.length }, complete: { kind: "local_edit", roomId: state.roomId, snapshot: { sourceAssetId: state.sourceAssetId, instruction: state.instruction, protectedOutsideMask: true, editablePixels: composite.editablePixels, parentGenerationId: state.parentGenerationId } } };
    },
  };
}
