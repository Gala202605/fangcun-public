import { expect, test, type Page } from "@playwright/test";
import type { FangcunProject, ProjectAsset, RoomZone } from "../../lib/types";
import { createStructureLock } from "../../lib/structure-lock";

const now = new Date().toISOString();
const rooms: RoomZone[] = [
  { id: "living", name: "客厅", kind: "living", x: 5, y: 5, width: 50, height: 45, source: "ai", reviewed: true, confidence: .95, openings: [] },
  { id: "kitchen", name: "厨房", kind: "kitchen", x: 60, y: 5, width: 32, height: 26, source: "ai", reviewed: true, confidence: .95, openings: [] },
  { id: "bath", name: "卫生间", kind: "bath", x: 60, y: 35, width: 18, height: 22, source: "ai", reviewed: true, confidence: .95, openings: [] },
  { id: "bed", name: "主卧", kind: "bedroom", x: 5, y: 55, width: 44, height: 38, source: "ai", reviewed: true, confidence: .95, openings: [] },
];

function emptyProject(): FangcunProject {
  return {
    id: "journey-project", accessToken: "journey-token", title: "自动回归测试方案", city: "上海", area: "89", height: "2.76", width: "3.8",
    styleKey: "cream", material: "米灰布艺", light: "暖光 3000K", selectedObject: "沙发", activeStep: 0, status: "draft",
    sourceAssetId: null, latestGenerationId: null, generationError: null, createdAt: now, updatedAt: now, assets: [], events: [], shareUrl: "/share/mock",
    design: { selectedRoomId: "", rooms: [], appliances: [], wallEdits: [], paletteId: "journey", consistencyNotes: "", requirements: { household: "", budget: "", priorities: [], specialNeeds: "", existingItems: "" } },
    entitlement: { planCode: "single_home", renderCreditsTotal: 8, renderCreditsUsed: 0, lifetime: false, generationBudgetTotal: 8, generationBudgetUsed: 0 },
  };
}

