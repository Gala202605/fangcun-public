import { getRequestUser } from "@/lib/auth";
import { getProject } from "@/lib/project-store";
import { saveFloorplanPackage } from "@/lib/floorplan-upload";
import { runtimePlatform } from "@/lib/runtime";

type RouteContext = { params: Promise<{ id: string }> };
export const maxDuration = 60;

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  if (runtimePlatform === "vercel" && (process.env.VERCEL || process.env.NODE_ENV === "production")) return Response.json({ code: "direct_upload_required", message: "请通过安全直传上传资料。" }, { status: 413 });
  const token = request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "方案不存在或访问凭证已失效。" }, { status: 404 });
  const form = await request.formData();
  const uploads = [...form.getAll("files"), form.get("file")].filter((item): item is File => item instanceof File && item.size > 0);
  return saveFloorplanPackage({ id, token, user, project, uploads });
}
