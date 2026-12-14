import { getRequestUser } from "@/lib/auth";
import { getUserOrderStatus } from "@/lib/payments";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const { id } = await context.params;
  const order = await getUserOrderStatus(id, user.id);
  if (!order) return Response.json({ message: "订单不存在。" }, { status: 404 });
  return Response.json({ order });
}
