import type { Metadata } from "next";
import { Landing } from "@/components/Landing";
export const metadata: Metadata = {
  title: "Fangcun — A home, thoughtfully imagined",
  description: "Explore your home's possibilities. Turn a floor plan into considered, room-by-room interior concepts with Fangcun.",
  alternates: { canonical: "/en", languages: { en: "/en", "zh-CN": "/zh" } },
  openGraph: { title: "Fangcun — A home, thoughtfully imagined", description: "From your floor plan to a home that feels like you.", locale: "en_US" },
};
export default function EnglishHome() { return <Landing />; }
