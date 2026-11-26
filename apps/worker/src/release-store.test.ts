import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ReleaseVersion } from "@evokeeper/core";
import { JsonlReleaseStore } from "./release-store";

const dirs: string[] = [];

function tempStore(): JsonlReleaseStore {
  const dir = mkdtempSync(path.join(tmpdir(), "evokeeper-release-store-"));
  dirs.push(dir);
  return new JsonlReleaseStore(path.join(dir, "releases.jsonl"));
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeRelease(partial: Partial<ReleaseVersion> = {}): ReleaseVersion {
  return {
    version: "v2",
    candidateId: "cand-1",
    diff: JSON.stringify({ skill: "skill body", prompt: null, memory: null }),
    gateDecisionId: "eval-1",
    status: "canary",
    canaryScope: "pct:20",
    releasedAt: "2026-11-26T10:00:00Z",
    rollbackOf: null,
    ...partial,
  };
}

describe("JsonlReleaseStore", () => {
  it("空文件读取安全，append 与 get/list 正常排序", async () => {
    const store = tempStore();
    expect(await store.list()).toEqual([]);
    expect(await store.latestActive()).toBeNull();

    await store.append(makeRelease({ version: "v2", releasedAt: "2026-11-26T10:00:00Z" }));
    await store.append(makeRelease({ version: "v3", status: "full", canaryScope: null, releasedAt: "2026-11-26T12:00:00Z" }));

    const list = await store.list();
    expect(list.map((r) => r.version)).toEqual(["v3", "v2"]);
    expect((await store.get("v2"))?.candidateId).toBe("cand-1");
    expect((await store.latestActive())?.version).toBe("v3");
  });

  it("拒绝重复版本号，latestActive 忽略 rolled_back", async () => {
    const store = tempStore();
    await store.append(makeRelease({ version: "v2", status: "full", canaryScope: null, releasedAt: "2026-11-26T10:00:00Z" }));
    await expect(store.append(makeRelease({ version: "v2" }))).rejects.toThrow("重复");

    await store.append(makeRelease({ version: "v3", status: "rolled_back", releasedAt: "2026-11-26T11:00:00Z" }));
    expect((await store.latestActive())?.version).toBe("v2");
  });

  it("updateStatus 支持 canary 转 full 并清理 canaryScope", async () => {
    const store = tempStore();
    await store.append(makeRelease({ version: "v2", status: "canary", canaryScope: "pct:20" }));
    const promoted = await store.updateStatus("v2", "full");
    expect(promoted.status).toBe("full");
    expect(promoted.canaryScope).toBeNull();
  });
});
