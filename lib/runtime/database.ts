import { createClient, type Client, type InValue, type ResultSet } from "@libsql/client";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Database, QueryResult, Statement } from "./storage";

function result<T>(value: ResultSet): QueryResult<T> {
  return { results: value.rows.map((row) => Object.fromEntries(value.columns.map((key) => [key, row[key]]))) as T[], success: true, meta: { changes: value.rowsAffected } };
}

class PreparedStatement implements Statement {
  constructor(readonly owner: Client, readonly sql: string, readonly args: InValue[] = []) {}
  bind(...values: unknown[]) {
    const args = values.map((value): InValue => {
      if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint" || value instanceof ArrayBuffer || value instanceof Uint8Array) return value;
      throw new TypeError("Unsupported SQL parameter; use explicit null for missing values.");
    });
    return new PreparedStatement(this.owner, this.sql, args);
  }
  async all<T = Record<string, unknown>>() { return result<T>(await this.owner.execute({ sql: this.sql, args: this.args })); }
  async first<T = Record<string, unknown>>() { return (await this.all<T>()).results[0] ?? null; }
  async run() { return this.all(); }
}

export function adaptDatabase(client: Client): Database {
  return {
    prepare: (sql) => new PreparedStatement(client, sql),
    async batch(statements) {
      if (!statements.length) return [];
      const queries = statements.map((statement) => {
        if (!(statement instanceof PreparedStatement) || statement.owner !== client) throw new TypeError("Cannot mix database connections in a batch.");
        return { sql: statement.sql, args: statement.args };
      });
      // libSQL's write batch is transactional, including constraint failures.
      return (await client.batch(queries, "write")).map((value) => result(value));
    },
  };
}

export function databaseConfig(environment: NodeJS.ProcessEnv) {
  const url = environment.TURSO_DATABASE_URL || "";
  const local = environment.FANGCUN_LOCAL_STORAGE === "1" && environment.NODE_ENV !== "production" && !environment.VERCEL;
  if (local && !url) return { url: pathToFileURL(path.resolve(environment.FANGCUN_LOCAL_DATA_DIR || "work/vercel-local", "fangcun.db")).href };
  if (!/^libsql:\/\//.test(url) && !/^https:\/\//.test(url)) throw new Error("Configure a remote TURSO_DATABASE_URL before using the database.");
  if (!environment.TURSO_AUTH_TOKEN) throw new Error("TURSO_AUTH_TOKEN is required for remote storage.");
  return { url, authToken: environment.TURSO_AUTH_TOKEN };
}

export function createDatabase(environment: NodeJS.ProcessEnv) {
  return adaptDatabase(createClient(databaseConfig(environment)));
}
