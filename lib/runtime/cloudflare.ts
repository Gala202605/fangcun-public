import { env as bindings, waitUntil } from "cloudflare:workers";
import type { RuntimeEnv } from "./storage";
export const env: RuntimeEnv = bindings;
export { waitUntil };
export const runtimePlatform: string = "cloudflare";
