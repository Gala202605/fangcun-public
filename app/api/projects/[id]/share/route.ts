import { rotateProjectShare } from "@/lib/project-store";
import { getRequestUser } from "@/lib/auth";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = request.headers.get("x-project-token") || "";
  const project = await rotateProjectShare(id, token, user.id);
  if (!project) return Response.json({ message: "方案不存在或访问凭证已失效。" }, { status: 404 });
  return Response.json({ project });
}
