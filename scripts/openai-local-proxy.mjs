import http from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

const host = "127.0.0.1";
const port = Number(process.env.FANGCUN_OPENAI_PROXY_PORT || 17892);
const upstreamOrigin = "https://api.openai.com";
const hopByHop = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
// Node fetch transparently decompresses upstream Brotli/gzip bodies. Forwarding
// the original encoding or length would make the Worker decode the body twice.
const decodedEntityHeaders = new Set(["content-encoding", "content-length"]);

export function shouldForwardUpstreamHeader(name) {
  const normalized = String(name).toLowerCase();
  return !hopByHop.has(normalized) && !decodedEntityHeaders.has(normalized);
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", upstreamOrigin);
    if (url.origin !== upstreamOrigin) throw new Error("invalid upstream");
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (!value || name === "host" || hopByHop.has(name)) continue;
      headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    const hasBody = !["GET", "HEAD"].includes(request.method || "GET");
    const upstream = await fetch(url, {
      method: request.method,
      headers,
      body: hasBody ? request : undefined,
      ...(hasBody ? { duplex: "half" } : {}),
    });
    response.statusCode = upstream.status;
    for (const [name, value] of upstream.headers) {
      if (shouldForwardUpstreamHeader(name)) response.setHeader(name, value);
    }
    if (!upstream.body) return response.end();
    Readable.fromWeb(upstream.body).pipe(response);
  } catch (error) {
    response.statusCode = 502;
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : "local proxy unavailable" } }));
  }
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  server.listen(port, host, () => {
    console.log(`Fangcun OpenAI local proxy: http://${host}:${port}/v1`);
  });
}
