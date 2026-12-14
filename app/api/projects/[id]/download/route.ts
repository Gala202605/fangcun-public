import { ensureSchema, getBindings } from "@/db";
import { getRequestUser } from "@/lib/auth";
import { getProject } from "@/lib/project-store";
import { recordMetric } from "@/lib/telemetry";
import { bytesEntry, createZipStream } from "@/lib/zip-stream";

type RouteContext = { params: Promise<{ id: string }> };
type DownloadAsset = { r2_key: string; filename: string };

export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = new URL(request.url).searchParams.get("token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "方案不存在或访问凭证已失效。" }, { status: 404 });
  if (project.entitlement.planCode === "preview" && !project.entitlement.lifetime) return Response.json({ message: "付款后才能下载无水印高清全套。" }, { status: 402 });
  if (project.status !== "complete" || !project.latestGenerationId) return Response.json({ message: "全屋方案尚未完整生成。" }, { status: 409 });

  await ensureSchema();
  const { db, files } = getBindings();
  const result = await db.prepare(
    "SELECT r2_key, filename FROM assets WHERE project_id = ? AND generation_id = ? AND kind = 'generated' ORDER BY created_at ASC",
  ).bind(id, project.latestGenerationId).all<DownloadAsset>();
  const assets = result.results || [];
  if (!assets.length) return Response.json({ message: "当前方案没有可下载的效果图。" }, { status: 404 });
  for (const asset of assets) if (!await files.head(asset.r2_key)) return Response.json({ message: "部分高清文件正在恢复，请稍后再试。" }, { status: 503 });

  const summary = new TextEncoder().encode([
    `方寸全屋效果图方案：${project.title}`,
    `建筑面积：${project.area}㎡`, `层高：${project.height}m`, `风格：${project.styleKey}`,
    `效果图数量：${assets.length}张`, "", "效果图用于装修沟通，不替代施工图、结构鉴定或现场复尺。",
  ].join("\r\n"));
  const entries = [
    bytesEntry("00-方案说明.txt", summary),
    ...assets.map((asset, index) => ({
      name: `${String(index + 1).padStart(2, "0")}-${asset.filename.replace(/^\d+-/, "")}`,
      open: async () => {
        const object = await files.get(asset.r2_key);
        if (!object) throw new Error("高清文件已失效。");
        return object.body;
      },
    })),
  ];
  await recordMetric("high_resolution_package_downloaded", { userId: user.id, projectId: id, payload: { imageCount: assets.length } });
  const safeTitle = project.title.replace(/[\\/:*?"<>|]/g, "-").slice(0, 60) || "方寸全屋方案";
  return new Response(createZipStream(entries), { headers: {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${safeTitle}-高清全套.zip`)}`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  } });
}
