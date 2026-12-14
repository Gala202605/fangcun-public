// Public failures are deliberately separate from provider/SQL diagnostics.
export function floorplanAnalysisError(error: unknown) {
  const value = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const nested = value.error && typeof value.error === "object" ? value.error as Record<string, unknown> : {};
  const code = String(value.code || nested.code || "");
  const type = String(value.type || nested.type || "");
  const status = Number(value.status || 0);
  const raw = error instanceof Error ? error.message : "";
  if (["credit_balance_exhausted", "insufficient_quota", "organization_spend_limit_exceeded", "project_spend_limit_exceeded", "organization_usage_limit_exceeded"].includes(code) || type === "insufficient_quota") {
    return { status: 503, code: "analysis_quota_unavailable", retryable: false, message: "户型资料已经保存，但 AI 识别额度暂不可用。你可以先手动添加房间，额度恢复后再点“重新识别”。" };
  }
  if (status === 401 || status === 403) return { status: 503, code: "analysis_service_unavailable", retryable: false, message: "自动识别服务暂未就绪。资料已经保存，可以先手动添加房间。" };
  if (status === 429) return { status: 429, code: "analysis_busy", retryable: true, message: "当前识别请求较多。户型资料已经保存，请稍后点“重新识别”，也可以先手动添加房间。" };
  if (status === 408 || /timeout|timed out|abort/i.test(raw)) return { status: 504, code: "analysis_timeout", retryable: true, message: "户型识别超过 75 秒仍未完成。资料已经保存，你可以重试或先手动添加房间。" };
  if (/connection|network|fetch failed/i.test(raw)) return { status: 503, code: "analysis_connection", retryable: true, message: "户型识别服务暂时无法连接。资料已经保存，你可以稍后重试或先手动添加房间。" };
  return { status: 502, code: "analysis_failed", retryable: true, message: "这次未能识别出可靠房间。资料和已有标注已保留，请换清晰图纸、稍后重试或手动标注。" };
}
