#!/usr/bin/env node

import { pathToFileURL } from "node:url";

export const retiredRealTestRunnerGuidance = [
  "旧的真实户型批量脚本已停用，未发起识别、生图或文件写入。",
  "请改用以下受控流程：",
  "1. node scripts/prepare-real-regression.mjs <case.json>",
  "2. 在页面核对房间、尺寸和门窗，或应用已经审阅的校准文件。",
  "3. node scripts/run-reviewed-project.mjs <local-run.json> 先执行只读门禁检查。",
  "4. 只有人工确认且额度可用时，才显式添加 --generate。",
].join("\n");

export function stopRetiredRealTestRunner(output = process.stderr) {
  output.write(`${retiredRealTestRunnerGuidance}\n`);
  return 64;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = stopRetiredRealTestRunner();
}
