/**
 * 维护建议影子钩子（只读影子模式）—— docs/maintenance-workflow.md
 *
 * 挂在 handleIssueEvent / createQaAwareHandle 之后（组合而非侵入）：
 * - 在影子模式下对目标仓库的 issue 运行 `previewNacosIssue`（零 LLM 成本）；
 * - 遵守 R1/R2：绝不修改 `result.actions`（不自动发评论、不改标签）；
 * - 遵守 R3：产出 `kind: "tool"` 的 `TraceStep`，记录规则版本与命中摘要；
 * - 影子预览异常绝不阻断分诊主链路。
 */
import type { TraceStep } from "@evokeeper/core";
import {
  handleIssueEvent,
  type HandleIssueEventDeps,
  type HandleResult,
  type IssueEvent,
} from "./index";
import { previewNacosIssue, type NacosIssuePreview } from "./maintenance-issue";

export const DEFAULT_MAINTENANCE_REPOS = ["alibaba/nacos"] as const;

export interface MaintenanceShadowResult extends HandleResult {
  maintenanceShadow?: NacosIssuePreview;
}

export interface MaintenanceShadowOptions {
  /** 下游处理器，缺省为 handleIssueEvent；可传入 createQaAwareHandle 实现链式组合 */
  handle?: (event: IssueEvent, deps?: HandleIssueEventDeps) => Promise<HandleResult>;
  /** 启用的仓库列表（大小写不敏感），默认仅 alibaba/nacos */
  repos?: readonly string[];
  /** 可注入时钟，便于测试 */
  now?: () => Date;
  log?: (msg: string) => void;
  /** 可选回调，供上游把影子建议另存或展示 */
  onShadowPreview?: (event: IssueEvent, preview: NacosIssuePreview) => void;
}

export interface MaintenanceShadowHandle {
  (event: IssueEvent, deps?: HandleIssueEventDeps): Promise<MaintenanceShadowResult>;
}

export function createMaintenanceShadowHandle(
  options: MaintenanceShadowOptions = {}
): MaintenanceShadowHandle {
  const baseHandle = options.handle ?? handleIssueEvent;
  const enabledRepos = new Set(
    (options.repos ?? DEFAULT_MAINTENANCE_REPOS).map((repo) => repo.toLowerCase())
  );
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => {});

  return async (event, deps = {}) => {
    const result = await baseHandle(event, deps);
    if (!enabledRepos.has(event.repo.toLowerCase())) {
      return result;
    }

    const startedAt = now().toISOString();
    const t0 = Date.now();
    try {
      const preview = previewNacosIssue(
        { title: event.title, body: event.body },
        now(),
        { includeDeploymentGuidance: true }
      );
      const guidanceIds = preview.guidance.map((entry) => entry.id).join(",") || "none";
      const baseSeq = Math.max(0, ...result.steps.map((step) => step.seq));
      const shadowStep: TraceStep = {
        seq: baseSeq + 1,
        kind: "tool",
        promptVersion: `${preview.routingVersion}+${preview.catalogVersion}`,
        model: "rule-engine",
        inputTokens: 0,
        outputTokens: 0,
        costAmount: 0,
        toolSummary: `maintenance-shadow: route=${preview.route} status=${preview.status} guidance=${guidanceIds}`,
        startedAt,
        durationMs: Date.now() - t0,
      };
      result.steps.push(shadowStep);

      if (preview.route === "upgrade-plan" || preview.guidance.length > 0) {
        log(
          `[maintenance-shadow] #${event.issueNumber} route=${preview.route} status=${preview.status} guidance=${guidanceIds}`
        );
      }
      options.onShadowPreview?.(event, preview);
      return { ...result, maintenanceShadow: preview };
    } catch (err) {
      log(`[maintenance-shadow] #${event.issueNumber} 影子预览失败（不影响主链路）：${String(err)}`);
      return result;
    }
  };
}
