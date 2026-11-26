import {
  DEPLOYMENT_GUIDANCE_VERSION,
  previewNacosDeployment,
  previewNacosUpgrade,
  UPGRADE_GUIDANCE_VERSION,
  type NacosUpgradeInput,
  type NacosUpgradePreview,
} from "./maintenance-preview";

export interface PreviewNacosIssueOptions {
  /** 开启高频部署排障检查（#15870/#15851/#15836）；默认关闭以保持 v1-v4 升级回放基线可复现 */
  includeDeploymentGuidance?: boolean;
}

export const ISSUE_ROUTING_VERSION = "nacos-issue-routing-v3";

export interface NacosIssueText {
  title: string;
  body: string;
}

export type NacosIssueRoute = "upgrade-plan" | "upgrade-incident" | "deployment" | "client-compatibility" | "manual-review";

interface ReportedEnvironment extends NacosUpgradeInput {
  serverVersion?: string;
}

export type NacosIssuePreview = Pick<NacosUpgradePreview, "status" | "nextStep" | "guidance" | "catalogVersion"> & {
  route: NacosIssueRoute;
  routingVersion: string;
  reported: ReportedEnvironment;
};

const UPGRADE = /升级|直升|升[到至]|(?<![\w-])upgrad(?:e[ds]?|ing)\b/i;
const PLAN = /升级前|(?:计划|准备|打算|能否|能不能|可否|是否可以).{0,35}(?:升级|直升|升[到至])|(?:能|可以).{0,24}升级.{0,24}吗|(?:平滑|滚动|直接)?升级吗|\b(?:planning|plan|intend|want) to (?:\w+ ){0,3}upgrade\b|\b(?:can|should|could) (?:we|i) (?:\w+ ){0,3}upgrade\b|\bbefore (?:an? |the )?(?:upgrade|upgrading)\b/i;
const SHORT_CHANGE = /升\s*(?=v?\d)|切(?:换)?[到至]|\bin[- ]place (?:move|migration)\b|\bbefore moving\b/i;
const PLAN_QUESTION = /如何|怎么|怎样|注意什么|要留意|哪些准备|(?:是否|需要|应该).{0,24}(?:吗|么|[?？])|有没有办法|\b(?:supported|how|what should)\b/i;
const SYMPTOM = /报错|启动失败|无法启动|崩溃|异常|误显示|无法访问|无法.{0,22}升级|缺失|一直转圈|\b(?:failed|failure|crash(?:ed|es)?|exception|does not exist|cannot start|stuck)\b/i;
const COMPLETED_UPGRADE = /(?:已经|已)(?:从.{1,30})?(?:成功)?(?:升级|升[到至]|切换[到至])|升级完成|\b(?:already upgraded|we upgraded|i upgraded)\b/i;
const HYPOTHETICAL = /(?:会不会|是否会|避免|防止).{0,12}(?:失败|报错|崩溃)|会.{0,12}(?:失败|报错|崩溃).{0,8}(?:吗|么|[?？])|\b(?:would|will|could) (?:it|this|the upgrade) (?:fail|crash)\b/i;
const FRESH_DEPLOYMENT = /(?:首次|全新|初次|新建).{0,12}(?:安装|部署)|\b(?:fresh|first.time|new) (?:install(?:ation)?|deployment)\b/i;
const DEPLOYMENT = /部署|安装|\bdocker compose\b|\bdeploy(?:ment|ing|ed)?\b|\binstall(?:ation|ing|ed)?\b/i;
const CLIENT_QUESTION = /(?:客户端|\bclient\b|\bsdk\b).{0,24}(?:是否|能否|需要升级|兼容|compatib|still work|need to upgrad)|(?:是否|能否|需要).{0,16}(?:升级|兼容|使用).{0,10}(?:客户端|\bclient\b|\bsdk\b)/i;

