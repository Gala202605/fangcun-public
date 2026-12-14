import { getRequestUser } from "@/lib/auth";
import { getProject } from "@/lib/project-store";
import { getBindings } from "@/db";
import { runtimePlatform } from "@/lib/runtime";
import { UploadBatches } from "@/lib/upload-batches";

type Context = { params: Promise<{ id: string }> };
export async function POST(request: Request, context: Context) {
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "Please sign in before uploading." }, { status: 401 });
  const { id } = await context.params;
  const token = request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return Response.json({ message: "Project not found." }, { status: 404 });
  if (project.status === "generating") return Response.json({ message: "Wait for the current generation to finish before changing the floor plan." }, { status: 409 });
  try {
    const { db, files } = getBindings();
    const local = runtimePlatform === "vercel" && process.env.FANGCUN_LOCAL_STORAGE === "1" && !process.env.VERCEL && process.env.NODE_ENV !== "production";
    if (!files.signUpload && !local) return Response.json({ transport: "multipart" });
    const input = await request.json().catch(() => null) as { files?: unknown; purpose?: unknown } | null;
    if (input?.purpose !== undefined && !["floorplan", "appliance", "edit_mask"].includes(String(input.purpose))) return Response.json({ message: "Invalid upload purpose." }, { status: 400 });
    const store = new UploadBatches(db, files);
    const created = await store.create(id, user.id, project.updatedAt, input?.files, Date.now(), input?.purpose === "edit_mask" ? "edit_mask" : input?.purpose === "appliance" ? "appliance" : "floorplan");
    const uploads = await Promise.all(created.items.map(async (item) => ({ id: item.id, ...(files.signUpload ? await files.signUpload(item.object_key, item.size, item.mime_type) : { url: `/api/projects/${id}/uploads/${created.batch.id}/bytes?item=${item.id}`, headers: { "content-type": item.mime_type } }) })));
    return Response.json({ transport: local ? "local" : "s3", batchId: created.batch.id, expiresAt: Math.min(created.batch.expires_at, Date.now() + 290000), uploads }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return Response.json({ message: error instanceof Error ? error.message : "Upload could not be prepared." }, { status: 400 }); }
}
