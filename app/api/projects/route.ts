import { createProject } from "@/lib/project-store";
import { getRequestUser } from "@/lib/auth";
import { listUserProjects, touchAccount } from "@/lib/account-store";
import { recordMetric } from "@/lib/telemetry";

export async function GET(request: Request) {
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录后查看自己的方案。" }, { status: 401 });
  const account = await touchAccount(user);
  return Response.json({ account, projects: await listUserProjects(user.id) });
}

export async function POST(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return Response.json({ message: "请先登录后创建方案。" }, { status: 401 });
    await touchAccount(user);
    const raw = await request.json().catch(() => ({}));
    const body = raw && typeof raw === "object" ? raw as { title?: string; city?: string } : {};
    const project = await createProject(body, user.id);
    await recordMetric("project_created", { userId: user.id, projectId: project?.id });
    return Response.json({ project }, { status: 201 });
  } catch (error) {
    console.error(error);
    return Response.json({ message: "创建方案失败，请稍后重试。" }, { status: 500 });
  }
}
