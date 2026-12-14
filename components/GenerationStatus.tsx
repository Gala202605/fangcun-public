"use client";

import { useLocale } from "./LocaleProvider";
import { isGenerationProtectionPaused, type GenerationSnapshot } from "@/lib/generation-monitor";
import { reportViewLabel } from "@/lib/report-presentation";
import styles from "./GenerationStatus.module.css";

export function GenerationStatus({ job, reconnecting }: { job: GenerationSnapshot | null; reconnecting: boolean }) {
  const { locale } = useLocale(), en = locale === "en";
  const progress = Math.max(0, Math.min(100, job?.progress || 0));
  const paused=isGenerationProtectionPaused(job);
  const stage = paused ? (en?"Generation temporarily paused":"生成暂时暂停") : !job ? (en ? "Checking task status" : "正在读取任务状态") : job.status === "queued" ? (en ? "Queued for processing" : "已排队，等待处理") : job.kind === "local_edit"
    ? (progress < 65 ? (en ? "Editing your selection" : "正在修改圈选区域") : (en ? "Saving your edited image" : "正在合成并保存局部修改"))
    : progress < 12 ? (en ? "Preparing your design" : "正在确认本套方案规则") : progress < 92 ? (en ? "Creating and checking each view" : "正在逐张生成并校验") : (en ? "Saving your results" : "正在保存方案结果");
  return <section className={`${styles.card} generation-status${reconnecting ? ` ${styles.reconnecting}` : ""}`} aria-label={en ? "Generation status" : "生成进度"}>
    <div className={styles.heading}><strong>{stage}</strong><span>{Math.round(progress)}%</span></div>
    <div role="progressbar" aria-label={en ? "Generation progress" : "生成进度"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)} className={styles.track}><i style={{ width: `${progress}%` }} /></div>
    <dl>{job && job.totalCount > 0 && <div><dt>{en ? "Views saved" : "已保存视角"}</dt><dd>{job.completedCount} / {job.totalCount}</dd></div>}
      {job?.currentView && <div><dt>{en ? "Current view" : "当前视角"}</dt><dd translate="no">{reportViewLabel(job.currentView, locale)}</dd></div>}</dl>
    <p role="status" aria-live="polite">{reconnecting ? (en ? "We can't refresh the status right now. This does not mean generation failed. Reconnecting automatically; don't submit again." : "暂时无法刷新进度，不代表生成失败。正在自动重新连接，请勿重复提交。") : paused ? (en?"The service's usage protection needs attention. Your task and saved progress are kept; do not submit again. This page will keep checking. Contact support if the pause continues.":"服务的用量保护需要核实，任务和已保存进度仍然保留，请勿重复提交。页面会继续查询状态；如持续暂停，请联系客服。") : (en ? "You can leave this page and return to check progress. The percentage tracks workflow steps, not time remaining." : "可以离开页面，稍后回来查看。百分比表示流程进度，不代表剩余时间。")}</p>
  </section>;
}
