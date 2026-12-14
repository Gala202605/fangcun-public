"use client";
/* eslint-disable @next/next/no-img-element */

import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConsumerDesignStudio } from "@/components/ConsumerDesignStudio";
import { designStyles } from "@/lib/catalog";
import { AccountPanel } from "@/components/AccountPanel";
import type { ConsumerAccount, FangcunProject, ProjectCredential, ProjectSummary } from "@/lib/types";
import { getRoomCoverage } from "@/lib/room-coverage";
import { getSceneGraphIssues, roomNeedsReview } from "@/lib/scene-graph";
import { isFloorplanReadyForGeneration } from "@/lib/floorplan-assessment";
import { mergeProjectCredentials } from "@/lib/project-credentials";
import { Localized, LanguageSwitch, useLocale, type LanguageChangeDetail } from "@/components/LocaleProvider";
import { translate } from "@/lib/i18n";
import { uploadFloorplanFiles, uploadErrorMessage } from "@/lib/upload-client";
import { MeasurementInput, MeasurementSwitch, useMeasurements } from "@/components/Measurements";
import { GenerationStatus } from "@/components/GenerationStatus";
import { generationPollDelay, isGenerationProtectionPaused, readGenerationSnapshot, type GenerationSnapshot } from "@/lib/generation-monitor";

const STORAGE_KEY = "fangcun-project-credentials-v1";
const steps = [
  { label: "户型与房间", help: "上传并核对空间" },
  { label: "居住需求", help: "告诉方寸谁来住" },
  { label: "风格方案", help: "确定材质与氛围" },
  { label: "生成效果图", help: "生成全屋标准配置" },
  { label: "调整与核对", help: "局部修改和版本比较" },
];
const materials = ["米灰布艺", "焦糖皮革", "苔绿绒布", "浅橡木", "深胡桃木"];
const lights = ["暖光 3000K", "2700K 暖光", "3500K 中性光"];
const priorityOptions = ["收纳", "采光", "儿童安全", "老人友好", "宠物友好", "居家办公", "容易打理", "聚会空间"];

type QualityAudit = {
  score?: number;
  structureScore?: number;
  scaleScore?: number;
  layoutScore?: number;
  viewpointScore?: number;
  singleView?: boolean;
  passed?: boolean;
  issues?: string[];
};

type QualityReport = {
  angle: string;
  outputLocale?: "en" | "zh";
  fidelity?: QualityAudit;
  consistency?: QualityAudit;
  savedAt?: string;
};

type QualitySummary = {
  id: string;
  status: string;
  progress: number;
  completedCount: number;
  totalCount: number;
  completedViews: string[];
  currentView?: string | null;
  qualityPassedCount: number;
  qualityReports: QualityReport[];
  latestQuality: QualityReport | null;
  error?: string | null;
};

function readCredentials(): ProjectCredential[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? mergeProjectCredentials(parsed) : [];
  } catch {
    return [];
  }
}

function saveCredential(project: FangcunProject) {
  const next = mergeProjectCredentials(
    [{ id: project.id, token: project.accessToken, title: project.title, updatedAt: project.updatedAt }],
    readCredentials(),
  );
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}

function normalizeQualitySummary(job: {
  id: string;
  status: string;
  progress: number;
  completedCount: number;
  totalCount: number;
  completedViews: string[];
  currentView?: string | null;
  qualityPassedCount?: number;
  qualityReports?: QualityReport[];
  latestQuality?: QualityReport | null;
  error?: string | null;
}): QualitySummary {
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    completedCount: job.completedCount,
    totalCount: job.totalCount,
    completedViews: job.completedViews || [],
    currentView: job.currentView,
    qualityPassedCount: job.qualityPassedCount || 0,
    qualityReports: Array.isArray(job.qualityReports) ? job.qualityReports : [],
    latestQuality: job.latestQuality || null,
    error: job.error,
  };
}

function scoreText(value: number | undefined) {
  return typeof value === "number" ? `${Math.round(value)} 分` : "待审查";
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = body && typeof body === "object" && "message" in body && typeof body.message === "string"
      ? body.message
      : "请求失败，请稍后重试。";
    throw Object.assign(new Error(message), { body, status: response.status });
  }
  return body as T;
}

