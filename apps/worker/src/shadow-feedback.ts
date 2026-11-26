/**
 * 影子反馈聚合与候选转化（维护建议闭环）
 *
 * 消费管理台 `/traces` 写入的 `datasets/maintenance/shadow-feedback.jsonl`，
 * 统计各规则的采纳率/驳回率；当同一规则累积 ≥ minOccurrences 条同向反馈时，
 * 生成带完整 `evidenceTraceIds` 证据链的 `ExperienceCandidate`（status=proposed），
 * 遵守 R1：绝不自动生效，仍需人工评审 + EvalGate。
 */
import type { ExperienceCandidate } from "@evokeeper/core";

export const DEFAULT_SHADOW_FEEDBACK_PATH = "datasets/maintenance/shadow-feedback.jsonl";
export const DEFAULT_SHADOW_MIN_OCCURRENCES = 3;

export interface ShadowFeedbackEntry {
  traceId: string;
  issueRef: string;
  shadowSummary: string;
  verdict: "adopt" | "reject";
  reviewedAt: string;
}

export interface RuleFeedbackStats {
  ruleId: string;
  total: number;
  adopt: number;
  reject: number;
  adoptRate: number;
}

export interface ShadowFeedbackSummary {
  total: number;
  adopt: number;
  reject: number;
  adoptRate: number;
  byRule: RuleFeedbackStats[];
}

export function parseShadowFeedbackJsonl(raw: string): ShadowFeedbackEntry[] {
  const byTrace = new Map<string, ShadowFeedbackEntry>();
  for (const line of raw.trim().split("\n")) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as Partial<ShadowFeedbackEntry>;
    if (
      typeof row.traceId !== "string" ||
      !row.traceId ||
      (row.verdict !== "adopt" && row.verdict !== "reject")
    ) {
      continue;
    }
    byTrace.set(row.traceId, {
      traceId: row.traceId,
      issueRef: typeof row.issueRef === "string" ? row.issueRef : "",
      shadowSummary: typeof row.shadowSummary === "string" ? row.shadowSummary : "",
      verdict: row.verdict,
      reviewedAt: typeof row.reviewedAt === "string" ? row.reviewedAt : "",
    });
  }
  return [...byTrace.values()];
}

export function extractGuidanceIds(shadowSummary: string): string[] {
  const match = /\bguidance=([^\s]+)/.exec(shadowSummary);
  if (!match?.[1] || match[1] === "none") return [];
  return match[1]
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0 && id !== "none");
}

function extractRoute(shadowSummary: string): string {
  return /\broute=([^\s]+)/.exec(shadowSummary)?.[1] ?? "unknown";
}

function ruleKeysForEntry(entry: ShadowFeedbackEntry): string[] {
  const ids = extractGuidanceIds(entry.shadowSummary);
  return ids.length > 0 ? ids : [`route:${extractRoute(entry.shadowSummary)}`];
}

export function summarizeShadowFeedback(
  entries: readonly ShadowFeedbackEntry[]
): ShadowFeedbackSummary {
  let adopt = 0;
  let reject = 0;
  const ruleMap = new Map<string, { adopt: number; reject: number }>();

  for (const entry of entries) {
    if (entry.verdict === "adopt") adopt++;
    else reject++;

    for (const key of ruleKeysForEntry(entry)) {
      const curr = ruleMap.get(key) ?? { adopt: 0, reject: 0 };
      if (entry.verdict === "adopt") curr.adopt++;
      else curr.reject++;
      ruleMap.set(key, curr);
    }
  }

  const total = entries.length;
  const byRule: RuleFeedbackStats[] = [...ruleMap.entries()]
    .map(([ruleId, counts]) => {
      const ruleTotal = counts.adopt + counts.reject;
      return {
        ruleId,
        total: ruleTotal,
        adopt: counts.adopt,
        reject: counts.reject,
        adoptRate: ruleTotal > 0 ? counts.adopt / ruleTotal : 0,
      };
    })
    .sort((a, b) => b.total - a.total || a.ruleId.localeCompare(b.ruleId));

  return {
    total,
    adopt,
    reject,
    adoptRate: total > 0 ? adopt / total : 0,
    byRule,
  };
}

export function feedbackToCandidates(
  entries: readonly ShadowFeedbackEntry[],
  opts: { repo?: string; minOccurrences?: number; now?: string } = {}
): ExperienceCandidate[] {
  const repo = opts.repo ?? "alibaba/nacos";
  const minOccurrences = opts.minOccurrences ?? DEFAULT_SHADOW_MIN_OCCURRENCES;
  const now = opts.now ?? new Date().toISOString();

  const grouped = new Map<string, ShadowFeedbackEntry[]>();
  for (const entry of entries) {
    for (const key of ruleKeysForEntry(entry)) {
      const groupKey = `${entry.verdict}::${key}`;
      const list = grouped.get(groupKey) ?? [];
      list.push(entry);
      grouped.set(groupKey, list);
    }
  }

  const candidates: ExperienceCandidate[] = [];
  for (const [groupKey, group] of grouped.entries()) {
    if (group.length < minOccurrences) continue;
    const sepIdx = groupKey.indexOf("::");
    const verdict = groupKey.slice(0, sepIdx) as "adopt" | "reject";
    const ruleId = groupKey.slice(sepIdx + 2);
    const evidenceTraceIds = [...new Set(group.map((g) => g.traceId))];
    if (evidenceTraceIds.length === 0) continue;

    const refs = group
      .map((g) => g.issueRef)
      .filter(Boolean)
      .slice(0, 5)
      .join(", ");
    const safeKey = ruleId.replace(/[^a-zA-Z0-9._-]+/g, "-");

    candidates.push({
      id: `shadow-${verdict}-${safeKey}`,
      type: verdict === "adopt" ? "skill" : "memory_update",
      repo,
      pattern:
        verdict === "adopt"
          ? `影子规则 ${ruleId} 连续被采纳（${group.length} 次），可晋升为正式维护技能`
          : `影子规则 ${ruleId} 连续被驳回（${group.length} 次），需收紧触发条件或补充反例`,
      content:
        verdict === "adopt"
          ? `针对规则 ${ruleId} 的处理建议已在 ${group.length} 个 issue（${refs || "线上样本"}）中被维护者采纳，可纳入技能库供分诊/回复参考。`
          : `针对规则 ${ruleId} 的影子建议被维护者驳回 ${group.length} 次（${refs || "线上样本"}），请核查误报上下文并更新规则反例。`,
      evidenceTraceIds,
      expectedSlice: `shadow-rule=${ruleId}`,
      consolidationJobId: "shadow-feedback",
      status: "proposed",
      createdAt: now,
    });
  }

  return candidates.sort((a, b) => a.id.localeCompare(b.id));
}
