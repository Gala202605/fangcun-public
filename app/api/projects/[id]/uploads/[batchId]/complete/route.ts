import { getRequestUser } from "@/lib/auth";
import { getProject } from "@/lib/project-store";
import { getBindings } from "@/db";
import { UploadBatches } from "@/lib/upload-batches";
import { saveFloorplanPackage } from "@/lib/floorplan-upload";

type Context = { params: Promise<{ id: string; batchId: string }> };
export const maxDuration = 60;
export async function POST(request: Request, context: Context) {
  const user = await getRequestUser(request);
  if (!user) return Response.json({ message: "Sign in required." }, { status: 401 });
  const { id, batchId } = await context.params;
  const token = request.headers.get("x-project-token") || "";
  const project = await getProject(id, token, { ownerUserId: user.id });
  if (!project) return new Response(null, { status: 404 });
  const { db, files } = getBindings(), store = new UploadBatches(db, files);
  const batch = await store.get(batchId, id, user.id);
  if (!batch || batch.purpose !== "floorplan") return new Response(null, { status: 404 });
  const replay = async () => Response.json({ project: await getProject(id, token, { ownerUserId: user.id }), package: JSON.parse((await store.get(batchId, id, user.id))?.result || "{}") });
  if (batch.status === "complete") return replay();
  if (batch.expires_at < Date.now()) return Response.json({ code: "upload_expired", message: "The upload expired. Reselect your files to try again." }, { status: 410 });
  if (project.updatedAt !== batch.revision || project.status === "generating") return Response.json({ code: "project_changed", message: "Your project changed during upload. Refresh it before uploading again." }, { status: 409 });
  const claim = await store.claim(batch);
  if (!claim) return Response.json({ code: "upload_processing", message: "These files are still being checked. Please retry shortly." }, { status: 409 });
  try {
    const uploads = await store.verifiedFiles(batchId);
    const response = await saveFloorplanPackage({ id, token, user, project, uploads, hooks: store.commitHooks(batch, claim) });
    if (!response.ok) { await store.release(batchId, claim); return response; }
    await store.clearStaging(batchId).catch(() => undefined);
    return response;
  } catch (error) {
    if ((await store.get(batchId, id, user.id))?.status === "complete") return replay();
    await store.release(batchId, claim);
    return Response.json({ message: error instanceof Error ? error.message : "File verification failed. Please retry." }, { status: 422 });
  }
}
