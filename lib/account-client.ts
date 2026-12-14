import type { ConsumerAccount,ConsumerOrderSummary,ProjectSummary } from "./types";
export type AccountRecords={projects:ProjectSummary[];archivedProjects:ProjectSummary[];orders:ConsumerOrderSummary[]};
export type AccountSnapshot=AccountRecords&{account:ConsumerAccount};
const object=(value:unknown):value is Record<string,unknown>=>Boolean(value&&typeof value==="object"&&!Array.isArray(value));
const string=(value:unknown):value is string=>typeof value==="string";
const date=(value:unknown):value is string=>string(value)&&Number.isFinite(Date.parse(value));
function project(value:unknown):ProjectSummary|null {
  if(!object(value)||!string(value.id)||!value.id||!string(value.token)||!value.token||!string(value.title)||!string(value.status)||!["draft","ready","generating","complete","failed"].includes(value.status)||!date(value.updatedAt)||!(value.archivedAt===undefined||value.archivedAt===null||date(value.archivedAt)))return null;
  return {id:value.id,token:value.token,title:value.title,status:value.status as ProjectSummary["status"],updatedAt:value.updatedAt,...(value.archivedAt!==undefined?{archivedAt:value.archivedAt as string|null}:{})};
}
function order(value:unknown):ConsumerOrderSummary|null {
  if(!object(value)||!["id","projectId","projectTitle","planCode","planTitle","status"].every(key=>string(value[key]))||!value.id||!Number.isSafeInteger(value.amountCents)||Number(value.amountCents)<0||!string(value.currency)||!/^[A-Z]{3}$/.test(value.currency)||!(value.provider===null||string(value.provider))||!date(value.createdAt)||!(value.paidAt===null||date(value.paidAt))||!(value.refundedAt===null||date(value.refundedAt)))return null;
  return {id:value.id as string,projectId:value.projectId as string,projectTitle:value.projectTitle as string,planCode:value.planCode as string,planTitle:value.planTitle as string,status:value.status as string,amountCents:value.amountCents as number,currency:value.currency,provider:value.provider as string|null,createdAt:value.createdAt,paidAt:value.paidAt as string|null,refundedAt:value.refundedAt as string|null};
}
export function accountOwner(value:unknown):string|null {return object(value)&&object(value.account)&&string(value.account.id)?value.account.id:null;}
/** Account counters are ledger totals, not generation balances. A refund can
 * legitimately leave used > total; keep both values rather than rewriting them. */
export function accountSummary(value:unknown,expectedOwner?:string):ConsumerAccount|null {
  if(!object(value)||!object(value.account))return null;
  const account=value.account;
  if(![account.id,account.email,account.name].every(item=>string(item)&&item.length>0)||typeof account.isAdmin!=="boolean"||typeof account.lifetime!=="boolean"||![account.projectCreditsTotal,account.projectCreditsUsed].every(item=>Number.isSafeInteger(item)&&Number(item)>=0))return null;
  if(expectedOwner!==undefined&&account.id!==expectedOwner)return null;
  return {id:account.id as string,email:account.email as string,name:account.name as string,isAdmin:account.isAdmin,lifetime:account.lifetime,projectCreditsTotal:account.projectCreditsTotal as number,projectCreditsUsed:account.projectCreditsUsed as number};
}
export function remainingProjectCredits(account:ConsumerAccount){return Math.max(0,account.projectCreditsTotal-account.projectCreditsUsed);}
export function accountRecords(value:unknown,expectedOwner?:string):AccountRecords|null {
  if(!object(value)||![value.projects,value.archivedProjects,value.orders].every(item=>Array.isArray(item)&&item.length<=50))return null;
  if(expectedOwner!==undefined&&accountOwner(value)!==expectedOwner)return null;
  const projects=(value.projects as unknown[]).map(project),archivedProjects=(value.archivedProjects as unknown[]).map(project),orders=(value.orders as unknown[]).map(order);
  if([...projects,...archivedProjects,...orders].some(item=>!item))return null;
  if(new Set([...projects,...archivedProjects].map(item=>item!.id)).size!==projects.length+archivedProjects.length||new Set(orders.map(item=>item!.id)).size!==orders.length)return null;
  return {projects:projects as ProjectSummary[],archivedProjects:archivedProjects as ProjectSummary[],orders:orders as ConsumerOrderSummary[]};
}
export class AccountRequestError extends Error {constructor(readonly status:number,readonly code="unconfirmed"){super(code);}}
export function accountIdentityLost(error:unknown){return error instanceof AccountRequestError&&(error.status===401||error.code==="account_changed");}
export function accountSnapshot(value:unknown,expectedOwner:string):AccountSnapshot|null {
  const account=accountSummary(value,expectedOwner),records=accountRecords(value,expectedOwner);
  return account&&records?{account,...records}:null;
}
/** One uncached response must validate in full before any visible balance or
 * records change. The caller owns cancellation and its stale-response fence. */
