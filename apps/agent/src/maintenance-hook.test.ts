import { describe, expect, it, vi } from "vitest";
import { createLlm, createMockTransport } from "@evokeeper/llm";
import { createMaintenanceShadowHandle } from "./maintenance-hook";
import { ISSUE_ROUTING_VERSION } from "./maintenance-issue";
import { UPGRADE_GUIDANCE_VERSION } from "./maintenance-preview";
import type { IssueEvent } from "./index";

const FIXED_NOW = () => new Date("2026-11-18T12:00:00Z");

function mockTriageLlm() {
  return createLlm({
    transport: createMockTransport({
      chat: () => ({
        content: JSON.stringify({
          labels: ["question"],
          rationale: "用户咨询升级前注意事项",
          confidence: 0.9,
        }),
        inputTokens: 800,
        outputTokens: 60,
        cachedInputTokens: 0,
      }),
    }),
  });
}

const NACOS_EVENT: IssueEvent = {
  repo: "alibaba/nacos",
  issueNumber: 16100,
  title: "计划从 Nacos 3.2.1 升级到 3.2.2，需要注意什么？",
  body: "当前存储类型：PostgreSQL",
};

describe("createMaintenanceShadowHandle: 影子模式集成", () => {
  it("命中目标仓库时生成影子建议并留痕，且不篡改原有动作（R1/R2/R3）", async () => {
    const logs: string[] = [];
    const captured: string[] = [];
    const handle = createMaintenanceShadowHandle({
      now: FIXED_NOW,
      log: (msg) => logs.push(msg),
      onShadowPreview: (_ev, preview) => captured.push(preview.status),
    });

    const result = await handle(NACOS_EVENT, { llm: mockTriageLlm() });

    expect(result.actions).toEqual([{ kind: "addLabels", labels: ["question"] }]);
    expect(result.maintenanceShadow).toMatchObject({
      route: "upgrade-plan",
      status: "draft",
      reported: { from: "3.2.1", to: "3.2.2", storage: "postgresql" },
    });
    expect(captured).toEqual(["draft"]);
    expect(logs.some((line) => line.includes("route=upgrade-plan"))).toBe(true);

    const shadowStep = result.steps.find((s) => s.model === "rule-engine");
    expect(shadowStep).toMatchObject({
      seq: 2,
      kind: "tool",
      costAmount: 0,
      promptVersion: `${ISSUE_ROUTING_VERSION}+${UPGRADE_GUIDANCE_VERSION}`,
    });
    expect(shadowStep?.toolSummary).toContain("nacos-3.2.2-postgresql-tenant-id");
  });

  it("非目标仓库跳过影子预览，不产生额外 TraceStep", async () => {
    const handle = createMaintenanceShadowHandle({ now: FIXED_NOW });
    const result = await handle(
      { ...NACOS_EVENT, repo: "other/repo" },
      { llm: mockTriageLlm() }
    );

    expect(result.maintenanceShadow).toBeUndefined();
    expect(result.steps).toHaveLength(1);
  });

  it("支持组合下游 handler（如 qa-hook），影子回调异常不阻断主链路", async () => {
    const baseHandle = vi.fn(async (ev: IssueEvent) => ({
      actions: [{ kind: "addLabels" as const, labels: ["question" as const] }],
      steps: [
        {
          seq: 1,
          kind: "llm" as const,
          promptVersion: "tp-1.2",
          model: "deepseek-v4-flash",
          inputTokens: 100,
          outputTokens: 20,
          costAmount: 0.001,
          toolSummary: null,
          startedAt: "2026-11-18T12:00:00Z",
          durationMs: 10,
        },
      ],
      triage: { labels: ["question" as const], rationale: "ok", confidence: 0.9 },
      escalated: false,
    }));

    const handle = createMaintenanceShadowHandle({
      handle: baseHandle,
      now: FIXED_NOW,
      onShadowPreview: () => {
        throw new Error("callback boom");
      },
    });

    const result = await handle(NACOS_EVENT);
    expect(baseHandle).toHaveBeenCalledOnce();
    expect(result.actions).toHaveLength(1);
    expect(result.escalated).toBe(false);
    expect(result.steps).toHaveLength(2);
  });

  it("影子模式自动开启部署排障诊断（不改变动作）", async () => {
    const handle = createMaintenanceShadowHandle({ now: () => new Date("2026-11-26T12:00:00Z") });
    const result = await handle(
      {
        repo: "alibaba/nacos",
        issueNumber: 15870,
        title: "[migrate] config_info namespace migrate pre check failed",
        body: "nacos3.2.4集群启动，用derby库报错",
      },
      { llm: mockTriageLlm() }
    );
    expect(result.actions).toEqual([{ kind: "addLabels", labels: ["question"] }]);
    expect(result.maintenanceShadow?.status).toBe("draft");
    expect(result.maintenanceShadow?.guidance.map((g) => g.id)).toContain(
      "nacos-3.2-cluster-embedded-derby"
    );
  });
});