// 保留不完整版本和预发行后缀，由现有预览决定是否需要完整正式版号。
const VERSION = String.raw`v?\d+\.(?:\d+|x)(?:\.(?:\d+|x))?(?:[-+][\w]+(?:[.+-][\w]+)*)?(?![\w+-]|\.\w)`;
const NACOS_SERVER = String.raw`\bnacos(?:-server|\s+server|\s*服务端)?(?![- ]client)`;
const VERSION_PREFIX = String.raw`(?:(?:nacos/\s*)?nacos-server\s*:\s*|${NACOS_SERVER}\s*)?`;
const ZH_TRANSITION = String.raw`(?:升级\s*[到至成为]?|升\s*[到至]?|切(?:换)?\s*[到至])`;
const UPGRADE_PAIR = new RegExp(String.raw`(?:\bupgrad(?:e[ds]?|ing)\s+(?:Nacos(?:\s+server)?\s+)?from\s+|从\s*|^\s*|${NACOS_SERVER}\s*)${VERSION_PREFIX}(${VERSION})\s*(?:\bto\s+|(?:逐台|逐节点|滚动|平滑)?\s*${ZH_TRANSITION})\s*${VERSION_PREFIX}(${VERSION})`, "gi");
const PLANNED_PAIR = new RegExp(String.raw`(?:从\s*|\bfrom\s+)${VERSION_PREFIX}(${VERSION})\s*(?:\bto\s+|[到至]\s*)${VERSION_PREFIX}(${VERSION})`, "gi");
const PATH_FIELD = new RegExp(String.raw`(?:升级路径|upgrade path)\s*[:：]\s*${VERSION_PREFIX}(${VERSION})\s*(?:→|->)\s*${VERSION_PREFIX}(${VERSION})`, "gi");
const CURRENT_FIELD = new RegExp(String.raw`(?:当前(?:服务端)?版本|源版本|原版本|现有版本|线上使用的是|${NACOS_SERVER}\s*是|\bcurrent (?:server )?version\b|\bsource version\b)\s*[:：=]?\s*${VERSION_PREFIX}(${VERSION})`, "gi");
const CURRENT_BEFORE_CHANGE = new RegExp(String.raw`${NACOS_SERVER}\s*(${VERSION})\s*(?=${ZH_TRANSITION})`, "gi");
const TARGET_FIELD = new RegExp(String.raw`(?:目标(?:服务端)?版本|${ZH_TRANSITION}|直升(?:到)?|\btarget (?:server )?version\b|\bupgrad(?:e|ing)\s+to\b)\s*[:：=]?\s*${VERSION_PREFIX}(${VERSION})`, "gi");
const SERVER_FIELD = new RegExp(String.raw`(?:(?:Nacos\s+)?服务端版本|Nacos\s+(?:Server\s+)?版本|\bserver version\b|\bnacos-server\s*:|\bnacos-(?=v?\d))\s*[:：=]?\s*(${VERSION})`, "gi");
const SERVER_CONTEXT = /\bnacos(?:\b(?![- ]client)|(?=v?\d+\.))|服务端|\bserver version\b/i;
const OTHER_COMPONENT = /\bnacos-client\b|客户端(?:\s*SDK)?(?:版本|升级)|\b(?:spring[ -]boot|spring[ -]cloud|jdk|java sdk|client sdk)\b/i;
const DEPENDENCY_UPGRADE = new RegExp(String.raw`(?:升级|更新)\s*(?:数据库|postgres(?:ql)?|mysql|opengauss)|(?:数据库|postgres(?:ql)?|mysql|opengauss)\s*(?:从\s*${VERSION}\s*)?升级|\b(?:upgrad(?:e[ds]?|ing)|mov(?:e|ing)|migrat(?:e|ing))\s+(?:the\s+)?(?:database|postgres(?:ql)?|mysql|opengauss)\b`, "i");

const STORAGE_FIELDS = /(?:数据库|数据源|存储类型|database|datasource|storage)\s*[:：=]\s*(postgres(?:ql)?|mysql|derby|embedded|other)\b|(?:使用|采用|\bwith\s+|\busing\s+)(?:了\s*)?\s*(postgres(?:ql)?|mysql|derby|embedded)\b/gi;
const STORAGE_ROLE = /\b(postgres(?:ql)?|mysql|derby|embedded)(?:\s+\d+(?:\.\d+)*)?\s*作为(?:外置)?存储|\bbackend\s+(?:is|uses)\s+(postgres(?:ql)?|mysql|derby|embedded)\b/gi;

function unique(values: Iterable<string | undefined>): string[] {
  return [...new Set([...values].filter((value): value is string => value !== undefined))];
}

function versionCaptures(line: string, pattern: RegExp, group = 1): string[] {
  return [...line.matchAll(pattern)].flatMap((match) => {
    const version = match[group];
    return version ? [version.replace(/^v/i, "").toLowerCase()] : [];
  });
}

