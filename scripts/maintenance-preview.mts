import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { previewNacosIssue } from "../apps/agent/src/maintenance-issue.ts";
import { NACOS_STORAGE_TYPES, previewNacosUpgrade } from "../apps/agent/src/maintenance-preview.ts";

try {
  const { values } = parseArgs({
    // pnpm exec-style 调用有时会保留一个参数分隔符。
    args: process.argv.slice(process.argv[2] === "--" ? 3 : 2),
    options: {
      from: { type: "string" },
      to: { type: "string" },
      storage: { type: "string" },
      issue: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    console.log("Nacos 3.2.0–3.2.4 升级建议预览\n用法：pnpm maintenance:preview --from=3.2.1 --to=3.2.2 --storage=postgresql");
    console.log("从原文分流：pnpm maintenance:preview --issue=issue.json（JSON 字段为 title、body）");
    console.log(`可选存储类型：${NACOS_STORAGE_TYPES.join("、")}`);
  } else if (values.issue !== undefined) {
    if (values.from !== undefined || values.to !== undefined || values.storage !== undefined) {
      throw new Error("--issue 不能和 --from、--to 或 --storage 一起使用");
    }
    const issue = JSON.parse(readFileSync(values.issue, "utf8")) as { title?: unknown; body?: unknown } | null;
    if (typeof issue?.title !== "string" || typeof issue.body !== "string") {
      throw new Error("issue JSON 必须包含字符串字段 title 和 body");
    }
    console.log(JSON.stringify(previewNacosIssue({ title: issue.title, body: issue.body }), null, 2));
  } else {
    const storage = NACOS_STORAGE_TYPES.find((value) => value === values.storage?.trim().toLowerCase());
    if (values.storage !== undefined && storage === undefined) {
      throw new Error(`--storage 需要使用以下值之一：${NACOS_STORAGE_TYPES.join("、")}`);
    }
    console.log(JSON.stringify(previewNacosUpgrade({ from: values.from, to: values.to, storage }), null, 2));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
