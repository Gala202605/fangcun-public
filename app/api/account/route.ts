import { deleteAccountData, listArchivedProjects, listUserOrders, listUserProjects, touchAccount } from "@/lib/account-store";
import { getRequestUser } from "@/lib/auth";
import { recordMetric } from "@/lib/telemetry";
import { ensureSchema, getBindings } from "@/db";

export async function GET(request: Request) {
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401,headers:{"cache-control":"no-store"} });
  const account = await touchAccount(user);
  const [projects, archivedProjects, orders] = await Promise.all([listUserProjects(user.id), listArchivedProjects(user.id), listUserOrders(user.id)]);
  return Response.json({ account, projects, archivedProjects, orders },{headers:{"cache-control":"no-store"}});
}

export async function DELETE(request: Request) {
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "请先登录。" }, { status: 401 });
  const raw:unknown=await request.json().catch(()=>null);
  const body=(raw&&typeof raw==="object"?raw:{}) as {confirmation?:unknown;accountId?:unknown};
  if (body.confirmation !== "永久删除") return Response.json({ message: "请输入“永久删除”确认。" }, { status: 400 });
  if(body.accountId!==user.id)return Response.json({code:"account_changed",message:"The signed-in account no longer matches the deletion confirmation."},{status:409,headers:{"cache-control":"no-store"}});
  await ensureSchema();
  const { db } = getBindings();
  if (await db.prepare("SELECT id FROM orders WHERE user_id = ? AND status = 'pending' LIMIT 1").bind(user.id).first()) return Response.json({ code: "pending_order", message: "仍有订单等待支付确认，请核对购买记录后再删除账户。" }, { status: 409 });
  if (await db.prepare("SELECT j.id FROM generation_jobs j JOIN projects p ON p.id = j.project_id WHERE p.owner_user_id = ? AND j.status IN ('queued', 'running') LIMIT 1").bind(user.id).first()) return Response.json({ code: "generation_running", message: "方案仍在生成，请等待任务结束后再删除账户。" }, { status: 409 });
  await recordMetric("account_deleted", { userId: user.id });
  await deleteAccountData(user.id);
  return Response.json({ deleted: true });
}
