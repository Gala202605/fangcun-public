import { mkdir, readFile, writeFile, unlink, stat } from "node:fs/promises";
import path from "node:path";
import { objectBytes } from "./files";
import type { FileStore } from "./storage";

/** Only enabled explicitly for local development; never a serverless fallback. */
export function createLocalFiles(directory: string): FileStore {
  const root = path.resolve(directory);
  function target(key: string) {
    if (!key || key.includes("\\") || key.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("Invalid object key.");
    const result = path.resolve(root, key);
    if (!result.startsWith(root + path.sep)) throw new Error("Object key escapes storage root.");
    return result;
  }
  return {
    async get(key) {
      const file = target(key);
      try {
        const bytes = await readFile(file);
        const metadata = JSON.parse(await readFile(`${file}.metadata.json`, "utf8")) as { contentType?: string };
        return { body: new Response(bytes).body!, arrayBuffer: async () => new Uint8Array(bytes).buffer, writeHttpMetadata: (headers: Headers) => { if (metadata.contentType) headers.set("content-type", metadata.contentType); } };
      } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    },
    async head(key) { try { return await stat(target(key)); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; } },
    async put(key, value, options) {
      const file = target(key);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, await objectBytes(value));
      await writeFile(`${file}.metadata.json`, JSON.stringify(options?.httpMetadata || {}));
    },
    async delete(key) {
      for (const file of [target(key), `${target(key)}.metadata.json`]) {
        try { await unlink(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
    },
  };
}
