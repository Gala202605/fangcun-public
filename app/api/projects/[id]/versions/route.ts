import { ensureSchema, getBindings } from "@/db";
import { getRequestUser } from "@/lib/auth";
import { getProject } from "@/lib/project-store";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const { id } = await context.params;
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const token = new URL(request.url).searchParams.get("token") || request.headers.get("x-project-token") || "";
  if (!await getProject(id, token, { ownerUserId: user.id })) return Response.json({ message: "方案不存在。" }, { status: 404 });
  await ensureSchema();
  const { db } = getBindings();
  const rows = await db.prepare("SELECT id, generation_id, room_id, kind, label, snapshot, created_at FROM project_versions WHERE project_id = ? ORDER BY created_at DESC LIMIT 50")
    .bind(id).all<{ id: string; generation_id: string | null; room_id: string | null; kind: string; label: string; snapshot: string; created_at: string }>();
  return Response.json({ versions: (rows.results || []).map((row) => ({ id: row.id, generationId: row.generation_id, roomId: row.room_id, kind: row.kind, label: row.label, snapshot: JSON.parse(row.snapshot || "{}"), createdAt: row.created_at })) });
}
