/**
 * tp-1.5 对照评测一键脚本（v1.26 收口）
 *
 * 用法：
 *   pnpm eval:tp15 -- --dry-run         # 只检查文件与配置，打印即将执行的跑批与门禁命令
 *   pnpm eval:tp15 [--limit=260]        # 跑完 tp-1.5 评测后自动对照 aq-base 过门禁（含动作效用）
 */
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_MODEL_CONFIG, resolveModel } from "../packages/llm/src/index";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const argv = process.argv.slice(2);
const arg = (name: string): string | undefined =>
  argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");

const dryRun = argv.includes("--dry-run");
const limit = arg("limit");
const tag = arg("tag") ?? "tp15-cand";
const baselinePath = "datasets/eval/run-aq-base-dev-amd-deepseek-v4-flash-mc-1.4-v2.json";
const promptPath = "datasets/prompts/tp-1.5.txt";

if (!existsSync(resolve(ROOT, baselinePath))) {
  console.error(`缺少 aq-base 基线报告：${baselinePath}`);
  process.exit(1);
}
if (!existsSync(resolve(ROOT, promptPath))) {
  console.error(`缺少 tp-1.5 提示词文件：${promptPath}`);
  process.exit(1);
}

const baselineRaw = JSON.parse(readFileSync(resolve(ROOT, baselinePath), "utf8")) as {
  run: { id: string; modelConfig: { version: string; routing: { triage: string } }; metrics: { triageAccuracy: number } };
};
if (DEFAULT_MODEL_CONFIG.version !== baselineRaw.run.modelConfig.version) {
  console.error(
    `当前 DEFAULT_MODEL_CONFIG (${DEFAULT_MODEL_CONFIG.version}) 与 aq-base 基线 (${baselineRaw.run.modelConfig.version}) 不一致，请先用新模型重跑基线（§7.1）。`
  );
  process.exit(1);
}
const modelSlug = resolveModel("triage", DEFAULT_MODEL_CONFIG).replace(/[^a-zA-Z0-9._-]+/g, "-");
const candidateOut = `datasets/eval/run-${tag}-dev-${modelSlug}-${DEFAULT_MODEL_CONFIG.version}-v2.json`;

const evalArgs = [
  "scripts/run-eval.mts",
  `--tag=${tag}`,
  "--split=dev",
  "--ds=v2",
  `--system-prompt-file=${promptPath}`,
  "--prompt-label=tp-1.5",
  ...(limit ? [`--limit=${limit}`] : []),
];

const gateArgs = [
  "scripts/gate-check.mts",
  `--baseline=${baselinePath}`,
  `--candidate=${candidateOut}`,
  "--require-action-utility",
];

console.log("== tp-1.5 对照评测计划 ==");
console.log(`基线报告 : ${baselinePath} (acc=${(baselineRaw.run.metrics.triageAccuracy * 100).toFixed(1)}%, mc=${baselineRaw.run.modelConfig.version})`);
console.log(`候选提示 : ${promptPath}`);
console.log(`步骤 1   : tsx ${evalArgs.join(" ")}`);
console.log(`步骤 2   : tsx ${gateArgs.join(" ")}`);

if (dryRun) {
  console.log("\n[dry-run] 检查通过；去掉 --dry-run 即可真实跑批并执行门禁判定。");
  process.exit(0);
}

const tsxBin = resolve(ROOT, "node_modules/.bin/tsx");
const r1 = spawnSync(tsxBin, evalArgs, { cwd: ROOT, stdio: "inherit" });
if (r1.status !== 0) process.exit(r1.status ?? 1);

const r2 = spawnSync(tsxBin, gateArgs, { cwd: ROOT, stdio: "inherit" });
process.exit(r2.status ?? 1);
