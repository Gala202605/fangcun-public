import { ensureSchema, getBindings } from "@/db";
import { addEvent, getProject } from "@/lib/project-store";
import { validateUploadContent } from "@/lib/file-validation";
import { recordMetric } from "@/lib/telemetry";
import { createDxfPreviewSvg, parseDxfPolygons, parseDxfSegments } from "@/lib/dxf-preview";
import type { RoomZone } from "@/lib/types";
import { convertDwgToPreview, getCadConversionReadiness } from "@/lib/cad-conversion";

import type { FangcunProject } from "@/lib/types";
import type { Statement } from "@/lib/runtime/storage";

const acceptedTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
  "application/acad",
  "application/x-acad",
  "application/dwg",
  "application/dxf",
]);


export async function saveFloorplanPackage(input: { id: string; token: string; user: { id: string }; project: FangcunProject; uploads: File[]; hooks?: { before: Statement[]; after: (data: Record<string, unknown>) => Statement[] } }) {
  const { id, token, user, project, uploads, hooks } = input;
  if (!uploads.length || uploads.length > 6) return Response.json({ message: "请选择户型资料。" }, { status: 400 });
  if (uploads.some((file) => file.size > 12 * 1024 * 1024)) return Response.json({ message: "每个文件不能超过 12MB。" }, { status: 400 });
  if (uploads.reduce((sum, file) => sum + file.size, 0) > 36 * 1024 * 1024) return Response.json({ message: "一次上传的资料总计不能超过 36MB。" }, { status: 400 });
  for (const file of uploads) {
    if (!acceptedTypes.has(file.type) && !/\.(dwg|dxf)$/i.test(file.name)) return Response.json({ message: `${file.name} 格式不支持。请选择 JPG、PNG、WebP、PDF、DWG 或 DXF。` }, { status: 400 });
    if (!await validateUploadContent(file)) return Response.json({ message: `${file.name} 的内容与扩展名不匹配，或文件已经损坏。` }, { status: 400 });
  }

  await ensureSchema();
  const { db, files } = getBindings();
  const now = new Date().toISOString();
  const stored: Array<{ id: string; file: File; key: string }> = [];
  try {
    for (const file of uploads) {
      const assetId = crypto.randomUUID(); const safeName = file.name.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(-100) || "floorplan";
      const key = `projects/${id}/source/${assetId}-${safeName}`;
      await files.put(key, file.stream(), { httpMetadata: { contentType: file.type || "application/octet-stream" }, customMetadata: { projectId: id, assetId, kind: "floorplan-package" } });
      stored.push({ id: assetId, file, key });
    }
  } catch {
    await Promise.all(stored.map((item) => files.delete(item.key)));
    return Response.json({ message: "户型资料上传中断，请重新选择文件。" }, { status: 503 });
  }
  const isPreview = (file: File) => file.type.startsWith("image/") || file.type === "application/pdf" || /\.(png|jpe?g|webp|pdf)$/i.test(file.name);
  const uploadedPreview = [...stored].reverse().find((item) => isPreview(item.file));
  const dxfSource = stored.find((item) => /\.dxf$/i.test(item.file.name));
  const dwgSource = stored.find((item) => /\.dwg$/i.test(item.file.name));
  let cadPreview: { id: string; key: string; filename: string; bytes: Uint8Array } | null = null;
  let dwgPreview: { id: string; key: string; filename: string; bytes: Uint8Array; mimeType: string } | null = null;
  let dxfCandidates: RoomZone[] = [];
  if (dxfSource) {
    try {
      const dxfText = new TextDecoder().decode(await dxfSource.file.arrayBuffer());
      const segments = parseDxfSegments(dxfText);
      const polygons = parseDxfPolygons(dxfText);
      const allPoints = polygons.flatMap((polygon) => polygon.points);
      const minX = allPoints.length ? Math.min(...allPoints.map((point) => point.x)) : 0;
      const maxX = allPoints.length ? Math.max(...allPoints.map((point) => point.x)) : 1;
      const minY = allPoints.length ? Math.min(...allPoints.map((point) => point.y)) : 0;
      const maxY = allPoints.length ? Math.max(...allPoints.map((point) => point.y)) : 1;
      const spanX = Math.max(1, maxX - minX); const spanY = Math.max(1, maxY - minY);
      dxfCandidates = polygons.slice().sort((first, second) => second.area - first.area).slice(0, 24).map((polygon, index) => {
        const outline = polygon.points.map((point) => ({ x: Math.max(0, Math.min(100, (point.x - minX) / spanX * 100)), y: Math.max(0, Math.min(100, 100 - (point.y - minY) / spanY * 100)) }));
        const x = Math.min(...outline.map((point) => point.x)); const y = Math.min(...outline.map((point) => point.y));
        const width = Math.max(4, Math.max(...outline.map((point) => point.x)) - x); const height = Math.max(4, Math.max(...outline.map((point) => point.y)) - y);
        return { id: `cad-room-${index + 1}`, name: `CAD候选空间 ${index + 1}`, kind: "room", x, y, width: Math.min(100 - x, width), height: Math.min(100 - y, height), outline, source: "ai" as const, reviewed: false, openings: [], confidence: .55, geometryNotes: "由 DXF 明确闭合多段线生成，尚未确认用途、墙厚和门窗。" };
      });
      const svg = createDxfPreviewSvg(dxfSource.file.name, segments);
      if (svg) {
        const previewId = crypto.randomUUID();
        const previewKey = `projects/${id}/source/${previewId}-dxf-preview.svg`;
        const bytes = new TextEncoder().encode(svg);
        await files.put(previewKey, bytes, { httpMetadata: { contentType: "image/svg+xml" }, customMetadata: { projectId: id, assetId: previewId, sourceAssetId: dxfSource.id, kind: "cad-preview" } });
        cadPreview = { id: previewId, key: previewKey, filename: `${dxfSource.file.name}.preview.svg`, bytes };
      }
    } catch {
      // The original DXF is still useful and remains stored; a preview is optional.
      cadPreview = null;
    }
  }
  if (dwgSource && getCadConversionReadiness().ready) {
    try {
      const converted = await convertDwgToPreview(dwgSource.file);
      if (converted) {
        const previewId = crypto.randomUUID();
        const previewKey = `projects/${id}/source/${previewId}-dwg-preview.${converted.extension}`;
        await files.put(previewKey, converted.bytes, { httpMetadata: { contentType: converted.mimeType }, customMetadata: { projectId: id, assetId: previewId, sourceAssetId: dwgSource.id, kind: "cad-converted-preview" } });
        dwgPreview = { id: previewId, key: previewKey, filename: `${dwgSource.file.name}.preview.${converted.extension}`, bytes: converted.bytes, mimeType: converted.mimeType };
      }
    } catch (error) {
      await recordMetric("cad_conversion_failed", { userId: user.id, projectId: id, payload: { message: error instanceof Error ? error.message : "转换失败" } });
    }
  }
  const existingSource = project.assets.find((asset) => asset.id === project.sourceAssetId);
  const keepExistingPreview = !uploadedPreview && existingSource && (existingSource.mimeType.startsWith("image/") || existingSource.mimeType === "application/pdf");
  const sourceAssetId = uploadedPreview?.id || dwgPreview?.id || (keepExistingPreview ? existingSource.id : cadPreview?.id) || stored.at(-1)?.id || project.sourceAssetId;
  const shouldResetDesign = Boolean(uploadedPreview || dwgPreview) || !project.sourceAssetId;
  const cadCount = stored.filter((item) => /\.(dwg|dxf)$/i.test(item.file.name)).length;
  const previewCount = stored.filter((item) => isPreview(item.file)).length;
  const packageData = { fileCount: stored.length, cadCount, previewCount: previewCount + (dwgPreview ? 1 : 0), cadPreview: Boolean(cadPreview || dwgPreview), cadConverted: Boolean(dwgPreview), dxfCandidates: dxfCandidates.length, recognizable: Boolean(uploadedPreview || dwgPreview), sourceAssetId, preservedDesign: !shouldResetDesign, cadConversionReady: getCadConversionReadiness().ready };
  const statements = stored.map((item) => db.prepare("INSERT INTO assets (id, project_id, kind, r2_key, filename, mime_type, size, created_at) VALUES (?, ?, 'floorplan', ?, ?, ?, ?, ?)").bind(item.id, id, item.key, item.file.name.slice(0, 160), item.file.type || "application/octet-stream", item.file.size, now));
  if (cadPreview) statements.push(db.prepare("INSERT INTO assets (id, project_id, kind, r2_key, filename, mime_type, size, created_at) VALUES (?, ?, 'floorplan', ?, ?, 'image/svg+xml', ?, ?)").bind(cadPreview.id, id, cadPreview.key, cadPreview.filename, cadPreview.bytes.byteLength, now));
  if (dwgPreview) statements.push(db.prepare("INSERT INTO assets (id, project_id, kind, r2_key, filename, mime_type, size, created_at) VALUES (?, ?, 'floorplan', ?, ?, ?, ?, ?)").bind(dwgPreview.id, id, dwgPreview.key, dwgPreview.filename, dwgPreview.mimeType, dwgPreview.bytes.byteLength, now));
  statements.push(db.prepare("UPDATE projects SET source_asset_id = ?, status = 'ready', updated_at = ? WHERE id = ?").bind(sourceAssetId, now, id));
  if (shouldResetDesign) statements.push(db.prepare("UPDATE project_designs SET selected_room_id = ?, rooms = ?, appliances = '[]', wall_edits = '[]', geometry = '{}', structure_lock = '{}', floorplan_assessment = '{}', updated_at = ? WHERE project_id = ?").bind(dxfCandidates[0]?.id || "", JSON.stringify(dxfCandidates), now, id));
  try { await db.batch([...(hooks?.before || []), ...statements, ...(hooks?.after(packageData) || [])]); }
  catch (error) { await Promise.all([...stored.map((item) => files.delete(item.key)), ...(cadPreview ? [files.delete(cadPreview.key)] : []), ...(dwgPreview ? [files.delete(dwgPreview.key)] : [])]); throw error; }
  await addEvent(id, "uploaded_package", `上传户型资料包：${stored.map((item) => item.file.name).join("、")}`, { assetIds: [...stored.map((item) => item.id), ...(cadPreview ? [cadPreview.id] : [])], cadCount, previewCount, cadPreview: Boolean(cadPreview), sourceAssetId, designReset: shouldResetDesign });
  await recordMetric("floorplan_package_uploaded", { userId: user.id, projectId: id, payload: { fileCount: stored.length, cadCount, previewCount, totalSize: stored.reduce((sum, item) => sum + item.file.size, 0) } });
  return Response.json({ project: await getProject(id, token, { ownerUserId: user.id }), package: packageData });
}
