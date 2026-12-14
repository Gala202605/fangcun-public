"use client";

import { Children, cloneElement, createContext, isValidElement, useContext, useEffect, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { localizedPath, translate, type Locale } from "@/lib/i18n";

const LocaleContext = createContext<Locale>("zh");
const subscribeHydration = () => () => {};
export function useHydrated() { return useSyncExternalStore(subscribeHydration, () => true, () => false); }

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  const pathname = usePathname();
  const current: Locale = /^\/en(?:\/|$)/.test(pathname) ? "en" : /^\/zh(?:\/|$)/.test(pathname) ? "zh" : locale;
  useEffect(() => {
    document.documentElement.lang = current === "en" ? "en" : "zh-CN";
    document.cookie = `fangcun-locale=${current}; Path=/; Max-Age=31536000; SameSite=Lax`;
  }, [current]);
  return <LocaleContext.Provider value={current}>{children}</LocaleContext.Provider>;
}

export function useLocale() {
  const locale = useContext(LocaleContext);
  return { locale, dateLocale: locale === "en" ? "en-US" : "zh-CN", t: (text: string) => translate(text, locale), path: (value: string) => localizedPath(value, locale) };
}

/** Translate the React render tree, never the live DOM or persisted form data.
 * Custom components own their localization boundary. User content opts out
 * with translate="no". Option values remain canonical Chinese where needed.
 */
export function localizeTree(node: ReactNode, locale: Locale): ReactNode {
  if (locale === "zh") return node;
  if (typeof node === "string") return translate(node, locale);
  if (Array.isArray(node)) return Children.map(node, (child) => localizeTree(child, locale));
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<Record<string, unknown>>;
  if (element.props.translate === "no") return node;
  const props: Record<string, unknown> = {};
  for (const attribute of ["aria-label", "aria-description", "placeholder", "title", "alt"]) {
    if (typeof element.props[attribute] === "string") props[attribute] = translate(element.props[attribute] as string, locale);
  }
  if (element.type === "option" && element.props.value === undefined) props.value = element.props.children;
  if (typeof element.props.href === "string" && (element.props.href === "/" || /^\/(legal|share|login)(\/|$)/.test(element.props.href))) props.href = localizedPath(element.props.href, locale);
  if (element.props.children !== undefined) props.children = localizeTree(element.props.children as ReactNode, locale);
  return cloneElement(element, props);
}

export function Localized({ children }: { children: ReactNode }) {
  const { locale } = useLocale();
  return localizeTree(children, locale);
}

export type LanguageChangeDetail = { tasks: Promise<boolean>[] };

export function LanguageSwitch() {
  const pathname = usePathname();
  const { locale } = useLocale();
  const [switching, setSwitching] = useState(false);
  const hydrated = useHydrated();
  async function switchLanguage(next: Locale) {
    if (next === locale || switching) return;
    setSwitching(true);
    try {
      const detail: LanguageChangeDetail = { tasks: [] };
      window.dispatchEvent(new CustomEvent("fangcun:before-language-change", { detail }));
      if ((await Promise.all(detail.tasks)).some((saved) => !saved)) return;
      document.cookie = `fangcun-locale=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
      // Reload the localized route so server-rendered policies and metadata match.
      const destination = `${localizedPath(pathname, next)}${window.location.search}${window.location.hash}`;
      window.location.assign(new URL(destination, window.location.origin).href);
    } finally { setSwitching(false); }
  }
  return <div className="language-switch" role="group" aria-label={locale === "en" ? "Language" : "语言"}>
    <button type="button" disabled={switching || !hydrated} aria-pressed={locale === "zh"} lang="zh-CN" onClick={() => void switchLanguage("zh")}>中文</button>
    <button type="button" disabled={switching || !hydrated} aria-pressed={locale === "en"} lang="en" onClick={() => void switchLanguage("en")}>EN</button>
  </div>;
}
