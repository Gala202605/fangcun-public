import { ensureSchema, getBindings, getOpenAIKey } from "@/db";
import { runtimePlatform } from "@/lib/runtime";
import { GenerationQueue } from "@/lib/generation-queue";
import { createNativeGenerationExecutor, nativeGenerationReady } from "@/lib/generation-native";
import { createLocalEditExecutor } from "@/lib/local-edit";
import { purgeAnalysisUsage } from "@/lib/floorplan-analysis-usage";
import { generationUsageLimits } from "@/lib/usage-policy";

export const maxDuration = 300;
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32 || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response(null, { status: 401 });
  if (runtimePlatform !== "vercel") return Response.json({ message: "Generation worker is not enabled." }, { status: 503 });
  try {
    await ensureSchema();
    const { db } = getBindings();
    // Authenticated maintenance stays available with paid generation disabled.
    await purgeAnalysisUsage(db);
    if(!generationUsageLimits())return Response.json({code:"generation_limits_unavailable",message:"Generation usage protection is unavailable. Saved jobs are paused."},{status:503,headers:{"cache-control":"no-store"}});
    if (!nativeGenerationReady() || !getOpenAIKey()) return Response.json({ message: "Generation worker is not enabled." }, { status: 503, headers: { "cache-control": "no-store" } });
    const { files } = getBindings();
    const home = createNativeGenerationExecutor(db, files), edit = createLocalEditExecutor(db, files);
    const forState = (state: unknown) => (state as { kind?: string }).kind === "local_edit" ? edit : home;
    const result = await new GenerationQueue(db, files).runOne({ external: (state) => forState(state).external(state), execute: (task, key) => forState(JSON.parse(task.state)).execute(task, key) });
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch {
    // Leave the lease and checkpoint intact. The next cron invocation reconciles
    // after expiry instead of creating an untracked second provider request.
    return Response.json({ message: "The saved generation step will be reconciled on the next available lease." }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
