export const MAX_GENERATION_CAPACITY = 100000;
export const generationProtectionUnavailable = { code: "generation_limits_unavailable", charged: false, message: "生成用量保护暂不可用，方案仍然保留；本次没有消耗生成额度，请稍后再试。" } as const;
export function validGenerationCapacity(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= MAX_GENERATION_CAPACITY;
}
/** Only an omitted/empty setting uses the default. Explicit bad values must
 * never silently increase permission to spend. Zero is an invalid sentinel. */
export function positiveLimit(value: unknown, fallback: number) {
  if (value === undefined || value === "") return validGenerationCapacity(fallback) ? fallback : 0;
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return 0;
  const parsed = Number(value);
  return validGenerationCapacity(parsed) ? parsed : 0;
}
type LimitEnvironment = { [key:string]:unknown; DAILY_GENERATION_COST_LIMIT?: unknown; USER_DAILY_GENERATION_LIMIT?: unknown };
export function generationUsageLimits(environment: LimitEnvironment = process.env, fallbackEnvironment?:LimitEnvironment) {
  // Empty/missing runtime bindings may inherit process settings, as before.
  // Explicit invalid bindings (including numeric zero) must not fall through.
  const setting=(key:string)=>{const value=environment[key];return (value===undefined||value==="")&&fallbackEnvironment?fallbackEnvironment[key]:value;};
  const platformLimit = positiveLimit(setting("DAILY_GENERATION_COST_LIMIT"), 500), userLimit = positiveLimit(setting("USER_DAILY_GENERATION_LIMIT"), 80);
  return platformLimit && userLimit ? { platformLimit, userLimit } : null;
}

export function usageLimitDecision(input: { platformUsed: number; userUsed: number; requestedUnits: number; platformLimit: number; userLimit: number }) {
  if (!validGenerationCapacity(input.platformLimit) || !validGenerationCapacity(input.userLimit) || !validGenerationCapacity(input.requestedUnits) || ![input.platformUsed,input.userUsed].every(value=>Number.isSafeInteger(value)&&value>=0)) return { allowed: false, ...generationProtectionUnavailable } as const;
  if (input.platformUsed + input.requestedUnits > input.platformLimit) return { allowed: false, code: "daily_platform_limit", message: "今天的平台生成保护额度已到上限，请稍后再试；本次不会扣费。" } as const;
  if (input.userUsed + input.requestedUnits > input.userLimit) return { allowed: false, code: "daily_user_limit", message: "今天生成的图片较多，为避免异常扣费已暂停。请明天继续或联系客服核对；本次不会扣费。" } as const;
  return { allowed: true, code: "ok", message: "" } as const;
}
