import type { SupportTicket } from "./support-store";
export function supportFeedback(code:number|"saved"|"uncertain",en:boolean,id="") {
  if(code==="saved")return en?`Request saved. Reference: ${id}. This is not a refund approval.`:`问题已保存，工单号：${id}。这不代表退款已批准。`;
  if(code===429)return en?"You've reached today's support request limit. Review your submitted requests before sending another.":"今日提交次数已达上限，请先查看已有工单。";
  if(code===400)return en?"Choose a category and describe the issue in 5–2,000 characters.":"请选择问题类别，并填写 5–2000 字的问题描述。";
  if(code===403)return en?"This project or order is no longer available to this account. Check that you're signed in to the original account.":"当前账户无法关联该方案或订单，请确认使用原账户登录。";
  return en?"We couldn't confirm submission. Your text is kept. Refresh your requests, or retry the same text to avoid a duplicate.":"暂时无法确认提交结果，内容已保留。请刷新工单记录，或重试相同内容以避免重复提交。";
}
export function supportTicket(value:unknown):SupportTicket|null {
  if(!value||typeof value!=="object")return null;
  const raw=value as Record<string,unknown>;
  if(typeof raw.id!=="string"||!raw.id||raw.id.length>100||typeof raw.category!=="string"||raw.category.length>40||typeof raw.message!=="string"||raw.message.length>2000||typeof raw.status!=="string"||typeof raw.createdAt!=="string"||!Number.isFinite(Date.parse(raw.createdAt)))return null;
  if(![raw.projectId,raw.orderId].every(item=>item===null||typeof item==="string"&&item.length<=100))return null;
  return {id:raw.id,projectId:raw.projectId as string|null,orderId:raw.orderId as string|null,category:raw.category,message:raw.message,status:raw.status,createdAt:raw.createdAt};
}
export function supportHistory(value:unknown):SupportTicket[]|null {
  if(!value||typeof value!=="object"||!Array.isArray((value as {tickets?:unknown}).tickets))return null;
  const rows=(value as {tickets:unknown[]}).tickets;
  if(rows.length>20)return null;
  const tickets=rows.map(supportTicket);
  if(tickets.some(item=>!item)||new Set(tickets.map(item=>item?.id)).size!==tickets.length)return null;
  return tickets as SupportTicket[];
}
