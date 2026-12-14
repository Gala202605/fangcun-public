"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useLocale } from "./LocaleProvider";
import type { ConsumerOrderSummary } from "@/lib/types";
import { money } from "@/lib/catalog";
import { supportCategories, type SupportTicket } from "@/lib/support-store";
import styles from "./SupportPanel.module.css";
import { supportFeedback,supportHistory,supportTicket } from "@/lib/support-client";
import { purchaseRequestKey,clearPurchaseRequestKey } from "@/lib/purchase-client";

export function SupportPanel({ projectId, order, clearOrder, busy, setBusy }: {projectId:string;order:ConsumerOrderSummary|null;clearOrder:()=>void;busy:boolean;setBusy:(value:boolean)=>void}) {
  const {locale,dateLocale,path,t}=useLocale(),en=locale==="en";
  const [tickets,setTickets]=useState<SupportTicket[]>([]),[loading,setLoading]=useState(true),[readError,setReadError]=useState(false),[attempt,setAttempt]=useState(0);
  const [category,setCategory]=useState<string>(supportCategories[0]),[message,setMessage]=useState(""),[notice,setNotice]=useState<{code:number|"saved"|"uncertain";id?:string}|null>(null),[signIn,setSignIn]=useState(false);
  const requestKeys=useRef(new Map<string,string>()),locked=useRef(false),mounted=useRef(true);
  const submitted=useRef(0);
  const messageRef=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{if(order?.id)messageRef.current?.focus();},[order?.id]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{
    let active=true;const controller=new AbortController(),timer=window.setTimeout(()=>controller.abort(),15000),revision=submitted.current;
    void fetch("/api/support",{cache:"no-store",signal:controller.signal}).then(async response=>{
      if(response.status===401){if(active)setSignIn(true);throw new Error();}
      const history=supportHistory(await response.json());if(!response.ok||!history)throw new Error();
      if(active){setSignIn(false);if(revision===submitted.current)setTickets(history);}
    }).catch(()=>{if(active)setReadError(true);}).finally(()=>{window.clearTimeout(timer);if(active)setLoading(false);});
    return()=>{active=false;controller.abort();window.clearTimeout(timer);};
  },[attempt]);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(busy||locked.current)return;
    const payload={projectId:order?.projectId||projectId,orderId:order?.id||"",category:order?"支付与退款":category,message:message.trim()};
    if(payload.message.length<5||payload.message.length>2000)return;
    const fingerprint=JSON.stringify(payload);
    locked.current=true;setBusy(true);setNotice(null);
    try {
      // Store only a digest/key, never the private support message, in session storage.
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(fingerprint))),byte=>byte.toString(16).padStart(2,"0")).join("");
      const slot=`fangcun-support:${digest}`,requestKey=purchaseRequestKey(slot,requestKeys.current,()=>sessionStorage,()=>crypto.randomUUID());
      const response=await fetch("/api/support",{method:"POST",headers:{"content-type":"application/json"},signal:AbortSignal.timeout(20000),body:JSON.stringify({...payload,requestKey})});
      const body=await response.json().catch(()=>null);
      const ticket=supportTicket(body&&typeof body==="object"?(body as {ticket?:unknown}).ticket:null);
      if(!mounted.current)return;
      if(!response.ok||!ticket){
        if(response.status===401)setSignIn(true);
        setNotice({code:response.status});
        return;
      }
      submitted.current++;
      setTickets(previous=>[ticket,...previous.filter(item=>item.id!==ticket.id)].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,20));
      clearPurchaseRequestKey(slot,requestKeys.current,()=>sessionStorage);
      setMessage("");setSignIn(false);clearOrder();
      setNotice({code:"saved",id:ticket.id});
    }catch{if(mounted.current)setNotice({code:"uncertain"});}
    finally{locked.current=false;setBusy(false);}
  }
  return <section className={styles.panel} aria-label={en?"Support requests":"客服工单"}>
    <header><h3>{en?"Help with your project":"项目与订单帮助"}</h3><p>{en?"Describe the issue. Saved requests and their open/closed status appear below; this is not live chat.":"描述遇到的问题，可在下方查看已保存的工单和待处理／已关闭状态；这里不是实时聊天。"}</p></header>
    <form onSubmit={event=>void submit(event)}>
      {order&&<div className={styles.context}><strong>{en?"Purchase inquiry":"订单咨询"}</strong><code>{order.id}</code><span>{order.planTitle} · {money(order.amountCents,locale,order.currency)}</span><button type="button" disabled={busy} onClick={clearOrder}>{en?"Remove order link":"取消关联订单"}</button></div>}
      <label>{en?"Topic":"问题类型"}<select value={order?"支付与退款":category} disabled={busy||Boolean(order)} onChange={event=>setCategory(event.target.value)}>{supportCategories.map(item=><option key={item} value={item}>{t(item)}</option>)}</select></label>
      <label>{en?"What happened?":"问题描述"}<textarea ref={messageRef} value={message} onChange={event=>setMessage(event.target.value)} minLength={5} maxLength={2000} required disabled={busy} placeholder={en?"Tell us what you tried and what went wrong. Do not include passwords, card details or identity documents.":"请说明操作过程和遇到的问题。不要填写密码、银行卡或证件信息。"}/></label>
      <small>{en?`${message.length}/2,000 characters · 5 minimum`:`${message.length}/2000 字，至少 5 字`}</small>
      <button type="submit" disabled={busy||message.trim().length<5}>{busy?(en?"Please wait…":"请稍候…"):(en?"Send request":"提交问题")}</button>
    </form>
    {notice&&<p className={styles.notice} role="status">{supportFeedback(notice.code,en,notice.id)}</p>}
    {signIn&&<Link href={path("/login")}>{en?"Sign in with your original account":"使用原账户重新登录"}</Link>}
    <div className={styles.historyTitle}><h4>{en?"Your recent requests":"最近的工单"}</h4><button type="button" disabled={loading||busy} onClick={()=>{setLoading(true);setReadError(false);setAttempt(value=>value+1);}}>{loading?(en?"Loading…":"读取中…"):(en?"Refresh":"刷新记录")}</button></div>
    {readError&&<p role="status">{en?"Request history is unavailable. Existing requests have not been removed; use Refresh to try again.":"暂时无法读取工单，已有记录不会因此删除，请点击刷新重试。"}</p>}
    {!loading&&!readError&&tickets.length===0&&<p>{en?"No saved support requests yet.":"暂无已保存的工单。"}</p>}
    <div className={styles.history}>{tickets.map(ticket=><article key={ticket.id}>
      <div className={styles.status}><strong>{t(ticket.category)}</strong><span>{ticket.status==="open"?(en?"Open":"待处理"):ticket.status==="closed"?(en?"Closed":"已关闭"):(en?"Status unavailable":"状态待核实")}</span></div>
      <time>{new Date(ticket.createdAt).toLocaleString(dateLocale)}</time><code>{ticket.id}</code>
      {ticket.orderId&&<small>{en?"Order: ":"关联订单："}<span translate="no">{ticket.orderId}</span></small>}
      <details><summary>{en?"Your submitted message":"查看提交内容"}</summary><p translate="no">{ticket.message}</p></details>
    </article>)}</div>
    <small>{en?"Showing your latest 20 requests. Closed means the request was marked closed by an operator, not that a refund was approved or paid. Check purchase history for payment status.":"显示最近 20 条工单。已关闭仅表示工作人员关闭了工单，不代表退款已批准或到账；支付状态请查看购买记录。"}</small>
  </section>;
}
