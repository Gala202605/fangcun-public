import { env } from "@/lib/runtime";
import { isSafePaymentUrl } from "@/lib/payment-policy";
import { validateCadPreview } from "@/lib/file-validation";

function config() {
  return {
    url: String(env.CAD_CONVERTER_URL || process.env.CAD_CONVERTER_URL || ""),
    token: String(env.CAD_CONVERTER_TOKEN || process.env.CAD_CONVERTER_TOKEN || ""),
  };
}

export function getCadConversionReadiness() {
  const value = config();
  return { ready: Boolean(value.url && value.token && isSafePaymentUrl(value.url)) };
}

export async function convertDwgToPreview(file: File) {
  const value = config();
  if (!getCadConversionReadiness().ready) return null;
  const response = await fetch(value.url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${value.token}`,
      "content-type": "application/octet-stream",
      "x-source-filename": encodeURIComponent(file.name.slice(0, 120)),
      accept: "image/png,application/pdf",
    },
    body: await file.arrayBuffer(),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`DWG 转换服务返回 ${response.status}。`);
  const mimeType = (response.headers.get("content-type") || "").split(";")[0].toLowerCase();
  if (!["image/png", "application/pdf"].includes(mimeType)) throw new Error("DWG 转换服务返回了不支持的格式。");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.byteLength || bytes.byteLength > 20 * 1024 * 1024) throw new Error("DWG 转换结果为空或超过 20MB。");
  if (!validateCadPreview(bytes, mimeType)) throw new Error("DWG 转换结果的文件内容与声明格式不一致。");
  return { bytes, mimeType, extension: mimeType === "image/png" ? "png" : "pdf" };
}
