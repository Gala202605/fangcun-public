import type { AppliancePlacement, FangcunProject } from "./types";
import { sha256Bytes, validateUploadDescriptors, type UploadPurpose } from "./upload-policy";

type Progress = { phase: "prepare" | "transfer" | "verify"; completed: number; total: number };
type UploadSession = { transport: "s3" | "local" | "multipart"; batchId: string; expiresAt: number; uploads: { id: string; url: string; headers: Record<string, string> }[]; fingerprint?: string };
export function uploadErrorMessage(error: unknown, locale: "en" | "zh") {
  const message = error instanceof Error ? error.message : "";
  if (locale === "en") return message || "Upload could not be completed. Please try again.";
  const translations: Record<string, string> = {
    "Choose between one and six floor-plan files.": "每次请选择 1–6 份户型资料。",
    "Invalid filename.": "文件名无效，请修改名称后重新选择。",
    "Choose one PNG mask smaller than 4 MB.": "局部蒙版必须是一张小于 4MB 的 PNG。",
    "Choose one JPG, PNG or WebP reference image up to 8 MB.": "请选择一张不超过 8MB 的 JPG、PNG 或 WebP 参考图。",
    "Choose JPG, PNG, WebP, PDF, DWG or DXF.": "请选择 JPG、PNG、WebP、PDF、DWG 或 DXF 文件。",
    "Each file must be between 1 byte and 12 MB.": "每份资料不能为空，且不能超过 12MB。",
    "A file package cannot exceed 36 MB.": "一次上传的资料总计不能超过 36MB。",
    "File type does not match its name.": "文件内容类型与名称不匹配，请检查格式。",
    "The upload expired. Reselect your files to try again.": "本次上传已过期，请重新选择文件。",
    "Your project changed during upload. Refresh it before uploading again.": "上传期间方案已更新，请先刷新方案，再重新上传。",
    "These files are still being checked. Please retry shortly.": "资料仍在核验，请稍后重新选择相同文件以继续。",
    "Upload limit reached or the project changed. Refresh the project or try again later.": "上传次数较多，或方案已经更新。请刷新方案或稍后重试。",
    "File contents do not match the declared format.": "文件内容与格式不匹配，请检查文件是否完整。",
    "A file could not be transferred. Reselect the same files to resume, or try again later.": "文件传输暂未完成，请重新选择相同文件继续，或稍后重试。",
  };
  return translations[message] || "暂时无法确认上传结果，请重新选择相同文件以恢复，或稍后重试。";
}
export type FloorplanUploadResult = { project: FangcunProject; package: { fileCount: number; cadCount: number; previewCount: number; cadPreview?: boolean; cadConverted?: boolean; dxfCandidates?: number; recognizable: boolean; preservedDesign: boolean } };

async function json<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & { message?: string; code?: string };
  if (!response.ok) throw Object.assign(new Error(body.message || "The upload could not be completed. Please try again."), { code: body.code, status: response.status });
  return body;
}

export async function uploadFloorplanFiles(project: FangcunProject, files: File[], onProgress: (progress: Progress) => void): Promise<FloorplanUploadResult> {
  return uploadFiles<FloorplanUploadResult>(project, files, onProgress, "floorplan");
}

export async function uploadApplianceImage(project: FangcunProject, form: FormData, onProgress: (progress: Progress) => void) {
  const file = form.get("file");
  if (!(file instanceof File)) throw new Error("Choose one JPG, PNG or WebP reference image up to 8 MB.");
  const fields: Record<string, string> = {};
  for (const name of ["roomId", "name", "category", "widthMm", "depthMm", "heightMm"]) if (form.has(name)) fields[name] = String(form.get(name));
  return uploadFiles<{ project: FangcunProject; placement: AppliancePlacement }>(project, [file], onProgress, "appliance", fields);
}

export async function uploadLocalEdit(project: FangcunProject, form: FormData, onProgress: (progress: Progress) => void) {
  const mask = form.get("mask");
  if (!(mask instanceof File)) throw new Error("Choose one PNG mask smaller than 4 MB.");
  const fields: Record<string, string> = {};
  for (const name of ["assetId", "instruction", "referenceAssetId"]) if (form.has(name)) fields[name] = String(form.get(name));
  return uploadFiles<{ project: FangcunProject; job?: { id: string; status: string } }>(project, [mask], onProgress, "edit_mask", fields);
}