async function mockJourney(page: Page, options: { failFirstRequirementsSave?: boolean; failLanguageSave?: boolean } = {}) {
  let project = emptyProject();
  let generationStarted = false;
  let requirementsSaveFailures = options.failFirstRequirementsSave ? 1 : 0;
  const source: ProjectAsset = { id: "source", generationId: null, kind: "floorplan", angle: null, filename: "中国商品房户型.png", mimeType: "image/png", size: 1000, createdAt: now, url: "/mock-plan.png" };
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
    if (url.pathname === "/api/account") return json({
      account: { id: "u1", email: "user@example.cn", name: "测试用户", isAdmin: false, lifetime: false, projectCreditsTotal: 0, projectCreditsUsed: 0 },
      projects: [{ id: project.id, token: project.accessToken, title: project.title, status: project.status, updatedAt: project.updatedAt }],
      archivedProjects: [{ id: "archived-1", token: "archived-token", title: "旧户型方案", status: "complete", updatedAt: now, archivedAt: now }],
      orders: [{ id: "order-paid-1", projectId: project.id, projectTitle: project.title, planCode: "single_home", planTitle: "单套全屋方案", amountCents: 1990, currency: "CNY", status: "paid", provider: "wechat", createdAt: now, paidAt: now, refundedAt: null }],
    });
    if (url.pathname === "/api/metrics") return route.fulfill({ status: 204 });
    if (url.pathname === "/api/projects" && method === "POST") return json({ project });
    if (url.pathname.endsWith("/upload")) {
      project = { ...project, status: "ready", sourceAssetId: "source", assets: [source] };
      return json({ project, package: { fileCount: 1, cadCount: 0, previewCount: 1, recognizable: true, preservedDesign: false } });
    }
    if (url.pathname.endsWith("/analyze")) {
      project = { ...project, design: { ...project.design, selectedRoomId: "living", rooms, geometry: { planWidthMm: 10000, planDepthMm: 8000, boundsX: 2, boundsY: 2, boundsWidth: 96, boundsHeight: 96, dimensionSource: "drawing", notes: "" }, floorplanAssessment: { documentType: "floorplan", suitableForRoomExtraction: true, confidence: .98, evidence: ["完整外墙和门窗"], recommendedAction: "继续核对房间", sourceAssetId: "source", assessedAt: now } } };
      return json({ project, analysis: { rooms, notes: "户型类型已确认", requiresReview: true } });
    }
    if (url.pathname.endsWith("/appliances") && method === "POST") {
      const applianceAsset: ProjectAsset = { id: "appliance-asset", generationId: null, kind: "appliance", angle: null, filename: "已购冰箱.png", mimeType: "image/png", size: 900, createdAt: now, url: "/mock-appliance.png" };
      const placement = { id: "appliance-1", roomId: "living", name: "双开门冰箱", category: "家电", widthMm: 910, depthMm: 720, heightMm: 1780, x: 40, y: 30, rotation: 0, assetId: applianceAsset.id, placementMode: "auto", placementConfidence: "high", placementNote: "已避开门窗并沿墙摆放", clearanceMm: 900 } as const;
      project = { ...project, assets: [...project.assets, applianceAsset], design: { ...project.design, appliances: [placement] } };
      return json({ project, placement });
    }
    if (url.pathname.endsWith("/lock") && method === "POST") {
      project = { ...project, design: { ...project.design, structureLock: createStructureLock(project) } };
      return json({ project });
    }
    if (url.pathname === "/api/pricing") return json({ plans: [], paymentStatus: { ready: false }, note: "测试通道" });
    if (url.pathname.endsWith("/jobs/latest")) {
      if (generationStarted) {
        const generated: ProjectAsset[] = ["客厅主视角", "厨房主视角", "卫生间主视角", "卧室主视角"].map((angle, index) => ({ id: `g${index}`, generationId: "generation", kind: "generated", angle, filename: `${angle}.png`, mimeType: "image/png", size: 2000, createdAt: now, url: "/mock-result.png" }));
        project = { ...project, status: "complete", latestGenerationId: "generation", assets: [...project.assets.filter((item) => item.kind !== "generated"), ...generated] };
        return json({ job: { id: "job", status: "complete", progress: 100, completedCount: 4, totalCount: 4, completedViews: generated.map((item) => item.angle), qualityPassedCount: 4, qualityReports: [], latestQuality: null } });
      }
      return json({ job: null });
    }
    if (url.pathname.endsWith("/generate")) { generationStarted = true; project = { ...project, status: "generating", latestGenerationId: "generation" }; return json({ project, job: { id: "job", status: "queued", progress: 0 } }, 202); }
    if (url.pathname === `/api/projects/${project.id}` && method === "PATCH") {
      const changes = route.request().postDataJSON();
      if (options.failLanguageSave && changes.design && changes.activeStep === undefined) return json({ message: "方案暂时没有保存，请重试。" }, 503);
      if (requirementsSaveFailures > 0 && changes.activeStep === 2) {
        requirementsSaveFailures -= 1;
        return json({ message: "方案暂时没有保存，请重试。" }, 503);
      }
      project = { ...project, ...changes, design: changes.design ? { ...project.design, ...changes.design } : project.design, updatedAt: new Date().toISOString() };
      return json({ project });
    }
    if (url.pathname === `/api/projects/${project.id}`) return json({ project });
    return json({});
  });
  await page.route("**/mock-*.png", (route) => route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") }));
}

