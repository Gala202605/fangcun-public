import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Fangcun — Interior design studio",
  description: "Explore considered interior concepts from your actual floor plan. Find your style and refine room by room.",
  openGraph: { title: "Fangcun — Interior design studio", description: "A home, thoughtfully imagined.", locale: "en_US", siteName: "Fangcun", images: [] },
  twitter: { card: "summary", title: "Fangcun — Interior design studio", description: "A home, thoughtfully imagined.", images: [] },
};

export default function EnglishLayout({ children }: { children: ReactNode }) { return children; }
