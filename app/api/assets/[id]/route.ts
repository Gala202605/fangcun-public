import { ensureSchema, getBindings } from "@/db";
import { createWatermarkedPreviewPng } from "@/lib/image-preview";
import { getRequestUser } from "@/lib/auth";

type RouteContext = { params: Promise<{ id: string }> };
type AssetAccessRow = { r2_key: string; preview_r2_key: string | null; filename: string; mime_type: string; kind: string; plan_code: string; lifetime: number; owner_access: number };

export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const token = new URL(request.url).searchParams.get("token") || "";
  const user = await getRequestUser(request);
  await ensureSchema();
  const { db, files } = getBindings();
  const asset = await db.prepare(
    `SELECT a.r2_key, a.preview_r2_key, a.filename, a.mime_type, a.kind,
     CASE WHEN p.access_token = ? THEN 1 ELSE 0 END AS owner_access,
     COALESCE(e.plan_code, 'preview') AS plan_code, COALESCE(e.lifetime, 0) AS lifetime
     FROM assets a JOIN projects p ON p.id = a.project_id
     LEFT JOIN project_shares s ON s.project_id = p.id AND s.revoked_at IS NULL
     LEFT JOIN project_entitlements e ON e.project_id = p.id
     WHERE a.id = ? AND ((p.access_token = ? AND p.owner_user_id = ?) OR (s.token = ? AND (s.expires_at IS NULL OR s.expires_at > ?))) LIMIT 1`,
  ).bind(token, id, token, user?.id || "", token, new Date().toISOString()).first<AssetAccessRow>();
  if (!asset) return new Response("Not found", { status: 404 });
  const lockedPreview = asset.kind === "generated" && (!asset.owner_access || (asset.plan_code === "preview" && !asset.lifetime));
  let selectedKey = lockedPreview ? asset.preview_r2_key : asset.r2_key;
  if (lockedPreview && !selectedKey) {
    try {
      const original = await files.get(asset.r2_key);
      if (!original || asset.mime_type !== "image/png") throw new Error("原始图片暂不可用。");
      const preview = await createWatermarkedPreviewPng(new Uint8Array(await original.arrayBuffer()));
      selectedKey = asset.r2_key.replace(/\.png$/i, "") + "-preview.png";
      await files.put(selectedKey, preview.bytes, { httpMetadata: { contentType: "image/png" }, customMetadata: { sourceKey: asset.r2_key, preview: "watermarked" } });
      await db.prepare("UPDATE assets SET preview_r2_key = ? WHERE id = ? AND preview_r2_key IS NULL").bind(selectedKey, id).run();
    } catch {
      return new Response("安全预览正在准备，请稍后刷新。", { status: 503, headers: { "Cache-Control": "no-store" } });
    }
  }
  const object = selectedKey ? await files.get(selectedKey) : null;
  if (!object && lockedPreview) {
    await db.prepare("UPDATE assets SET preview_r2_key = NULL WHERE id = ?").bind(id).run();
    return new Response("安全预览正在准备，请稍后刷新。", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  if (!object) return new Response("Not found", { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Content-Type", asset.mime_type);
  headers.set("Cache-Control", "private, max-age=300");
  headers.set("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(asset.filename)}`);
  headers.set("X-Content-Type-Options", "nosniff");
  if (lockedPreview) headers.set("X-Fangcun-Preview", "watermarked-low-resolution");
  return new Response(object.body, { headers });
}
