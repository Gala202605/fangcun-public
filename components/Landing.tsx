"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { LanguageSwitch, useHydrated, useLocale } from "@/components/LocaleProvider";
import { RippleCanvas } from "@/components/RippleCanvas";
import { localizedPath } from "@/lib/i18n";
import { PurchasePlans } from "@/components/PurchasePlans";

export function Landing() {
  const { locale, path } = useLocale();
  const en = locale === "en";
  const [paused, setPaused] = useState(false);
  const [hasProject, setHasProject] = useState(false);
  const hydrated = useHydrated();
  useEffect(() => {
    // Existing payment returns must still reach the order status polling flow.
    if (new URLSearchParams(window.location.search).get("payment") === "return") {
      window.location.replace(`${localizedPath("/studio", locale)}${window.location.search}`); return;
    }
    const frame = window.requestAnimationFrame(() => {
      try { setHasProject(JSON.parse(localStorage.getItem("fangcun-project-credentials-v1") || "[]").length > 0); } catch { /* fresh visit */ }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [locale]);

  return <main className="entrance">
    <RippleCanvas paused={paused} />
    <header className="entrance-nav">
      <Link className="entrance-brand" href={path("/")} aria-label={en ? "Fangcun home" : "方寸首页"}><span className="brand-mark">{en ? "F" : "方"}</span><span>{en ? "Fangcun" : "方寸"}<small>SPACES, CONSIDERED.</small></span></Link>
      <div className="entrance-nav-actions"><nav className="entrance-links" aria-label={en ? "Explore Fangcun" : "了解方寸"}><a href="#how-it-works">{en ? "How it works" : "如何使用"}</a><a href="#plans">{en ? "Plans" : "价格方案"}</a><a href="#questions">{en ? "Questions" : "常见问题"}</a><Link href={path("/login")}>{en ? "Sign in" : "登录"}</Link></nav><LanguageSwitch /></div>
    </header>
    <section className="entrance-hero" aria-labelledby="entrance-title">
      <p className="entrance-kicker"><span />{en ? "YOUR HOME. YOUR POSSIBILITIES." : "每一寸空间，都有新的可能"}</p>
      <h1 id="entrance-title">{en ? <>A home,<br /><em>thoughtfully</em><br />imagined.</> : <>让家的想象，<br /><em>慢慢发生。</em></>}</h1>
      <div className="entrance-intro"><p>{en ? "Turn your floor plan into AI interior concepts. Check your rooms, explore your style, and see your ideas before renovating." : "从一张户型图开始，核对房间，找到喜欢的风格。\n用 AI 效果图，在装修之前看见家的可能。"}</p>
        <Link className="entrance-enter" href={path("/studio")}><span>{hasProject ? en ? "Return to your studio" : "继续我的设计" : en ? "Enter the design studio" : "进入设计工作台"}</span><span aria-hidden="true">↗</span></Link>
        <a className="entrance-secondary" href="#how-it-works">{en ? "See what you can create" : "先了解能做些什么"}<span aria-hidden="true">↓</span></a>
        <small>{en ? "No design experience needed. No automatic renewals." : "不需要设计经验，没有包月和自动续费。"}</small>
      </div>
    </section>
    <div className="entrance-caption" aria-hidden="true"><span>01 — AN OPEN POSSIBILITY</span><span>{en ? "A little space to imagine." : "方寸之间，自有天地。"}</span></div>
    <section id="how-it-works" className="entrance-process" aria-label={en ? "How Fangcun works" : "方寸如何帮你"}>
      {[en ? ["01", "Understand your space", "Start with your actual floor plan."] : ["01", "看懂你的空间", "从真实户型出发，核对每一个房间。"], en ? ["02", "Find your feeling", "Make room for your style and everyday life."] : ["02", "找到喜欢的感觉", "让居住需求与风格，自然融在一起。"], en ? ["03", "See what could be", "Explore room-by-room concepts, then refine."] : ["03", "预见家的可能", "看见全屋效果，再慢慢调整细节。"]].map(([number, title, description]) => <article key={number}><span>{number}</span><div><h2>{title}</h2><p>{description}</p></div></article>)}
    </section>
    <section className="entrance-deliverables" aria-labelledby="deliverables-title">
      <div className="entrance-section-heading"><p className="entrance-kicker">{en ? "FROM AN IDEA TO A CLEARER DECISION" : "从一点想法，到更清晰的决定"}</p><h2 id="deliverables-title">{en ? <>More clarity.<br />Before you commit.</> : <>先看清楚，<br />再安心决定。</>}</h2><p>{en ? "A focused workspace for your own home, with each decision kept together." : "专注于你自己的家，把户型、风格与每一次调整放在一起。"}</p></div>
      <div className="deliverable-list">
        {(en ? [
          ["Room-by-room concepts", "Explore coordinated interior ideas for the rooms in your floor plan."],
          ["Refinements you can compare", "Keep previous versions while trying a different material or a local adjustment."],
          ["A project you can share", "Create a read-only project report. Paid projects can download available high-resolution renders."],
        ] : [
          ["逐个房间，看见全屋效果", "围绕已确认的户型，探索风格协调的室内设计概念。"],
          ["每一次调整，都能回头比较", "尝试新的材质或局部修改时，保留原有版本。"],
          ["把想法带给家人和设计师", "生成只读项目报告；付费项目可下载已生成的高清效果图。"],
        ]).map(([title, description], index) => <article key={title}><span aria-hidden="true">0{index + 1}</span><div><h3>{title}</h3><p>{description}</p></div></article>)}
      </div>
    </section>
    <section id="plans" className="entrance-plans" aria-label={en ? "Plans and pricing" : "价格方案"}><PurchasePlans /></section>
    <section id="questions" className="entrance-faq" aria-labelledby="faq-title">
      <div className="entrance-section-heading"><p className="entrance-kicker">{en ? "A FEW THINGS TO KNOW" : "开始之前，你可能想知道"}</p><h2 id="faq-title">{en ? "Make yourself at home." : "慢慢了解，再开始。"}</h2></div>
      <div className="entrance-questions">
        {(en ? [
          ["What should I bring?", "Start with a clear floor-plan image that shows room labels, doors and windows. You can upload a PDF for room identification; image generation needs a JPG, PNG or WebP of the same layout. You can also check rooms manually."],
          ["Do I need to know how to design?", "No. The studio guides you through your floor plan, lifestyle, style and visual concepts. You review the rooms and dimensions before generating, and can return to an earlier step."],
          ["How does payment work?", "Fangcun uses one-time purchases, not subscriptions. Available plans and the exact currency and total are shown before you pay. If checkout is not available, the purchase button stays disabled. Generating a new image uses AI credits; editing project details does not."],
          ["Can I build directly from these images?", "These are AI-generated design concepts, not construction drawings. Dimensions, structural changes, materials and installation details need on-site checks and qualified professional advice."],
          ["Who can see my floor plan?", "Project files are accessed through your account. Sharing creates a separate read-only link, which you can revoke. Anyone with that link can view the shared report, so send it only to people you choose."],
        ] : [
          ["开始需要准备什么？", "准备一张能看清房间名称、门窗位置的户型图。PDF 可用于房间识别；生成效果图时，需要补充同户型的 JPG、PNG 或 WebP 图片。也可以手动核对房间。"],
          ["不会设计，也能使用吗？", "可以。工作台会按户型、居住需求、风格、效果图逐步引导。生成之前先核对房间与尺寸，也可以返回前一步修改。"],
          ["怎么收费，会自动续费吗？", "采用一次性购买，不包月、不自动续费。付款前会显示可用方案、币种和金额。支付暂不可用时，购买按钮不会开放。生成新图片使用 AI 额度，修改项目资料不会。"],
          ["能直接照着效果图施工吗？", "不能。AI 效果图用于探索设计与沟通想法，不是施工图。尺寸、结构改动、材料与安装细节，需要现场复尺并由专业人员确认。"],
          ["谁能看到我的户型？", "项目文件通过你的账户访问。分享会生成独立的只读链接，也可以撤销。拿到链接的人能查看分享报告，请只发给你希望分享的人。"],
        ]).map(([question, answer]) => <details key={question}><summary>{question}<span aria-hidden="true">+</span></summary><p>{answer}</p></details>)}
      </div>
    </section>
    <div className="entrance-final-cta"><div><h2>{en ? "A little closer to your future home." : "离想象中的家，再近一点。"}</h2><p>{en ? "Start with the floor plan. Take the rest one step at a time." : "从户型开始，剩下的，一步一步来。"}</p></div><Link className="entrance-enter" href={path("/studio")}>{en ? "Open your studio" : "进入工作台"}<span aria-hidden="true">↗</span></Link></div>
    <footer className="entrance-footer"><span>© {new Date().getFullYear()} FANGCUN</span><nav aria-label={en ? "Policies" : "政策说明"}><Link href={path("/legal/privacy")}>{en ? "Privacy" : "隐私政策"}</Link><Link href={path("/legal/terms")}>{en ? "Terms" : "用户协议"}</Link><Link href={path("/legal/refund")}>{en ? "Refunds" : "退款说明"}</Link><Link href={path("/legal/ai-disclaimer")}>{en ? "AI & limitations" : "AI 与使用边界"}</Link></nav><button className="motion-toggle" type="button" disabled={!hydrated} aria-pressed={paused} onClick={() => setPaused(!paused)}>{en ? paused ? "Enable ripples" : "Pause ripples" : paused ? "开启波纹" : "暂停波纹"}</button></footer>
  </main>;
}