test("consumer can complete upload, five-step configuration and generation", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "desktop journey; mobile has a dedicated responsive regression");
  const pageErrors: string[] = []; page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockJourney(page);
  await page.goto("/zh/studio");
  await expect(page.getByRole("heading", { name: /把真实户型/ })).toBeVisible();
  await expect(page.locator("details.step-guide-card > summary")).toContainText("把每个房间对上号");
  await expect(page.locator('.top-actions select')).toHaveValue("journey-project");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "户型.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]) });
  await expect(page.getByText(/AI 已圈出 4 个空间/)).toBeVisible();
  await page.getByRole("tab", { name: "家电家具" }).click();
  await page.getByLabel("产品名称").fill("双开门冰箱");
  await page.getByLabel("宽度毫米").fill("910"); await page.getByLabel("深度毫米").fill("720"); await page.getByLabel("高度毫米").fill("1780");
  await page.locator('.appliance-form input[type="file"]').setInputFiles({ name: "冰箱.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]) });
  await page.getByRole("button", { name: /上传并自动落位/ }).click();
  await expect(page.getByText("自动落位", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /居住需求/ }).click();
  await page.getByPlaceholder(/夫妻/).fill("夫妻与一个孩子");
  await page.getByRole("button", { name: "保存并继续选风格" }).click();
  await page.getByRole("button", { name: /风格方案/ }).click();
  await expect(page.getByLabel(/风格方向/)).toBeVisible();
  await page.getByRole("button", { name: /生成效果图/ }).click();
  await page.getByRole("button", { name: "确认户型和家具位置" }).click();
  await page.getByRole("button", { name: /生成全屋标准方案/ }).click();
  await expect(page.getByText(/本套已完成质检/)).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => page.locator(".real-results .view-card").count(), { timeout: 10_000, message: `页面错误：${pageErrors.join("；")}` }).toBe(4);
  await page.locator(".account-button").click();
  await expect(page.getByRole("heading", { name: "我的方案" })).toBeVisible();
  await expect(page.getByText("单套全屋方案")).toBeVisible();
  await expect(page.getByText("已归档方案（1）")).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("entry is a click-through gate with responsive, pausable pointer ripples", async ({ page }, testInfo) => {
  const calls: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/api/")) calls.push(request.url()); });
  await page.goto("/en");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("thoughtfully");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("link", { name: /Enter the design studio/ })).toHaveAttribute("href", "/en/studio");
  const canvas = page.locator("canvas.ripple-canvas");
  const snapshot = () => canvas.evaluate((element) => (element as HTMLCanvasElement).toDataURL());
  const before = await snapshot();
  if (testInfo.project.name === "desktop") {
    await page.mouse.move(600, 620);
    await expect.poll(snapshot).not.toBe(before);
  }
  await page.getByRole("button", { name: "Pause ripples" }).click();
  await expect(page.getByRole("button", { name: "Enable ripples" })).toHaveAttribute("aria-pressed", "true");
  const paused = await snapshot();
  await page.mouse.move(700, 650);
  expect(await snapshot()).toBe(paused);
  expect(calls).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.getByRole("button", { name: "中文", exact: true }).click();
  await expect(page).toHaveURL(/\/zh$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("慢慢发生");
});

test("English workspace preserves unsaved preferences and canonical values across language changes", async ({ page }, testInfo) => {
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  await mockJourney(page);
  await page.goto("/en/studio");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "plan.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]) });
  await expect(page.getByRole("status").filter({ hasText: /AI found 4 rooms/ })).toBeVisible();
  if (testInfo.project.name === "mobile") await page.locator(".mobile-step-nav select").selectOption("1");
  else await page.locator(".step-item").nth(1).click();
  const household = page.locator(".requirements-card input").first();
  await household.fill("Two adults and a child");
  await page.getByRole("button", { name: "中文", exact: true }).click();
  await expect(page).toHaveURL(/\/zh\/studio$/);
  await expect(page.locator(".requirements-card input").first()).toHaveValue("Two adults and a child");
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await expect(page).toHaveURL(/\/en\/studio$/);
  await expect(page.locator(".requirements-card input").first()).toHaveValue("Two adults and a child");
  await page.locator(".account-button").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".order-list b")).toContainText("CNY");
  await expect(page.locator('.account-links a').first()).toHaveAttribute("href", "/en/legal/privacy");
  const select = page.locator('.support-form select');
  await expect(select).toHaveValue("使用问题");
  await expect(select.locator("option").first()).toHaveText("Using Fangcun");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test("failed draft saving blocks language navigation without discarding input", async ({ page }, testInfo) => {
  await mockJourney(page, { failLanguageSave: true });
  await page.goto("/zh/studio");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "plan.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]) });
  await expect(page.getByText(/AI 已圈出 4 个空间/)).toBeVisible();
  if (testInfo.project.name === "mobile") await page.locator(".mobile-step-nav select").selectOption("1");
  else await page.locator(".step-item").nth(1).click();
  await page.locator(".requirements-card input").first().fill("保留我的草稿");
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("方案暂时没有保存");
  await expect(page).toHaveURL(/\/zh\/studio$/);
  await expect(page.locator(".requirements-card input").first()).toHaveValue("保留我的草稿");
});

test("English policies are translated on the server with localized navigation", async ({ page }) => {
  await page.goto("/en/legal/privacy");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("h1")).toHaveText("Privacy policy");
  await expect(page.locator('a[href="/en/legal/terms"]')).toBeVisible();
  const text = await page.locator(".legal-page").innerText();
  const policyText = text.replace("中文", "");
  expect(policyText).not.toMatch(/[\u3400-\u9fff]/);
});

