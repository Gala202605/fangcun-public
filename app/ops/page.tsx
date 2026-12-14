"use client";

import Link from "next/link";
import { money } from "@/lib/catalog";
import { useCallback, useEffect, useState } from "react";
import type { PaymentReview } from "@/lib/payment-reviews";

type Summary = {
  paymentReviewItems: PaymentReview[];
  paymentReconciliation: { enabled: boolean; last_checked_at: number | null; errors: number; next_check_at: number | null };
  totals: { users: number; projects: number; paidOrders: number; revenueCents: number; completedJobs: number; failedJobs: number; openSupport: number; generationCostUnits: number; todayCostUnits: number; rejectedDocumentsToday: number };
  readiness: { auth: { configured: boolean; publicReady: boolean; note: string }; payment: { ready: boolean; providers: string[] }; cadConversion: { ready: boolean }; dailyLimit: number|null };
  revenueByCurrency: { currency: string; amount: number }[];
  alerts: string[];
  orderStatuses: { status: string; currency: string; count: number; amount: number }[];
  staleOrders: { id: string; project_id: string; amount_cents: number; currency: string; payment_provider: string | null; created_at: string }[];
  events: { name: string; count: number }[];
  steps: { step: string; count: number }[];
  recentErrors: { route: string; message: string; created_at: string }[];
  failedJobItems: { id: string; project_id: string; status: string; error: string | null; attempt: number; max_attempts: number; updated_at: string }[];
  resolvedJobItems: { id: string; project_id: string; status: string; error: string | null; attempt: number; max_attempts: number; updated_at: string; resolved_at: string; resolved_by: string | null }[];
  supportItems: { id: string; project_id: string | null; category: string; message: string; status: string; created_at: string }[];
};

