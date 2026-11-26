import { describe, expect, it } from "vitest";
import {
  extractGuidanceIds,
  feedbackToCandidates,
  parseShadowFeedbackJsonl,
  summarizeShadowFeedback,
} from "./shadow-feedback";

describe("shadow-feedback: 影子反馈聚合与候选生成", () => {
  it("parseShadowFeedbackJsonl 解析并按 traceId 去重（后者覆盖前者）", () => {
    const raw = [
      JSON.stringify({
        traceId: "tr-1",
        issueRef: "alibaba/nacos#15870",
        shadowSummary: "maintenance-shadow: route=deployment status=draft guidance=nacos-3.2-cluster-embedded-derby",
        verdict: "reject",
        reviewedAt: "2026-11-26T10:00:00Z",
      }),
      JSON.stringify({
        traceId: "tr-1",
        issueRef: "alibaba/nacos#15870",
        shadowSummary: "maintenance-shadow: route=deployment status=draft guidance=nacos-3.2-cluster-embedded-derby",
        verdict: "adopt",
        reviewedAt: "2026-11-26T10:05:00Z",
      }),
      JSON.stringify({ traceId: "", verdict: "adopt" }),
    ].join("\n");

    const parsed = parseShadowFeedbackJsonl(raw);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.verdict).toBe("adopt");
    expect(extractGuidanceIds(parsed[0]?.shadowSummary ?? "")).toEqual([
      "nacos-3.2-cluster-embedded-derby",
    ]);
  });

  it("summarizeShadowFeedback 统计采纳率与按规则分组统计", () => {
    const entries = [
      {
        traceId: "t1",
        issueRef: "alibaba/nacos#15870",
        shadowSummary: "maintenance-shadow: route=deployment status=draft guidance=nacos-3.2-cluster-embedded-derby",
        verdict: "adopt" as const,
        reviewedAt: "2026-11-26T10:00:00Z",
      },
      {
        traceId: "t2",
        issueRef: "alibaba/nacos#15851",
        shadowSummary: "maintenance-shadow: route=upgrade-incident status=draft guidance=nacos-3.x-non-mysql-driver-class",
        verdict: "adopt" as const,
        reviewedAt: "2026-11-26T10:01:00Z",
      },
      {
        traceId: "t3",
        issueRef: "alibaba/nacos#16000",
        shadowSummary: "maintenance-shadow: route=deployment status=draft guidance=nacos-3.2-cluster-embedded-derby",
        verdict: "reject" as const,
        reviewedAt: "2026-11-26T10:02:00Z",
      },
    ];

    const summary = summarizeShadowFeedback(entries);
    expect(summary.total).toBe(3);
    expect(summary.adopt).toBe(2);
    expect(summary.reject).toBe(1);
    expect(summary.byRule[0]).toMatchObject({
      ruleId: "nacos-3.2-cluster-embedded-derby",
      total: 2,
      adopt: 1,
      reject: 1,
      adoptRate: 0.5,
    });
  });

  it("达到阈值才生成带证据链的 ExperienceCandidate（D2 ≥3 与 R1）", () => {
    const entries = [1, 2, 3].map((n) => ({
      traceId: `t-${n}`,
      issueRef: `alibaba/nacos#1587${n}`,
      shadowSummary:
        "maintenance-shadow: route=deployment status=draft guidance=nacos-3.2-cluster-embedded-derby",
      verdict: "adopt" as const,
      reviewedAt: "2026-11-26T10:00:00Z",
    }));

    expect(feedbackToCandidates(entries.slice(0, 2))).toEqual([]);

    const candidates = feedbackToCandidates(entries, {
      now: "2026-11-26T12:00:00Z",
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      id: "shadow-adopt-nacos-3.2-cluster-embedded-derby",
      type: "skill",
      status: "proposed",
      evidenceTraceIds: ["t-1", "t-2", "t-3"],
      consolidationJobId: "shadow-feedback",
    });
  });
});
