import type { Database, FileStore } from "./runtime/storage";
import type { FangcunProject } from "./types";
import type { Dispatch, StepExecutor, StepResult } from "./generation-queue";
import { generationTools as tools, type GenerationTarget, type SceneManifest, type ViewQualityReport } from "./generation-worker";
import { assertStructureLockCurrent } from "./structure-lock";
import { createPerspectiveControlPng, createSceneControlPng } from "./scene-control-map";
import { createWatermarkedPreviewPng } from "./image-preview";
import { isQualityReportPassed } from "./generation-policy";
import { generationLocale } from "./generation-language";
import type { Locale } from "./i18n";
import { generationUsageLimits } from "./usage-policy";

export type NativeGenerationState = {
  version: 1; phase: "manifest" | "image" | "audit" | "publish" | "finish";
  outputLocale?: Locale;
  project: FangcunProject; targets: GenerationTarget[]; createdAt: string;
  manifest?: SceneManifest; index: number; refinements: number;
  candidateKey?: string; issues?: string[]; anchors: Record<string, string>; reports: ViewQualityReport[];
};
export function initialGenerationState(project: FangcunProject, outputLocale: unknown = "zh"): NativeGenerationState {
  assertStructureLockCurrent(project);
  return { version: 1, phase: "manifest", outputLocale: generationLocale(outputLocale), project: tools.frozenProject(project), targets: tools.generationTargets(project), createdAt: new Date().toISOString(), index: 0, refinements: 0, anchors: {}, reports: [] };
}
function permanent(message: string): never { throw Object.assign(new Error(message), { status: 422 }); }
export function nativeGenerationReady(environment: Record<string, string | undefined> = process.env) {
  return environment.GENERATION_WORKER_ENABLED === "true" && (environment.CRON_SECRET?.length || 0) >= 32 && generationUsageLimits(environment) !== null;
}