export default function OpsPage() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    const response = await fetch("/api/ops/summary");
    const body = await response.json() as Summary & { message?: string };
    if (!response.ok) throw new Error(body.message || "读取失败");
    setSummary(body);
  }, []);
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/ops/summary").then(async (response) => {
      const body = await response.json() as Summary & { message?: string };
      if (!response.ok) throw new Error(body.message || "读取失败");
      if (!cancelled) setSummary(body);
    }).catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : "读取失败"); });
    return () => { cancelled = true; };
  }, []);

  async function action(url: string, key: string, body?: unknown) {
    setBusy(key); setError("");
    try { const response = await fetch(url, { method: "POST", ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }); const result = await response.json().catch(() => ({})) as { message?: string }; if (!response.ok) throw new Error(result.message || "操作失败"); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "操作失败"); }
    finally { setBusy(""); }
  }

  if (error && !summary) return <main className="ops-page"><Link href="/">← 返回方寸</Link><h1>无法打开维护数据</h1><p>{error}</p></main>;
  if (!summary) return <main className="ops-page"><p>正在读取平台运行情况…</p></main>;
  const cards = [["用户", summary.totals.users], ["项目", summary.totals.projects], ["已支付订单", summary.totals.paidOrders], ["已支付订单原额（非净收入）", summary.revenueByCurrency.map((entry) => money(entry.amount, "zh", entry.currency)).join(" · ") || "暂无已支付金额"], ["成功生成", summary.totals.completedJobs], ["失败/待重试", summary.totals.failedJobs], ["今日生成保护单位", summary.readiness.dailyLimit===null?"保护配置待核实":`${summary.totals.todayCostUnits}/${summary.readiness.dailyLimit}`], ["今日错误图纸", summary.totals.rejectedDocumentsToday]];
  return <main className="ops-page">
    <Link href="/">← 返回方寸</Link><header><span>仅平台维护人员可见</span><h1>运行与转化概览</h1><p>{error || "只用于平台稳定性、客服和消费者流程优化。"}</p></header>
    <section className="ops-cards">{cards.map(([label, value]) => <article key={label}><strong>{value}</strong><span>{label}</span></article>)}</section>
    <section className="ops-readiness"><article className={summary.readiness.auth.publicReady ? "ready" : "blocked"}><strong>消费者登录</strong><span>{summary.readiness.auth.note}</span></article><article className={summary.readiness.payment.ready ? "ready" : "blocked"}><strong>支付通道</strong><span>{summary.readiness.payment.ready ? summary.readiness.payment.providers.includes("stripe") ? "Stripe 收银台已配置" : "微信/支付宝网关已连接" : "等待商户通道配置"}</span></article><article className={summary.readiness.cadConversion.ready ? "ready" : "blocked"}><strong>DWG 转换</strong><span>{summary.readiness.cadConversion.ready ? "自动转换服务已连接" : "原件可保存，需用户补截图或 PDF"}</span></article></section>
    {summary.alerts.length > 0 && <section className="ops-alerts"><h2>需要处理</h2>{summary.alerts.map((item) => <p key={item}>{item}</p>)}</section>}
    <section className="ops-grid"><article><h2>行为事件</h2>{summary.events.map((event) => <p key={event.name}><span>{event.name}</span><strong>{event.count}</strong></p>)}</article><article><h2>装修流程到达</h2>{summary.steps.length ? summary.steps.map((step) => <p key={step.step}><span>第 {Number(step.step) + 1} 步</span><strong>{step.count}</strong></p>) : <p>尚无流程数据。</p>}</article></section>
    <section className="ops-grid"><article><h2>订单状态</h2>{summary.orderStatuses.length ? summary.orderStatuses.map((item) => <p key={`${item.status}:${item.currency}`}><span>{item.status}</span><strong>{item.count} 单 · {money(item.amount, "zh", item.currency)}</strong></p>) : <p>尚无订单。</p>}</article><article><h2>待确认超过 30 分钟</h2>{summary.staleOrders.length ? summary.staleOrders.map((item) => <p key={item.id}><span>{item.payment_provider || "未知通道"}<small>{new Date(item.created_at).toLocaleString("zh-CN")}</small></span><strong>{money(item.amount_cents, "zh", item.currency)}</strong></p>) : <p>没有超时待确认订单。</p>}</article></section>
    <section className="ops-grid"><article><h2>失败任务</h2>{summary.failedJobItems.length ? summary.failedJobItems.map((job) => <div className="ops-action-row" key={job.id}><span><strong>{job.status}</strong>{job.error || "未知错误"}<small>{job.attempt}/{job.max_attempts} 次 · {new Date(job.updated_at).toLocaleString("zh-CN")}</small></span><div><button disabled={busy === job.id} onClick={() => void action(`/api/ops/jobs/${job.id}/retry`, job.id)}>安全重试</button><button className="quiet" disabled={busy === job.id} onClick={() => void action(`/api/ops/jobs/${job.id}/resolve`, job.id, { resolved: true })}>标记已处理</button></div></div>) : <p>没有待处理任务。</p>}{summary.resolvedJobItems.length > 0 && <details className="ops-resolved"><summary>已处理的历史任务 · {summary.resolvedJobItems.length}</summary>{summary.resolvedJobItems.map((job) => <div className="ops-action-row" key={job.id}><span><strong>{job.status}</strong>{job.error || "未知错误"}<small>{new Date(job.resolved_at).toLocaleString("zh-CN")} 标记已处理</small></span><button className="quiet" disabled={busy === job.id} onClick={() => void action(`/api/ops/jobs/${job.id}/resolve`, job.id, { resolved: false })}>重新打开</button></div>)}</details>}</article><article><h2>客服工单</h2>{summary.supportItems.length ? summary.supportItems.map((item) => <div className="ops-action-row" key={item.id}><span><strong>{item.category}</strong>{item.message}<small>{item.status} · {new Date(item.created_at).toLocaleString("zh-CN")}</small></span>{item.status === "open" && <button disabled={busy === item.id} onClick={() => void action(`/api/ops/support/${item.id}/close`, item.id)}>标记处理</button>}</div>) : <p>没有客服工单。</p>}</article></section>
    <section className="ops-grid"><article><h2>最近错误</h2>{summary.recentErrors.length ? summary.recentErrors.map((entry, index) => <p key={`${entry.created_at}-${index}`}><span>{entry.route}<small>{new Date(entry.created_at).toLocaleString("zh-CN")}</small></span><strong>{entry.message}</strong></p>) : <p>最近没有错误记录。</p>}</article></section>
    <section className="ops-grid ops-payment-reviews"><article>
      <h2>支付异常待办</h2>
      <p>对账{summary.paymentReconciliation.enabled ? "已配置" : "未启用"} · 最近检查：{summary.paymentReconciliation.last_checked_at ? new Date(summary.paymentReconciliation.last_checked_at).toLocaleString("zh-CN") : "尚未运行"}</p>
      <p>部分退款和争议需在 Stripe 核实。下列“记录已处理”只保存核实记录，不会退款、提交争议证据或改变权益；金额概览不是净收入。</p>
      {summary.paymentReviewItems.length ? summary.paymentReviewItems.map((review) => <div className="ops-action-row" key={review.id}>
        <div className="ops-review-detail"><strong>{{ partial_refund: "部分退款", dispute: "支付争议", refund_status: "退款进度异常", missing_session: "未找到收银台", reconciliation_error: "对账异常" }[review.kind] || review.kind}</strong>
          {({ needs_response: "待回应", warning_needs_response: "预警待回应", under_review: "审核中", warning_under_review: "预警审核中", won: "争议胜诉", lost: "争议败诉", warning_closed: "预警已关闭", partially_refunded: "部分退款待核实", fully_refunded: "已确认全额退款", full_refund_not_settled: "全额退款尚未确认完成", failed: "退款失败", pending: "退款处理中", requires_action: "退款需要处理", succeeded: "Stripe 已确认完成", canceled: "退款已取消", not_found: "未找到对应收银台", linked: "已关联收银台", reconciliation_failed: "对账失败", healthy: "对账已恢复" } as Record<string, string>)[review.provider_status] || review.provider_status} · {review.kind === "reconciliation_error" ? "金额待核实" : money(review.amount_cents, "zh", review.currency)}
          <small>订单 {review.order_id}</small><small>Stripe 对象 {review.provider_object_id}</small>
          {review.due_at && <small className="ops-review-deadline">响应截止：{new Date(review.due_at).toLocaleString("zh-CN")}</small>}
          <details><summary>核实并记录处理结果</summary><form onSubmit={(event) => { event.preventDefault(); const form = new FormData(event.currentTarget); void action(`/api/ops/payments/reviews/${encodeURIComponent(review.id)}/resolve`, review.id, { fingerprint: review.fingerprint, note: String(form.get("note") || "") }); }}>
            <label>核实记录（不要填写银行卡或证件信息）<textarea name="note" minLength={4} maxLength={500} required /></label>
            <button disabled={busy === review.id}>记录已处理</button>
          </form>
          {["missing_session", "reconciliation_error"].includes(review.kind) && <form onSubmit={(event) => { event.preventDefault(); const form = new FormData(event.currentTarget); void action(`/api/ops/payments/${encodeURIComponent(review.order_id)}/reconcile`, review.id, { sessionId: String(form.get("sessionId") || "").trim() }); }}>
            <label>已在 Stripe 核实的 Checkout Session ID（cs_ 开头，不是 API 密钥）<input name="sessionId" required pattern="cs_[A-Za-z0-9_]+" maxLength={183} /></label>
            <button disabled={busy === review.id}>核验并关联收银台</button>
          </form>}
          </details>
        </div>
        <button disabled={busy === review.id} onClick={() => void action(`/api/ops/payments/${encodeURIComponent(review.order_id)}/reconcile`, review.id)}>重新对账</button>
      </div>) : <p>没有待核实的支付异常。</p>}
    </article></section>
  </main>;
}
