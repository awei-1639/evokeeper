/**
 * 维护建议影子反馈汇总与候选转化脚本（P1.1）
 *
 * 用法：
 *   pnpm maintenance:feedback                       # 汇总采纳率与各规则表现（只读）
 *   pnpm maintenance:feedback -- --emit-candidates  # 达到阈值(≥3)的反馈写入 candidates.jsonl
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JsonlCandidateStore } from "../apps/worker/src/candidate-store";
import {
  DEFAULT_SHADOW_FEEDBACK_PATH,
  DEFAULT_SHADOW_MIN_OCCURRENCES,
  feedbackToCandidates,
  parseShadowFeedbackJsonl,
  summarizeShadowFeedback,
} from "../apps/worker/src/shadow-feedback";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const argv = process.argv.slice(2);
const arg = (name: string): string | undefined =>
  argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");

const inputPath = resolve(ROOT, arg("input") ?? DEFAULT_SHADOW_FEEDBACK_PATH);
const candidatesPath = resolve(ROOT, arg("candidates") ?? "datasets/candidates/candidates.jsonl");
const emitCandidates = argv.includes("--emit-candidates");
const minOcc = arg("min") ? Number(arg("min")) : DEFAULT_SHADOW_MIN_OCCURRENCES;
if (!Number.isSafeInteger(minOcc) || minOcc <= 0) {
  throw new Error("--min 必须是正整数");
}

const entries = existsSync(inputPath)
  ? parseShadowFeedbackJsonl(readFileSync(inputPath, "utf8"))
  : [];
const summary = summarizeShadowFeedback(entries);
const candidates = feedbackToCandidates(entries, { minOccurrences: minOcc });

let emitted = 0;
if (emitCandidates && candidates.length > 0) {
  const store = new JsonlCandidateStore(candidatesPath);
  for (const cand of candidates) {
    if (!(await store.get(cand.id))) {
      await store.append(cand);
      emitted++;
    }
  }
}

console.log(
  JSON.stringify(
    {
      inputPath,
      summary,
      candidateDrafts: candidates.length,
      emitted,
      candidates,
    },
    null,
    2
  )
);