test("room edit drafts cannot be discarded by language switching", async ({ page }) => {
  await mockJourney(page);
  await page.goto("/en/studio");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "plan.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]) });
  await expect(page.getByRole("status").filter({ hasText: /AI found 4 rooms/ })).toBeVisible();
  await page.locator('input[name="roomName"]').fill("Family room");
  await page.getByRole("button", { name: "中文", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Save your room changes");
  await expect(page).toHaveURL(/\/en\/studio$/);
  await expect(page.locator('input[name="roomName"]')).toHaveValue("Family room");
  await page.locator(".room-form-actions button").first().click();
  await expect(page.getByRole("status")).toContainText("Room saved.");
  await page.getByRole("button", { name: "中文", exact: true }).click();
  await expect(page).toHaveURL(/\/zh\/studio$/);
  await expect(page.locator('input[name="roomName"]')).toHaveValue("Family room");
});

test("reduced-motion preference keeps the entrance waves still", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/en");
  await expect(page.getByRole("button", { name: "Pause ripples" })).toBeEnabled();
  const canvas = page.locator(".ripple-canvas");
  const before = await canvas.evaluate((element) => (element as HTMLCanvasElement).toDataURL());
  await page.mouse.move(600, 650);
  expect(await canvas.evaluate((element) => (element as HTMLCanvasElement).toDataURL())).toBe(before);
});

test("all five English stages remain functional and display localized interface text", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "full five-stage flow is covered on desktop");
  await mockJourney(page);
  await page.goto("/en/studio");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "plan.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]) });
  await expect(page.getByRole("status").filter({ hasText: /AI found 4 rooms/ })).toBeVisible();
  const verify = async (step: number) => {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    const untranslated = await page.evaluate(() => {
      const result: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const parent = node.parentElement;
        if (!parent || parent.closest('[translate="no"], .language-switch, script, style, input, textarea') || !parent.getBoundingClientRect().height) continue;
        if (/[\u3400-\u9fff]/.test(node.textContent || "")) result.push(node.textContent!.trim());
      }
      return [...new Set(result)];
    });
    await page.screenshot({ path: `outputs/redesign-20261010/en-stage-${step}-${testInfo.project.name}.png`, fullPage: true });
    expect(untranslated, `Untranslated UI at step ${step}`).toEqual([]);
  };
  await verify(1);
  await page.locator(".step-item").nth(1).click();
  await verify(2);
  await page.locator(".requirements-card input").first().fill("Two adults");
  await page.locator(".requirements-card button").last().click();
  await expect(page.locator('.app-shell')).toHaveClass(/step-2/);
  await verify(3);
  await page.locator(".step-item").nth(3).click();
  await page.locator(".structure-lock-card button").click();
  await page.locator(".room-generate").click();
  await expect(page.locator(".real-results .view-card")).toHaveCount(4, { timeout: 10_000 });
  await verify(4);
  await page.locator(".step-item").nth(4).click();
  await verify(5);
});

