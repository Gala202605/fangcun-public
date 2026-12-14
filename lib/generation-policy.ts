export const GENERATION_STALE_AFTER_MS = 8 * 60 * 1000;

type GenerationFailure = {
  attempt: number;
  maxAttempts: number;
  status?: number;
  code?: string;
  type?: string;
};

export function isGenerationQuotaUnavailable({ code = "", type = "" }: Pick<GenerationFailure, "code" | "type">) {
  return code === "credit_balance_exhausted" || type === "insufficient_quota";
}

export function shouldRetryGeneration({ attempt, maxAttempts, status = 0, code = "", type = "" }: GenerationFailure) {
  if (isGenerationQuotaUnavailable({ code, type }) || attempt >= maxAttempts) return false;
  return !status || status === 408 || status === 409 || status === 429 || status >= 500;
}

export function isGenerationJobStale(updatedAt: string | number | Date, now = Date.now()) {
  const updatedAtMs = new Date(updatedAt).getTime();
  return Number.isFinite(updatedAtMs) && now - updatedAtMs > GENERATION_STALE_AFTER_MS;
}

export function generationRecoveryMessage(input: { status: string; updatedAt: string | number | Date; attempt: number; maxAttempts: number; now?: number }) {
  if (!["queued", "running"].includes(input.status) || input.attempt >= input.maxAttempts || !isGenerationJobStale(input.updatedAt, input.now)) return null;
  return input.status === "queued" ? "任务排队后未启动，可以安全重试" : "任务中断，可从已完成视角继续";
}

export function isQualityReportPassed(value: unknown) {
  if (!value || typeof value !== "object") return false;
  const report = value as { fidelity?: { passed?: boolean; singleView?: boolean }; consistency?: { passed?: boolean; singleView?: boolean } };
  const audits = [report.fidelity, report.consistency].filter((audit): audit is NonNullable<typeof audit> => Boolean(audit));
  return audits.length > 0 && audits.every((audit) => audit.passed === true && audit.singleView !== false);
}
