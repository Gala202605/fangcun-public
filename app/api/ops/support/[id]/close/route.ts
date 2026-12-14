import { ensureSchema, getBindings } from "@/db";
import { getRequestUser, isAdminUser } from "@/lib/auth";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  const user = await getRequestUser(request);
  if (!user || !isAdminUser(user)) return Response.json({ message: "无权执行维护操作。" }, { status: 403 });
  const { id } = await context.params;
  await ensureSchema();
  const { db } = getBindings();
  const result = await db.prepare("UPDATE support_requests SET status = 'closed' WHERE id = ? AND status = 'open'").bind(id).run();
  return Response.json({ closed: Boolean(result.meta.changes) });
}
