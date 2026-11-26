import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLlm, createMockTransport } from "@evokeeper/llm";
import type { ReleaseVersion } from "@evokeeper/core";
import {
  createReleaseAwareHandle,
  matchesReleaseScope,
  resolveReleaseDeps,
  selectActiveRelease,
} from "./release-loader";
import type { IssueEvent } from "./index";

const dirs: string[] = [];

function tempReleasesFile(items: readonly ReleaseVersion[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), "evokeeper-release-loader-"));
  dirs.push(dir);
  const file = path.join(dir, "releases.jsonl");
  writeFileSync(file, items.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
  return file;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const EVENT: IssueEvent = {
  repo: "alibaba/nacos",
  issueNumber: 16200,
  title: "启动报错",
  body: "配置问题",
};

describe("release-loader: 线上快照加载与灰度路由", () => {
  it("selectActiveRelease 忽略 rolled_back 并取最新有效版本", () => {
    const v2: ReleaseVersion = {
      version: "v2",
      candidateId: "c1",
      diff: JSON.stringify({ skill: "S1", prompt: null, memory: null }),
      gateDecisionId: "g1",
      status: "full",
      canaryScope: null,
      releasedAt: "2026-11-26T10:00:00Z",
      rollbackOf: null,
    };
    const v3: ReleaseVersion = {
      ...v2,
      version: "v3",
      status: "rolled_back",
      releasedAt: "2026-11-26T11:00:00Z",
    };
    expect(selectActiveRelease([v2, v3])?.version).toBe("v2");
  });

  it("matchesReleaseScope 正确判断 full / pct / repo / rolled_back", () => {
    const base: ReleaseVersion = {
      version: "v2",
      candidateId: "c1",
      diff: "{}",
      gateDecisionId: "g1",
      status: "canary",
      canaryScope: "pct:20",
      releasedAt: "2026-11-26T10:00:00Z",
      rollbackOf: null,
    };
    expect(matchesReleaseScope(base, EVENT, () => 10)).toBe(true);
    expect(matchesReleaseScope(base, EVENT, () => 25)).toBe(false);
    expect(matchesReleaseScope({ ...base, canaryScope: "repo:alibaba/nacos" }, EVENT)).toBe(true);
    expect(matchesReleaseScope({ ...base, canaryScope: "repo:other/repo" }, EVENT)).toBe(false);
    expect(matchesReleaseScope({ ...base, status: "rolled_back" }, EVENT, () => 0)).toBe(false);
  });

  it("resolveReleaseDeps 注入 skill/prompt 并写入版本号（R3）", () => {
    const release: ReleaseVersion = {
      version: "v4",
      candidateId: "c4",
      diff: JSON.stringify({ skill: "先检查端口", prompt: "CUSTOM_PROMPT", memory: "3.2.2需tenant_id" }),
      gateDecisionId: "g4",
      status: "full",
      canaryScope: null,
      releasedAt: "2026-11-26T12:00:00Z",
      rollbackOf: null,
    };
    const { deps, appliedVersion } = resolveReleaseDeps(release, EVENT);
    expect(appliedVersion).toBe("v4");
    expect(deps.skills).toEqual(["先检查端口", "[memory] 3.2.2需tenant_id"]);
    expect(deps.systemPrompt).toBe("CUSTOM_PROMPT");
    expect(deps.promptVersionLabel).toContain("+v4");
  });

  it("createReleaseAwareHandle 读 releases.jsonl 并把版本留痕到 TraceStep", async () => {
    const file = tempReleasesFile([
      {
        version: "v5",
        candidateId: "c5",
        diff: JSON.stringify({ skill: "经验规则A", prompt: null, memory: null }),
        gateDecisionId: "g5",
        status: "full",
        canaryScope: null,
        releasedAt: "2026-11-26T12:00:00Z",
        rollbackOf: null,
      },
    ]);

    let seenUser = "";
    const llm = createLlm({
      transport: createMockTransport({
        chat: ({ user }) => {
          seenUser = user;
          return {
            content: JSON.stringify({ labels: ["question"], rationale: "命中经验", confidence: 0.9 }),
            inputTokens: 500,
            outputTokens: 40,
            cachedInputTokens: 0,
          };
        },
      }),
    });

    const handle = createReleaseAwareHandle({ releasesPath: file });
    const res = await handle(EVENT, { llm });
    expect(seenUser).toContain("经验规则A");
    expect(res.steps[0]?.promptVersion).toContain("+v5");
  });
});
