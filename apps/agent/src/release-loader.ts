/**
 * 线上经验快照加载器（W6 闭环回流）—— 将已过门禁的 `ReleaseVersion.diff`
 * 按灰度范围（`full` / `pct:N` / `repo:owner/name`）注入分诊执行器。
 *
 * 纪律：
 * - 只读 `datasets/releases/releases.jsonl`（缺失或无有效发布时无副作用降级到基线）；
 * - `rolled_back` 永不生效；
 * - 命中发布版本时必须将 `promptVersionLabel` 标为 `${TRIAGE_PROMPT_VERSION}+${release.version}`，
 *   确保 R3 轨迹可精确归因到具体经验版本与回滚。
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReleaseVersion } from "@evokeeper/core";
import {
  TRIAGE_PROMPT_VERSION,
  handleIssueEvent,
  type HandleIssueEventDeps,
  type HandleResult,
  type IssueEvent,
} from "./index";

export const DEFAULT_RELEASES_PATH = "datasets/releases/releases.jsonl";

interface ParsedReleaseDiff {
  skill: string | null;
  prompt: string | null;
  memory: string | null;
}

export function loadReleasesFromJsonl(filePath: string): ReleaseVersion[] {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  return raw
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as ReleaseVersion);
}

export function selectActiveRelease(releases: readonly ReleaseVersion[]): ReleaseVersion | null {
  const ordered = releases
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => b.item.releasedAt.localeCompare(a.item.releasedAt) || b.idx - a.idx)
    .map((entry) => entry.item);
  return ordered.find((item) => item.status === "full" || item.status === "canary") ?? null;
}

/** 确定性分桶（0–99），同一 repo+issueNumber 稳定命中同一灰度区间 */
export function deterministicBucket(repo: string, issueNumber: number): number {
  let hash = 2166136261;
  const key = `${repo.toLowerCase()}#${issueNumber}`;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 100;
}

export function matchesReleaseScope(
  release: ReleaseVersion,
  event: Pick<IssueEvent, "repo" | "issueNumber">,
  bucketFn: (repo: string, issueNumber: number) => number = deterministicBucket
): boolean {
  if (release.status === "rolled_back") return false;
  if (release.status === "full") return true;

  const scope = release.canaryScope?.trim() ?? "";
  if (!scope) return false;
  if (scope.startsWith("pct:")) {
    const pct = Number(scope.slice(4));
    return Number.isFinite(pct) && pct > 0 && bucketFn(event.repo, event.issueNumber) < pct;
  }
  if (scope.startsWith("repo:")) {
    return scope.slice(5).toLowerCase() === event.repo.toLowerCase();
  }
  return false;
}

function parseDiff(diffJson: string): ParsedReleaseDiff | null {
  try {
    const parsed = JSON.parse(diffJson) as Partial<ParsedReleaseDiff>;
    return {
      skill: typeof parsed.skill === "string" && parsed.skill.trim() ? parsed.skill : null,
      prompt: typeof parsed.prompt === "string" && parsed.prompt.trim() ? parsed.prompt : null,
      memory: typeof parsed.memory === "string" && parsed.memory.trim() ? parsed.memory : null,
    };
  } catch {
    return null;
  }
}

export function resolveReleaseDeps(
  release: ReleaseVersion,
  event: Pick<IssueEvent, "repo" | "issueNumber">,
  baseDeps: HandleIssueEventDeps = {},
  bucketFn: (repo: string, issueNumber: number) => number = deterministicBucket
): { deps: HandleIssueEventDeps; appliedVersion: string | null } {
  if (!matchesReleaseScope(release, event, bucketFn)) {
    return { deps: baseDeps, appliedVersion: null };
  }
  const diff = parseDiff(release.diff);
  if (!diff) return { deps: baseDeps, appliedVersion: null };

  const injectedSkills = [
    ...(baseDeps.skills ?? []),
    ...(diff.skill ? [diff.skill] : []),
    ...(diff.memory ? [`[memory] ${diff.memory}`] : []),
  ];

  const deps: HandleIssueEventDeps = {
    ...baseDeps,
    ...(injectedSkills.length > 0 ? { skills: injectedSkills } : {}),
    ...(diff.prompt && !baseDeps.systemPrompt ? { systemPrompt: diff.prompt } : {}),
    promptVersionLabel:
      baseDeps.promptVersionLabel ?? `${TRIAGE_PROMPT_VERSION}+${release.version}`,
  };
  return { deps, appliedVersion: release.version };
}

export interface ReleaseAwareOptions {
  releasesPath?: string;
  handle?: (event: IssueEvent, deps?: HandleIssueEventDeps) => Promise<HandleResult>;
  bucketFn?: (repo: string, issueNumber: number) => number;
  log?: (msg: string) => void;
}

export function createReleaseAwareHandle(
  options: ReleaseAwareOptions = {}
): (event: IssueEvent, deps?: HandleIssueEventDeps) => Promise<HandleResult> {
  const baseHandle = options.handle ?? handleIssueEvent;
  const releasesPath = resolve(process.cwd(), options.releasesPath ?? DEFAULT_RELEASES_PATH);
  const log = options.log ?? (() => {});

  return async (event, deps = {}) => {
    let effectiveDeps = deps;
    try {
      const releases = loadReleasesFromJsonl(releasesPath);
      const active = selectActiveRelease(releases);
      if (active) {
        const resolved = resolveReleaseDeps(active, event, deps, options.bucketFn);
        effectiveDeps = resolved.deps;
        if (resolved.appliedVersion) {
          log(`[release] #${event.issueNumber} 命中经验快照 ${resolved.appliedVersion}（${active.status}）`);
        }
      }
    } catch (err) {
      log(`[release] 加载发布快照失败，降级使用基线：${String(err)}`);
    }
    return baseHandle(event, effectiveDeps);
  };
}