test("mobile workspace has no horizontal overflow and keeps touch targets readable", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "mobile-only regression");
  await mockJourney(page); await page.goto("/zh/studio");
  const dimensions = await page.evaluate(() => ({ viewport: window.innerWidth, body: document.body.scrollWidth, document: document.documentElement.scrollWidth }));
  expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport);
  await expect(page.locator(".mobile-step-nav")).toBeVisible();
  await expect(page.locator(".top-actions .account-button")).toHaveCSS("height", "44px");
});

test("adding a missing room gives immediate local guidance and requires confirmation", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "covered once in the desktop interaction regression");
  await mockJourney(page);
  await page.goto("/zh/studio");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "户型.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]) });
  await expect(page.getByText(/AI 已圈出 4 个空间/)).toBeVisible();
  await page.getByRole("button", { name: "添加到户型" }).click();
  await expect(page.locator(".room-action-message")).toContainText("已添加“卧室 2”");
  await expect(page.getByRole("button", { name: /卧室 2 · 待确认/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "确认这个房间" })).toBeVisible();
  await expect(page.getByRole("button", { name: "房间都对了，下一步" })).toBeDisabled();
});

test("keyboard navigation, live announcements and retry keep user input", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "keyboard and live-region behavior is covered once on desktop");
  await mockJourney(page, { failFirstRequirementsSave: true });
  await page.goto("/zh/studio");

  const guide = page.locator("details.step-guide-card");
  const guideSummary = guide.locator("summary");
  await guideSummary.focus();
  await expect(guideSummary).toBeFocused();
  await guideSummary.press("Enter");
  await expect(guide).toHaveAttribute("open", "");

  await page.locator('input[type="file"]').first().setInputFiles({ name: "户型.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71]) });
  const uploadStatus = page.getByRole("status").filter({ hasText: /AI 已圈出 4 个空间/ });
  await expect(uploadStatus).toBeVisible();
  await expect(uploadStatus).toHaveAttribute("aria-live", "polite");
  await expect(uploadStatus).toHaveAttribute("aria-atomic", "true");

  const requirementsStep = page.locator(".step-item").nth(1);
  await requirementsStep.focus();
  await requirementsStep.press("Enter");
  const requirementsHeading = page.getByRole("heading", { level: 1, name: /先说清楚谁来住/ });
  await expect(requirementsHeading).toBeVisible();
  await expect(requirementsHeading).toBeFocused();

  const household = page.getByPlaceholder(/夫妻/);
  const save = page.getByRole("button", { name: "保存并继续选风格" });
  await save.focus();
  await save.press("Enter");
  const validationAlert = page.getByRole("alert").filter({ hasText: /至少填写一项居住需求/ });
  await expect(validationAlert).toBeVisible();
  await expect(validationAlert).toHaveAttribute("aria-live", "assertive");
  await expect(validationAlert).toHaveAttribute("aria-atomic", "true");
  await expect(household).toBeFocused();

  await household.fill("夫妻与一个孩子");
  await save.focus();
  await save.press("Enter");
  const saveError = page.getByRole("alert").filter({ hasText: "方案暂时没有保存，请重试。" });
  await expect(saveError).toBeVisible();
  await expect(household).toHaveValue("夫妻与一个孩子");

  await save.focus();
  await save.press("Enter");
  const styleHeading = page.getByRole("heading", { level: 1, name: /先定下整体气质/ });
  await expect(styleHeading).toBeVisible();
  await expect(styleHeading).toBeFocused();
  await expect(page.getByRole("status").filter({ hasText: /居住需求已保存/ })).toHaveAttribute("aria-live", "polite");
});
