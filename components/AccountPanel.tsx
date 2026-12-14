"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ConsumerAccount, ConsumerOrderSummary, ProjectSummary } from "@/lib/types";
import { Localized, useLocale } from "@/components/LocaleProvider";
import { money } from "@/lib/catalog";
import { SupportPanel } from "./SupportPanel";
import Link from "next/link";
import { accountFeedback,accountMutation,accountIdentityLost,readAccountSnapshot,remainingProjectCredits,forgetAccountCredentials,type AccountSnapshot,type AccountAction } from "@/lib/account-client";
import styles from "./AccountPanel.module.css";

const statusLabels: Record<string, string> = { pending: "待支付", paid: "已支付", failed: "未完成", refunded: "已退款" };
const projectStatusLabels: Record<string, string> = { draft: "编辑中", ready: "待生成", generating: "生成中", complete: "已完成", failed: "需重试" };

export function AccountPanel({ account, projectId, onClose, onAccountRefresh }: { account: ConsumerAccount; projectId: string; onClose: () => void; onAccountRefresh?: (account:ConsumerAccount)=>void }) {
  const { locale, dateLocale, path } = useLocale();
  const panelRef = useRef<HTMLElement>(null);
  const [message, setMessage] = useState<{action:AccountAction;error?:unknown;saved?:boolean}|null>(null);
  const [deleteText, setDeleteText] = useState("");
  const [busy, setBusyState] = useState(false);
  const busyRef=useRef(false),mounted=useRef(true),readSequence=useRef(0),readController=useRef<AbortController|null>(null);
  const setBusy=useCallback((value:boolean)=>{busyRef.current=value;if(mounted.current)setBusyState(value);},[]);
  const [snapshot,setSnapshot]=useState<AccountSnapshot|null>(null);
  const [checkedAt,setCheckedAt]=useState<string|null>(null);
  const refreshedCallback=useRef(onAccountRefresh),lastReadStarted=useRef(0);
  useEffect(()=>{refreshedCallback.current=onAccountRefresh;},[onAccountRefresh]);
  const data=snapshot??{projects:[],archivedProjects:[],orders:[]};
  const summary=snapshot?.account;
  const [loading, setLoading] = useState(true);
  const [readError,setReadError]=useState(false),[needsSignIn,setNeedsSignIn]=useState(false);
  const [supportOrder,setSupportOrder]=useState<ConsumerOrderSummary|null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    panel?.querySelector<HTMLButtonElement>(".modal-close")?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function keyboard(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      if (event.key !== "Tab" || !panel) return;
      const controls = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary')].filter((item) => item.getClientRects().length > 0);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
    }
    document.addEventListener("keydown", keyboard);
    return () => { document.removeEventListener("keydown", keyboard); document.body.style.overflow = overflow; previous?.focus(); };
  }, [onClose]);

  const refresh = useCallback(async () => {
    if(!mounted.current)return;
    const sequence=++readSequence.current;
    readController.current?.abort();const controller=new AbortController();readController.current=controller;lastReadStarted.current=Date.now();
    const timer=window.setTimeout(()=>controller.abort(),15000);
    setLoading(true);
    setReadError(false);
    try {
      const next=await readAccountSnapshot(account.id,controller.signal);
      if(!mounted.current||sequence!==readSequence.current)return;
      setNeedsSignIn(false);setSnapshot(next);setCheckedAt(new Date().toISOString());refreshedCallback.current?.(next.account);
    }catch(error){if(mounted.current&&sequence===readSequence.current){setReadError(true);if(accountIdentityLost(error)){setNeedsSignIn(true);setSupportOrder(null);setDeleteText("");setSnapshot(null);setCheckedAt(null);}}}
    finally{window.clearTimeout(timer);if(mounted.current&&sequence===readSequence.current){readController.current=null;setLoading(false);}}
  }, [account.id,setSupportOrder]);

  const stopReading=useCallback(()=>{mounted.current=false;readSequence.current++;readController.current?.abort();},[]);
  useEffect(() => {
    mounted.current=true;void Promise.resolve().then(refresh);
    return stopReading;
  }, [refresh,stopReading]);

  useEffect(()=>{
    // Recheck only while this panel is open and visible. Coalesce the common
    // visibility/focus pair; do not poll or overlap a read/account action.
    const resume=()=>{if(document.visibilityState==="visible"&&!busyRef.current&&!readController.current&&Date.now()-lastReadStarted.current>=1000)void refresh();};
    window.addEventListener("focus",resume);document.addEventListener("visibilitychange",resume);
    return()=>{window.removeEventListener("focus",resume);document.removeEventListener("visibilitychange",resume);};
  },[refresh]);

  function actionError(action:AccountAction,error:unknown){if(mounted.current){setMessage({action,error});if(accountIdentityLost(error)){readSequence.current++;readController.current?.abort();readController.current=null;setLoading(false);setNeedsSignIn(true);setReadError(true);setSupportOrder(null);setDeleteText("");setSnapshot(null);setCheckedAt(null);}}}

  async function archiveProject(project: ProjectSummary) {
    if(busyRef.current)return;
    if (!window.confirm(locale === "en" ? `Archive “${project.title}”? You can restore it later; images won't be deleted.` : `把“${project.title}”移入归档吗？之后可以恢复，图片不会删除。`)) return;
    setBusy(true); setMessage(null);
    try {
      await accountMutation(`/api/projects/${project.id}`,{method:"DELETE",headers:{"x-project-token":project.token}},"archived");
      if(!mounted.current)return;
      forgetAccountCredentials(()=>localStorage,project.id);
      if(project.id===projectId){window.location.reload();return;}
      setMessage({action:"archive",saved:true});await refresh();
    }catch(error){actionError("archive",error);}
    finally{setBusy(false);}
  }

  async function restoreProject(project: ProjectSummary) {
    if(busyRef.current)return;setBusy(true);setMessage(null);
    try {
      await accountMutation(`/api/projects/${project.id}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"restore"})},"restored");
      if(!mounted.current)return;setMessage({action:"restore",saved:true});await refresh();
    }catch(error){actionError("restore",error);}finally{setBusy(false);}
  }

  function requestRefund(order: ConsumerOrderSummary) { setSupportOrder(order); }

  async function deleteAccount() {
    if(busyRef.current||deleteText!==(locale==="en"?"DELETE":"永久删除"))return;
    setBusy(true);setMessage(null);
    try {
      await accountMutation("/api/account",{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({confirmation:"永久删除",accountId:account.id})},"deleted");
      if(!mounted.current)return;forgetAccountCredentials(()=>localStorage);window.location.reload();
    }catch(error){actionError("delete",error);}finally{setBusy(false);}
  }

  async function signOut(){
    if(busyRef.current)return;setBusy(true);setMessage(null);
    try {
      await accountMutation("/api/auth/logout",{method:"POST"},"signedOut");
      if(!mounted.current)return;forgetAccountCredentials(()=>localStorage);window.location.assign(path("/login"));
    }catch(error){actionError("logout",error);}finally{setBusy(false);}
  }

  return <Localized><div className="modal-backdrop" role="presentation" onMouseDown={onClose}><section ref={panelRef} className="account-panel" role="dialog" aria-modal="true" aria-label="我的方寸账户" onMouseDown={(event) => event.stopPropagation()}>
    <button className="modal-close" aria-label="关闭账户面板" onClick={onClose}>×</button><p className="eyebrow">我的账户</p><h2 translate="no">{summary?.name??account.name}</h2><p translate="no">{summary?.email??account.email}</p>
    {account.id.startsWith("email_") && <button className="account-signout" disabled={busy} onClick={()=>void signOut()}>{locale === "en" ? "Sign out" : "退出登录"}</button>}
    <div className={styles.refresh}><button type="button" disabled={loading||busy} onClick={()=>void refresh()}>{loading?(locale==="en"?"Loading records…":"正在读取记录…"):(locale==="en"?"Refresh account records":"刷新账户记录")}</button>
      {readError&&<p role="status">{needsSignIn?(locale==="en"?"Your session is no longer available. Sign in with your original account.":"登录状态已失效，请使用原账户重新登录。"):(locale==="en"?"Account records couldn't be refreshed. Any displayed records may be out of date; your saved credentials have not been cleared.":"暂时无法刷新账户记录，已显示的数据可能不是最新状态；保存的访问凭证未被清除。")}</p>}
      {needsSignIn&&<Link href={path("/login")}>{locale==="en"?"Sign in to check your account":"登录后核对账户状态"}</Link>}
    </div>
    <div className="account-stats" aria-busy={loading}><span><strong>{summary?(summary.lifetime?"已买断":"按套使用"):(loading?(locale==="en"?"Checking…":"核实中…"):(locale==="en"?"Unverified":"待核实"))}</strong><small>账户权益</small></span><span><strong>{summary?remainingProjectCredits(summary):"—"}</strong><small>剩余整套额度</small></span></div>
    <div className={styles.balanceStatus}><p role="status">{needsSignIn?(locale==="en"?"Sign in with the original account to verify its balance.":"请使用原账户登录后核实权益。") : loading?(locale==="en"?"Checking current account entitlements…":"正在核实账户权益…"):readError?(locale==="en"?"Balance not verified. Any amount shown is the last confirmed snapshot.":"权益待核实；如有显示数字，仅代表上次确认的记录。") : checkedAt&&<>{locale==="en"?"Last checked: ":"最近核实："}<time dateTime={checkedAt}>{new Date(checkedAt).toLocaleTimeString(dateLocale)}</time></>}</p><small>{locale==="en"?"Project credits cover home projects, not individual images or generation actions.":"整套额度用于住房方案，不是图片张数或生成次数。"}</small></div>
    <section className="account-records"><div className="account-section-title"><h3>我的方案</h3><span>{loading ? "读取中…" : readError ? (locale==="en"?"Status unavailable":"状态待核实") : `${data.projects.length} 个使用中`}</span></div>{data.projects.length ? <div className="account-project-list">{data.projects.map((project) => <article key={project.id}><div><strong translate="no">{project.title}</strong><small>{projectStatusLabels[project.status] || project.status} · {new Date(project.updatedAt).toLocaleDateString(dateLocale)}{project.id === projectId ? " · 当前方案" : ""}</small></div><button disabled={busy || needsSignIn || project.status === "generating"} onClick={() => void archiveProject(project)}>{project.status === "generating" ? "生成中" : "归档"}</button></article>)}</div> : !loading && !readError && <p className="account-empty">还没有使用中的方案。</p>}
      {data.archivedProjects.length > 0 && <details className="archived-projects"><summary>{locale==="en"?`Archived projects (${data.archivedProjects.length})`:`已归档方案（${data.archivedProjects.length}）`}</summary><div className="account-project-list">{data.archivedProjects.map((project) => <article key={project.id}><div><strong translate="no">{project.title}</strong><small>{project.archivedAt ? new Date(project.archivedAt).toLocaleDateString(dateLocale) : "已归档"}</small></div><button disabled={busy||needsSignIn} onClick={() => void restoreProject(project)}>恢复</button></article>)}</div></details>}
    </section>
    <section className="account-records"><div className="account-section-title"><h3>购买记录</h3><span>{loading ? "读取中…" : readError ? (locale==="en"?"Status unavailable":"状态待核实") : `${data.orders.length} 笔`}</span></div>{data.orders.length ? <div className="order-list">{data.orders.map((order) => <article key={order.id}><div><strong>{order.planTitle}</strong><small><span translate="no">{order.projectTitle}</span> · {new Date(order.createdAt).toLocaleString(dateLocale)}</small><code>{order.id}</code></div><div><b>{money(order.amountCents, locale, order.currency)}</b><span className={`order-status status-${order.status}`}>{statusLabels[order.status] || order.status}</span>{order.status === "paid" && <button disabled={busy||needsSignIn} onClick={() => void requestRefund(order)}>退款咨询</button>}</div></article>)}</div> : !loading && !readError && <p className="account-empty">还没有购买记录。方寸不会自动续费。</p>}</section>
    <div className="account-links"><a href="/legal/privacy" target="_blank">隐私政策</a><a href="/legal/terms" target="_blank">用户协议</a><a href="/legal/refund" target="_blank">退款说明</a><a href="/legal/ai-disclaimer" target="_blank">AI 与施工声明</a>{account.isAdmin && <a href="/ops" target="_blank">平台维护数据</a>}</div>
    <SupportPanel projectId={projectId} order={supportOrder} clearOrder={()=>setSupportOrder(null)} busy={busy||needsSignIn} setBusy={setBusy}/>
    <div className="delete-account"><h3>删除账户数据</h3><p>将永久删除你的户型图、效果图和项目记录，无法恢复。订单会按法律要求保留必要的脱敏财务记录。</p><label>{locale==="en"?"Type DELETE to confirm":"输入“永久删除”以确认"}<input disabled={busy||needsSignIn} value={deleteText} onChange={(event) => setDeleteText(event.target.value)} placeholder={locale==="en"?"DELETE":"永久删除"}/></label><button disabled={busy||needsSignIn||deleteText!==(locale==="en"?"DELETE":"永久删除")} onClick={() => void deleteAccount()}>永久删除我的数据</button></div>
    {message && <div className={`account-message ${styles.feedback}`} role="status"><p>{message.saved?(message.action==="archive"?(locale==="en"?"Project archived. Refresh records to check its latest status.":"方案已归档，可刷新记录核对最新状态。"):(locale==="en"?"Project restored. Refresh records to check its latest status.":"方案已恢复，可刷新记录核对最新状态。")):accountFeedback(message.action,message.error,locale==="en")}</p><button type="button" aria-label={locale==="en"?"Dismiss notice":"关闭提示"} onClick={()=>setMessage(null)}>×</button></div>}
  </section></div></Localized>;
}
