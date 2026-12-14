import { ensureSchema, getBindings } from "@/db";
import { getRequestUser, isAdminUser } from "@/lib/auth";
import { getAuthReadiness } from "@/lib/auth";
import { getPaymentReadiness } from "@/lib/payments";
import { getCadConversionReadiness } from "@/lib/cad-conversion";
import { generationUsageLimits } from "@/lib/usage-policy";
import { env } from "@/lib/runtime";
import type { PaymentReview } from "@/lib/payment-reviews";
import { paymentReconciliationReady } from "@/lib/payment-reconciliation";

export async function GET(request: Request) {
  const user = await getRequestUser(request);
  if (!user || !isAdminUser(user)) return Response.json({ message: "无权访问维护数据。" }, { status: 403 });
  await ensureSchema();
  const { db } = getBindings();
  const startOfDay = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
  const staleOrderCutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const [users, projects, paid, jobs, failures, support, events, steps, cost, todayCost, orderStatuses, staleOrders, rejectedDocuments] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS count FROM users WHERE deleted_at IS NULL").first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM projects WHERE deleted_at IS NULL").first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(CASE WHEN currency = 'CNY' THEN amount_cents ELSE 0 END), 0) AS amount FROM orders WHERE status = 'paid'").first<{ count: number; amount: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM generation_jobs WHERE status = 'complete'").first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM generation_jobs WHERE status IN ('failed', 'retryable') AND resolved_at IS NULL").first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM support_requests WHERE status = 'open'").first<{ count: number }>(),
    db.prepare("SELECT name, COUNT(*) AS count FROM metric_events GROUP BY name ORDER BY count DESC LIMIT 12").all<{ name: string; count: number }>(),
    db.prepare("SELECT json_extract(payload, '$.step') AS step, COUNT(*) AS count FROM metric_events WHERE name = 'flow_step' GROUP BY step ORDER BY step").all<{ step: string; count: number }>(),
    db.prepare("SELECT COALESCE(SUM(cost_units), 0) AS units FROM generation_jobs WHERE status = 'complete'").first<{ units: number }>(),
    db.prepare("SELECT COALESCE(SUM(cost_units), 0) AS units FROM generation_jobs WHERE created_at >= ? AND (status != 'failed' OR EXISTS (SELECT 1 FROM generation_step_calls c WHERE c.job_id = generation_jobs.id))").bind(startOfDay).first<{ units: number }>(),
    db.prepare("SELECT status, currency, COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS amount FROM orders GROUP BY status, currency ORDER BY status, currency").all<{ status: string; currency: string; count: number; amount: number }>(),
    db.prepare("SELECT id, project_id, amount_cents, currency, payment_provider, created_at FROM orders WHERE status = 'pending' AND created_at < ? ORDER BY created_at DESC LIMIT 20").bind(staleOrderCutoff).all<{ id: string; project_id: string; amount_cents: number; currency: string; payment_provider: string | null; created_at: string }>(),
    db.prepare("SELECT COUNT(*) AS count FROM metric_events WHERE name = 'floorplan_rejected_wrong_document' AND created_at >= ?").bind(startOfDay).first<{ count: number }>(),
  ]);
  const revenue = await db.prepare("SELECT currency, SUM(amount_cents) AS amount FROM orders WHERE status = 'paid' GROUP BY currency ORDER BY currency").all<{ currency: string; amount: number }>();
  const recentErrors = await db.prepare("SELECT route, message, created_at FROM error_events ORDER BY created_at DESC LIMIT 20")
    .all<{ route: string; message: string; created_at: string }>();
  const failedJobs = await db.prepare("SELECT id, project_id, status, error, attempt, max_attempts, updated_at FROM generation_jobs WHERE status IN ('failed', 'retryable') AND resolved_at IS NULL ORDER BY updated_at DESC LIMIT 20")
    .all<{ id: string; project_id: string; status: string; error: string | null; attempt: number; max_attempts: number; updated_at: string }>();
  const resolvedJobs = await db.prepare("SELECT id, project_id, status, error, attempt, max_attempts, updated_at, resolved_at, resolved_by FROM generation_jobs WHERE status IN ('failed', 'retryable') AND resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 20")
    .all<{ id: string; project_id: string; status: string; error: string | null; attempt: number; max_attempts: number; updated_at: string; resolved_at: string; resolved_by: string | null }>();
  const supportItems = await db.prepare("SELECT s.id,s.project_id,s.category,s.message || char(10) || 'Ticket: ' || s.id || CASE WHEN k.order_id IS NULL THEN '' ELSE char(10) || 'Order: ' || k.order_id END AS message,s.status,s.created_at FROM support_requests s LEFT JOIN support_request_keys k ON k.ticket_id=s.id ORDER BY s.created_at DESC LIMIT 20")
    .all<{ id: string; project_id: string | null; category: string; message: string; status: string; created_at: string }>();
  const limits=generationUsageLimits({DAILY_GENERATION_COST_LIMIT:env.DAILY_GENERATION_COST_LIMIT,USER_DAILY_GENERATION_LIMIT:env.USER_DAILY_GENERATION_LIMIT},process.env);
  const dailyLimit=limits?.platformLimit??null;
  const paymentReviews = await db.prepare("SELECT * FROM payment_reviews WHERE state = 'open' ORDER BY CASE WHEN due_at IS NULL THEN 1 ELSE 0 END, due_at, updated_at DESC LIMIT 50").all<PaymentReview>();
  const paymentReviewCount = await db.prepare("SELECT COUNT(*) AS count FROM payment_reviews WHERE state = 'open'").first<{ count: number }>();
  const reconciliation = await db.prepare("SELECT MAX(last_checked_at) AS last_checked_at, SUM(CASE WHEN error_code IS NOT NULL THEN 1 ELSE 0 END) AS errors, MIN(next_check_at) AS next_check_at FROM payment_reconciliation").first<{ last_checked_at: number | null; errors: number; next_check_at: number | null }>();
  const cleanupCounts = await db.prepare("SELECT c.status,COUNT(*) AS count,SUM(CASE WHEN c.failures>0 AND c.status IN ('pending','running') THEN 1 ELSE 0 END) AS retrying FROM generation_temp_cleanup c JOIN generation_jobs j ON j.id=c.job_id JOIN projects p ON p.id=j.project_id WHERE p.deleted_at IS NULL GROUP BY c.status").all<{status:string;count:number;retrying:number}>();
  const cleanupUnregistered = await db.prepare("SELECT COUNT(*) AS count FROM generation_jobs j JOIN generation_dispatch d ON d.job_id=j.id JOIN projects p ON p.id=j.project_id WHERE j.status='complete' AND d.status='complete' AND p.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM generation_temp_cleanup c WHERE c.job_id=j.id)").first<{count:number}>();
  const cleanupBlocked = cleanupCounts.results.find(item=>item.status==='blocked')?.count || 0;
  const cleanupRetrying = cleanupCounts.results.reduce((sum,item)=>sum+item.retrying,0);
  const alerts = [
    !limits ? "生成用量保护配置无效，已阻止新任务并暂停原生后台推进；请核对保护配置，已有任务记录不会清除" : "",
    cleanupBlocked ? `${cleanupBlocked} 个已完成任务的临时副本清理被安全检查阻止，请核对记录，不要扩大删除路径` : "",
    cleanupRetrying ? `${cleanupRetrying} 个临时副本清理正在退避重试，请检查存储与数据库服务` : "",
    paymentReviewCount?.count ? `${paymentReviewCount.count} 个支付异常待核实（退款/争议/对账）` : "",
    dailyLimit!==null && (todayCost?.units || 0) >= dailyLimit * .8 ? `今日生成用量已达 ${todayCost?.units || 0}/${dailyLimit}` : "",
    (failures?.count || 0) > 0 ? `${failures?.count || 0} 个生成任务需要处理` : "",
    (staleOrders.results?.length || 0) > 0 ? `${staleOrders.results.length} 个订单待确认超过 30 分钟` : "",
    (support?.count || 0) > 0 ? `${support?.count || 0} 个客服问题待处理` : "",
  ].filter(Boolean);
  return Response.json({
    generationTempCleanup: { enabled: process.env.GENERATION_TEMP_CLEANUP_ENABLED === "true", counts: cleanupCounts.results, unregistered: cleanupUnregistered?.count || 0 },
    paymentReviewItems: paymentReviews.results,
    paymentReconciliation: { enabled: paymentReconciliationReady(), ...reconciliation },
    totals: { users: users?.count || 0, projects: projects?.count || 0, paidOrders: paid?.count || 0, revenueCents: paid?.amount || 0, completedJobs: jobs?.count || 0, failedJobs: failures?.count || 0, openSupport: support?.count || 0, generationCostUnits: cost?.units || 0, todayCostUnits: todayCost?.units || 0, rejectedDocumentsToday: rejectedDocuments?.count || 0 },
    revenueByCurrency: revenue.results,
    readiness: { auth: getAuthReadiness(), payment: getPaymentReadiness(), cadConversion: getCadConversionReadiness(), dailyLimit }, alerts,
    orderStatuses: orderStatuses.results || [], staleOrders: staleOrders.results || [], events: events.results || [], steps: steps.results || [], recentErrors: recentErrors.results || [], failedJobItems: failedJobs.results || [], resolvedJobItems: resolvedJobs.results || [], supportItems: supportItems.results || [],
  });
}
