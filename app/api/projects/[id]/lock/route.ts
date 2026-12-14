import { getRequestUser } from "@/lib/auth";
import { getProject, saveProjectDesign } from "@/lib/project-store";
import { getRoomCoverage } from "@/lib/room-coverage";
import { getSceneGraphIssues } from "@/lib/scene-graph";
import { createStructureLock } from "@/lib/structure-lock";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const { id } = await context.params; const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "方案不存在。" }, { status: 404 });
  const coverage = getRoomCoverage(project.design.rooms);
  const issues = getSceneGraphIssues(project).filter((issue) => issue.severity === "block");
  if (!coverage.complete || issues.length) return Response.json({ charged: false, missingRooms: coverage.missingLabels, issues, message: [...coverage.missingLabels.map((name) => `缺少${name}`), ...issues.map((issue) => issue.message)].join("；") }, { status: 422 });
  const structureLock = createStructureLock(project);
  const next = await saveProjectDesign(id, token, { structureLock }, user.id);
  return Response.json({ project: next, structureLock });
}
