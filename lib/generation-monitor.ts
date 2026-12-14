export type GenerationSnapshot = {
  id: string; kind?: string; status: string; progress: number;
  completedCount: number; totalCount: number; currentView?: string | null;
  pauseReason?: "usage_protection" | null;
};
export function isGenerationProtectionPaused(job:GenerationSnapshot|null){return job?.pauseReason==="usage_protection"&&["queued","running","retryable"].includes(job.status);}

export function generationPollDelay(failures: number, hidden: boolean) {
  return Math.min(30000, Math.max(hidden ? 15000 : 5000, 5000 * 2 ** Math.min(3, Math.max(0, failures))));
}

export type GenerationRead<T> = { state: "ready"; job: T } | { state: "retry" } | { state: "stop"; reason: "signin" | "unavailable" };

/** Read failures never authorize a create/retry request or declare a job failed. */
export async function readGenerationSnapshot<T extends GenerationSnapshot>(read: () => Promise<{ job: T | null }>): Promise<GenerationRead<T>> {
  try {
    const response = await read();
    const job = response?.job;
    if (!job || typeof job.id !== "string" || !["queued", "running", "retryable", "failed", "complete"].includes(job.status) || !Number.isFinite(job.progress) || job.progress < 0 || job.progress > 100 || !Number.isInteger(job.completedCount) || job.completedCount < 0 || !Number.isInteger(job.totalCount) || job.totalCount < 0 || ![undefined,null,"usage_protection"].includes(job.pauseReason)) return { state: "retry" };
    return { state: "ready", job };
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
    if (status === 401) return { state: "stop", reason: "signin" };
    if (status === 403 || status === 404 || (typeof status === "number" && status >= 400 && status < 500 && ![408, 425, 429].includes(status))) return { state: "stop", reason: "unavailable" };
    return { state: "retry" };
  }
}
