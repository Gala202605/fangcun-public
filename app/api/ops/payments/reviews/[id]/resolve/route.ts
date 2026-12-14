import { ensureSchema, getBindings } from "@/db";
import { getRequestUser, isAdminUser } from "@/lib/auth";
import { resolvePaymentReview } from "@/lib/payment-reviews";

type Context = { params: Promise<{ id: string }> };
export async function POST(request: Request, context: Context) {
  const user = await getRequestUser(request);
  if (!user || !isAdminUser(user)) return new Response(null, { status: 403 });
  const { id } = await context.params;
  const body = await request.json().catch(() => ({})) as { fingerprint?: unknown; note?: unknown };
  if (typeof body.fingerprint !== "string" || body.fingerprint.length > 2000 || typeof body.note !== "string") return Response.json({ message: "请填写核实记录。" }, { status: 400 });
  await ensureSchema();
  try {
    const resolved = await resolvePaymentReview(getBindings().db, { id, fingerprint: body.fingerprint, note: body.note, actorId: user.id });
    return resolved ? Response.json({ resolved: true }) : Response.json({ message: "待办状态已更新，请刷新后重新核实。" }, { status: 409 });
  } catch { return Response.json({ message: "请填写 4–500 字的处理记录；此操作不会退款或更改权益。" }, { status: 400 }); }
}
