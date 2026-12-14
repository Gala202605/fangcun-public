import { getProject, saveProjectDesign, updateProject } from "@/lib/project-store";
import type { ProjectDesign } from "@/lib/types";
import { getRequestUser } from "@/lib/auth";
import { setProjectArchived } from "@/lib/account-store";

type RouteContext = { params: Promise<{ id: string }> };

function tokenFrom(request: Request) {
  return new URL(request.url).searchParams.get("token") || request.headers.get("x-project-token") || "";
}

export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const project = await getProject(id, tokenFrom(request), { ownerUserId: user.id });
  if (!project) return Response.json({ message: "方案不存在或访问凭证已失效。" }, { status: 404 });
  return Response.json({ project });
}

export async function PATCH(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const raw = await request.json().catch(() => ({}));
  const input = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const token = tokenFrom(request);
  const project = input.design && typeof input.design === "object"
    ? await saveProjectDesign(id, token, input.design as Partial<ProjectDesign>, user.id)
    : await updateProject(id, token, input, user.id);
  if (!project) return Response.json({ message: "方案不存在或访问凭证已失效。" }, { status: 404 });
  return Response.json({ project });
}

export async function DELETE(request: Request, context: RouteContext) {
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const { id } = await context.params;
  const result = await setProjectArchived(id, user.id, true);
  if (!result.ok) return Response.json({ message: result.code === "generating" ? "方案仍在生成中，请等待完成或失败后再归档。" : "方案不存在。" }, { status: result.code === "generating" ? 409 : 404 });
  return Response.json({ archived: true, message: "方案已移入归档，可随时恢复。" });
}

export async function POST(request: Request, context: RouteContext) {
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const raw:unknown=await request.json().catch(()=>null);
  const body=(raw&&typeof raw==="object"?raw:{}) as {action?:unknown};
  if (body.action !== "restore") return Response.json({ message: "不支持的操作。" }, { status: 400 });
  const { id } = await context.params;
  const result = await setProjectArchived(id, user.id, false);
  if (!result.ok) return Response.json({ message: "归档方案不存在。" }, { status: 404 });
  return Response.json({ restored: true, message: "方案已恢复到我的方案。" });
}
