import type { RoomZone } from "@/lib/types";

export const pricingPlans = [
  {
    code: "single_home_launch",
    title: "全屋效果图体验套装",
    subtitle: "从户型校准到多房间效果图，一套完整交付",
    billingMode: "per_project",
    listPriceCents: 4990,
    salePriceCents: 1990,
    renderCredits: 1,
    lifetime: false,
    badge: "新品活动价",
  },
  {
    code: "lifetime_founder",
    title: "永久买断版",
    subtitle: "一次付费永久使用产品能力，含 100 套生成额度；超出后按买断用户成本价补充",
    billingMode: "lifetime",
    listPriceCents: 299900,
    salePriceCents: 99900,
    renderCredits: 100,
    lifetime: true,
    badge: "创始买断价",
  },
] as const;

export const designStyles = [
  { key: "cream", name: "奶油原木", category: "温暖", note: "暖白 · 浅橡木 · 柔和圆角", prompt: "warm cream interior, light oak, soft rounded furniture, quiet layered lighting" },
  { key: "modern", name: "现代简约", category: "现代", note: "干净线条 · 黑白灰 · 克制收纳", prompt: "modern minimalist interior, clean lines, neutral stone, concealed storage" },
  { key: "vintage", name: "中古暖调", category: "复古", note: "胡桃木 · 焦糖色 · 复古单椅", prompt: "mid-century modern interior, walnut, caramel leather, iconic organic furniture" },
  { key: "japandi", name: "日式原木", category: "自然", note: "低矮家具 · 木格栅 · 留白", prompt: "Japanese natural interior, low furniture, timber screens, uncluttered calm space" },
  { key: "wabi_sabi", name: "侘寂自然", category: "自然", note: "微水泥 · 亚麻 · 手工质感", prompt: "wabi sabi interior, limewash walls, linen, imperfect handmade textures, earthy calm" },
  { key: "scandinavian", name: "北欧清新", category: "自然", note: "浅木 · 明亮采光 · 实用软装", prompt: "Scandinavian interior, pale wood, bright natural light, functional cozy textiles" },
  { key: "new_chinese", name: "新中式", category: "东方", note: "木石秩序 · 留白 · 当代东方", prompt: "contemporary Chinese interior, refined timber and stone, balanced symmetry, modern oriental details" },
  { key: "french", name: "法式轻雅", category: "精致", note: "石膏线 · 柔和弧形 · 黄铜点缀", prompt: "soft French contemporary interior, wall molding, elegant curves, restrained brass accents" },
  { key: "italian", name: "意式极简", category: "现代", note: "深木 · 岩板 · 低饱和高级感", prompt: "Italian minimal interior, dark veneer, large stone slabs, low profile refined furniture" },
  { key: "american", name: "美式复古", category: "复古", note: "深木 · 皮革 · 温暖层次", prompt: "American vintage interior, dark wood, leather, layered warm lighting, collected character" },
  { key: "luxury", name: "现代轻奢", category: "精致", note: "石材 · 金属 · 精细灯光", prompt: "restrained contemporary luxury interior, stone, fine metal accents, architectural lighting" },
  { key: "industrial", name: "工业质感", category: "个性", note: "水泥 · 金属 · 开放结构", prompt: "industrial interior, concrete, dark metal, exposed structure, warm reclaimed wood" },
] as const;

export const defaultRooms: RoomZone[] = [
  { id: "living", name: "客餐厅", kind: "living", x: 7, y: 9, width: 51, height: 47 },
  { id: "kitchen", name: "厨房", kind: "kitchen", x: 61, y: 9, width: 31, height: 23 },
  { id: "master", name: "主卧", kind: "bedroom", x: 61, y: 35, width: 31, height: 29 },
  { id: "bedroom", name: "次卧", kind: "bedroom", x: 7, y: 59, width: 32, height: 31 },
  { id: "bath", name: "卫生间", kind: "bathroom", x: 42, y: 59, width: 16, height: 31 },
  { id: "entry", name: "玄关", kind: "entry", x: 61, y: 67, width: 31, height: 23 },
];

export function money(cents: number, locale: "zh" | "en" = "zh", currency = "CNY") {
  return new Intl.NumberFormat(locale === "en" ? "en-US" : "zh-CN", { style: "currency", currency, currencyDisplay: locale === "en" || currency !== "CNY" ? "code" : "symbol", minimumFractionDigits: 2 }).format(cents / 100);
}
