import assert from "node:assert/strict";
import test from "node:test";
import { localizedPath, translate } from "../lib/i18n.ts";
import { money } from "../lib/catalog.ts";

test("localized paths are idempotent and keep report tokens and payment queries", () => {
  assert.equal(localizedPath("/zh/studio?payment=return&order=o1", "en"), "/en/studio?payment=return&order=o1");
  assert.equal(localizedPath("/en/share/token", "en"), "/en/share/token");
  assert.equal(localizedPath("/en", "zh"), "/zh");
});

test("domestic strings are unchanged and international amounts remain CNY", () => {
  assert.equal(translate("我的方案", "zh"), "我的方案");
  assert.match(money(1990, "en"), /CNY\s*19\.90/);
  assert.match(money(1990, "zh"), /19\.90/);
  assert.match(money(1500, "en", "USD"), /USD\s*15\.00/);
  assert.match(money(1500, "zh", "USD"), /USD\s*15\.00/);
});

test("history and geometry messages have full English templates", () => {
  assert.equal(translate("全屋效果图已保存 6 张，自动质检通过 0 张。施工前仍需核对真实尺寸。", "en"), "6 design images saved; 0 passed automated checks. Verify real dimensions before building.");
  assert.equal(translate("Living room的窗已定位到墙边，2D、3D与效果图会同步使用。", "en"), "Window added to Living room. Your plan, 3D preview and design concepts will use the same opening.");
  for (const message of ["创建方寸方案", "重新生成分享链接", "完成全屋 8 张单视角效果图", "生成中断，已保留 3 张，可从断点重试", "逐个点击并确认 4 个房间的名称和范围", "客厅的轮廓线发生交叉，请调整橙色圆点。", "暂未识别到厨房、卫生间。请先在户型图上补充或修改房间区域；本次没有消耗生成次数。"]) {
    assert.doesNotMatch(translate(message, "en"), /[\u3400-\u9fff]/, message);
  }
  assert.equal(translate("上传户型资料包：我的户型.png", "en"), "Floor plan files uploaded: 我的户型.png");
});

test("studio onboarding and recovery remain readable in English and unchanged in Chinese", () => {
  for (const message of ["准备一张清晰户型图", "先上传图纸，再识别和核对房间；不需要提前填写所有信息。", "图纸只用于你的项目，不会自动公开分享", "每次专注一步，按提示保存后再继续。", "正在处理…", "有修改待保存", "登录后继续你的项目", "暂时无法打开工作台", "使用原来的邮箱登录，即可继续查看已保存的项目。", "已保存的项目不会因为连接失败而被清除，请重试。", "登录并继续", "重新尝试"]) {
    assert.doesNotMatch(translate(message, "en"), /[\u3400-\u9fff]/, message);
    assert.equal(translate(message, "zh"), message);
  }
});

test("recognition recovery has complete English copy without exposing provider diagnostics", () => {
  for (const message of ["自动识别服务暂未就绪。资料已经保存，可以先手动添加房间。", "这次未能识别出可靠房间。资料和已有标注已保留，请换清晰图纸、稍后重试或手动标注。", "识别期间项目已更新，本次结果未覆盖新内容。请刷新项目后核对，再决定是否重新识别。", "这个项目正在识别房间，请稍后查看或重试。已有标注仍然保留。", "方案正在生成，请等待任务结束后再修改户型。"]) {
    assert.doesNotMatch(translate(message, "en"), /[\u3400-\u9fff]/, message);
    assert.equal(translate(message, "zh"), message);
  }
});

test("recognition usage protection is localized without promising a cash spending cap", () => {
  for (const message of ["识别次数保护尚未就绪，可以先手动添加房间。", "暂时无法确认识别请求，请刷新项目后再试。", "自动识别暂时暂停，文件和标注已保留，可以手动继续。", "今天的户型识别次数已达保护上限。文件和标注仍然保留，可以手动继续；请在次数重置后再试。"]) {
    assert.doesNotMatch(translate(message, "en"), /[\u3400-\u9fff]/, message);
    assert.equal(translate(message, "zh"), message);
  }
});

test("generation observation errors are localized without claiming the paid job failed", () => {
  for (const message of ["正在重新连接生成进度，请勿重复提交。", "请重新登录后查看生成进度；这不代表任务失败，请勿重复提交。", "暂时无法访问这个项目的进度。请核对账户和项目，不要重复提交生成。", "本套生成已完成", "生成暂时暂停，已保存进度仍然保留，请勿重复提交。", "生成用量保护暂不可用，方案仍然保留；本次没有消耗生成额度，请稍后再试。"]) {
    assert.doesNotMatch(translate(message, "en"), /[\u3400-\u9fff]/, message);
    assert.equal(translate(message, "zh"), message);
  }
});
