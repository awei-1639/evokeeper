/**
 * 发布版本存储（W6 闭环落盘）—— 持久化 `ReleaseVersion` 到 JSONL
 *
 * 与 `apps/web/app/releases/page.tsx` 共用同一份账本（默认 `datasets/releases/releases.jsonl`）。
 * 采用原子写入（`.tmp` + `renameSync`），避免并发或中断写坏文件。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ReleaseVersion } from "@evokeeper/core";

export const DEFAULT_RELEASES_PATH = "datasets/releases/releases.jsonl";

export interface ReleaseStore {
  append(release: ReleaseVersion): Promise<void>;
  list(): Promise<ReleaseVersion[]>;
  get(version: string): Promise<ReleaseVersion | null>;
  /** 返回最近一个有效激活版本（full 或 canary），忽略 rolled_back */
  latestActive(): Promise<ReleaseVersion | null>;
  updateStatus(version: string, status: ReleaseVersion["status"]): Promise<ReleaseVersion>;
}

export function parseReleasesJsonl(raw: string): ReleaseVersion[] {
  return raw
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as ReleaseVersion);
}

export class JsonlReleaseStore implements ReleaseStore {
  constructor(private readonly filePath: string = DEFAULT_RELEASES_PATH) {
    mkdirSync(path.dirname(filePath), { recursive: true });
  }

  private load(): ReleaseVersion[] {
    if (!existsSync(this.filePath)) return [];
    return parseReleasesJsonl(readFileSync(this.filePath, "utf8"));
  }

  private flush(releases: readonly ReleaseVersion[]): void {
    const tmp = `${this.filePath}.tmp`;
    const body = releases.map((item) => JSON.stringify(item)).join("\n");
    writeFileSync(tmp, body ? `${body}\n` : "", "utf8");
    renameSync(tmp, this.filePath);
  }

  async append(release: ReleaseVersion): Promise<void> {
    const list = this.load();
    if (list.some((item) => item.version === release.version)) {
      throw new Error(`发布版本号重复：${release.version}`);
    }
    list.push(release);
    this.flush(list);
  }

  async list(): Promise<ReleaseVersion[]> {
    return this.load()
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => b.item.releasedAt.localeCompare(a.item.releasedAt) || b.idx - a.idx)
      .map((entry) => entry.item);
  }

  async get(version: string): Promise<ReleaseVersion | null> {
    return this.load().find((item) => item.version === version) ?? null;
  }

  async latestActive(): Promise<ReleaseVersion | null> {
    const ordered = await this.list();
    return ordered.find((item) => item.status === "full" || item.status === "canary") ?? null;
  }

  async updateStatus(version: string, status: ReleaseVersion["status"]): Promise<ReleaseVersion> {
    const list = this.load();
    const idx = list.findIndex((item) => item.version === version);
    if (idx < 0) throw new Error(`发布版本不存在：${version}`);
    const current = list[idx];
    if (!current) throw new Error(`发布版本不存在：${version}`);
    const updated: ReleaseVersion = {
      ...current,
      status,
      ...(status === "full" ? { canaryScope: null } : {}),
    };
    list[idx] = updated;
    this.flush(list);
    return updated;
  }
}
