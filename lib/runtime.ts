import { mkdirSync } from "node:fs";
import { after } from "next/server";
import { createDatabase } from "./runtime/database";
import { createFileStore } from "./runtime/files";
import { createLocalFiles } from "./runtime/local-files";
import type { Database, FileStore, RuntimeEnv } from "./runtime/storage";

let database: Database | undefined;
let files: FileStore | undefined;
const local = () => process.env.FANGCUN_LOCAL_STORAGE === "1" && process.env.NODE_ENV !== "production" && !process.env.VERCEL;
const localDirectory = () => process.env.FANGCUN_LOCAL_DATA_DIR || "work/vercel-local";

// Lazy bindings: rendering a public page never needs storage credentials.
export const env = new Proxy({} as RuntimeEnv, {
  get(_target, property: string) {
    if (property === "DB") {
      if (!database) { if (local()) mkdirSync(localDirectory(), { recursive: true }); database = createDatabase(process.env); }
      return database;
    }
    if (property === "FILES") return files ??= local() ? createLocalFiles(`${localDirectory()}/files`) : createFileStore(process.env);
    return process.env[property];
  },
});

// Only for bounded incidental work. Native generation uses the persisted
// generation_dispatch outbox and authenticated cron, not after().
export function waitUntil(task: Promise<unknown>) { after(async () => { await task; }); }
export const runtimePlatform: string = "vercel";
