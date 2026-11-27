export const UPGRADE_GUIDANCE_VERSION = "nacos-upgrade-2026-11-18";
export const DEPLOYMENT_GUIDANCE_VERSION = "nacos-deployment-2026-11-26";

export const NACOS_STORAGE_TYPES = ["postgresql", "mysql", "embedded", "other"] as const;
type NacosStorage = (typeof NACOS_STORAGE_TYPES)[number];
type Version = readonly [major: number, minor: number, patch: number];

export interface NacosUpgradeInput {
  from?: string;
  to?: string;
  storage?: NacosStorage;
}

export interface Guidance {
  id: string;
  advice: string;
  sources: readonly string[];
  checkedOn: string;
  reviewBy: string;
}

export interface NacosUpgradePreview {
  catalogVersion: string;
  status: "draft" | "needs-info" | "needs-review";
  known: NacosUpgradeInput;
  nextStep: string;
  guidance: readonly Guidance[];
}

const GUIDE = "https://nacos.io/docs/v3.2/manual/admin/upgrading/";
const REVIEW_WINDOW = { checkedOn: "2026-11-18", reviewBy: "2027-02-16" };

const INTERMEDIATE_UPGRADE: Guidance = {
  ...REVIEW_WINDOW,
  id: "nacos-3.2-upgrade-from-0-or-1",
  advice: "Nacos 0.x 或 1.x 不能直接升级到 3.2.x。按官方升级手册，先规划升级到 2.0 或 2.1，再评估升级到目标版本。",
  sources: [GUIDE],
};

const SCHEMA_CHECK: Guidance = {
  ...REVIEW_WINDOW,
  id: "nacos-3.2-schema-check",
  advice: "官方兼容表覆盖从当前版本升级到 3.2.x 的路径。升级前对照当前部署与目标版本的数据库 schema，并确认目标补丁版本的升级检查。",
  sources: [GUIDE],
};

const POSTGRES_322: Guidance = {
  ...REVIEW_WINDOW,
  id: "nacos-3.2.2-postgresql-tenant-id",
  advice: "使用 PostgreSQL 从 3.2.1 或更早版本升级到 3.2.2 时，请先确认配置相关表的 tenant_id 已设为 NOT NULL DEFAULT ''。3.2.2 会在启动时检查 schema，旧表允许该字段为空时可能启动失败。",
  sources: [GUIDE, "https://github.com/alibaba/nacos/issues/15275"],
};

const UPGRADE_324: Guidance = {
  ...REVIEW_WINDOW,
  id: "nacos-3.2.4-upgrade-checks",
  advice: "升级到 3.2.4 前，请检查官方手册中的补丁变更。集群部署要特别核对 JRaft Server identity 和回退条件。依赖废弃 API 的部署也需要确认调用是否受影响。",
  sources: [GUIDE],
};

function parseVersion(value: string | undefined): Version | null {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/i.exec(value?.trim() ?? "");
  if (!match) return null;
  const [, major, minor, patch] = match;
  const version = [Number(major), Number(minor), Number(patch)] as const;
  return version.every(Number.isSafeInteger) ? version : null;
}