export async function readAccountSnapshot(expectedOwner:string,signal:AbortSignal,fetcher:typeof fetch=fetch):Promise<AccountSnapshot> {
  const response=await fetcher("/api/account",{cache:"no-store",signal});
  const raw:unknown=await response.json().catch(()=>null),owner=accountOwner(raw);
  signal.throwIfAborted();
  if(response.status===401)throw new AccountRequestError(401);
  if(owner!==null&&owner!==expectedOwner)throw new AccountRequestError(409,"account_changed");
  const snapshot=accountSnapshot(raw,expectedOwner);
  if(!response.ok||!snapshot)throw new AccountRequestError(response.status);
  return snapshot;
}
/** No automatic retries for mutations; a timeout is an uncertain outcome. */
export async function accountMutation(url:string,init:RequestInit,ack:"archived"|"restored"|"deleted"|"signedOut",fetcher:typeof fetch=fetch) {
  const response=await fetcher(url,{...init,signal:AbortSignal.timeout(20000)});
  const body:unknown=await response.json().catch(()=>null);
  if(!response.ok)throw new AccountRequestError(response.status,object(body)&&string(body.code)?body.code:"unconfirmed");
  if(!object(body)||body[ack]!==true)throw new AccountRequestError(response.status);
}
const credentialKey="fangcun-project-credentials-v1";
export function forgetAccountCredentials(storage:()=>Pick<Storage,"getItem"|"setItem"|"removeItem">,projectId?:string) {
  try {
    const cache=storage();
    if(projectId===undefined){cache.removeItem(credentialKey);return;}
    const records:unknown=JSON.parse(cache.getItem(credentialKey)||"[]");
    if(!Array.isArray(records))return;
    cache.setItem(credentialKey,JSON.stringify(records.filter(item=>!object(item)||item.id!==projectId)));
  }catch{/* Cache access is best-effort; never reinterpret a confirmed server action. */}
}
export type AccountAction="archive"|"restore"|"delete"|"logout";
export function accountFeedback(action:AccountAction,error:unknown,en:boolean) {
  if(error instanceof AccountRequestError&&error.code==="account_changed")return en?"The signed-in account changed. Sign in with the original account before continuing; this request did not delete an account.":"当前登录账户已改变，请使用原账户登录后继续；本次请求没有删除账户。";
  if(error instanceof AccountRequestError&&error.status===401)return en?"Your session is no longer available. Sign in with your original account to check the result.":"登录状态已失效，请使用原账户登录后核对操作结果。";
  if(error instanceof AccountRequestError&&error.code==="pending_order")return en?"An order is still awaiting confirmation. Check purchase history before deleting your account.":"仍有订单等待确认，请核对购买记录后再删除账户。";
  if(error instanceof AccountRequestError&&(error.code==="generation_running"||action==="archive"&&error.status===409))return en?"A design is still generating. Wait for the task to finish before continuing.":"方案仍在生成，请等待任务结束后再继续。";
  if(action==="delete")return en?"We couldn't confirm account deletion. Check your account status before trying again; don't submit deletion repeatedly.":"暂时无法确认账户删除结果，请先核对账户状态，不要连续重复提交删除。";
  if(action==="logout")return en?"We couldn't confirm sign-out. No local project history was cleared. Check your session or try signing out again.":"暂时无法确认退出结果，本地方案记录未被清除。请核对登录状态或再次退出。";
  return en?"We couldn't confirm the project change. Refresh account records to check the result before trying again. Your saved credentials were kept.":"暂时无法确认方案操作结果，请先刷新账户记录核对，再决定是否重试。已保存的访问凭证会保留。";
}
