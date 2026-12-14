"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { money, pricingPlans } from "@/lib/catalog";
import { useLocale } from "@/components/LocaleProvider";
import type { FangcunProject } from "@/lib/types";
import type { PaymentProvider } from "@/lib/payment-policy";
import { clearPurchaseRequestKey, publicPricing, purchaseRequestKey, safeCheckoutDestination, type PublicPricing } from "@/lib/purchase-client";
import styles from "./PurchasePlans.module.css";
import { CHECKOUT_POLICY_VERSION } from "@/lib/checkout-consent";

export function PurchasePlans({ project, onNotice }: { project?: FangcunProject; onNotice?: (message: string, error?: boolean) => void }) {
  const { locale, path } = useLocale(), en = locale === "en";
  const [pricing, setPricing] = useState<PublicPricing | null>(null);
  const [pricingAttempt, setPricingAttempt] = useState(0);
  const titleId = useId();
  const requestKeys = useRef(new Map<string, string>());
  const purchaseLock = useRef(false);
  const mounted = useRef(true);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [provider, setProvider] = useState<PaymentProvider>("wechat");
  const [purchasing, setPurchasing] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [acceptedScope, setAcceptedScope] = useState("");
  const consentScope = project ? `${project.id}:${locale}` : "";
  const accepted = Boolean(consentScope && acceptedScope === consentScope);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    const controller = new AbortController(), timeout = window.setTimeout(() => controller.abort(), 20000);
    void fetch("/api/pricing", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error();
      const value = publicPricing(await response.json());
      if (!value) throw new Error("Invalid pricing response");
      if (active) { setPricing(value); setProvider(value.paymentStatus.market === "global" ? "stripe" : "wechat"); }
    }).catch(() => { if (active) setUnavailable(true); }).finally(() => window.clearTimeout(timeout));
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [pricingAttempt]);
  const global = pricing?.paymentStatus.market === "global";
  const ready = Boolean(pricing?.paymentStatus.ready);

  async function checkout(planCode: string) {
    if (!project || purchaseLock.current || !ready || !accepted) return;
    purchaseLock.current = true;
    const slot = `fangcun-checkout:${project.id}:${planCode}:${provider}`;
    setPurchasing(planCode); setNotice(""); setNeedsSignIn(false);
    try {
      const key = purchaseRequestKey(slot, requestKeys.current, () => sessionStorage, () => crypto.randomUUID());
      const response = await fetch("/api/orders", { method: "POST", signal: AbortSignal.timeout(45000), headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId: project.id, planCode, provider, locale, idempotencyKey: key, consent: { accepted: true, version: CHECKOUT_POLICY_VERSION } }) });
      const raw: unknown = await response.json().catch(() => null);
      const body = raw && typeof raw === "object" ? raw as { status?: string; checkoutUrl?: string } : {};
      if (!mounted.current) return;
      if (!response.ok) {
        if (response.status === 428) {
          setAcceptedScope("");
          throw new Error(en ? "The purchase policies have changed. Reload this page, review them and confirm again. No new checkout was created." : "购买说明已更新。请刷新页面，阅读并重新确认，本次没有创建新订单。");
        }
        setNeedsSignIn(response.status === 401);
        throw new Error(response.status === 401 ? (en ? "Sign in again to continue. Your purchase has not been restarted." : "请重新登录后继续，系统没有重新发起购买。") : (en ? "We couldn't open or confirm this checkout. Check your orders before retrying the same purchase." : "暂时无法打开或确认收银台。请先检查账户订单，再重试同一笔购买。"));
      }
      if (body.status === "paid") { clearPurchaseRequestKey(slot, requestKeys.current, () => sessionStorage); window.location.reload(); return; }
      if (["refunded", "failed"].includes(body.status || "")) {
        clearPurchaseRequestKey(slot, requestKeys.current, () => sessionStorage);
        throw new Error(en ? "The previous checkout has ended. You can start a new purchase." : "上一次订单已结束，可以重新发起购买。");
      }
      if (!body.checkoutUrl) throw new Error(en ? "Your checkout is still being prepared. Please retry this purchase shortly." : "收银台正在准备中，请稍后重试本次购买。");
      const destination = safeCheckoutDestination(body.checkoutUrl, process.env.NODE_ENV !== "production");
      if (!destination) throw new Error(en ? "We couldn't verify the checkout address. Check your orders before retrying." : "无法确认收银台地址，请先检查账户订单再重试。");
      window.location.assign(destination);
    } catch (reason) {
      if (!mounted.current) return;
      const message = reason instanceof TypeError || reason instanceof SyntaxError || reason instanceof Error && ["TimeoutError", "AbortError"].includes(reason.name) ? (en ? "We couldn't confirm checkout. Check your orders before retrying the same purchase." : "暂时无法确认收银台结果。请先检查账户订单，再重试同一笔购买。") : reason instanceof Error ? reason.message : (en ? "Please try again." : "请重试。");
      setNotice(message); onNotice?.(message, true);
    } finally { purchaseLock.current = false; setPurchasing(null); }
  }
  return <section className="purchase-plans" aria-labelledby={titleId}>
    <header className="pricing-intro"><p className="eyebrow">{en ? "ONE-TIME PURCHASES" : "一次付费，按自己的节奏使用"}</p><h2 id={titleId}>{en ? "Make room for a clearer idea." : "先看清自己的家，再决定装修。"}</h2><p>{en ? "Choose one home or a larger collection of home credits. No subscriptions or automatic renewals." : "为一套房探索完整方案，或选择更多整套额度。不包月，不自动续费。"}</p></header>
    {global && pricing?.paymentStatus.mode === "test" && ready && <p className="market-note" role="status">{en ? "Test checkout — use Stripe test payment details only. No real money is collected." : "当前为测试收银台，仅使用 Stripe 测试支付资料，不收取真实资金。"}</p>}
    {(!ready || unavailable) && <div className={`market-note ${styles.availability}`} role="status"><p>{unavailable ? en ? "We couldn't check prices. Checking prices does not create an order or charge you." : "暂时无法读取价格。价格查询不会创建订单或扣费。" : !pricing ? en ? "Checking available plans…" : "正在检查可用方案…" : en ? "Purchases are not open yet. Confirmed prices and currency will appear here before checkout is enabled." : "购买暂未开放。开放前会在这里公布正式价格和币种。"}</p>{(unavailable || pricing) && <button className={styles.retry} type="button" disabled={Boolean(purchasing)} onClick={() => { setPricing(null); setUnavailable(false); setPricingAttempt(value => value + 1); }}>{unavailable ? en ? "Try loading prices again" : "重新读取价格" : en ? "Check availability again" : "再次检查是否开放"}</button>}</div>}
    {pricing && !global && <label className="payment-method">{en ? "Payment method" : "支付方式"}<select value={provider} onChange={(event) => setProvider(event.target.value as PaymentProvider)} disabled={Boolean(purchasing)}><option value="wechat">{en ? "WeChat Pay" : "微信支付"}</option><option value="alipay">{en ? "Alipay" : "支付宝"}</option></select></label>}
    {project && ready && <div className={styles.consent}>
      <p>{en ? "Before checkout" : "购买前请确认"}</p>
      <div className={styles.policies}><Link href={path("/legal/terms")} target="_blank" rel="noopener noreferrer">{en ? "Terms of service ↗" : "用户协议 ↗"}</Link><Link href={path("/legal/refund")} target="_blank" rel="noopener noreferrer">{en ? "Refund policy ↗" : "退款说明 ↗"}</Link><Link href={path("/legal/ai-disclaimer")} target="_blank" rel="noopener noreferrer">{en ? "AI & building safety ↗" : "AI 与施工安全声明 ↗"}</Link></div>
      <label><input type="checkbox" checked={accepted} disabled={Boolean(purchasing)} onChange={event => setAcceptedScope(event.target.checked ? consentScope : "")} /><span>{en ? "I agree to the terms and have read the refund policy and AI safety notice." : "我同意用户协议，并已阅读退款说明及 AI 与施工安全声明。"}</span></label>
      <small>{en ? "AI concepts are not construction drawings. Confirm above to enable checkout; this does not make a payment." : "AI 效果图不是施工图。勾选后可前往收银台，此处不会扣款。"}</small>
    </div>}
    <div className="pricing-cards">{pricingPlans.map((plan) => {
      const offer = pricing?.offers.find((item) => item.planCode === plan.code);
      const available = ready && (!global || Boolean(offer));
      const owned = Boolean(project && (plan.lifetime ? project.entitlement.lifetime : project.entitlement.planCode !== "preview"));
      return <article key={plan.code} className={plan.lifetime ? "lifetime" : ""}>
        <span className="price-badge">{plan.lifetime ? en ? "100 home credits" : "含 100 套住房额度" : en ? "One home" : "从一套房开始"}</span>
        <h3>{plan.lifetime ? en ? "Lifetime studio" : "永久买断版" : en ? "Home concept package" : "全屋效果图体验套装"}</h3>
        <p>{plan.lifetime ? en ? "Lifetime product access with a defined AI credit allowance." : "永久使用产品功能，AI 生成按随附额度使用。" : en ? "A coordinated set of concepts for your own home." : "围绕自己的真实户型，探索一套协调的设计概念。"}</p>
        <div className="price">{unavailable ? <strong className="price-pending">{en ? "Price unavailable" : "价格暂不可用"}</strong> : !pricing ? <strong className="price-pending">{en ? "Checking…" : "读取中…"}</strong> : global ? offer ? <strong>{money(offer.amountCents, locale, offer.currency)}</strong> : <strong className="price-pending">{en ? "Price coming soon" : "价格待公布"}</strong> : <><del>{money(plan.listPriceCents, locale)}</del><strong>{money(plan.salePriceCents, locale)}</strong></>}</div>
        <ul><li>{en ? `${plan.renderCredits} home ${plan.renderCredits === 1 ? "project" : "projects"}; up to 8 generation or refinement operations per home` : `${plan.renderCredits} 套住房权益；每套最多 8 次生成或局部修改操作`}</li><li>{en ? "Download available high-resolution renders without watermarks" : "下载已生成的无水印高清效果图"}</li></ul>
        <details className="plan-inclusions"><summary>{en ? "What's included & what to expect" : "查看交付内容与使用说明"}</summary><p>{en ? "Views follow your confirmed layout: three living or shared-space views, cooking, bathroom and sleeping views. A separate dining room adds a view. Studios can use one shared room for several functions; check the planned views in the studio. Failed quality checks or technical failures do not use generation operations." : "视角以确认后的户型为准：客厅或共享空间 3 张，以及厨房、卫生间和睡眠区域视角；独立餐厅再增加 1 张。单间可由同一空间承担多种功能，请在工作台确认具体机位。未通过质检或技术失败不计生成次数。"}</p>{plan.lifetime && <p>{en ? "AI generation has an ongoing cost. The included 100 home credits are not unlimited generation; further credits require a separate purchase when available." : "AI 生成有持续成本。随附 100 套额度并非无限生成；额度用完后，需要在补充方案开放时另行购买。"}</p>}</details>
        {project ? <button disabled={!available || Boolean(purchasing) || owned || !accepted} onClick={() => void checkout(plan.code)}>{purchasing === plan.code ? en ? "Opening checkout…" : "正在打开收银台…" : owned ? en ? "Included in your project" : "本方案已包含权益" : available ? en ? "Continue to checkout" : "前往收银台" : en ? "Not available yet" : "暂未开放购买"}</button> : <Link className="purchase-start" href={path("/studio")}>{en ? "Start with your floor plan" : "从我的户型开始"}<span aria-hidden="true">↗</span></Link>}
      </article>;
    })}</div>
    {notice && <div className="notice error" role="alert"><p>{notice}</p>{needsSignIn && <Link href={path("/login")}>{en ? "Sign in to continue" : "登录后继续"}</Link>}</div>}
    <p className="pricing-note">{en ? "Your exact total and currency are shown before payment. Design concepts are not construction drawings." : "付款前会再次显示最终金额与币种。设计概念不能替代施工图。"} <Link href={path("/legal/refund")}>{en ? "Refund policy" : "退款说明"}</Link> · <Link href={path("/legal/terms")}>{en ? "Terms" : "用户协议"}</Link></p>
  </section>;
}
