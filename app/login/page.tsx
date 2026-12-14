"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { LanguageSwitch, useLocale } from "@/components/LocaleProvider";

type AuthStatus = { mode: string; configured: boolean; authenticated: boolean; loginUrl: string | null };

export default function LoginPage() {
  const { path, locale } = useLocale();
  const en = locale === "en";
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const frame = requestAnimationFrame(() => {
      const value = new URLSearchParams(window.location.hash.slice(1)).get("token");
      if (value) { setToken(value); window.history.replaceState({}, "", window.location.pathname); }
    });
    void fetch("/api/auth/status", { cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error();
      const value = await response.json() as AuthStatus;
      if (active) setStatus(value);
    }).catch(() => { if (active) setError(en ? "We couldn't check sign-in availability. Please refresh and try again." : "暂时无法检查登录状态，请刷新重试。"); });
    return () => { active = false; cancelAnimationFrame(frame); };
  }, [en]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(token ? "/api/auth/email/confirm" : "/api/auth/email/request", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(token ? { token } : { email, locale, returnPath: path("/studio") }) });
      const body = await response.json() as { code?: string; returnPath?: string };
      if (!response.ok) {
        if (body.code === "link_invalid") { setToken(""); throw new Error(en ? "This link has expired, was already used, or was opened in another browser. Request a new link here." : "链接已过期、已使用，或不在申请登录的浏览器中。请在这里重新申请。"); }
        if (body.code === "rate_limited") throw new Error(en ? "Too many requests. Please wait 15 minutes before requesting another link." : "申请次数较多，请 15 分钟后再试。");
        throw new Error(en ? "Sign-in is temporarily unavailable. Please try again shortly." : "登录暂时不可用，请稍后重试。");
      }
      if (token && body.returnPath) { window.location.assign(body.returnPath); return; }
      setSent(true);
    } catch (reason) { setError(reason instanceof Error ? reason.message : (en ? "Please try again." : "请重试。")); }
    finally { setBusy(false); }
  }

  return <main className="public-auth">
    <header><Link href={path("/")} className="entrance-brand"><span className="brand-mark">{en ? "F" : "方"}</span><span>{en ? "Fangcun" : "方寸"}</span></Link><LanguageSwitch /></header>
    <section className="public-auth-card" aria-labelledby="sign-in-title">
      <p className="eyebrow">{en ? "YOUR HOME, ALL IN ONE PLACE" : "把家的想法，好好保存"}</p>
      <h1 id="sign-in-title">{token ? en ? "One step to your studio." : "再一步，回到你的工作台。" : sent ? en ? "Check your inbox." : "去邮箱看看。" : en ? "Welcome to your space." : "欢迎来到你的空间。"}</h1>
      <p>{token ? en ? "Continue to sign in securely. This link works once, in the browser that requested it." : "点击继续完成安全登录。链接只能使用一次，请在申请登录的浏览器中打开。" : sent ? en ? `We sent a sign-in link to ${email}. Open it in this browser within 15 minutes. Check your spam folder if it hasn't arrived.` : `登录链接已发送至 ${email}。请在 15 分钟内，用当前浏览器打开；没有收到时也请检查垃圾邮件。` : en ? "Save your floor plan, keep your ideas together, and pick up where you left off. No password to remember." : "保存户型和设计想法，随时继续上次的进度。不需要记住新密码。"}</p>
      {error && <p className="auth-message auth-error" role="alert">{error}</p>}
      {status?.authenticated ? <Link className="entrance-enter" href={path("/studio")}>{en ? "Return to your studio" : "继续我的方案"}<span aria-hidden="true">↗</span></Link> : token ? <form onSubmit={submit}><button className="auth-submit" disabled={busy}>{busy ? en ? "Signing in…" : "登录中…" : en ? "Continue to Fangcun" : "继续登录方寸"}</button></form> : sent ? <div className="auth-message" role="status"><p>{en ? "Use the most recent email. Keep this browser open while you check your inbox." : "请使用最新一封邮件中的链接，并保持当前浏览器打开。"}</p><button type="button" onClick={() => setSent(false)}>{en ? "Use another email or request a new link" : "更换邮箱或重新申请链接"}</button></div> : status?.mode === "email" ? <form onSubmit={submit}>
        <label htmlFor="login-email">{en ? "Email address" : "邮箱地址"}</label><input id="login-email" name="email" type="email" autoComplete="email" inputMode="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" disabled={busy || !status.configured} />
        <button className="auth-submit" disabled={busy || !status.configured}>{busy ? en ? "Sending your link…" : "正在发送…" : en ? "Email me a sign-in link" : "发送登录链接"}</button>
        {!status.configured && <p className="auth-message" role="status">{en ? "Sign-in is not open yet. You can still explore how Fangcun works." : "邮箱登录暂未开放。你可以先了解方寸的使用方式。"}</p>}
      </form> : status?.loginUrl ? <a className="entrance-enter" href={status.loginUrl}>{en ? "Continue to sign in" : "继续登录"}</a> : <p className="auth-message" role="status">{status ? en ? "Sign-in is not open yet. Please check back soon." : "登录暂未开放，请稍后再来。" : en ? "Checking sign-in availability…" : "正在检查登录方式…"}</p>}
      <p className="auth-policy-note">{en ? "Your email is used for sign-in and account service. Read our" : "邮箱用于登录与账户服务。了解"} <Link href={path("/legal/privacy")}>{en ? "Privacy Policy" : "隐私政策"}</Link> {en ? "and" : "与"} <Link href={path("/legal/terms")}>{en ? "Terms" : "用户协议"}</Link>{en ? "." : "。"}</p>
      <Link className="auth-back" href={path("/")}>{en ? "← Back to Fangcun" : "← 返回方寸"}</Link>
    </section>
  </main>;
}
