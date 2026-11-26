import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { JudgedTrace, ReleaseVersion } from "@evokeeper/core";
import { aggregateCanaryMetrics, evaluateActiveCanaries } from "./canary-evaluator";
import { JsonlReleaseStore } from "./release-store";

const dirs: string[] = [];

function tempStore(): JsonlReleaseStore {
  const dir = mkdtempSync(path.join(tmpdir(), "evokeeper-canary-eval-"));
  dirs.push(dir);
  return new JsonlReleaseStore(path.join(dir, "releases.jsonl"));
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const CANARY_V2: ReleaseVersion = {
  version: "v2",
  candidateId: "cand-2",
  diff: JSON.stringify({ skill: "S2", prompt: null, memory: null }),
  gateDecisionId: "eval-2",
  status: "canary",
  canaryScope: "pct:20",
  releasedAt: "2026-11-26T10:00:00Z",
  rollbackOf: null,
};

function makeJudged(
  id: string,
  opts: {
    versionTag?: string;
    startedAt?: string;
    escalated?: boolean;
    reactionKind?: JudgedTrace["reactions"][number]["kind"];
  } = {}
): JudgedTrace {
  const versionTag = opts.versionTag ?? "tp-1.3+v2";
  return {
    trace: {
      id,
      repo: "alibaba/nacos",
      issueNumber: 100,
      agentVersion: "0.1.0",
      issueExcerpt: null,
      steps: [
        {
          seq: 1,
          kind: "llm",
          promptVersion: versionTag,
          model: "deepseek-v4-flash",
          inputTokens: 400,
          outputTokens: 30,
          costAmount: 0.002,
          toolSummary: null,
          startedAt: opts.startedAt ?? "2026-11-26T12:00:00Z",
          durationMs: 420,
        },
      ],
      finalActions: opts.escalated
        ? [{ kind: "escalate", reason: "low confidence" }]
        : [{ kind: "addLabels", labels: ["question"] }],
      totalCost: 0.002,
      totalTokens: 430,
      startedAt: opts.startedAt ?? "2026-11-26T12:00:00Z",
      finishedAt: "2026-11-26T12:00:01Z",
    },
    reactions: opts.reactionKind
      ? [{ kind: opts.reactionKind, occurredAt: "2026-11-26T12:05:00Z", detail: "" }]
      : [],
    verdict: opts.reactionKind ? "failure" : "success",
    judgeRuleVersion: "jrv-1.0",
    humanReviewed: false,
  };
}

describe("canary-evaluator: 灰度指标聚合与自动裁决", () => {
  it("只聚合发布时刻之后且命中对应版本标签的轨迹", () => {
    const judged = [
      makeJudged("t-old", { startedAt: "2026-11-26T08:00:00Z" }),
      makeJudged("t-other-ver", { versionTag: "tp-1.3+v20" }),
      makeJudged("t-same-sec-ms", { startedAt: "2026-11-26T10:00:00.500Z" }),
      makeJudged("t-hit-2", { escalated: true, reactionKind: "maintainer_relabel" }),
    ];

    const metrics = aggregateCanaryMetrics(CANARY_V2, judged, { minSampleSize: 2 });
    expect(metrics.sampleSize).toBe(2);
    expect(metrics.escalateRate).toBe(0.5);
    expect(metrics.humanCorrectionRate).toBe(0.5);
    expect(metrics.decision).toBe("rollback");
  });

  it("达标时 apply=true 自动转全量（promote）", async () => {
    const store = tempStore();
    await store.append(CANARY_V2);
    const judged = [makeJudged("t1"), makeJudged("t2"), makeJudged("t3")];

    const summaries = await evaluateActiveCanaries({
      releaseStore: store,
      judgedTraces: judged,
      apply: true,
      minSampleSize: 3,
    });

    expect(summaries[0]).toMatchObject({ version: "v2", decision: "promote", applied: true });
    expect((await store.get("v2"))?.status).toBe("full");
  });

  it("出现负面信号时 apply=true 自动 O(1) 回滚到上一稳定快照", async () => {
    const store = tempStore();
    await store.append({
      ...CANARY_V2,
      version: "v1",
      status: "full",
      canaryScope: null,
      releasedAt: "2026-11-25T10:00:00Z",
    });
    await store.append(CANARY_V2);

    const judged = [
      makeJudged("t1"),
      makeJudged("t2", { reactionKind: "issue_reopened" }),
      makeJudged("t3"),
    ];

    const summaries = await evaluateActiveCanaries({
      releaseStore: store,
      judgedTraces: judged,
      apply: true,
      minSampleSize: 3,
      now: "2026-11-26T15:00:00Z",
    });

    expect(summaries[0]).toMatchObject({
      version: "v2",
      decision: "rollback",
      applied: true,
      rollbackVersion: "v2-rollback",
    });
    expect((await store.get("v2"))?.status).toBe("rolled_back");
    expect((await store.get("v2-rollback"))?.rollbackOf).toBe("v2");
  });
});
