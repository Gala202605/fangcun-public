import type { Database } from "./runtime/storage";

export const supportSchema = [
  `CREATE TABLE IF NOT EXISTS support_request_keys (user_id TEXT NOT NULL,request_key TEXT NOT NULL,ticket_id TEXT NOT NULL UNIQUE,order_id TEXT,PRIMARY KEY(user_id,request_key))`,
  `CREATE INDEX IF NOT EXISTS idx_support_owner_created ON support_requests(user_id,created_at)`,
];
export const supportCategories = ["使用问题", "生成失败", "支付与退款", "隐私与删除"] as const;
export type SupportTicket = { id:string; projectId:string|null; orderId:string|null; category:string; message:string; status:string; createdAt:string };
export class SupportError extends Error { constructor(readonly status:number,readonly code:string){super(code);} }
export type SupportSubmission = { projectId:string;orderId:string;category:string;message:string;requestKey:string };
export function supportSubmission(value:unknown):SupportSubmission {
  if (!value || typeof value!=="object") throw new SupportError(400,"invalid_support_request");
  const raw=value as Record<string,unknown>;
  const message=typeof raw.message==="string"?raw.message.trim():"";
  const category=typeof raw.category==="string"?raw.category:"";
  const projectId=raw.projectId===undefined||raw.projectId===null?"":raw.projectId;
  const orderId=raw.orderId===undefined||raw.orderId===null?"":raw.orderId;
  if(message.length<5||message.length>2000||!supportCategories.includes(category as typeof supportCategories[number])||typeof raw.requestKey!=="string"||!/^[a-zA-Z0-9_-]{16,100}$/.test(raw.requestKey)||typeof projectId!=="string"||projectId.length>100||typeof orderId!=="string"||orderId.length>100) throw new SupportError(400,"invalid_support_request");
  return {projectId,orderId,category,message,requestKey:raw.requestKey};
}
export async function listSupport(db:Database,userId:string):Promise<SupportTicket[]> {
  return (await db.prepare(`SELECT s.id,s.project_id AS projectId,k.order_id AS orderId,s.category,s.message,s.status,s.created_at AS createdAt FROM support_requests s LEFT JOIN support_request_keys k ON k.ticket_id=s.id WHERE s.user_id=? ORDER BY s.created_at DESC,s.id DESC LIMIT 20`).bind(userId).all<SupportTicket>()).results;
}
export async function submitSupport(db:Database,userId:string,input:SupportSubmission,now=new Date().toISOString()) {
  const read=()=>db.prepare(`SELECT s.id,s.project_id AS projectId,k.order_id AS orderId,s.category,s.message,s.status,s.created_at AS createdAt FROM support_request_keys k JOIN support_requests s ON s.id=k.ticket_id WHERE k.user_id=? AND k.request_key=? AND s.user_id=?`).bind(userId,input.requestKey,userId).first<SupportTicket>();
  const existing=await read();
  const verify=(ticket:SupportTicket)=>{
    if((ticket.projectId||"")!==input.projectId||(ticket.orderId||"")!==input.orderId||ticket.category!==input.category||ticket.message!==input.message)throw new SupportError(409,"support_request_key_conflict");
    return ticket;
  };
  if(existing)return {ticket:verify(existing),replayed:true};
  const contextSql=`EXISTS (SELECT 1 FROM users WHERE id=? AND deleted_at IS NULL)
    AND (?='' OR EXISTS (SELECT 1 FROM projects WHERE id=? AND owner_user_id=?))
    AND (?='' OR EXISTS (SELECT 1 FROM orders WHERE id=? AND user_id=? AND (?='' OR project_id=?)))`;
  const context=[userId,input.projectId,input.projectId,userId,input.orderId,input.orderId,userId,input.projectId,input.projectId];
  if(!await db.prepare(`SELECT 1 WHERE ${contextSql}`).bind(...context).first())throw new SupportError(403,"support_context_unavailable");
  const id=crypto.randomUUID(),dayStart=now.slice(0,10)+"T00:00:00.000Z";
  await db.batch([
    db.prepare(`INSERT INTO support_request_keys(user_id,request_key,ticket_id,order_id) SELECT ?,?,?,? WHERE ${contextSql}
      AND (SELECT COUNT(*) FROM support_requests WHERE user_id=? AND created_at>=?)<20 ON CONFLICT(user_id,request_key) DO NOTHING`)
      .bind(userId,input.requestKey,id,input.orderId||null,...context,userId,dayStart),
    db.prepare(`INSERT INTO support_requests(id,user_id,project_id,category,message,status,created_at)
      SELECT ?,?,?,?,?,'open',? WHERE EXISTS (SELECT 1 FROM support_request_keys WHERE ticket_id=? AND user_id=?)`)
      .bind(id,userId,input.projectId||null,input.category,input.message,now,id,userId),
  ]);
  const ticket=await read();
  if(!ticket){
    if(!await db.prepare(`SELECT 1 WHERE ${contextSql}`).bind(...context).first())throw new SupportError(403,"support_context_unavailable");
    throw new SupportError(429,"support_daily_limit");
  }
  return {ticket:verify(ticket),replayed:ticket.id!==id};
}
