import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  ISSUE_ROUTING_VERSION,
  previewNacosIssue,
  type NacosIssuePreview,
  type NacosIssueRoute,
  type NacosIssueText,
} from "../apps/agent/src/maintenance-issue.ts";
import {
  DEPLOYMENT_GUIDANCE_VERSION,
  previewNacosUpgrade,
  UPGRADE_GUIDANCE_VERSION,
  type NacosUpgradeInput,
  type NacosUpgradePreview,
} from "../apps/agent/src/maintenance-preview.ts";

const REGRESSION_GROUPS = ["rule-source", "historical", "control"] as const;
const INDEPENDENT_GROUPS = ["new-public", "docs-derived"] as const;
const DEPLOYMENT_GROUPS = ["deployment-public", "deployment-control"] as const;
type Group = (typeof REGRESSION_GROUPS | typeof INDEPENDENT_GROUPS | typeof DEPLOYMENT_GROUPS)[number];

interface ReplayCase {
  id: string;
  group: Group;
  reported: string;
  input?: NacosUpgradeInput;
  issue?: NacosIssueText;
  asOf?: string;
  expected: {
    status: NacosUpgradePreview["status"];
    guidanceIds: string[];
    route?: NacosIssueRoute;
    reported?: NacosIssuePreview["reported"];
    nextStepIncludes?: string;
    nextStepExcludes?: string[];
  };
  rationale: string;
  sources: string[];
}

interface ReplayDataset {
  datasetVersion: string;
  asOf: string;
  cases: ReplayCase[];
}

const { values } = parseArgs({
  args: process.argv.slice(process.argv[2] === "--" ? 3 : 2),
  options: {
    version: { type: "string", default: "v2" },
    check: { type: "boolean", default: false },
  },
});
const version = values.version;
if (version !== "v1" && version !== "v2" && version !== "v3" && version !== "v4" && version !== "v5" && version !== "v6") {
  throw new Error("--version 只支持 v1 至 v6");
}
const independent = version === "v3" || version === "v4";
const isDeployment = version === "v5" || version === "v6";
const groups: readonly Group[] = isDeployment
  ? DEPLOYMENT_GROUPS
  : independent
    ? INDEPENDENT_GROUPS
    : REGRESSION_GROUPS;
const fixtureName = isDeployment
  ? `nacos-deployment-replay-${version}.json`
  : `nacos-upgrade-replay-${version}.json`;
const fixture = new URL(`../datasets/maintenance/${fixtureName}`, import.meta.url);
const dataset = JSON.parse(readFileSync(fixture, "utf8")) as ReplayDataset;
if (dataset.cases.length === 0 || new Set(dataset.cases.map(({ id }) => id)).size !== dataset.cases.length) {
  throw new Error("回放样本不能为空，case ID 必须唯一");
}

const cases = dataset.cases.map(({ id, group, reported, input, issue, asOf = dataset.asOf, expected, rationale, sources }) => {
  if (!groups.includes(group)) throw new Error(`未知样本分组：${id}`);
  if ((!input && !issue) || (input && issue)) throw new Error(`样本需要且只能提供一种输入：${id}`);
  const now = new Date(asOf);
  const routed = issue
    ? previewNacosIssue(issue, now, isDeployment ? { includeDeploymentGuidance: true } : {})
    : undefined;
  const preview = routed ?? previewNacosUpgrade(input!, now);
  const actual = {
    status: preview.status,
    guidanceIds: preview.guidance.map(({ id }) => id),
    nextStep: preview.nextStep,
    ...(routed && { route: routed.route, reported: routed.reported }),
  };
  const mismatches: string[] = [];
  if (expected.status !== actual.status) mismatches.push("status");
  if (JSON.stringify([...expected.guidanceIds].sort()) !== JSON.stringify([...actual.guidanceIds].sort())) {
    mismatches.push("guidance-ids");
  }
  if (expected.nextStepIncludes && !actual.nextStep.includes(expected.nextStepIncludes)) {
    mismatches.push("missing-next-step");
  }
  if (expected.nextStepExcludes?.some((text) => actual.nextStep.includes(text))) {
    mismatches.push("extra-next-step");
  }
  if (expected.route && actual.route !== expected.route) mismatches.push("route");
  if (expected.reported && Object.entries(expected.reported).some(([key, value]) =>
    actual.reported?.[key as keyof NacosIssuePreview["reported"]] !== value
  )) mismatches.push("reported-environment");
  return { id, group, reported, input, issue, asOf, expected, actual, mismatches, rationale, sources };
});

const summary = groups.map((group) => {
  const rows = cases.filter((row) => row.group === group);
  const matched = rows.filter((row) => row.mismatches.length === 0).length;
  const expectedPlans = rows.filter((row) => row.expected.route === "upgrade-plan");
  const expectedDrafts = rows.filter((row) => row.expected.status === "draft");
  return {
    group,
    total: rows.length,
    matched,
    mismatched: rows.length - matched,
    unexpectedDrafts: rows.filter(({ expected, actual }) => expected.status !== "draft" && actual.status === "draft").length,
    unexpectedQuestions: rows.filter(({ expected, actual }) => expected.status !== "needs-info" && actual.status === "needs-info").length,
    ...(independent && {
      expectedUpgradePlans: expectedPlans.length,
      routedUpgradePlans: expectedPlans.filter((row) => row.actual.route === "upgrade-plan").length,
      expectedDrafts: expectedDrafts.length,
      matchedDrafts: expectedDrafts.filter((row) => row.mismatches.length === 0).length,
    }),
  };
});

console.log(JSON.stringify({
  datasetVersion: dataset.datasetVersion,
  catalogVersion: isDeployment ? DEPLOYMENT_GUIDANCE_VERSION : UPGRADE_GUIDANCE_VERSION,
  ...(version !== "v1" && { routingVersion: ISSUE_ROUTING_VERSION }),
  asOf: dataset.asOf,
  summary,
  cases,
}, null, 2));

if (values.check) {
  const failures = cases.filter(({ mismatches }) => mismatches.length > 0);
  if (failures.length > 0) {
    for (const { id, mismatches } of failures) {
      console.error(`${version} ${id}: ${mismatches.join(", ")}`);
    }
    process.exitCode = 1;
  }
}
