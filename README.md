# EvoKeeper

EvoKeeper 是一个 GitHub Issue 维护助手。它通过 GitHub App 接收事件，为 Issue 打标签、给出带引用的技术回答，或将需要判断的问题转给维护者。目前以 `alibaba/nacos` 的历史 Issue 做分诊评测，并针对 Nacos 3.2 升级和部署排障提供维护建议预览。

项目的核心是**经验 CI/CD**。系统记录每次决策、模型成本和版本，从维护者纠正和用户反馈中离线归纳候选经验，经人工审核和评测门禁后再灰度发布。发布账本记录生效版本，支持转全量和回滚。

## 快速开始

需要 Node.js 22+ 和 pnpm 9（仓库声明 `pnpm@9.15.0`）。在仓库根目录运行以下命令。安装完成后的三个示例均可离线执行，无需模型密钥、GitHub 凭据或 Docker。

```bash
pnpm install

# 查看真实 Issue 的分诊提示词装配
pnpm triage:dryrun --limit 1

# 预览 Nacos 升级前检查清单
pnpm maintenance:preview --from=3.2.1 --to=3.2.2 --storage=postgresql

# 回放 Nacos 3.2 部署排障回归集
pnpm --silent maintenance:replay --version=v5
```

可以把 Issue 标题和正文保存为包含字符串字段 `title`、`body` 的 JSON，再运行 `pnpm maintenance:preview --issue=issue.json` 查看分流和升级建议。建议会给出适用条件、来源和复核日期。关键字段缺失时会提示补充，证据超出适用范围或到期时会交由维护者核对。 [维护者工作流](docs/maintenance-workflow.md)

## 启动服务

- **管理台**运行 `pnpm --filter @evokeeper/web dev`，打开 <http://127.0.0.1:3000>。可查看评测、轨迹和影子建议，记录采纳或驳回，审核候选，并操作灰度版本。
- **GitHub Webhook**先将 [`.env.example`](.env.example) 复制为 `.env.local`，填入模型通道配置、GitHub App 凭据和 `GITHUB_WEBHOOK_SECRET`，再从仓库根运行 `node scripts/dev-webhook.mjs`。入口为 `http://127.0.0.1:8787/webhook`，健康检查为 `/healthz`。默认分诊模型 `amd/deepseek-v4-flash` 需要支持该别名的 `DEEPSEEK_BASE_URL` 及对应密钥。 [GitHub App 配置指引](docs/github-app-setup.md) · [模型路由](packages/llm/src/config.ts)
- **存储与观测**的默认启动路径使用内存 Inbox 和 JSONL 轨迹、审计、发布账本。代码提供 Postgres/pgvector、BullMQ 和 Langfuse 适配器，可按需接入。 [基础设施配置](infra/docker-compose.yml)

Nacos 维护建议在 Webhook 中以**影子模式**运行。升级和部署排障建议写入轨迹供审阅，公开标签和评论继续由分诊、问答及动作网关决定。

## 从反馈到发布

1. **收集反馈。** `pnpm scan:daily` 使用 `.env.local` 中的 `GITHUB_TOKEN` 抓取 GitHub 反应并判别轨迹。维护者可在管理台的轨迹页直接记录影子建议反馈。
2. **整理候选。** Worker 聚类并归纳有明确信号的轨迹。`pnpm maintenance:feedback` 汇总影子反馈，传入 `--emit-candidates` 可将符合阈值的反馈转为待审核候选。
3. **评测和审核。** `pnpm eval:run` 生成分诊报告。基线与候选使用相同数据集版本和模型配置，分别运行 dev 和冻结的 holdout。`pnpm eval:gate` 检查 dev 改善及配对置信区间、holdout 回退和成本，并支持对抗检查和可选的动作质量效用检查。
4. **灰度和回滚。** `pnpm eval:release` 对已审核的候选重跑门禁判定，通过后写入灰度发布账本，`--dry-run` 可预览裁决。Agent 按灰度范围加载经验快照。管理台支持转全量和回滚，`pnpm scan:daily` 可汇总灰度指标，加入 `--apply-canary` 才会写入灰度裁决。

历史 v1 分诊 holdout 为 **25/40（62.5%）**，对应当时的 `mc-1.0` 模型配置。Nacos 部署排障 v5 回归 **6/6** 符合预期，覆盖三条公开 Issue 和三条对照样本。实际生效的经验版本以部署侧发布账本为准。 [分诊 holdout 报告](datasets/eval/run-final-holdout-holdout-deepseek-v4-flash-mc-1.0-v1.json) · [部署排障回放报告](datasets/eval/run-maintenance-deployment-replay-v5.json)

## 代码入口

- [`apps/agent`](apps/agent/) 接收 GitHub 事件、执行分诊和检索问答、加载经验快照和记录轨迹。
- [`apps/worker`](apps/worker/) 收集反应信号、判别轨迹、归纳经验，并执行影子回放和灰度裁决。
- [`apps/web`](apps/web/) 是 Next.js 管理台，负责查看运行数据、人工审核和发布操作。
- [`packages`](packages/) 包含领域类型、记忆存储、评测门禁、动作网关和模型路由。
- [`scripts`](scripts/) 提供回放、评测、标注和部署辅助工具，[`datasets`](datasets/) 保存样本及评测报告。

维护评测集时，可用 `node scripts/annotate.mjs` 打开浏览器标注工具，用 `node scripts/kappa.mjs` 检查标注一致性。 [标注规范](docs/annotation-guideline.md)

项目约定，**任何候选经验都要经过评测才能生效**。Agent 动作白名单仅包含打标签、评论和转人工。每次处理都保留轨迹，记录模型、版本及成本以便审计。

本地检查与 CI 一致，可运行 `pnpm typecheck`、`pnpm typecheck:scripts` 和 `pnpm test`。 [CI 配置](.github/workflows/ci.yml) · [系统设计](docs/design.md) · [项目计划书](docs/项目计划书.md)
