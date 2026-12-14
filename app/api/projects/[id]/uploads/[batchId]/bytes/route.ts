import { getRequestUser } from "@/lib/auth";
import { getProject } from "@/lib/project-store";
import { getBindings } from "@/db";
import { runtimePlatform } from "@/lib/runtime";
import { UploadBatches } from "@/lib/upload-batches";
import { readUploadBody } from "@/lib/upload-policy";

type Context = { params: Promise<{ id: string; batchId: string }> };
// Local development transport only. Production always sends bytes to R2.
export async function PUT(request: Request, context: Context) {
  if (runtimePlatform !== "vercel" || process.env.NODE_ENV === "production" || process.env.VERCEL || process.env.FANGCUN_LOCAL_STORAGE !== "1") return new Response(null, { status: 404 });
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "Sign in required." }, { status: 401 });
  const { id, batchId } = await context.params;
  if (!await getProject(id, request.headers.get("x-project-token") || "", { ownerUserId: user.id })) return new Response(null, { status: 404 });
  const { db, files } = getBindings(), store = new UploadBatches(db, files);
  const batch = await store.get(batchId, id, user.id);
  if (!batch || batch.status !== "pending" || batch.expires_at < Date.now()) return new Response(null, { status: 409 });
  const item = (await store.items(batch.id)).find((value) => value.id === new URL(request.url).searchParams.get("item"));
  if (!item) return new Response(null, { status: 404 });
  try {
    const bytes = await readUploadBody(request.body, item.size);
    if (bytes.byteLength !== item.size) return new Response(null, { status: 400 });
    await files.put(item.object_key, bytes, { httpMetadata: { contentType: item.mime_type } });
    return new Response(null, { status: 204 });
  } catch { return new Response(null, { status: 413 }); }
}
