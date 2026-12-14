import { Landing } from "@/components/Landing";
import type { Metadata } from "next";
import { headers } from "next/headers";

export async function generateMetadata(): Promise<Metadata> {
  const en = (await headers()).get("x-fangcun-ui-locale") === "en";
  const title = en ? "Fangcun — A home, thoughtfully imagined" : "方寸｜让家的想象，慢慢发生";
  const description = en ? "Turn your actual floor plan into considered interior concepts. Explore your space and find your style." : "从一张户型图开始，看懂空间，找到喜欢的风格，在装修前预见家的可能。";
  return { title, description, alternates: { canonical: en ? "/en" : "/zh", languages: { en: "/en", "zh-CN": "/zh" } }, openGraph: { title, description, locale: en ? "en_US" : "zh_CN" }, twitter: { card: "summary", title, description, images: [] } };
}
export default function Home() { return <Landing />; }