/** Each invocation makes zero or one provider call. Results live in private R2. */
export function createNativeGenerationExecutor(db: Database, files: FileStore, clientFactory = (timeout: number) => tools.openAIClient({ maxRetries: 0, timeout })): StepExecutor {
  const deadline = Date.now() + 240000;
  const client = () => {
    const remaining = deadline - Date.now();
    if (remaining < 15000) throw Object.assign(new Error("Not enough time remains to start a model request."), { status: 429, code: "worker_deadline" });
    return clientFactory(Math.min(210000, remaining));
  };
  const bytes = async (key: string) => {
    const object = await files.get(key);
    if (!object) return permanent("A saved generation input is missing.");
    return new Uint8Array(await object.arrayBuffer());
  };
  const dataUrl = (value: Uint8Array, mime = "image/png") => `data:${mime};base64,${tools.encodeBase64(value)}`;
  const file = (value: Uint8Array, name: string, type = "image/png") => new File([tools.fileBytes(value)], name, { type });
  const candidate = async (state: NativeGenerationState) => {
    if (!state.candidateKey) return permanent("Candidate checkpoint is missing.");
    const result = JSON.parse(new TextDecoder().decode(await bytes(state.candidateKey))) as { output?: { encoded?: string } };
    if (!result.output?.encoded) return permanent("Candidate checkpoint is invalid.");
    return result.output.encoded;
  };
  return {
    external: (value) => ["manifest", "image", "audit"].includes((value as NativeGenerationState).phase),
    async execute(task: Dispatch, resultKey: string): Promise<StepResult> {
      const state = JSON.parse(task.state) as NativeGenerationState;
      if (state.version !== 1 || !state.targets.length || !["manifest", "image", "audit", "publish", "finish"].includes(state.phase)) return permanent("Unknown generation checkpoint.");
      const { project } = state;
      const job = await db.prepare("SELECT j.generation_id FROM generation_jobs j JOIN projects p ON p.id = j.project_id WHERE j.id = ? AND p.id = ? AND p.deleted_at IS NULL").bind(task.job_id, project.id).first<{ generation_id: string }>();
      if (!job) return permanent("Project is no longer available.");
      assertStructureLockCurrent(project);
      const progress = Math.min(94, 12 + Math.round(state.index / state.targets.length * 80));
      const next = (changes: Partial<NativeGenerationState>, extras: Partial<StepResult> = {}): StepResult => ({ state: { ...state, ...changes }, progress, ...extras });
      if (state.phase === "finish") {
        if (state.reports.length !== state.targets.length || !state.reports.every(isQualityReportPassed)) return permanent("Not every view passed the quality gate.");
        const assets = (await db.prepare("SELECT angle, r2_key, preview_r2_key FROM assets WHERE project_id = ? AND generation_id = ? AND kind = 'generated'").bind(project.id, job.generation_id).all<{ angle: string; r2_key: string; preview_r2_key: string }>()).results;
        for (const target of state.targets) {
          const angle = `${target.room.name} · ${target.view}`, asset = assets.find((item) => item.angle === angle);
          if (!asset || !state.reports.some((report) => report.angle === angle && isQualityReportPassed(report)) || !await files.head(asset.r2_key) || !await files.head(asset.preview_r2_key)) return permanent("A reviewed output or preview is missing.");
        }
        return next({}, { complete: { roomId: project.design.selectedRoomId, snapshot: { design: project.design, styleKey: project.styleKey, material: project.material, light: project.light, structureFingerprint: project.design.structureLock?.fingerprint, outputTargets: state.targets.map((target) => `${target.room.name}:${target.view}`), sceneManifest: state.manifest, qualityReports: state.reports } } });
      }
      if (state.phase === "publish") {
        const target = state.targets[state.index], report = state.reports.at(-1), angle = `${target.room.name} · ${target.view}`;
        if (!report || report.angle !== angle || !isQualityReportPassed(report)) return permanent("The view has not passed review.");
        const image = tools.decodeBase64(await candidate(state));
        const preview = await createWatermarkedPreviewPng(image);
        const key = `projects/${project.id}/generations/${job.generation_id}/steps/${task.revision}.png`, previewKey = `${key}-preview.png`;
        await files.put(key, image, { httpMetadata: { contentType: "image/png" } });
        await files.put(previewKey, preview.bytes, { httpMetadata: { contentType: "image/png" } });
        return next({ phase: state.index + 1 === state.targets.length ? "finish" : "image", index: state.index + 1, refinements: 0, candidateKey: undefined, issues: undefined, anchors: { ...state.anchors, [target.room.id]: state.anchors[target.room.id] || key } }, {
          asset: { id: `${job.generation_id}-${state.index}`, angle, key, previewKey, filename: `${String(state.index + 1).padStart(2, "0")}-${angle}.png`, size: image.byteLength }, qualityReports: state.reports,
        });
      }
      // Disable SDK retries: replay is controlled by the persisted call ledger.
      const source = await db.prepare("SELECT r2_key, filename, mime_type FROM assets WHERE id = ? AND project_id = ?").bind(project.sourceAssetId, project.id).first<{ r2_key: string; filename: string; mime_type: string }>();
      if (!source || !["image/png", "image/jpeg", "image/webp"].includes(source.mime_type)) return permanent("A supported floor-plan image is required.");
      const sourceBytes = await bytes(source.r2_key);
      if (state.phase === "manifest") {
        const manifest = await tools.buildSceneManifest(client(), project, dataUrl(sourceBytes, source.mime_type), true, generationLocale(state.outputLocale));
        return next({ phase: "image", manifest }, { blueprint: { version: 1, outputLocale: generationLocale(state.outputLocale), createdAt: state.createdAt, sourceAssetId: project.sourceAssetId, structureFingerprint: project.design.structureLock?.fingerprint, project, targets: state.targets, sceneManifest: manifest } });
      }
      if (!state.manifest) return permanent("Scene manifest is missing.");
      const target = state.targets[state.index];
      if (!target) return permanent("Target view is missing.");
      const angle = `${target.room.name} · ${target.view}`, roomManifest = state.manifest.rooms.find((room) => room.roomId === target.room.id);
      const control = await createSceneControlPng(project, target.room.id), perspective = await createPerspectiveControlPng(project, target.room.id, target.view, target.camera);
      const anchor = state.anchors[target.room.id] ? await bytes(state.anchors[target.room.id]) : null;
      if (state.phase === "image") {
        const references: File[] = [];
        for (const placement of project.design.appliances.filter((item) => item.roomId === target.room.id && item.assetId).slice(0, 10)) {
          const asset = await db.prepare("SELECT r2_key, filename, mime_type FROM assets WHERE id = ? AND project_id = ? AND kind = 'appliance'").bind(placement.assetId, project.id).first<{ r2_key: string; filename: string; mime_type: string }>();
          if (asset) references.push(file(await bytes(asset.r2_key), asset.filename, asset.mime_type));
        }
        const inputs = [file(sourceBytes, source.filename, source.mime_type), file(control, "plan-control.png"), file(perspective, "camera-control.png"), ...(anchor ? [file(anchor, "room-anchor.png")] : []), ...references];
        if (state.refinements > 0) inputs.unshift(file(tools.decodeBase64(await candidate(state)), "candidate-to-correct.png"));
        const prompt = `${tools.targetPrompt(project, target, state.refinements ? "refine-view" : anchor ? "novel-view" : "establish", roomManifest)}\n全屋固定规则：${state.manifest.globalRules.join("；")}\n输入顺序：${state.refinements ? "待修正候选图、" : ""}原户型图、俯视结构图、当前机位透视图${anchor ? "、固定房间基准图" : ""}、产品参考图。${state.refinements ? `必须逐项修正这些审查问题，不能仅更换装饰：${state.issues?.join("；")}` : ""}`;
        const response = await client().images.edit({ model: "gpt-image-2", image: inputs, prompt, n: 1, size: "1536x1024", quality: "medium" });
        const encoded = response.data?.[0]?.b64_json;
        if (!encoded) throw new Error("The image response did not contain a result.");
        return next({ phase: "audit", candidateKey: resultKey }, { output: { encoded }, currentView: angle });
      }
      const encoded = await candidate(state);
      const score = tools.normalizedAuditScore;
      let passed: boolean, issues: string[], report: ViewQualityReport;
      if (anchor) {
        const audit = await tools.auditSameRoomView(client(), tools.encodeBase64(anchor), dataUrl(perspective), encoded, target, generationLocale(state.outputLocale));
        passed = audit.consistent === true && audit.single_view === true && score(audit.score) >= 75 && score(audit.layout_score) >= 80 && score(audit.viewpoint_score) >= 70;
        issues = audit.issues || [];
        report = { angle, outputLocale: generationLocale(state.outputLocale), savedAt: new Date().toISOString(), consistency: { room: target.room.name, view: target.view, score: score(audit.score), layoutScore: score(audit.layout_score), viewpointScore: score(audit.viewpoint_score), singleView: audit.single_view === true, retries: state.refinements, passed, issues } };
      } else {
        const audit = await tools.auditFloorplanFidelity(client(), dataUrl(sourceBytes, source.mime_type), dataUrl(control), dataUrl(perspective), encoded, target, roomManifest, generationLocale(state.outputLocale));
        passed = audit.passed === true && audit.single_view === true && score(audit.score) >= 80 && score(audit.structure_score) >= 80 && score(audit.scale_score) >= 70;
        issues = audit.issues || [];
        report = { angle, outputLocale: generationLocale(state.outputLocale), savedAt: new Date().toISOString(), fidelity: { room: target.room.name, view: target.view, score: score(audit.score), structureScore: score(audit.structure_score), scaleScore: score(audit.scale_score), singleView: audit.single_view === true, retries: state.refinements, passed, issues } };
      }
      if (!passed) {
        if (state.refinements >= 2) return permanent("The view did not pass quality review after two corrections.");
        return next({ phase: "image", refinements: state.refinements + 1, issues }, { currentView: angle });
      }
      const reports = [...state.reports, report];
      return next({ phase: "publish", reports }, { qualityReports: reports, currentView: angle });
    },
  };
}
