import { notFound } from "next/navigation";
/* eslint-disable @next/next/no-img-element */
import { ensureSchema, getBindings } from "@/db";
import { getProjectByToken } from "@/lib/project-store";
import { designStyles } from "@/lib/catalog";
import { isQualityReportPassed } from "@/lib/generation-policy";
import { PrintButton } from "./PrintButton";
import { LanguageSwitch } from "@/components/LocaleProvider";
import { headers } from "next/headers";
import { MeasurementSwitch } from "@/components/Measurements";
import { ReportRooms, ReportSummary } from "@/components/ReportMeasurements";
import { reportViewLabel } from "@/lib/report-presentation";
import { translate } from "@/lib/i18n";

type Props = { params: Promise<{ token: string }> };

type QualityRow = { quality_report: string };

function parseQualityReports(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default async function SharedProjectPage({ params }: Props) {
  const locale = (await headers()).get("x-fangcun-ui-locale") === "en" ? "en" : "zh";
  const dateLocale = locale === "en" ? "en-US" : "zh-CN";
  const t = (text: string) => translate(text, locale);
  const { token } = await params;
  const project = await getProjectByToken(token);
  if (!project) notFound();
  const generated = project.assets.filter(
    (asset) => asset.kind === "generated" && asset.generationId === project.latestGenerationId,
  );
  const standardViews = generated.filter((asset) => !asset.angle?.endsWith(" · 局部修改"));
  const localEditCount = generated.length - standardViews.length;
  let qualityPassedCount = 0;
  if (project.latestGenerationId) {
    await ensureSchema();
    const { db } = getBindings();
    const qualityJob = await db.prepare("SELECT quality_report FROM generation_jobs WHERE project_id = ? AND generation_id = ? LIMIT 1")
      .bind(project.id, project.latestGenerationId).first<QualityRow>();
    qualityPassedCount = parseQualityReports(qualityJob?.quality_report || "[]").filter(isQualityReportPassed).length;
  }
  const qualityTotal = project.design.structureLock?.cameraPlan.length || standardViews.length;
  const source = project.assets.find((asset) => asset.id === project.sourceAssetId);

  return (
    <main className="report-page">
      <header className="report-hero">
        <div className="brand-lockup"><span className="brand-mark">{locale === "en" ? "F" : "方"}</span><div><strong>{t("方寸")}</strong><small>{t("空间效果图方案报告")}</small></div></div>
        <div className="report-tools"><MeasurementSwitch /><LanguageSwitch /><PrintButton /></div>
        <div className="report-heading"><p>FANGCUN DESIGN REPORT</p><h1 translate="no">{project.title}</h1><span>{t("更新时间：")}{new Date(project.updatedAt).toLocaleString(dateLocale)}</span></div>
      </header>

      <ReportSummary area={project.area} height={project.height} width={project.width} style={designStyles.find((style) => style.key === project.styleKey)?.name || project.styleKey} />

      <section className="report-block">
        <div className="report-block-head"><div><p>01 / DESIGN BASIS</p><h2>{t("方案依据")}</h2></div><span>{t(source ? "源资料已归档" : "尚无源资料")}</span></div>
        <div className="report-basis">
          <dl><div><dt>{t("户型资料")}</dt><dd>{source ? <span translate="no">{source.filename}</span> : t("未上传")}</dd></div><div><dt>{t("重点材质")}</dt><dd>{t(project.material)}</dd></div><div><dt>{t("光线设定")}</dt><dd>{t(project.light)}</dd></div><div><dt>{t("方案状态")}</dt><dd>{t(project.status === "complete" ? "全屋标准方案已完成" : "设计中")}</dd></div></dl>
          {source?.mimeType.startsWith("image/") && <img src={source.url} alt={t("项目户型资料")} />}
        </div>
      </section>

      <section className="report-block">
        <div className="report-block-head"><div><p>02 / CONSISTENT VIEWS</p><h2>{t("多视角效果图")}</h2></div><span>{generated.length ? t(`${standardViews.length} 个标准视角${localEditCount ? ` · ${localEditCount} 处局部修改` : ""}`) : t("等待生成")}</span></div>
        {generated.length > 0 && <div className="report-preview-notice"><strong>{t("分享安全预览")}</strong><span>{t("此报告仅展示带水印低清图；无水印高清原图只能由项目本人登录方寸下载。")}</span></div>}
        {generated.length > 0 && <div className="report-quality-note"><strong>{t(qualityPassedCount > 0 ? `自动质检：${Math.min(qualityPassedCount, qualityTotal)} / ${qualityTotal} 个标准视角已通过` : "自动质检记录暂不可用")}</strong><span>{t(qualityPassedCount > 0 ? "每张图都会先检查单一视角、户型结构、住宅尺度和跨视角一致性；局部修改作为独立版本保留。" : "这套结果可能是在质检面板上线前生成的；如需重新核验，请在工作台重新生成方案。")}</span></div>}
        {generated.length ? <div className="report-gallery">{generated.map((asset) => <figure key={asset.id}><img translate="no" src={asset.url} alt={asset.angle ? reportViewLabel(asset.angle, locale) : asset.filename} loading="lazy" decoding="async" /><figcaption translate="no">{asset.angle ? reportViewLabel(asset.angle, locale) : asset.filename}</figcaption></figure>)}</div> : <div className="report-empty">{t("当前版本尚未生成效果图。")}</div>}
      </section>

      <section className="report-block">
        <div className="report-block-head"><div><p>03 / HOME PLAN</p><h2>{t("房间与摆放意向")}</h2></div><span>{project.design.rooms.length}{locale === "en" ? " spaces" : " 个空间"}</span></div>
        <ReportRooms rooms={project.design.rooms.map((room) => ({ id: room.id, name: room.name, products: project.design.appliances.filter((item) => item.roomId === room.id).map((item) => ({ id: item.id, name: item.name, widthMm: item.widthMm, depthMm: item.depthMm, heightMm: item.heightMm })) }))} />
        {project.design.wallEdits.length > 0 && <div className="report-warning"><strong>{t("空间调整意向")}</strong><p>{locale === "en" ? `Recorded: ${project.design.wallEdits.filter((item) => item.operation === "add").length} new partitions and ${project.design.wallEdits.filter((item) => item.operation === "remove").length} wall removal ideas. Obtain professional on-site advice and required approvals before any work.` : `已记录 ${project.design.wallEdits.filter((item) => item.operation === "add").length} 处新增隔墙、${project.design.wallEdits.filter((item) => item.operation === "remove").length} 处拆墙意向。拆改前必须以物业、原始结构图和专业人员现场判断为准。`}</p></div>}
      </section>

      <section className="report-block report-history">
        <div className="report-block-head"><div><p>04 / CHANGE LOG</p><h2>{t("项目记录")}</h2></div></div>
        {project.events.slice(0, 12).map((event) => <div key={event.id}><strong>{t(event.summary)}</strong><span>{new Date(event.createdAt).toLocaleString(dateLocale)}</span></div>)}
      </section>

      <footer className="report-footer"><strong>{t("方寸空间效果图工作台")}</strong><p>{t("本报告用于设计沟通与方向确认，不替代施工图、结构鉴定、材料样板或现场复尺。")}</p></footer>
    </main>
  );
}