async function uploadFiles<T>(project: FangcunProject, files: File[], onProgress: (progress: Progress) => void, purpose: UploadPurpose, fields: Record<string, string> = {}): Promise<T> {
  onProgress({ phase: "prepare", completed: 0, total: files.length });
  // Reject oversized files before allocating memory for browser checksums.
  const descriptors = validateUploadDescriptors(files.map((file) => ({ name: file.name, type: file.type, size: file.size, sha256: "0".repeat(64) })), purpose);
  for (let index = 0; index < files.length; index++) descriptors[index].sha256 = await sha256Bytes(new Uint8Array(await files[index].arrayBuffer()));
  const fingerprint = JSON.stringify({ descriptors, fields });
  const slot = `fangcun-upload:${project.id}${purpose === "floorplan" ? "" : `:${purpose}`}`;
  const headers = { "content-type": "application/json", "x-project-token": project.accessToken };
  const complete = (batchId: string) => fetch(purpose === "floorplan" ? `/api/projects/${project.id}/uploads/${batchId}/complete` : `/api/projects/${project.id}/${purpose === "edit_mask" ? "edit" : "appliances"}`, { method: "POST", headers, ...(purpose !== "floorplan" ? { body: JSON.stringify({ batchId, ...fields }) } : {}), signal: AbortSignal.timeout(65000) }).then(json<T>);
  let session: UploadSession | null = null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(slot) || "null") as UploadSession | null;
    if (saved?.fingerprint === fingerprint && saved.batchId) {
      onProgress({ phase: "verify", completed: files.length, total: files.length });
      try { const restored = await complete(saved.batchId); sessionStorage.removeItem(slot); return restored; }
      catch (error) {
        const failure = error as { code?: string; status?: number };
        if (failure.code === "upload_expired" || failure.code === "project_changed" || failure.status === 404) { sessionStorage.removeItem(slot); throw error; }
        if (failure.status === 409) throw error;
        if (saved.expiresAt > Date.now()) session = saved;
      }
    }
  } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  session ??= await fetch(`/api/projects/${project.id}/uploads`, { method: "POST", headers, body: JSON.stringify({ files: descriptors, purpose }) }).then(json<UploadSession>);
  if (!session || !["multipart", "s3", "local"].includes(session.transport)) throw new Error("The upload session could not be prepared.");
  if (session.transport === "multipart") {
    const form = new FormData(); files.forEach((file) => form.append(purpose === "edit_mask" ? "mask" : purpose === "appliance" ? "file" : "files", file));
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    onProgress({ phase: "transfer", completed: 0, total: files.length });
    return fetch(`/api/projects/${project.id}/${purpose === "edit_mask" ? "edit" : purpose === "appliance" ? "appliances" : "upload"}`, { method: "POST", headers: { "x-project-token": project.accessToken }, body: form }).then(json<T>);
  }
  session.fingerprint = fingerprint;
  sessionStorage.setItem(slot, JSON.stringify(session));
  for (let index = 0; index < files.length; index++) {
    const upload = session.uploads[index];
    if (!upload) throw new Error("The upload session is incomplete. Please choose your files again.");
    const url = new URL(upload.url, window.location.origin);
    const local = session.transport === "local" && url.origin === window.location.origin;
    if (!local && url.protocol !== "https:") throw new Error("The upload address is not secure.");
    onProgress({ phase: "transfer", completed: index, total: files.length });
    const response = await fetch(url.href, { method: "PUT", credentials: local ? "same-origin" : "omit", redirect: "error", headers: { ...upload.headers, ...(local ? { "x-project-token": project.accessToken } : {}) }, body: files[index], signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw new Error("A file could not be transferred. Reselect the same files to resume, or try again later.");
  }
  onProgress({ phase: "verify", completed: files.length, total: files.length });
  const result = await complete(session.batchId);
  sessionStorage.removeItem(slot);
  return result;
}