export default function Workspace() {
  const { locale, path, dateLocale } = useLocale();
  const { unit } = useMeasurements();
  const [project, setProject] = useState<FangcunProject | null>(null);
  const [credentials, setCredentials] = useState<ProjectCredential[]>([]);
  const [busy, setBusy] = useState("正在恢复项目…");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [entryNeedsLogin, setEntryNeedsLogin] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const [generationProgress, setGenerationProgress] = useState<number | null>(null);
  const [activeGeneration, setActiveGeneration] = useState<GenerationSnapshot | null>(null);
  const [generationReconnecting, setGenerationReconnecting] = useState(false);
  const [qualitySummary, setQualitySummary] = useState<QualitySummary | null>(null);
  const [account, setAccount] = useState<ConsumerAccount | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const closeAccount=useCallback(()=>setAccountOpen(false),[]);
  const refreshAccountSummary=useCallback((next:ConsumerAccount)=>{
    // A late panel response must never adopt a different signed-in identity.
    setAccount(current=>current?.id===next.id?next:current);
  },[]);
  const creatingProject = useRef(false);
  const savedProject = useRef<FangcunProject | null>(null);
  const generationWatcher = useRef<{ projectId: string; cancelled: boolean } | null>(null);
  const paymentReturnHandled = useRef(false);
  const workspaceHeadingRef = useRef<HTMLHeadingElement>(null);
  const requirementsHouseholdRef = useRef<HTMLInputElement>(null);
  const previousStepRef = useRef<number | null>(null);
  const activeStep = project?.activeStep;
  const qualityProjectId = project?.id;
  const qualityProjectToken = project?.accessToken;
  const qualityGenerationId = project?.latestGenerationId;
  const paymentProjectId = project?.id;
  const paymentProjectToken = project?.accessToken;

  useEffect(() => { void fetch("/api/metrics", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "page_view" }) }).catch(() => undefined); }, []);

  useEffect(() => {
    if (!message || busy) return;
    const timer = window.setTimeout(() => setMessage(""), 6500);
    return () => window.clearTimeout(timer);
  }, [message, busy]);

  useEffect(() => {
    if (activeStep === undefined) return;
    if (previousStepRef.current === null) {
      previousStepRef.current = activeStep;
      return;
    }
    if (previousStepRef.current !== activeStep) {
      previousStepRef.current = activeStep;
      workspaceHeadingRef.current?.focus({ preventScroll: true });
    }
  }, [activeStep]);

  const applyProject = useCallback((next: FangcunProject) => {
    savedProject.current = next;
    setSavedSnapshot(JSON.stringify(next));
    setProject(next);
    setCredentials(saveCredential(next));
  }, []);

  useEffect(() => {
    const beforeLanguageChange = (event: Event) => {
      const detail = (event as CustomEvent<LanguageChangeDetail>).detail;
      if (!project) return;
      if (busy) {
        setError(locale === "en" ? "Please wait for the current operation to finish before switching languages." : "请等待当前操作完成后再切换语言。");
        detail.tasks.push(Promise.resolve(false));
        return;
      }
      const editable = (value: FangcunProject) => ({ title: value.title, city: value.city, area: value.area, height: value.height, width: value.width, design: { requirements: value.design.requirements, consistencyNotes: value.design.consistencyNotes } });
      if (savedProject.current && JSON.stringify(editable(project)) === JSON.stringify(editable(savedProject.current))) return;
      detail.tasks.push((async () => {
        setBusy("正在保存…");
        try {
          const { design, ...metadata } = editable(project);
          const request = (changes: Record<string, unknown>) => api<{ project: FangcunProject }>(`/api/projects/${project.id}`, { method: "PATCH", headers: { "content-type": "application/json", "x-project-token": project.accessToken }, body: JSON.stringify(changes) });
          // The API saves metadata and design through distinct branches.
          await request(metadata);
          const result = await request({ design });
          applyProject(result.project);
          return true;
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : "保存失败。");
          return false;
        } finally { setBusy(""); }
      })());
    };
    window.addEventListener("fangcun:before-language-change", beforeLanguageChange);
    return () => window.removeEventListener("fangcun:before-language-change", beforeLanguageChange);
  }, [project, busy, locale, applyProject]);

  const monitorGeneration = useCallback(async (target: FangcunProject) => {
    if (generationWatcher.current?.projectId === target.id && !generationWatcher.current.cancelled) return;
    if (generationWatcher.current) generationWatcher.current.cancelled = true;
    const run = { projectId: target.id, cancelled: false };
    generationWatcher.current = run;
    setActiveGeneration(null);
    setGenerationReconnecting(false);
    setGenerationProgress(0);
    setError("");
    setMessage("生成已在后台排队，可以离开页面；稍后打开方案会继续显示进度。");
    let lastCompletedCount = -1;
    let readFailures = 0;
    let protectionPaused=false;
    let firstRead = true;
    try {
      while (!run.cancelled) {
        if (run.cancelled) return;
        if (!firstRead) await new Promise((resolve) => window.setTimeout(resolve, generationPollDelay(readFailures, document.hidden||protectionPaused)));
        firstRead = false;
        if (run.cancelled) return;
        const observed = await readGenerationSnapshot(() => api<{ job: { id: string; kind?: string; progress: number; status: string; pauseReason?: "usage_protection"|null; error?: string | null; completedCount: number; totalCount: number; completedViews: string[]; currentView?: string | null; qualityPassedCount?: number; qualityReports?: QualityReport[]; latestQuality?: QualityReport | null } | null }>(`/api/projects/${target.id}/jobs/latest?token=${encodeURIComponent(target.accessToken)}`, { signal: AbortSignal.timeout(15000) }));
        if (run.cancelled) return;
        if (observed.state === "retry") {
          readFailures += 1;
          setGenerationReconnecting(true);
          setBusy("正在重新连接生成进度，请勿重复提交。");
          continue;
        }
        if (observed.state === "stop") {
          setError(observed.reason === "signin" ? "请重新登录后查看生成进度；这不代表任务失败，请勿重复提交。" : "暂时无法访问这个项目的进度。请核对账户和项目，不要重复提交生成。");
          return;
        }
        const data = { job: observed.job };
        protectionPaused=isGenerationProtectionPaused(data.job);
        readFailures = 0;
        setGenerationReconnecting(false);
        setActiveGeneration(data.job);
        if (data.job.kind !== "local_edit") setQualitySummary(normalizeQualitySummary(data.job));
        setGenerationProgress(data.job.progress);
        const stage = data.job.kind === "local_edit" ? (data.job.progress < 65 ? "正在修改圈选区域，圈外像素会保留" : "正在合成并保存局部修改") : data.job.progress < 12 ? "正在冻结本套方案的户型、机位和家具规则" : data.job.progress < 92 ? "正在逐张生成并校验空间一致性" : "正在保存全屋结果";
        setBusy(stage);
        if (data.job.status === "failed") throw new Error(data.job.error || "生成失败，额度已退回。");
        if (data.job.completedCount !== lastCompletedCount || data.job.status === "complete") {
          try {
            const partial = await api<{ project: FangcunProject }>(`/api/projects/${target.id}?token=${encodeURIComponent(target.accessToken)}`, { signal: AbortSignal.timeout(15000) });
            if (run.cancelled) return;
            applyProject(partial.project);
            lastCompletedCount = data.job.completedCount;
          } catch {
            if (run.cancelled) return;
            readFailures += 1;
            setGenerationReconnecting(true);
            // A saved-image refresh is a read too. Never restart generation.
            continue;
          }
        }
        if (protectionPaused) {
          setBusy("生成暂时暂停，已保存进度仍然保留，请勿重复提交。");
          continue;
        }
        if (data.job.status === "retryable") {
          await api(`/api/projects/${target.id}/jobs/${data.job.id}/retry`, { method: "POST", headers: { "x-project-token": target.accessToken } });
          continue;
        }
        if (data.job.status === "complete") {
          setMessage(data.job.kind === "local_edit" ? "局部修改已保存；圈选范围之外保持原图不变。" : `全屋效果图已保存 ${data.job.completedCount} 张，自动质检通过 ${data.job.qualityPassedCount || 0} 张。施工前仍需核对真实尺寸。`);
          return;
        }
      }
    } catch (reason) {
      if (run.cancelled) return;
      setError(reason instanceof Error ? reason.message : "生成失败，可保留方案后重试。");
      try {
        const refreshed = await api<{ project: FangcunProject }>(`/api/projects/${target.id}?token=${encodeURIComponent(target.accessToken)}`);
        if (!run.cancelled) applyProject(refreshed.project);
      } catch { /* 保留原始生成错误，项目可在下次进入时恢复。 */ }
    } finally {
      if (generationWatcher.current === run) {
        generationWatcher.current = null;
        setGenerationProgress(null);
        setActiveGeneration(null);
        setGenerationReconnecting(false);
        setBusy("");
      }
    }
  }, [applyProject]);

  useEffect(() => () => {
    if (generationWatcher.current) generationWatcher.current.cancelled = true;
  }, []);

  const createProject = useCallback(async () => {
    if (creatingProject.current) return;
    creatingProject.current = true;
    if (generationWatcher.current) generationWatcher.current.cancelled = true;
    generationWatcher.current = null;
    setQualitySummary(null);
    setGenerationProgress(null);
    setBusy("正在创建方案…");
    setError("");
    try {
      const data = await api<{ project: FangcunProject }>("/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(locale === "en" ? { title: `My home · ${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date())}` } : {}) });
      applyProject(data.project);
      setMessage("新方案已创建，修改会保存到云端。\n");
    } catch (reason) {
      setEntryNeedsLogin(reason instanceof Error && "status" in reason && reason.status === 401);
      setError(reason instanceof Error ? reason.message : "无法创建方案。");
    } finally {
      creatingProject.current = false;
      setBusy("");
    }
  }, [applyProject, locale]);

  const restoreProject = useCallback(async (credential: ProjectCredential) => {
    if (generationWatcher.current) generationWatcher.current.cancelled = true;
    generationWatcher.current = null;
    setQualitySummary(null);
    setGenerationProgress(null);
    setBusy("正在恢复方案…");
    setError("");
    try {
      const data = await api<{ project: FangcunProject }>(
        `/api/projects/${credential.id}?token=${encodeURIComponent(credential.token)}`,
      );
      applyProject(data.project);
      setMessage("已恢复上次保存的方案。");
    } catch (reason) {
      const status = reason instanceof Error && "status" in reason ? reason.status : undefined;
      setEntryNeedsLogin(status === 401);
      setError(reason instanceof Error ? reason.message : "方案恢复失败。");
      // A network/server failure or expired session does not invalidate a
      // saved project. Never replace it with a new empty project on those errors.
      if (status === 404) {
        const next = readCredentials().filter((item) => item.id !== credential.id);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        setCredentials(next);
        if (!next.length) await createProject();
      }
    } finally {
      setBusy("");
    }
  }, [applyProject, createProject]);

  useEffect(() => {
    void (async () => {
      try {
        const data = await api<{ account: ConsumerAccount; projects: ProjectSummary[] }>("/api/account");
        setAccount(data.account);
        const cloud = data.projects.map((item) => ({ id: item.id, token: item.token, title: item.title, updatedAt: item.updatedAt }));
        const saved = readCredentials();
        const returningOrder = new URLSearchParams(window.location.search).get("order");
        const returningPayment = new URLSearchParams(window.location.search).get("payment");
        let target = saved[0] || cloud[0];
        if (returningOrder && ["return", "cancelled"].includes(returningPayment || "")) {
          const result = await api<{ order: { projectId: string } }>(`/api/orders/${encodeURIComponent(returningOrder)}`);
          const matching = cloud.find((item) => item.id === result.order.projectId) || saved.find((item) => item.id === result.order.projectId);
          if (!matching) throw new Error(locale === "en" ? "The purchased project is not in your active projects. Check your account and archived projects." : "订单对应方案不在当前使用中的方案里，请检查账户和已归档方案。");
          target = matching;
        }
        const merged = mergeProjectCredentials(saved, cloud);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
        setCredentials(merged);
        if (target) await restoreProject(target); else await createProject();
      } catch (reason) { setEntryNeedsLogin(reason instanceof Error && "status" in reason && reason.status === 401); setError(reason instanceof Error ? reason.message : "无法读取账户项目。"); setBusy(""); }
    })();
  }, [createProject, restoreProject, locale]);

  useEffect(() => {
    if (!paymentProjectId || !paymentProjectToken || paymentReturnHandled.current) return;
    const orderId = new URLSearchParams(window.location.search).get("order");
    const paymentReturn = new URLSearchParams(window.location.search).get("payment");
    if (!["return", "cancelled"].includes(paymentReturn || "") || !orderId) return;
    paymentReturnHandled.current = true;
    let cancelled = false;
    void (async () => {
      setBusy("正在确认支付结果…"); setError("");
      try {
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const data = await api<{ order: { status: string; projectId: string } }>(`/api/orders/${encodeURIComponent(orderId)}`);
          if (cancelled) return;
          if (data.order.status === "paid") {
            const refreshed = await api<{ project: FangcunProject }>(`/api/projects/${paymentProjectId}?token=${encodeURIComponent(paymentProjectToken)}`);
            applyProject(refreshed.project);
            const accountData = await api<{ account: ConsumerAccount }>("/api/account");
            setAccount(accountData.account); setMessage("支付成功，高清下载和对应使用权益已解锁。");
            window.history.replaceState({}, "", window.location.pathname); return;
          }
          if (["failed", "refunded"].includes(data.order.status)) {
            setError(data.order.status === "refunded" ? "订单已退款，相关权益已经同步撤回。" : "支付未完成，本次没有获得权益。"); return;
          }
          if (paymentReturn === "cancelled") {
            setMessage(locale === "en" ? "You left checkout. Your project is saved; check purchase history before starting another payment." : "你已离开收银台，方案已保存。重新付款前请先核对购买记录。");
            window.history.replaceState({}, "", window.location.pathname); return;
          }
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
        }
        setMessage("支付平台仍在确认中。你可以稍后刷新页面，订单结果会自动同步。");
      } catch (reason) { setError(reason instanceof Error ? reason.message : "无法确认支付结果。"); }
      finally { if (!cancelled) setBusy(""); }
    })();
    return () => { cancelled = true; };
  }, [applyProject, paymentProjectId, paymentProjectToken, locale]);

  useEffect(() => {
    if (project?.status !== "generating") return;
    const timeout = window.setTimeout(() => void monitorGeneration(project), 0);
    return () => window.clearTimeout(timeout);
  }, [monitorGeneration, project]);

  useEffect(() => {
    if (!qualityProjectId || !qualityProjectToken) return;
    let cancelled = false;
    void api<{ job: (Parameters<typeof normalizeQualitySummary>[0] & { kind?: string }) | null }>(`/api/projects/${qualityProjectId}/jobs/latest?token=${encodeURIComponent(qualityProjectToken)}`)
      .then((data) => {
        if (cancelled || !data.job) return;
        if (data.job.kind === "local_edit") {
          if (data.job.status === "failed") setError(data.job.error || "局部修改失败，额度已退回。");
          if (data.job.status === "complete") setMessage("局部修改已保存；圈选范围之外保持原图不变。");
          return;
        }
        setQualitySummary(normalizeQualitySummary(data.job));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [qualityGenerationId, qualityProjectId, qualityProjectToken]);

  async function updateProject(changes: Record<string, unknown>, notice = "方案已保存。") {
    if (!project) return false;
    setBusy("正在保存…");
    setError("");
    try {
      const data = await api<{ project: FangcunProject }>(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-project-token": project.accessToken },
        body: JSON.stringify(changes),
      });
      applyProject(data.project);
      setMessage(notice);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存失败。");
      return false;
    } finally {
      setBusy("");
    }
  }

  async function analyzeFloorplan(target: FangcunProject) {
    setBusy("AI 正在查看户型图，通常需要 20–75 秒。已有人工标注不会因识别失败而丢失…");
    setError("");
    try {
      const analysis = await api<{ project: FangcunProject; analysis: { notes: string; rooms: unknown[] } }>(`/api/projects/${target.id}/analyze`, { method: "POST", headers: { "x-project-token": target.accessToken, "x-fangcun-locale": locale } });
      applyProject(analysis.project);
      setMessage(`AI 已圈出 ${analysis.analysis.rooms.length} 个空间。下一步：从房间清单第 1 个开始，逐个确认名称和边界。${analysis.analysis.notes ? `\n${analysis.analysis.notes}` : ""}`);
    } catch (analysisError) {
      const failedBody = analysisError && typeof analysisError === "object" && "body" in analysisError ? (analysisError as { body?: { project?: FangcunProject } }).body : undefined;
      if (failedBody?.project) applyProject(failedBody.project);
      setMessage("户型图和已有房间都已保留。你可以换一张标注更清楚的图，也可以确认图纸后改用手动标注。");
      setError(analysisError instanceof Error ? analysisError.message : "自动识别失败。你可以先手动添加房间。");
    } finally {
      setBusy("");
    }
  }

  async function requestReanalysis() {
    if (!project) return;
    if (project.design.rooms.length && !window.confirm(locale === "en" ? `Successful recognition will replace your ${project.design.rooms.length} room labels. If it fails, existing annotations are kept. Continue?` : `AI 识别成功时会用新结果替换当前 ${project.design.rooms.length} 个房间；识别失败时会保留现有标注。要继续吗？`)) return;
    await analyzeFloorplan(project);
  }

  async function enableManualFloorplan() {
    if (!project?.design.floorplanAssessment) return;
    await updateProject({ design: { floorplanAssessment: { ...project.design.floorplanAssessment, manualOverride: true } } }, "已切换为手动标注。按真实轮廓添加房间；单间和开放区域可选择共享空间类型，再确认边界。");
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    if (!project || !files.length) return;
    setBusy("正在一次保存完整户型资料包…"); setError("");
    try {
      const data = await uploadFloorplanFiles(project, files, ({ phase, completed, total }) => setBusy(locale === "en" ? phase === "prepare" ? "Preparing your files…" : phase === "verify" ? "Checking and saving your files…" : `Uploading file ${completed + 1} of ${total}…` : phase === "prepare" ? "正在准备户型资料…" : phase === "verify" ? "正在核验并保存资料…" : `正在上传第 ${completed + 1}/${total} 个文件…`));
      applyProject(data.project);
      if (data.package.recognizable) await analyzeFloorplan(data.project);
      else if (data.package.cadPreview) setMessage(data.package.cadConverted ? "已保留 DWG 原件并自动转换为可识别底图，正在核对图纸类型。" : `已保留 CAD 原件，并生成了可缩放的 DXF 线稿预览${data.package.dxfCandidates ? `，标出 ${data.package.dxfCandidates} 个待确认空间` : ""}。请逐个确认候选房间的用途、边界和门窗；如需 AI 自动识别，请再上传同一户型的 PDF 或截图。预览不会替代施工图。`);
      else if (data.package.preservedDesign) setMessage(`已补充 ${data.package.fileCount} 份原始资料，现有户型底图和校准结果保持不变。`);
      else setMessage("CAD 原件已安全保存。请再选择同一户型的清晰截图或 PDF，系统才可以建立交互图层。");
    } catch (reason) { setError(uploadErrorMessage(reason, locale)); }
    finally { setBusy(""); }
  }

  async function generate() {
    if (!project) return;
    setQualitySummary(null);
    setBusy("正在建立全屋固定方案并逐张生成，这通常需要几分钟…");
    setError("");
    try {
      const started = await api<{ project: FangcunProject; job: { id: string; progress: number; status: string } }>(`/api/projects/${project.id}/generate`, {
        method: "POST",
        headers: { "x-project-token": project.accessToken, "idempotency-key": crypto.randomUUID(), "x-fangcun-locale": locale },
      });
      applyProject(started.project);
      await monitorGeneration(started.project);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "生成失败，可保留方案后重试。");
      const credential = credentials.find((item) => item.id === project.id);
      if (credential) void restoreProject(credential);
    } finally { if (!generationWatcher.current) setBusy(""); }
  }

  async function copyShareLink() {
    if (!project) return;
    const url = `${window.location.origin}${path(project.shareUrl)}`;
    try {
      await navigator.clipboard.writeText(url);
      setMessage("分享链接已复制。持有链接的人可以查看此方案，请谨慎转发。");
    } catch { setError(locale === "en" ? "Your browser couldn't copy the link. Open the design report and copy its address." : "浏览器未能复制链接，请打开方案报告后复制地址。"); }
  }

  async function rotateShareLink() {
    if (!project) return;
    setBusy("正在停用旧链接…");
    try {
      const data = await api<{ project: FangcunProject }>(`/api/projects/${project.id}/share`, {
        method: "POST",
        headers: { "x-project-token": project.accessToken },
      });
      applyProject(data.project);
      setMessage("旧分享链接已失效，新链接已经生成。");
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法重置分享链接。");
    } finally {
      setBusy("");
    }
  }

  const source = project?.assets.find((asset) => asset.id === project.sourceAssetId);
  const hasCadOriginal = Boolean(project?.assets.some((asset) => /\.(dwg|dxf)$/i.test(asset.filename)));
  const hasPlanPreview = Boolean(project?.assets.some((asset) => asset.mimeType.startsWith("image/") && asset.kind === "floorplan"));
  const hasPlanPdf = Boolean(project?.assets.some((asset) => asset.mimeType === "application/pdf" && asset.kind === "floorplan"));
  const generated = useMemo(
    () => project?.assets.filter((asset) => asset.kind === "generated" && asset.generationId === project.latestGenerationId) || [],
    [project],
  );
  const sourceIsImage = Boolean(source?.mimeType.startsWith("image/"));
  const sourceAssessment = project?.design.floorplanAssessment;
  const sourceRejected = Boolean(sourceAssessment && sourceAssessment.sourceAssetId === project?.sourceAssetId && !sourceAssessment.suitableForRoomExtraction);
  const roomCoverage = getRoomCoverage(project?.design.rooms || []);
  const sceneBlockingIssues = project ? getSceneGraphIssues(project).filter((issue) => issue.severity === "block") : [];
  const roomsNeedReview = project?.design.rooms.filter(roomNeedsReview).length || 0;
  const floorplanReady = Boolean(project && isFloorplanReadyForGeneration(sourceAssessment, project.sourceAssetId, project.design.rooms));
  const roomsReady = floorplanReady && roomCoverage.complete && roomsNeedReview === 0;
  const canGenerate = sourceIsImage && roomsReady && sceneBlockingIssues.length === 0;
  const previewLocked = Boolean(project && project.entitlement.planCode === "preview" && !project.entitlement.lifetime);
  const requirementsStarted = Boolean(project?.design.requirements.household || project?.design.requirements.budget || project?.design.requirements.priorities.length || project?.design.requirements.specialNeeds || project?.design.requirements.existingItems);
  // The default style is always present in a new project; it should not make step 03 look completed before the user reviews it.
  const completedSteps = [Boolean(source && roomsReady), requirementsStarted, Boolean(project?.styleKey && project.activeStep > 2), generated.length > 0, generated.length > 0];
  const maxReachableStep = !source || !roomsReady ? 0 : !requirementsStarted ? 1 : generated.length ? 4 : 3;
  const showBaseDetails = project?.activeStep === 0;
  const showRequirements = project?.activeStep === 1;
  const showStyleSettings = project?.activeStep === 2;
  const showResultActions = (project?.activeStep || 0) >= 3;
  const inspectorTitle = showBaseDetails ? "户型与基础" : showRequirements ? "居住需求" : showStyleSettings ? "风格方案" : "方案结果";
  const workspaceTitle = project?.activeStep === 4
    ? "修改效果图，并核对每一个视角。"
    : project?.activeStep === 1
      ? "先说清楚谁来住，再谈好不好看。"
      : project?.activeStep === 2
        ? "先定下整体气质，再细选材质与光线。"
        : project?.activeStep === 3
          ? "一次生成客厅、厨房、卫生间、卧室与独立餐厅。"
          : "把真实户型，变成看得懂的设计方案。";
  const stepGuides = [
    {
      title: source ? "你现在只需要：把每个房间对上号" : "你现在只需要：准备一张清晰户型图",
      description: source ? "不用看懂装修图纸。照着底图，检查每个橙色区域是不是一个真实房间。" : "先上传图纸，再识别和核对房间；不需要提前填写所有信息。",
      items: [
        source ? "户型图已上传" : "先上传开发商、中介提供的户型图或清晰截图",
        project?.design.rooms.length ? `逐个点击并确认 ${project.design.rooms.length} 个房间的名称和范围` : "让 AI 识别；看不清时可手动添加房间",
        !source ? "图纸只用于你的项目，不会自动公开分享" : !roomCoverage.complete ? `还缺：${roomCoverage.missingLabels.join("、")}` : roomsNeedReview ? `还有 ${roomsNeedReview} 个房间要点“确认这个房间”` : "房间已齐全，可以进入下一步",
      ],
    },
    {
      title: "你现在只需要：告诉方寸谁住在这里",
      description: "不知道专业术语也没关系，用日常说法填写即可。",
      items: ["填写家庭成员", "写一个大概预算", "勾选最在意的事情，然后保存并继续"],
    },
    {
      title: "你现在只需要：选一种喜欢的感觉",
      description: "先看风格名称和说明，不需要自己搭配所有材料。",
      items: ["选择一个装修风格", "选主要材质和灯光颜色", "确认后进入生成步骤"],
    },
    {
      title: "你现在只需要：确认无误，然后生成",
      description: "系统会检查房间、尺寸和家具位置；有问题会明确告诉你改哪里。",
      items: ["查看四项检查是否都通过", "点击“确认户型和家具位置”", "点击“生成全屋效果图”"],
    },
    {
      title: "你现在只需要：圈出想改的位置",
      description: "其他区域会保持不变，不需要重新做整套方案。",
      items: ["选择房间和效果图", "在图片上拖动圈出要修改的位置", "用一句话说明想怎么改并提交"],
    },
  ] as const;
  const stepGuide = stepGuides[project?.activeStep || 0] || stepGuides[0];
  const qualityReportsByAngle = useMemo(() => new Map((qualitySummary?.qualityReports || []).map((report) => [report.angle, report])), [qualitySummary]);
  const latestQuality = qualitySummary?.latestQuality || null;
  const qualityIssues = [
    ...(latestQuality?.fidelity?.issues || []),
    ...(latestQuality?.consistency?.issues || []),
  ].filter((issue, index, all) => issue && all.indexOf(issue) === index).slice(0, 4);
  const qualityStatusLabel = qualitySummary?.status === "complete"
    ? "本套生成已完成"
    : qualitySummary?.status === "failed"
      ? "本套生成中断"
      : qualitySummary?.status === "retryable"
        ? "已保留进度，准备重试"
        : "正在生成并质检";

  async function selectStep(index: number) {
    if (!project) return;
    if (index > maxReachableStep) {
      setMessage("");
      setError(index === 4
        ? "请先在第 4 步生成全屋效果图，再进行局部修改。"
        : !source
          ? "请先在第 1 步上传户型图。"
          : !roomsReady
            ? !roomCoverage.complete
              ? `请先补齐${roomCoverage.missingLabels.join("、")}，再逐个确认房间。`
              : `请先确认剩余 ${roomsNeedReview} 个房间。`
            : "请先填写并保存居住需求。");
      return;
    }
    await updateProject({ activeStep: index }, `已进入“${steps[index].label}”。`);
    void fetch("/api/metrics", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "flow_step", projectId: project.id, payload: { step: index, label: steps[index].label } }) });
    if (index === 3) document.querySelector("#results")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function setRequirement<K extends keyof FangcunProject["design"]["requirements"]>(key: K, value: FangcunProject["design"]["requirements"][K]) {
    if (!project) return;
    setProject({ ...project, design: { ...project.design, requirements: { ...project.design.requirements, [key]: value } } });
  }

  async function saveRequirements() {
    if (!project) return;
    if (!requirementsStarted) {
      setMessage("");
      setError("至少填写一项居住需求，例如家庭成员、预算或最在意的事情。");
      window.requestAnimationFrame(() => requirementsHouseholdRef.current?.focus());
      return;
    }
    const saved = await updateProject({ design: { requirements: project.design.requirements }, activeStep: 2 }, "居住需求已保存。下一步只需选择喜欢的风格。");
    if (saved) document.querySelector(".workspace")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  if (!project) {
    return <Localized><main className="loading-screen" aria-busy={Boolean(busy)}><div className="brand-mark">方</div>{error && <h1>{entryNeedsLogin ? "登录后继续你的项目" : "暂时无法打开工作台"}</h1>}<p role={error ? "alert" : "status"}>{error || busy || "正在进入工作台…"}</p>{error && <><p className="entry-recovery-note">{entryNeedsLogin ? "使用原来的邮箱登录，即可继续查看已保存的项目。" : "已保存的项目不会因为连接失败而被清除，请重试。"}</p><div className="entry-recovery-actions">{entryNeedsLogin ? <a className="primary-button" href={path("/login")}>登录并继续</a> : <button className="primary-button" type="button" onClick={() => window.location.reload()}>重新尝试</button>}</div></>}<a href={path("/")}>{translate("返回首页", locale)}</a></main></Localized>;
  }

  return (
    <Localized><main className={`app-shell step-${project.activeStep}`}>
      <a className="skip-link" href="#workspace-heading">{translate("跳到当前任务", locale)}</a>
      <header className="topbar">
        <a className="brand-lockup" href={path("/")} aria-label={translate("返回首页", locale)}><span className="brand-mark">方</span><div><strong>方寸</strong><small>空间效果图工作台</small></div></a>
        <div className="project-title"><span className="status-dot" /><div><strong translate="no">{project.title}</strong><small>{project.status === "complete" ? "全屋标准方案已生成" : "项目云端已保存"}</small></div></div>
        <LanguageSwitch />
        <div className="top-actions">
          <select aria-label="历史方案" value={project.id} onChange={(event) => {
            const credential = credentials.find((item) => item.id === event.target.value);
            if (credential) void restoreProject(credential);
          }}>
            {credentials.map((item) => <option translate="no" key={item.id} value={item.id}>{item.title} · {new Date(item.updatedAt).toLocaleDateString(dateLocale, { month: "short", day: "numeric" })}</option>)}
          </select>
          <button className="ghost-button" onClick={() => void createProject()} disabled={Boolean(busy)}>{busy === "正在创建方案…" ? "创建中…" : "新建方案"}</button>
          <button className="dark-button" onClick={() => void copyShareLink()} disabled={!generated.length}>分享</button>
          <button className="account-button" aria-label={translate("我的账户", locale)} onClick={() => { setAccountOpen(true); void fetch("/api/metrics", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "support_opened", projectId: project.id }) }); }}><span translate="no">{account?.name?.slice(0, 1) || (locale === "en" ? "Me" : "我")}</span></button>
        </div>
      </header>

      <div className="studio">
        <aside className="step-rail">
          <p className="eyebrow">设计流程</p>
          <nav>{steps.map((step, index) => (
            <button key={step.label} aria-current={project.activeStep === index ? "step" : undefined} aria-disabled={index > maxReachableStep} className={`step-item ${project.activeStep === index ? "active" : ""} ${completedSteps[index] ? "done" : ""} ${index > maxReachableStep ? "locked" : ""}`} onClick={() => void selectStep(index)}>
              <span>{completedSteps[index] ? "✓" : String(index + 1).padStart(2, "0")}</span><div><strong>{step.label}</strong><small>{step.help}</small></div>
            </button>
          ))}</nav>
          <div className="rail-note"><span>原则</span><p>先锁定真实结构，再比较风格。效果图用于沟通，不替代施工图与现场复尺。</p></div>
        </aside>

        <section className="workspace">
          <label className="mobile-step-nav"><span>当前步骤</span><select value={project.activeStep} onChange={(event) => void selectStep(Number(event.target.value))}>{steps.map((step, index) => <option key={step.label} value={index} disabled={index > maxReachableStep}>{index + 1}. {step.label}{completedSteps[index] ? " · 已完成" : ""}</option>)}</select></label>
          <div className="workspace-head">
            <div><p className="eyebrow">{String(project.activeStep + 1).padStart(2, "0")} / {steps[project.activeStep]?.label}</p><h1 id="workspace-heading" ref={workspaceHeadingRef} tabIndex={-1}>{workspaceTitle}</h1><p>每次专注一步，按提示保存后再继续。</p></div>
            {project.activeStep === 0 && <div className={`upload-actions ${source ? "has-source" : ""}`}><label className="upload-button"><input type="file" multiple accept="image/png,image/jpeg,image/webp,application/pdf,.dwg,.dxf" onChange={upload} disabled={Boolean(busy)} /><span>{source ? "补充或更换图纸" : "上传户型图"}</span><small>{source ? "支持图片、PDF、DWG、DXF · 单文件 12MB" : "选择能看清房间名称、门窗和家具的图纸 · 单文件 12MB"}</small></label>{source && ["image/png", "image/jpeg", "image/webp", "application/pdf"].includes(source.mimeType) && <button className="analysis-retry" disabled={Boolean(busy)} onClick={() => void requestReanalysis()}>让 AI 重新识别房间</button>}<div className="floorplan-package-status"><span className={hasCadOriginal ? "done" : "optional"}><i />CAD 原件<small>{hasCadOriginal ? "已保存" : "可选"}</small></span><span className={hasPlanPreview || hasPlanPdf ? "done" : "needed"}><i />户型底图<small>{hasPlanPreview ? "截图已保存" : hasPlanPdf ? "PDF 已保存" : "需要补充"}</small></span><span className={project.design.rooms.length ? "done" : "needed"}><i />房间标注<small>{project.design.rooms.length ? `${project.design.rooms.length} 个空间` : "等待处理"}</small></span></div></div>}
          </div>

          <div className="measurement-toolbar"><MeasurementSwitch disabled={Boolean(busy)} /><small>{locale === "en" ? "Use the units on your plan. Switching units doesn't change your design." : "选择图纸使用的单位；切换不会改变户型或家具尺寸。"}</small></div>
          <details className="step-guide-card"><summary><span><small>当前任务</small><strong>{stepGuide.title.replace("你现在只需要：", "")}</strong></span><em>查看操作方法</em></summary><div className="step-guide-body"><p>{stepGuide.description}</p><ol>{stepGuide.items.map((item, index) => <li key={item}><i>{index + 1}</i><span>{item}</span></li>)}</ol></div></details>

          {project.activeStep === 0 && sourceRejected && <div className={`document-assessment-warning ${sourceAssessment?.manualOverride ? "manual-mode" : ""}`}><div><strong>{sourceAssessment?.manualOverride ? "已进入手动标注" : "这张图需要你确认"}</strong><span>{sourceAssessment?.manualOverride ? "从画布添加房间，逐个确认即可。" : "可以换清晰户型图，或保留当前图手动标注。"}</span></div>{!sourceAssessment?.manualOverride && ["floorplan", "unknown"].includes(sourceAssessment?.documentType || "") && <button type="button" onClick={() => void enableManualFloorplan()} disabled={Boolean(busy)}>改用手动标注</button>}{sourceAssessment?.evidence.length ? <details><summary>查看识别原因</summary><small>{sourceAssessment.evidence.join("；")}</small></details> : null}</div>}
          {generationProgress !== null && !error ? <GenerationStatus job={activeGeneration} reconnecting={generationReconnecting} /> : (message || error || busy) && <div id="workspace-notice" className={`notice ${error ? "error" : busy ? "busy" : "success"}`} role={error ? "alert" : "status"} aria-live={error ? "assertive" : "polite"} aria-atomic="true">{error || busy || message}</div>}

          <ConsumerDesignStudio
            key={`${project.id}-step-${project.activeStep}`}
            project={project}
            busy={Boolean(busy)}
            activeStep={project.activeStep}
            canGenerate={canGenerate}
            onGenerate={generate}
            onAnalyze={requestReanalysis}
            onProject={applyProject}
            onSaveDesign={(design, notice) => updateProject({ design }, notice)}
            onNotice={(notice, failed = false) => { setBusy(""); setMessage(failed ? "" : notice); setError(failed ? notice : ""); }}
          />

          {project.activeStep === 3 && <section className="results-section" id="results">
            <div className="section-title"><div><p className="eyebrow">04 / 方案结果</p><h2>全屋标准方案 · 每张一个固定视角</h2></div></div>
            {qualitySummary && <section className={`quality-summary ${qualitySummary.status === "failed" ? "failed" : ""}`} aria-live="polite">
              <div className="quality-summary-head"><div><p className="eyebrow">自动质检</p><strong>{qualityStatusLabel}</strong><span>{qualitySummary.completedCount}/{qualitySummary.totalCount || "—"} 张已生成 · {qualitySummary.qualityPassedCount} 张通过质检</span></div><b>{qualitySummary.progress}%</b></div>
              {latestQuality && <div className="quality-score-grid">
                <div><span>户型结构</span><strong>{scoreText(latestQuality.fidelity?.structureScore)}</strong></div>
                <div><span>住宅尺度</span><strong>{scoreText(latestQuality.fidelity?.scaleScore)}</strong></div>
                <div><span>同房间布局</span><strong>{scoreText(latestQuality.consistency?.layoutScore)}</strong></div>
                <div><span>机位差异</span><strong>{scoreText(latestQuality.consistency?.viewpointScore)}</strong></div>
                <div><span>单一视角</span><strong>{latestQuality.fidelity?.singleView === false || latestQuality.consistency?.singleView === false ? "需重做" : latestQuality.fidelity || latestQuality.consistency ? "通过" : "待审查"}</strong></div>
              </div>}
              <p className="quality-summary-meta">{latestQuality ? `最近完成：${latestQuality.angle}` : qualitySummary.status === "failed" ? (qualitySummary.error || "任务已停止，已保留此前合格视角。") : "每张图片都会先审查结构、尺度和跨视角一致性，再进入结果区。"}</p>
              {qualityIssues.length > 0 && <details className="quality-issue-details"><summary>查看最近质检提示 · {qualityIssues.length} 项</summary>{latestQuality?.outputLocale !== locale && <p>{locale === "en" ? "Review notes are shown in their original language. Changing the interface language does not re-run or translate an earlier review." : "质检提示保留生成时的原文；切换界面语言不会重新运行或翻译历史审查。"}</p>}<ul className="quality-issues">{qualityIssues.map((issue) => <li translate="no" key={issue}>{issue}</li>)}</ul></details>}
            </section>}
            {generated.length ? <div className="real-results">{generated.map((asset) => {
              const audit = asset.angle ? qualityReportsByAngle.get(asset.angle) : undefined;
              const auditScore = audit?.fidelity?.structureScore ?? audit?.consistency?.layoutScore;
              const auditPassed = audit && audit.fidelity?.passed !== false && audit.consistency?.passed !== false;
              const auditLabel = audit ? `${auditPassed ? "已通过" : "需复核"}${typeof auditScore === "number" ? ` · ${Math.round(auditScore)}分` : ""}` : "等待质检记录";
              return previewLocked ? <figure className="view-card paid-preview locked" key={asset.id}><img src={asset.url} alt={asset.angle || "空间效果图"} loading="lazy" decoding="async" /><span>{asset.angle || asset.filename}</span><small className={`view-quality-chip ${auditPassed ? "passed" : "pending"}`}>{auditLabel}</small><figcaption>方寸预览 · 付款后解锁无水印高清图</figcaption></figure> : <a className="view-card paid-preview" href={asset.url} target="_blank" rel="noreferrer" key={asset.id}><img src={asset.url} alt={asset.angle || "空间效果图"} loading="lazy" decoding="async" /><span>{asset.angle || asset.filename}</span><small className={`view-quality-chip ${auditPassed ? "passed" : "pending"}`}>{auditLabel}</small></a>;
            })}</div> : <div className="empty-results"><strong>还没有生成结果</strong><p>{!sourceIsImage ? "请上传 JPG、PNG 或 WebP 户型截图。PDF/CAD 可保存和识别，但不能直接生成效果图。" : !project.design.rooms.length ? "请先自动识别或手动添加房间。" : !roomCoverage.complete ? `还需补充${roomCoverage.missingLabels.join("、")}，补齐前不会扣除生成次数。` : sceneBlockingIssues.length ? sceneBlockingIssues.map((issue) => issue.message).join("；") : "标准方案包含客厅 3 张、厨房和卫生间各 1 张、卧室 1–2 张；户型中有独立餐厅时再加 1 张。"}</p></div>}
          </section>}
        </section>

        <aside className="inspector">
          <div className="inspector-head"><div><p className="eyebrow">当前步骤 · {String(project.activeStep + 1).padStart(2, "0")}</p><h2>{inspectorTitle}</h2></div><span className="tag" role="status">{busy ? "正在处理…" : JSON.stringify(project) !== savedSnapshot ? "有修改待保存" : "已保存"}</span></div>
          {showBaseDetails && <details key={project.id} className="project-details"><summary>项目基础信息</summary><div className="field-group">
            <label><span>项目名称</span><input value={project.title} onChange={(event) => setProject({ ...project, title: event.target.value })} onBlur={(event) => void updateProject({ title: event.target.value })} /></label>
            <label><span>{locale === "en" ? "Floor area" : "建筑面积"} / {unit("area")}</span><MeasurementInput kind="area" label={locale === "en" ? "Floor area" : "建筑面积"} value={project.area} min={.1} max={10000} onChange={(area) => setProject({ ...project, area })} onCommit={(area) => void updateProject({ area })} /></label>
            <label><span>{locale === "en" ? "Ceiling height" : "层高"} / {unit("metres")}</span><MeasurementInput kind="metres" label={locale === "en" ? "Ceiling height" : "层高"} value={project.height} min={.5} max={20} onChange={(height) => setProject({ ...project, height })} onCommit={(height) => void updateProject({ height })} /></label>
            <label><span>{locale === "en" ? "Living room width" : "客餐厅净宽"} / {unit("metres")}</span><MeasurementInput kind="metres" label={locale === "en" ? "Living room width" : "客餐厅净宽"} value={project.width} min={.1} max={100} onChange={(width) => setProject({ ...project, width })} onCommit={(width) => void updateProject({ width })} /></label>
          </div><small className="unit-note">{locale === "en" ? "Lengths accept decimals or feet and inches, for example 8′ 6″. Drawings and stored dimensions remain unchanged when you switch units." : "长度可输入小数或英尺英寸，例如 8′ 6″。切换单位不会改写图纸和已存尺寸。"}</small></details>}
          {showBaseDetails && <div className="step-next-card"><strong>{roomsReady ? "房间已经核对完成" : "先完成房间核对"}</strong><small>{roomsReady ? "可以继续告诉方寸谁住在这里。" : !roomCoverage.complete ? `还缺：${roomCoverage.missingLabels.join("、")}` : `还有 ${roomsNeedReview} 个房间需要确认。`}</small><button type="button" disabled={!roomsReady || Boolean(busy)} onClick={() => void selectStep(1)}>房间都对了，下一步</button></div>}
          {showStyleSettings && <>
            <div id="style-settings" className="style-select-field"><label htmlFor="design-style">风格方向 · {designStyles.length} 种</label><select id="design-style" value={project.styleKey} onChange={(event) => void updateProject({ styleKey: event.target.value })}>{designStyles.map((item) => <option key={item.key} value={item.key}>{item.name}</option>)}</select><small>{designStyles.find((item) => item.key === project.styleKey)?.note}</small></div>
            <div className="field-group compact"><label><span>重点材质</span><select value={project.material} onChange={(event) => void updateProject({ material: event.target.value })}>{materials.map((item) => <option key={item}>{item}</option>)}</select></label><label><span>场景光线</span><select value={project.light} onChange={(event) => void updateProject({ light: event.target.value })}>{lights.map((item) => <option key={item}>{item}</option>)}</select></label></div>
            <div className="step-next-card"><strong>喜欢这个整体感觉吗？</strong><small>后面仍可返回修改，不会改变户型结构。</small><button type="button" disabled={Boolean(busy)} onClick={() => void selectStep(3)}>风格选好了，下一步</button></div>
          </>}
          {showRequirements && <section id="step-settings" className="requirements-card highlight" aria-labelledby="requirements-title" aria-describedby={error ? "workspace-notice" : undefined}>
            <div><span className="eyebrow">居住需求</span><h3 id="requirements-title">谁会住在这里？</h3></div>
            <label><span>家庭成员</span><input ref={requirementsHouseholdRef} value={project.design.requirements.household} onChange={(event) => setRequirement("household", event.target.value)} placeholder="如：夫妻、1 个孩子、偶尔老人来住" /></label>
            <label><span>装修预算</span><input value={project.design.requirements.budget} onChange={(event) => setRequirement("budget", event.target.value)} placeholder="如：硬装和家具共 25 万" /></label>
            <fieldset><legend>最在意的事情</legend><div className="requirement-chips">{priorityOptions.map((item) => { const selected = project.design.requirements.priorities.includes(item); return <label key={item} className={selected ? "selected" : ""}><input type="checkbox" checked={selected} onChange={() => setRequirement("priorities", selected ? project.design.requirements.priorities.filter((entry) => entry !== item) : [...project.design.requirements.priorities, item])} />{item}</label>; })}</div></fieldset>
            <label><span>特殊需求</span><textarea value={project.design.requirements.specialNeeds} onChange={(event) => setRequirement("specialNeeds", event.target.value)} placeholder="如：轮椅通行、猫砂区、孩子防撞、对气味敏感" /></label>
            <label><span>必须保留或已经购买的物品</span><textarea value={project.design.requirements.existingItems} onChange={(event) => setRequirement("existingItems", event.target.value)} placeholder="如：钢琴、双开门冰箱、1.8 米床；具体家电可在户型图中继续上传和摆放" /></label>
            <button onClick={() => void saveRequirements()} disabled={Boolean(busy)}>保存并继续选风格</button>
          </section>}
          {showStyleSettings && <div className="field-group compact"><label><span>全屋一致性要求</span><textarea value={project.design.consistencyNotes || ""} onChange={(event) => setProject({ ...project, design: { ...project.design, consistencyNotes: event.target.value } })} onBlur={(event) => void updateProject({ design: { consistencyNotes: event.target.value } }, "全屋材质与家具一致性要求已保存。") } placeholder="例如：全屋统一浅橡木、米白墙面、黑色五金和 3000K 灯光。" /></label></div>}
          {showResultActions && <>
            <div className="history"><span>最近记录</span>{project.events.slice(0, 6).map((event) => <p key={event.id}><strong>{event.summary}</strong><small>{new Date(event.createdAt).toLocaleString(dateLocale)}</small></p>)}</div>
            <div className="report-actions"><button className="primary-button" disabled={!generated.length} onClick={() => window.open(path(project.shareUrl), "_blank")}><span>{generated.length ? "打开方案报告" : "生成效果图后查看报告"}</span></button>{generated.length > 0 && (previewLocked ? <button className="download-package locked" disabled>付款后下载无水印高清全套</button> : <a className="download-package" href={`/api/projects/${project.id}/download?token=${encodeURIComponent(project.accessToken)}`}>下载无水印高清全套（ZIP）</a>)}{generated.length > 0 && <button className="share-reset" onClick={() => void rotateShareLink()}>停用旧链接并生成新链接</button>}<p className="fine-print">分享报告始终使用带水印低清图；无水印高清文件只允许项目本人下载。</p></div>
          </>}
        </aside>
      </div>
      {accountOpen && account && <AccountPanel key={account.id} account={account} projectId={project.id} onAccountRefresh={refreshAccountSummary} onClose={closeAccount} />}
    </main></Localized>
  );
}
