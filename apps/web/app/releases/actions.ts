"use server";

/**
 * 发布与影子评审控制台写动作（W7）：
 * 1. 候选经验评审：approveCandidate / rejectCandidate（proposed → approved / rejected）
 * 2. 灰度与回滚操作：promoteRelease / rollbackRelease（走 worker 状态机与 JSONL 账本）
 * 3. 影子维护建议反馈：recordShadowFeedback（将维护者采纳/驳回写入 shadow-feedback.jsonl）
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { revalidatePath } from "next/cache";
import { createRollback, JsonlCandidateStore, JsonlReleaseStore } from "@evokeeper/worker";
import { REPO_ROOT } from "@/lib/data";

const CANDIDATES_FILE = path.join(REPO_ROOT, "datasets/candidates/candidates.jsonl");
const RELEASES_FILE = path.join(REPO_ROOT, "datasets/releases/releases.jsonl");
const SHADOW_FEEDBACK_FILE = path.join(REPO_ROOT, "datasets/maintenance/shadow-feedback.jsonl");

export async function approveCandidate(id: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await new JsonlCandidateStore(CANDIDATES_FILE).updateStatus(id, "approved");
    revalidatePath("/releases");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function rejectCandidate(id: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await new JsonlCandidateStore(CANDIDATES_FILE).updateStatus(id, "rejected");
    revalidatePath("/releases");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function promoteRelease(version: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const store = new JsonlReleaseStore(RELEASES_FILE);
    const current = await store.get(version);
    if (!current) return { ok: false, error: `版本不存在：${version}` };
    if (current.status !== "canary") {
      return { ok: false, error: `仅 canary 状态可转全量（当前 ${current.status}）` };
    }
    await store.updateStatus(version, "full");
    revalidatePath("/releases");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function rollbackRelease(version: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const store = new JsonlReleaseStore(RELEASES_FILE);
    const failed = await store.get(version);
    if (!failed) return { ok: false, error: `版本不存在：${version}` };
    if (failed.status === "rolled_back") {
      return { ok: false, error: `版本 ${version} 已是回滚状态` };
    }
    const all = await store.list();
    const restoreFrom = all.find((r) => r.version !== version && r.status === "full");

    if (restoreFrom) {
      const preferred = `${version}-rollback`;
      const nextVersion = (await store.get(preferred)) ? `${preferred}-${Date.now()}` : preferred;
      const { rollback } = createRollback(failed, restoreFrom, nextVersion);
      await store.append(rollback);
    }
    await store.updateStatus(version, "rolled_back");
    revalidatePath("/releases");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function recordShadowFeedback(
  traceId: string,
  issueRef: string,
  shadowSummary: string,
  verdict: "adopt" | "reject"
): Promise<{ ok: boolean; error?: string }> {
  try {
    mkdirSync(path.dirname(SHADOW_FEEDBACK_FILE), { recursive: true });
    if (!existsSync(SHADOW_FEEDBACK_FILE)) {
      appendFileSync(SHADOW_FEEDBACK_FILE, "", "utf8");
    }
    const existing = readJsonlSafe(SHADOW_FEEDBACK_FILE);
    if (existing.some((row) => row.traceId === traceId)) {
      revalidatePath("/traces");
      return { ok: true };
    }
    appendFileSync(
      SHADOW_FEEDBACK_FILE,
      JSON.stringify({
        traceId,
        issueRef,
        shadowSummary,
        verdict,
        reviewedAt: new Date().toISOString(),
      }) + "\n",
      "utf8"
    );
    revalidatePath("/traces");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function readJsonlSafe(filePath: string): Array<{ traceId?: string }> {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  return raw
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as { traceId?: string });
}
