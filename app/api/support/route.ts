import { ensureSchema, getBindings } from "@/db";
import { getRequestUser } from "@/lib/auth";
import { recordMetric } from "@/lib/telemetry";
import { listSupport, submitSupport, supportSubmission, SupportError } from "@/lib/support-store";

const headers={"cache-control":"no-store"};
export async function GET(request:Request) {
  const user=await getRequestUser(request);
  if(!user)return Response.json({code:"sign_in_required"},{status:401,headers});
  try {await ensureSchema();return Response.json({tickets:await listSupport(getBindings().db,user.id)},{headers});}
  catch{return Response.json({code:"support_unavailable"},{status:503,headers});}
}

export async function POST(request: Request) {
  const user = await getRequestUser(request);
  if (!user) return Response.json({code:"sign_in_required"},{status:401,headers});
  try {
    const input=supportSubmission(await request.json().catch(()=>null));
    await ensureSchema();const result=await submitSupport(getBindings().db,user.id,input);
    if(!result.replayed)await recordMetric("support_submitted",{userId:user.id,projectId:input.projectId||undefined});
    return Response.json(result,{status:result.replayed?200:201,headers});
  }catch(error){return Response.json({code:error instanceof SupportError?error.code:"support_unavailable"},{status:error instanceof SupportError?error.status:503,headers});}
}