function issueLines({ title, body }: NacosIssueText): string[] {
  const safeTitle = typeof title === "string" ? title : "";
  const safeBody = typeof body === "string" ? body : "";
  const prose = safeBody.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const lines = [safeTitle];
  let fence = "";
  for (const line of prose.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
    } else if (!fence && !/^\s*>/.test(line)) {
      lines.push(line);
    }
  }
  return lines.map((line) => line.replace(/[`*]/g, ""));
}

function mentionsVersionChange(line: string): boolean {
  return UPGRADE.test(line) || SHORT_CHANGE.test(line);
}

function asksAboutUpgrade(line: string): boolean {
  return PLAN.test(line) || (mentionsVersionChange(line) && PLAN_QUESTION.test(line));
}

function routeIssue(lines: readonly string[]): NacosIssueRoute {
  if (lines.some((line) => FRESH_DEPLOYMENT.test(line))) return "deployment";
  const hasUpgrade = lines.some(mentionsVersionChange);
  const hasSymptom = lines.some((line) => SYMPTOM.test(line) && !HYPOTHETICAL.test(line));
  if (hasUpgrade && hasSymptom) return "upgrade-incident";
  if (lines.some((line) => CLIENT_QUESTION.test(line))) return "client-compatibility";
  if (lines.some((line) => COMPLETED_UPGRADE.test(line))) return "manual-review";
  const plans = lines.filter(asksAboutUpgrade);
  if (plans.some((line) => DEPENDENCY_UPGRADE.test(line))) return "manual-review";
  if (plans.length && lines.some((line) => SERVER_CONTEXT.test(line)) && !plans.some((line) => OTHER_COMPONENT.test(line))) {
    return "upgrade-plan";
  }
  return lines.some((line) => DEPLOYMENT.test(line)) ? "deployment" : "manual-review";
}

function readEnvironment(lines: readonly string[]): { reported: ReportedEnvironment; conflicting: boolean } {
  const environment = lines.filter((line) => !OTHER_COMPONENT.test(line) && !DEPENDENCY_UPGRADE.test(line)).map((line) => {
    const pairs = [UPGRADE_PAIR, PATH_FIELD];
    if (asksAboutUpgrade(line)) pairs.push(PLANNED_PAIR);
    const targets = pairs.flatMap((pattern) => versionCaptures(line, pattern, 2));
    return {
      from: [
        ...pairs.flatMap((pattern) => versionCaptures(line, pattern)),
        ...versionCaptures(line, CURRENT_FIELD),
        ...versionCaptures(line, CURRENT_BEFORE_CHANGE),
      ],
      to: targets.length ? targets : versionCaptures(line, TARGET_FIELD),
      // 已有方向的版本字段不同时充当部署中的单一服务端版本。
      server: versionCaptures(line.replace(CURRENT_FIELD, "").replace(TARGET_FIELD, ""), SERVER_FIELD),
    };
  });
  const from = unique(environment.flatMap((entry) => entry.from));
  const to = unique(environment.flatMap((entry) => entry.to));
  const server = unique(environment.flatMap((entry) => entry.server));
  const storage = new Set<NonNullable<NacosUpgradeInput["storage"]>>();
  for (const line of lines) {
    for (const match of [...line.matchAll(STORAGE_FIELDS), ...line.matchAll(STORAGE_ROLE)]) {
      const value = (match[1] ?? match[2])?.toLowerCase();
      if (value === "postgres" || value === "postgresql") storage.add("postgresql");
      if (value === "derby" || value === "embedded") storage.add("embedded");
      if (value === "mysql" || value === "other") storage.add(value);
    }
  }
  const reported = {
    from: from.length === 1 ? from[0] : undefined,
    to: to.length === 1 ? to[0] : undefined,
    serverVersion: server.length === 1 ? server[0] : undefined,
    storage: storage.size === 1 ? [...storage][0] : undefined,
  };
  return { reported, conflicting: from.length > 1 || to.length > 1 || server.length > 1 || storage.size > 1 };
}

const REVIEW_NEXT_STEPS = {
  "upgrade-incident": "交由维护者继续排查升级故障，先核对升级路径和原始报错。",
  deployment: "交由维护者排查部署，结合当前服务端版本、存储和初始化配置核对。",
  "client-compatibility": "交由维护者核对客户端 SDK、服务端版本和相关兼容性说明。",
  "manual-review": "请维护者确认问题类型后，再选择排查流程。",
};

export function previewNacosIssue(
  issue: NacosIssueText,
  now = new Date(),
  options: PreviewNacosIssueOptions = {}
): NacosIssuePreview {
  const lines = issueLines(issue);
  const route = routeIssue(lines);
  const { reported, conflicting } = readEnvironment(lines);
  const base = { routingVersion: ISSUE_ROUTING_VERSION, catalogVersion: UPGRADE_GUIDANCE_VERSION, reported };

  if (route !== "upgrade-plan") {
    if (options.includeDeploymentGuidance) {
      const deploy = previewNacosDeployment(lines.join("\n"), now);
      const deployRoute: NacosIssueRoute = route === "manual-review" ? "deployment" : route;
      if (deploy.expired) {
        return {
          ...base,
          catalogVersion: DEPLOYMENT_GUIDANCE_VERSION,
          route: deployRoute,
          status: "needs-review",
          nextStep: "匹配的部署排障证据已到复核日期，请先重新核对对应参考资料。",
          guidance: [],
        };
      }
      if (deploy.guidance.length > 0) {
        return {
          ...base,
          catalogVersion: DEPLOYMENT_GUIDANCE_VERSION,
          route: deployRoute,
          status: "draft",
          nextStep: "请维护者结合集群日志与配置文件核对以下高频排障建议。",
          guidance: deploy.guidance,
        };
      }
    }
    return { ...base, route, status: "needs-review", nextStep: REVIEW_NEXT_STEPS[route], guidance: [] };
  }
  if (conflicting) {
    return { ...base, route, status: "needs-review", nextStep: "原文中的版本或存储类型有冲突，请维护者确认适用环境。", guidance: [] };
  }
  const { status, nextStep, guidance } = previewNacosUpgrade(reported, now);
  return { ...base, route, status, nextStep, guidance };
}
