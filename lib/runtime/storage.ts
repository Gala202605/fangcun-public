/** The storage surface used by Fangcun, shared by Workers and Node. */
export type QueryResult<T = Record<string, unknown>> = {
  results: T[];
  success: boolean;
  meta: { changes: number };
};
export interface Statement {
  bind(...values: unknown[]): Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<QueryResult<T>>;
  run(): Promise<QueryResult>;
}
export interface Database {
  prepare(sql: string): Statement;
  /** One transaction: all statements commit, or none do. */
  batch(statements: Statement[]): Promise<QueryResult[]>;
}
export type ObjectOptions = { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> };
export type ObjectBody = {
  body: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
  writeHttpMetadata(headers: Headers): void;
};
export interface FileStore {
  get(key: string): Promise<ObjectBody | null>;
  head(key: string): Promise<{ size: number } | null>;
  signUpload?(key: string, size: number, contentType: string): Promise<{ url: string; headers: Record<string, string> }>;
  put(key: string, value: ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array> | string, options?: ObjectOptions): Promise<unknown>;
  delete(key: string): Promise<void>;
}
export type RuntimeEnv = Omit<Cloudflare.Env, "DB" | "FILES"> & { DB: Database; FILES: FileStore };
