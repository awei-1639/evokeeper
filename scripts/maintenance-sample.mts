import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { ISSUE_ROUTING_VERSION, previewNacosIssue, type NacosIssueText } from "../apps/agent/src/maintenance-issue.ts";
import { UPGRADE_GUIDANCE_VERSION } from "../apps/agent/src/maintenance-preview.ts";

const { values } = parseArgs({
  args: process.argv.slice(process.argv[2] === "--" ? 3 : 2),
  options: { input: { type: "string" }, "as-of": { type: "string" }, deployment: { type: "boolean", default: false } },
});
if (!values.input || !values["as-of"]) {
  throw new Error("用法：pnpm maintenance:sample --input=issues.local.jsonl --as-of=2026-11-19T00:00:00+08:00");
}
const now = new Date(values["as-of"]);
if (!Number.isFinite(now.getTime())) throw new Error("--as-of 需要有效的 ISO 日期或时间");

interface SampleIssue extends NacosIssueText {
  number: number;
}

function readIssue(line: string, index: number): SampleIssue {
  const row = JSON.parse(line) as Partial<SampleIssue> | null;
  if (typeof row?.number !== "number" || !Number.isSafeInteger(row.number) || row.number <= 0 ||
      typeof row.title !== "string" || typeof row.body !== "string") {
    throw new Error(`第 ${index + 1} 行需要公开 Nacos issue 的 number、title、body 字段`);
  }
  return { number: row.number, title: row.title, body: row.body };
}

// 词面命中是人工复查入口。统计需视为样本描述，不能直接当成升级咨询标签。
const UPGRADE_MENTION = /升级|直升|升[到至]|升\s*(?=v?\d)|切(?:换)?[到至]|\bupgrad(?:e[ds]?|ing)\b|\bin[- ]place (?:move|migration)\b/i;
const REVIEW_MENTION = /迁移|换版|版本切换|更新版|跳版|滚动|\b3\.2\.[0-4]\b|\b(?:migrat(?:ion|e[ds]?|ing)|bump|roll(?:ing|out)?|version change|switch(?:ing)? version|move to|update to)\b/i;
const input = readFileSync(values.input, "utf8").trim();
if (!input) throw new Error("样本不能为空");
const issues = input.split(/\r?\n/).map(readIssue);
if (new Set(issues.map(({ number }) => number)).size !== issues.length) throw new Error("样本存在重复 issue 编号");

const rows = issues.map(({ number, title, body }) => {
  const preview = previewNacosIssue(
    { title, body },
    now,
    values.deployment ? { includeDeploymentGuidance: true } : {}
  );
  const text = `${title}\n${body}`;
  const upgradeMention = UPGRADE_MENTION.test(text);
  return {
    number,
    url: `https://github.com/alibaba/nacos/issues/${number}`,
    upgradeMention,
    reviewCandidate: upgradeMention || REVIEW_MENTION.test(text) || preview.route.startsWith("upgrade-"),
    route: preview.route,
    status: preview.status,
    reported: preview.reported,
    guidanceIds: preview.guidance.map(({ id }) => id),
  };
});

const routes: Record<string, number> = {};
for (const { route } of rows) routes[route] = (routes[route] ?? 0) + 1;
console.log(JSON.stringify({
  repo: "alibaba/nacos",
  routingVersion: ISSUE_ROUTING_VERSION,
  catalogVersion: UPGRADE_GUIDANCE_VERSION,
  asOf: now.toISOString(),
  total: rows.length,
  upgradeMentions: rows.filter(({ upgradeMention }) => upgradeMention).length,
  reviewCandidates: rows.filter(({ reviewCandidate }) => reviewCandidate).length,
  drafts: rows.filter(({ status }) => status === "draft").length,
  routes,
  rows,
}, null, 2));