function compareVersions(left: Version, right: Version): number {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** 只为本地评审出建议。版本和存储类型由调用方确认。 */
export function previewNacosUpgrade(input: NacosUpgradeInput, now = new Date()): NacosUpgradePreview {
  const from = parseVersion(input.from);
  const to = parseVersion(input.to);
  const known: NacosUpgradeInput = {};
  if (from) known.from = from.join(".");
  if (to) known.to = to.join(".");
  if (input.storage) known.storage = input.storage;

  const base = { catalogVersion: UPGRADE_GUIDANCE_VERSION, known, guidance: [] };
  if (to && (to[0] !== 3 || to[1] !== 2 || to[2] > 4)) {
    return { ...base, status: "needs-review", nextStep: "目标超出本次预览已核对的 3.2.0–3.2.4 范围，请查阅目标版本的升级手册。" };
  }
  if (!from || !to) {
    const missing = [!from && "当前版本", !to && "目标版本"].filter(Boolean).join("、");
    return { ...base, status: "needs-info", nextStep: `请确认 Nacos 服务端${missing}的完整正式版号（例如 3.2.1）。` };
  }
  if (compareVersions(from, to) >= 0) {
    return { ...base, status: "needs-review", nextStep: "目标版本需要高于当前版本。请确认问题是升级、同版本重装还是降级。" };
  }

  const guidance = from[0] < 2 ? [INTERMEDIATE_UPGRADE] : [SCHEMA_CHECK];
  if (from[0] >= 2 && to[2] === 2) {
    if (!input.storage) {
      return { ...base, status: "needs-info", nextStep: "请确认 Nacos 使用的存储类型。3.2.2 对 PostgreSQL 有一项额外的升级前检查。" };
    }
    if (input.storage === "postgresql") guidance.push(POSTGRES_322);
  }
  if (from[0] >= 2 && to[2] === 4) guidance.push(UPGRADE_324);

  const today = now.toISOString().slice(0, 10);
  if (guidance.some((entry) => today >= entry.reviewBy)) {
    return { ...base, status: "needs-review", nextStep: "匹配的证据已到复核日期，请先重新核对对应的官方升级手册。" };
  }
  return {
    ...base,
    status: "draft",
    nextStep: "请维护者结合部署方式和目标版本发行说明核对以下建议。",
    guidance,
  };
}

const DEPLOYMENT_WINDOW = { checkedOn: "2026-11-26", reviewBy: "2027-02-24" };

const CLUSTER_EMBEDDED_DERBY: Guidance = {
  ...DEPLOYMENT_WINDOW,
  id: "nacos-3.2-cluster-embedded-derby",
  advice: "Nacos 多节点集群不支持使用内置 Derby 作为持久化存储，且 3.2.x 启动迁移会校验 config_info/namespace。请确认是否误用内置 Derby 跑集群（集群部署应切换外置 MySQL/PostgreSQL），并核对迁移预检失败前的表结构状态。",
  sources: ["https://github.com/alibaba/nacos/issues/15870"],
};

const NON_MYSQL_DRIVER_CLASS: Guidance = {
  ...DEPLOYMENT_WINDOW,
  id: "nacos-3.x-non-mysql-driver-class",
  advice: "切换 PostgreSQL/Oracle 等非 MySQL 外置数据源时，若报错仍指向 com.mysql.cj.jdbc.Driver，请检查 application.properties 中是否显式配置了对应的 db.pool.config.driverClassName（例如 org.postgresql.Driver）及对应方言插件包。",
  sources: ["https://github.com/alibaba/nacos/issues/15851"],
};

const CLUSTER_PLUGIN_AVAILABILITY: Guidance = {
  ...DEPLOYMENT_WINDOW,
  id: "nacos-3.2-cluster-plugin-availability",
  advice: "3.2.x 集群控制台插件可用性仅显示本节点（如 1/3、self=true 而远端 false）时，请核对各节点的 cluster.conf 成员地址、节点间通信端口（8848/9848/7848）连通性，以及各节点插件配置与鉴权开关是否一致。",
  sources: ["https://github.com/alibaba/nacos/issues/15836"],
};

const DERBY_MIGRATE_ERROR_RE = /\[migrate\]\s*config_info\s+namespace\s+migrate\s+pre\s+check\s+failed/i;
const DERBY_CLUSTER_LINE_RE = /(?=.*(?:集群|\bcluster(?:ed)?\b))(?=.*\bderby\b)/i;
const DERBY_FAILURE_LINE_RE = /报错|失败|\b(?:error|failed|failure)\b/i;
const NACOS_32_SERVER_LINE_RE = /(?:\bnacos(?:-server|\s+server)?\s*(?:版本\s*)?|服务端版本|\bserver version)\s*[:：]?\s*v?3\.2\.\d+(?![\w.+-])/i;
const DRIVER_MISMATCH_LINE_RE = /claims to not accept jdbcUrl|(?=.*(?:driver-class-name|driverClassName))(?=.*(?:postgresql|oracle|dm|kingbase))(?=.*(?:datasource|jdbc|启动失败|load jdbc\.properties error|缺少))/i;
const PLUGIN_AVAILABILITY_LINE_RE = /\/v3\/console\/plugin\/availability|(?=.*plugin)(?=.*1\s*\/\s*[2-9]\d*)(?=.*(?:node|节点|self=true|remote))/i;
const PROPOSAL_TITLE_RE = /^\s*\[(?:refactor|proposal|rfc)\]/i;

/** 匹配高频部署排障签名（#15870 / #15851 / #15836），按行匹配防长提案误命中，仅作只读草稿核对 */
export function previewNacosDeployment(
  text: string,
  now = new Date()
): { guidance: readonly Guidance[]; expired: boolean } {
  const lines = text.split(/\r?\n/);
  if (PROPOSAL_TITLE_RE.test(lines[0] ?? "")) {
    return { guidance: [], expired: false };
  }

  const matched: Guidance[] = [];
  if (
    lines.some((line) => NACOS_32_SERVER_LINE_RE.test(line)) &&
    lines.some((line) => DERBY_CLUSTER_LINE_RE.test(line)) &&
    lines.some((line) => DERBY_MIGRATE_ERROR_RE.test(line) ||
      (DERBY_CLUSTER_LINE_RE.test(line) && DERBY_FAILURE_LINE_RE.test(line)))
  ) {
    matched.push(CLUSTER_EMBEDDED_DERBY);
  }
  if (lines.some((line) => DRIVER_MISMATCH_LINE_RE.test(line))) {
    matched.push(NON_MYSQL_DRIVER_CLASS);
  }
  if (lines.some((line) => PLUGIN_AVAILABILITY_LINE_RE.test(line))) {
    matched.push(CLUSTER_PLUGIN_AVAILABILITY);
  }
  if (matched.length === 0) return { guidance: [], expired: false };

  const today = now.toISOString().slice(0, 10);
  if (matched.some((entry) => today >= entry.reviewBy)) {
    return { guidance: [], expired: true };
  }
  return { guidance: matched, expired: false };
}
