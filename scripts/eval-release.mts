/**
 * 经验发布与灰度流转脚本（W6 闭环出口）
 *
 * 把 `EvalGate` 与 `createRelease` / `JsonlReleaseStore` 串成一条可执行链路（R1 铁律）：
 * 1. 发布候选：
 *    pnpm eval:release -- --candidate-id=<id> --version=v2 \
 *      --baseline=datasets/eval/run-aq-base-...json --candidate=datasets/eval/run-tp15-...json \
 *      [--baseline-holdout=...] [--candidate-holdout=...] [--adversarial=1.0] \
 *      [--require-action-utility] [--canary-scope=pct:20] [--dry-run]
 * 2. 灰度裁决（promote / rollback）：
 *    pnpm eval:release -- --canary-decide=v2 --sample=35 --human-correction=0.02 \
 *      --escalate=0.10 --negatives=0 [--next-version=v2-rollback] [--dry-run]
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CanaryMetrics, ExperienceCandidate } from "../packages/core/src/index";
import { evaluateGate, type EvalRun } from "../packages/eval/src/index";
import { JsonlCandidateStore } from "../apps/worker/src/candidate-store";
import { createRelease, createRollback, decideCanary, type ReleaseDiff } from "../apps/worker/src/release";
import { JsonlReleaseStore } from "../apps/worker/src/release-store";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const argv = process.argv.slice(2);

const arg = (name: string): string | undefined =>
  argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const hasFlag = (name: string): boolean => argv.includes(`--${name}`);

function parseNonNegNumber(name: string, fallback: number): number {
  const raw = arg(name);
  if (raw === undefined) return fallback;
  const val = Number(raw);
  if (!Number.isFinite(val) || val < 0) {
    throw new Error(`参数 --${name}=${raw} 必须是非负有限数字`);
  }
  return val;
}

function loadRun(label: string, relPath: string | undefined): EvalRun | undefined {
  if (!relPath) return undefined;
  const raw = JSON.parse(readFileSync(resolve(ROOT, relPath), "utf8")) as { run?: EvalRun };
  if (!raw.run) throw new Error(`${label} 缺少 run 字段：${relPath}`);
  return raw.run;
}

export function candidateToDiff(candidate: ExperienceCandidate): ReleaseDiff {
  if (candidate.type === "skill") return { skill: candidate.content, prompt: null, memory: null };
  if (candidate.type === "prompt_patch") return { skill: null, prompt: candidate.content, memory: null };
  if (candidate.type === "memory_update") return { skill: null, prompt: null, memory: candidate.content };
  throw new Error(`tool_request 类型候选仅作缺口登记，不能直接发布：${candidate.id}`);
}

const dryRun = hasFlag("dry-run");
const candidatesFile = resolve(ROOT, arg("candidates-file") ?? "datasets/candidates/candidates.jsonl");
const releasesFile = resolve(ROOT, arg("releases-file") ?? "datasets/releases/releases.jsonl");

const canaryVersion = arg("canary-decide");
if (canaryVersion) {
  const releaseStore = new JsonlReleaseStore(releasesFile);
  const target = await releaseStore.get(canaryVersion);
  if (!target) {
    console.error(`发布版本不存在：${canaryVersion}`);
    process.exit(1);
  }
  const metrics: CanaryMetrics = {
    releaseVersion: canaryVersion,
    scope: target.canaryScope ?? "pct:20",
    sampleSize: parseNonNegNumber("sample", 0),
    humanCorrectionRate: parseNonNegNumber("human-correction", 0),
    escalateRate: parseNonNegNumber("escalate", 0),
    costPerIssue: parseNonNegNumber("cost", 0),
    p95LatencyMs: parseNonNegNumber("p95-ms", 0),
    negativeReactionCount: parseNonNegNumber("negatives", 0),
    decision: "pending",
    observedFrom: target.releasedAt,
    observedTo: new Date().toISOString(),
  };
  const decision = decideCanary(metrics);
  console.log(`== canary 裁决 (${canaryVersion}) ==`);
  console.log(`sample=${metrics.sampleSize}, correction=${metrics.humanCorrectionRate}, escalate=${metrics.escalateRate}, negatives=${metrics.negativeReactionCount}`);
  console.log(`结论: ${decision}`);

  if (!dryRun && decision === "promote") {
    if (target.status !== "canary") {
      throw new Error(`仅 canary 状态可转全量（当前 ${target.status}）`);
    }
    await releaseStore.updateStatus(canaryVersion, "full");
    console.log(`已转全量：${canaryVersion} → status=full`);
  } else if (!dryRun && decision === "rollback") {
    const all = await releaseStore.list();
    const restoreFrom = all.find((r) => r.version !== canaryVersion && r.status === "full");
    if (!restoreFrom) {
      if (target.status === "rolled_back") {
        throw new Error(`版本 ${canaryVersion} 已是回滚状态`);
      }
      await releaseStore.updateStatus(canaryVersion, "rolled_back");
      console.log(`已回滚 ${canaryVersion}（无上一稳定快照，直接回退到代码基线）`);
    } else {
      const preferred = arg("next-version") ?? `${canaryVersion}-rollback`;
      const existing = await releaseStore.get(preferred);
      const nextVersion = existing ? `${preferred}-${Date.now()}` : preferred;
      const { rollback } = createRollback(target, restoreFrom, nextVersion);
      await releaseStore.append(rollback);
      await releaseStore.updateStatus(canaryVersion, "rolled_back");
      console.log(`已 O(1) 回滚：${canaryVersion} → ${nextVersion}（恢复自 ${restoreFrom.version}）`);
    }
  }
  process.exit(0);
}

const candidateId = arg("candidate-id");
const version = arg("version");
const baselinePath = arg("baseline");
const candidatePath = arg("candidate");

if (!candidateId || !version || !baselinePath || !candidatePath) {
  console.error("用法: pnpm eval:release -- --candidate-id=<id> --version=<vN> --baseline=<path> --candidate=<path> [--dry-run]");
  process.exit(1);
}

const baseline = loadRun("baseline", baselinePath);
const candidateRun = loadRun("candidate", candidatePath);
if (!baseline || !candidateRun) {
  process.exit(1);
}

const candidateStore = new JsonlCandidateStore(candidatesFile);
const candidate = await candidateStore.get(candidateId);
if (!candidate) {
  console.error(`候选不存在：${candidateId}（路径：${candidatesFile}）`);
  process.exit(1);
}

const decision = evaluateGate({
  baseline,
  candidate: candidateRun,
  baselineHoldout: loadRun("baseline-holdout", arg("baseline-holdout")),
  candidateHoldout: loadRun("candidate-holdout", arg("candidate-holdout")),
  adversarialPassRate: arg("adversarial") !== undefined ? parseNonNegNumber("adversarial", 0) : undefined,
  modelConfigChanged: hasFlag("model-config-changed"),
  requireActionUtility: hasFlag("require-action-utility"),
});

console.log(`== eval:release 门禁裁决 (${version} ← ${candidate.id}) ==`);
for (const c of decision.checks) {
  console.log(`  ${c.passed ? "✓" : c.detail.startsWith("skipped") ? "⊘" : "✗"} ${c.rule}`);
  console.log(`     ${c.detail}`);
}
if (!decision.passed) {
  console.error("\n结果: REJECTED（R1 阻断，不生成发布记录）");
  process.exit(1);
}

const diff = candidateToDiff(candidate);
const release = createRelease({
  version,
  candidate,
  gateDecision: decision,
  diff,
  canaryScope: arg("canary-scope") ?? "pct:20",
});

if (dryRun) {
  console.log("\n[dry-run] 门禁 PASSED，拟写入发布记录：");
  console.log(JSON.stringify(release, null, 2));
  process.exit(0);
}

const releaseStore = new JsonlReleaseStore(releasesFile);
await releaseStore.append(release);
await candidateStore.updateStatus(candidate.id, "released");
console.log(`\n已创建灰度发布：${release.version}（scope=${release.canaryScope}）→ ${releasesFile}`);
