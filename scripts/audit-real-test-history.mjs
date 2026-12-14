import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Read-only inventory: historical completion is not current-release acceptance.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../方寸50套真实测试-20260901");
const rows = [];
for (const entry of await readdir(root, { withFileTypes: true })) {
  if (!entry.isDirectory() || !/^\d+-/.test(entry.name)) continue;
  const files = await readdir(path.join(root, entry.name));
  let record = null;
  let error = null;
  if (files.includes("测试记录.json")) {
    try { record = JSON.parse(await readFile(path.join(root, entry.name, "测试记录.json"), "utf8")); }
    catch (cause) { error = cause.message; }
  }
  const audits = [...(record?.fidelityAudits || []), ...(record?.consistencyAudits || [])];
  const failedAudits = audits.filter((audit) => audit.passed === false).length;
  const issues = [...(record?.issues || []), ...(record?.visualAudit?.issues || [])];
  const blockers = issues.filter((issue) => ["P0", "P1"].includes(issue.severity) && !["closed", "fixed", "resolved"].includes(issue.status)).length;
  const status = error ? "记录损坏" : !record ? "无独立测试记录" : record.no ? "早期直连生图，非全流程验收" : record.status !== "complete" ? "历史流程未完成" : failedAudits || blockers || record.visualAudit?.passed !== true ? "历史完成但需复核" : "历史通过，待当前版本回归";
  rows.push({ id: Number(entry.name.split("-")[0]), folder: entry.name, status, images: files.filter((name) => /\.png$/i.test(name) && !name.startsWith("户型图")).length, score: record?.visualAudit?.score ?? null, failedAudits, blockers, finishedAt: record?.finishedAt ?? null, error });
}
rows.sort((a, b) => a.id - b.id);
const counts = Object.fromEntries([...new Set(rows.map((row) => row.status))].map((status) => [status, rows.filter((row) => row.status === status).length]));
if (process.argv.includes("--json")) console.log(JSON.stringify({ counts, rows }, null, 2));
else {
  console.log("历史证据清单（不代表当前版本验收；图片数量不代表房间覆盖率）");
  console.log(JSON.stringify(counts));
  console.log("编号 | 状态 | PNG数量 | 总分 | 失败审查 | 待复核P0/P1");
  for (const row of rows) console.log(`${row.id} | ${row.status} | ${row.images} | ${row.score ?? "未知"} | ${row.failedAudits} | ${row.blockers}`);
}
