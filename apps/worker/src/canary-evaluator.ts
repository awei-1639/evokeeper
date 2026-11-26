/**
 * 灰度指标聚合与自动裁决（W6 闭环自动化）—— 配合 `scan-daily` 运行
 *
 * 从 `JudgedTrace[]` 中按 `promptVersion`（匹配 `+${release.version}` 尾缀）筛选命中的
 * 灰度样本，计算 `CanaryMetrics` 并调用 `decideCanary()`；当启用 `apply: true` 时自动
 * 执行 `promote`（转全量）或 `createRollback`（O(1) 回滚到上一稳定快照）。
 */
import type { CanaryMetrics, JudgedTrace, ReleaseVersion } from "@evokeeper/core";
import { createRollback, decideCanary } from "./release";
import type { ReleaseStore } from "./release-store";

export interface CanaryEvalSummary {
  version: string;
  metrics: CanaryMetrics;
  decision: "promote" | "rollback" | "pending";
  applied: boolean;
  rollbackVersion?: string;
}

function matchesReleaseVersion(trace: JudgedTrace["trace"], version: string): boolean {
  const suffix = `+${version}`;
  return trace.steps.some(
    (step) => typeof step.promptVersion === "string" && step.promptVersion.endsWith(suffix)
  );
}

function percentile95(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return sorted[idx] ?? 0;
}

export function aggregateCanaryMetrics(
  release: ReleaseVersion,
  judgedTraces: readonly JudgedTrace[],
  opts: { minSampleSize?: number; now?: string } = {}
): CanaryMetrics {
  const now = opts.now ?? new Date().toISOString();
  const releasedAtMs = Date.parse(release.releasedAt);
  const matched = judgedTraces.filter(
    (j) =>
      Date.parse(j.trace.startedAt) >= releasedAtMs &&
      matchesReleaseVersion(j.trace, release.version)
  );
  const sampleSize = matched.length;

  let correctionCount = 0;
  let escalateCount = 0;
  let negativeReactionCount = 0;
  let totalCost = 0;
  const latencies: number[] = [];

  for (const item of matched) {
    totalCost += item.trace.totalCost;
    latencies.push(item.trace.steps.reduce((sum, s) => sum + s.durationMs, 0));

    if (item.trace.finalActions.some((a) => a.kind === "escalate")) {
      escalateCount++;
    }
    const hasCorrection = item.reactions.some(
      (r) => r.kind === "maintainer_relabel" || r.kind === "maintainer_correction_comment"
    );
    if (hasCorrection) correctionCount++;

    const hasNegative = item.reactions.some(
      (r) => r.kind === "issue_reopened" || r.kind === "author_followup_unsatisfied"
    );
    if (hasNegative) negativeReactionCount++;
  }

  const denom = Math.max(1, sampleSize);
  const metrics: CanaryMetrics = {
    releaseVersion: release.version,
    scope: release.canaryScope ?? "pct:20",
    sampleSize,
    humanCorrectionRate: correctionCount / denom,
    escalateRate: escalateCount / denom,
    costPerIssue: sampleSize > 0 ? totalCost / sampleSize : 0,
    p95LatencyMs: percentile95(latencies),
    negativeReactionCount,
    decision: "pending",
    observedFrom: release.releasedAt,
    observedTo: now,
  };
  return {
    ...metrics,
    decision: decideCanary(metrics, { minSampleSize: opts.minSampleSize }),
  };
}

export async function evaluateActiveCanaries(opts: {
  releaseStore: ReleaseStore;
  judgedTraces: readonly JudgedTrace[];
  apply?: boolean;
  minSampleSize?: number;
  now?: string;
}): Promise<CanaryEvalSummary[]> {
  const all = await opts.releaseStore.list();
  const canaries = all.filter((r) => r.status === "canary");
  const results: CanaryEvalSummary[] = [];

  for (const release of canaries) {
    const metrics = aggregateCanaryMetrics(release, opts.judgedTraces, {
      minSampleSize: opts.minSampleSize,
      now: opts.now,
    });
    const decision = metrics.decision;
    let applied = false;
    let rollbackVersion: string | undefined;

    if (opts.apply && decision === "promote") {
      await opts.releaseStore.updateStatus(release.version, "full");
      applied = true;
    } else if (opts.apply && decision === "rollback") {
      const latestAll = await opts.releaseStore.list();
      const restoreFrom = latestAll.find((r) => r.version !== release.version && r.status === "full");
      if (restoreFrom) {
        const preferred = `${release.version}-rollback`;
        const nextVersion = (await opts.releaseStore.get(preferred))
          ? `${preferred}-${Date.now()}`
          : preferred;
        const { rollback } = createRollback(release, restoreFrom, nextVersion, opts.now);
        await opts.releaseStore.append(rollback);
        rollbackVersion = nextVersion;
      }
      await opts.releaseStore.updateStatus(release.version, "rolled_back");
      applied = true;
    }

    results.push({
      version: release.version,
      metrics,
      decision,
      applied,
      ...(rollbackVersion ? { rollbackVersion } : {}),
    });
  }

  return results;
}
