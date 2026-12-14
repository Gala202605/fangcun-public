import { ensureSchema, getBindings } from "@/db";
import { runtimePlatform } from "@/lib/runtime";
import { cleanupCompletedGeneration } from "@/lib/generation-temp-cleanup";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(request: Request) {
  const secret=process.env.CRON_SECRET;
  if (!secret || secret.length<32 || request.headers.get("authorization")!==`Bearer ${secret}`) return new Response(null,{status:401});
  if (runtimePlatform!=="vercel" || process.env.GENERATION_TEMP_CLEANUP_ENABLED!=="true") return Response.json({message:"Temporary cleanup is disabled."},{status:503,headers:{"cache-control":"no-store"}});
  try {
    await ensureSchema();const {db,files}=getBindings();
    return Response.json(await cleanupCompletedGeneration(db,files),{headers:{"cache-control":"no-store"}});
  } catch { return Response.json({message:"Temporary cleanup will be retried after its lease expires."},{status:503,headers:{"cache-control":"no-store"}}); }
}
