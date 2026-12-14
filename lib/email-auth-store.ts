import type { Database } from "./runtime/storage";

export const LOGIN_TTL = 15 * 60 * 1000;
export const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
export async function digest(value: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export function safeReturnPath(value: unknown, locale = "en") {
  return typeof value === "string" && /^\/(en|zh)\/studio$/.test(value) ? value : `/${locale === "zh" ? "zh" : "en"}/studio`;
}
export function normalizeEmail(value: unknown) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email) ? email : null;
}
export function isSameOrigin(request: Request) {
  // Next's internal request URL can differ from the public host behind a proxy.
  // Use the operator's canonical origin; never trust forwarded host headers.
  try {
    const expected = new URL(process.env.NEXT_PUBLIC_SITE_URL || request.url).origin;
    return request.headers.get("origin") === expected && request.headers.get("sec-fetch-site") !== "cross-site";
  } catch { return false; }
}

const schemaReady = new WeakMap<Database, Promise<unknown>>();
export async function ensureAuthSchema(db: Database) {
  let ready = schemaReady.get(db);
  if (!ready) {
    ready = db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS auth_links (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, nonce_hash TEXT NOT NULL, return_path TEXT NOT NULL, expires_at INTEGER NOT NULL, claim TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS auth_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id)"),
    db.prepare("CREATE TABLE IF NOT EXISTS auth_rate_limits (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL)"),
    ]).catch((error) => { schemaReady.delete(db); throw error; });
    schemaReady.set(db, ready);
  }
  await ready;
}

export async function reserveEmailAttempt(db: Database, email: string, ip: string, now = Date.now()) {
  const window = Math.floor(now / (15 * 60 * 1000));
  const keys = await Promise.all([digest(`email:${email}:${window}`), digest(`ip:${ip}:${window}`)]);
  const results = await db.batch(keys.map((key) => db.prepare("INSERT INTO auth_rate_limits (bucket, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET count = count + 1 RETURNING count").bind(key, now + 30 * 60 * 1000)));
  return Number(results[0].results[0]?.count) <= 5 && Number(results[1].results[0]?.count) <= 30;
}

export async function issueLoginLink(db: Database, email: string, nonce: string, returnPath: string, now = Date.now()) {
  const token = randomToken();
  await db.prepare("INSERT INTO auth_links (token_hash, email, nonce_hash, return_path, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(await digest(token), email, await digest(nonce), safeReturnPath(returnPath), now + LOGIN_TTL).run();
  await db.batch([
    db.prepare("DELETE FROM auth_links WHERE expires_at < ?").bind(now),
    db.prepare("DELETE FROM auth_sessions WHERE expires_at < ?").bind(now),
    db.prepare("DELETE FROM auth_rate_limits WHERE expires_at < ?").bind(now),
  ]);
  return token;
}

export async function consumeLoginLink(db: Database, token: string, nonce: string, now = Date.now()) {
  if (!/^[a-f0-9]{64}$/.test(token) || !/^[a-f0-9]{64}$/.test(nonce)) return null;
  const tokenHash = await digest(token), nonceHash = await digest(nonce);
  const link = await db.prepare("SELECT email, return_path FROM auth_links WHERE token_hash = ? AND nonce_hash = ? AND expires_at > ? AND claim IS NULL")
    .bind(tokenHash, nonceHash, now).first<{ email: string; return_path: string }>();
  if (!link) return null;
  const userId = `email_${await digest(link.email)}`, claim = randomToken(), session = randomToken(), sessionHash = await digest(session);
  const iso = new Date(now).toISOString();
  // Conditional claim, account creation and session issuance form one transaction.
  const results = await db.batch([
    db.prepare("UPDATE auth_links SET claim = ? WHERE token_hash = ? AND nonce_hash = ? AND expires_at > ? AND claim IS NULL").bind(claim, tokenHash, nonceHash, now),
    db.prepare("INSERT INTO users (id, email, name, created_at, last_seen_at, deleted_at) SELECT ?, ?, ?, ?, ?, NULL WHERE EXISTS (SELECT 1 FROM auth_links WHERE token_hash = ? AND claim = ?) ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name, last_seen_at = excluded.last_seen_at, deleted_at = NULL").bind(userId, link.email, link.email.split("@")[0], iso, iso, tokenHash, claim),
    db.prepare("INSERT INTO auth_sessions (token_hash, user_id, expires_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM auth_links WHERE token_hash = ? AND claim = ?)").bind(sessionHash, userId, now + SESSION_TTL, tokenHash, claim),
  ]);
  return results[2].meta.changes ? { session, returnPath: safeReturnPath(link.return_path), userId } : null;
}

export async function sessionUser(db: Database, token: string, now = Date.now()) {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  return db.prepare("SELECT u.id, u.email, u.name FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.deleted_at IS NULL")
    .bind(await digest(token), now).first<{ id: string; email: string; name: string }>();
}
