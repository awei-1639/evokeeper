import { describe, expect, it } from "vitest";
import { previewNacosIssue } from "./maintenance-issue";

const checkedAt = new Date("2026-11-18T12:00:00Z");

describe("Nacos issue 原文分流", () => {
  it("对明确的升级前问题应用已有版本化建议", () => {
    const preview = previewNacosIssue({
      title: "计划从 Nacos 3.2.1 升级到 3.2.2，会报错吗？",
      body: "数据库：PostgreSQL",
    }, checkedAt);
    expect(preview).toMatchObject({
      route: "upgrade-plan", status: "draft", reported: { from: "3.2.1", to: "3.2.2", storage: "postgresql" },
    });
    expect(preview.guidance.map(({ id }) => id)).toContain("nacos-3.2.2-postgresql-tenant-id");
  });

  it("升级后复现的报错优先于后续升级计划，忽略依赖版本跨度", () => {
    const preview = previewNacosIssue({
      title: "从 2.2.0 滚动升级到 2.4.3 后每次启动都会报错",
      body: "依赖从 5.x 到 8.x，见升级文档。\n现在打算升级其他节点。",
    }, checkedAt);
    expect(preview).toMatchObject({
      route: "upgrade-incident", status: "needs-review", reported: { from: "2.2.0", to: "2.4.3" }, guidance: [],
    });
  });

  it("全新部署只保留实际发行版和存储，忽略文档里泛指的版本", () => {
    const preview = previewNacosIssue({
      title: "全新部署启动失败",
      body: "镜像：nacos/nacos-server:v3.2.2\n数据库：postgres\nNacos 3.x 的默认行为见手册。",
    }, checkedAt);
    expect(preview).toMatchObject({
      route: "deployment", status: "needs-review", reported: { serverVersion: "3.2.2", storage: "postgresql" }, guidance: [],
    });
    expect(preview.nextStep).not.toContain("原版本");
  });

  it("版本字段冲突时交人工确认", () => {
    const preview = previewNacosIssue({
      title: "准备升级 Nacos 服务端",
      body: "升级路径：3.2.1 → 3.2.2\n目标版本：3.2.4\n数据库：PostgreSQL",
    }, checkedAt);
    expect(preview).toMatchObject({ route: "upgrade-plan", status: "needs-review", guidance: [] });
    expect(preview.reported.to).toBeUndefined();
    expect(preview.nextStep).toContain("冲突");
  });

  it("区分当前和目标服务端版本，不把它们识别为冲突", () => {
    const preview = previewNacosIssue({
      title: "计划滚动升级 Nacos 服务端",
      body: "当前服务端版本：3.2.2\n目标服务端版本：3.2.4\n数据库：MySQL",
    }, checkedAt);
    expect(preview).toMatchObject({
      route: "upgrade-plan", status: "draft", reported: { from: "3.2.2", to: "3.2.4", storage: "mysql" },
    });
    expect(preview.guidance.map(({ id }) => id)).toContain("nacos-3.2.4-upgrade-checks");
  });

  it("不从模板、引用、代码块或客户端版本填充服务端字段", () => {
    const preview = previewNacosIssue({
      title: "准备升级 Nacos 服务端",
      body: [
        "<!-- 当前版本：3.1.0 -->", "> 当前版本：3.0.0", "```txt", "当前版本：3.2.0", "```",
        "Nacos-client 当前版本：3.2.1", "目标版本：3.2.4",
      ].join("\n"),
    }, checkedAt);
    expect(preview).toMatchObject({ route: "upgrade-plan", status: "needs-info", reported: { to: "3.2.4" }, guidance: [] });
    expect(preview.reported.from).toBeUndefined();
    expect(preview.nextStep).toContain("当前版本");
    expect(preview.nextStep).not.toContain("目标版本");
  });

  it("保留预发行后缀，避免当成发布版套用规则", () => {
    const preview = previewNacosIssue({
      title: "Planning to upgrade Nacos",
      body: "Upgrade path: v3.2.1 -> v3.2.2-rc.1\nDatabase: PostgreSQL",
    }, checkedAt);
    expect(preview).toMatchObject({
      route: "upgrade-plan", status: "needs-info", reported: { from: "3.2.1", to: "3.2.2-rc.1" }, guidance: [],
    });
  });

  it("下游组件的升级方案不套用 Nacos 服务端建议", () => {
    expect(previewNacosIssue({
      title: "Nacos 集成",
      body: "计划升级 Spring Boot\n当前版本：3.2.1\n目标版本：3.2.2",
    }, checkedAt)).toMatchObject({ route: "manual-review", status: "needs-review", guidance: [] });
  });

  it.each([
    ["Nacos3.2.1升3.2.2要留意什么？", "PostgreSQL 16 作为外置存储。"],
    ["Is an in-place move from 3.2.1 to 3.2.2 supported?", "Nacos Server. Backend is PostgreSQL 16."],
  ])("从自然问法提取服务端升级路径：%s", (title, body) => {
    const preview = previewNacosIssue({ title, body }, checkedAt);
    expect(preview).toMatchObject({
      route: "upgrade-plan", status: "draft", reported: { from: "3.2.1", to: "3.2.2", storage: "postgresql" },
    });
    expect(preview.guidance.map(({ id }) => id)).toContain("nacos-3.2.2-postgresql-tenant-id");
  });

  it("询问最新版时沿用已知源版本，只追问目标版本", () => {
    const preview = previewNacosIssue({ title: "如何将nacos2.0.3升级至当前最新版本?", body: "" }, checkedAt);
    expect(preview).toMatchObject({ route: "upgrade-plan", status: "needs-info", reported: { from: "2.0.3" }, guidance: [] });
    expect(preview.nextStep).toContain("目标版本");
    expect(preview.nextStep).not.toContain("当前版本");
  });

  it("问怎么处理已发生的问题时保留故障分流", () => {
    const preview = previewNacosIssue({
      title: "从 Nacos 3.2.1 升到 3.2.2 后页面一直转圈，怎么处理？",
      body: "数据库：MySQL",
    }, checkedAt);
    expect(preview).toMatchObject({
      route: "upgrade-incident", status: "needs-review", reported: { from: "3.2.1", to: "3.2.2" }, guidance: [],
    });
  });

  it("数据库升级的版号不进入 Nacos 服务端版本字段", () => {
    const preview = previewNacosIssue({
      title: "Can we upgrade PostgreSQL from 15.1.0 to 16.1.0?",
      body: "Nacos server version: 3.2.4",
    }, checkedAt);
    expect(preview).toMatchObject({ route: "manual-review", status: "needs-review", guidance: [] });
    expect(preview.reported).toEqual({ serverVersion: "3.2.4" });
  });

  it("把中文里的被升级对象与 Nacos 环境区分开", () => {
    const preview = previewNacosIssue({
      title: "Nacos 使用的 PostgreSQL 从 15.1.0 升级到 16.1.0，需要注意什么？",
      body: "Nacos server version: 3.2.4",
    }, checkedAt);
    expect(preview).toMatchObject({ route: "manual-review", status: "needs-review", guidance: [] });
    expect(preview.reported).toEqual({ serverVersion: "3.2.4" });
  });

  it("已完成升级后的普通问答不触发升级前建议", () => {
    const preview = previewNacosIssue({
      title: "已经从 Nacos 3.2.1 升级到 3.2.2，怎么查看历史配置？",
      body: "数据库：MySQL",
    }, checkedAt);
    expect(preview).toMatchObject({ route: "manual-review", status: "needs-review", guidance: [] });
  });

  it("缺失或空正文时安全降级不抛异常", () => {
    const preview = previewNacosIssue({
      title: "计划从 Nacos 3.2.1 升级到 3.2.2",
      body: undefined as unknown as string,
    }, checkedAt);
    expect(preview).toMatchObject({
      route: "upgrade-plan",
      status: "needs-info",
      reported: { from: "3.2.1", to: "3.2.2" },
      guidance: [],
    });
  });

  it("开启部署排障开关后可命中 Derby 集群、驱动缺失与插件可用性三类高频问题", () => {
    const derby = previewNacosIssue(
      {
        title: "[migrate] config_info namespace migrate pre check failed",
        body: "nacos3.2.4集群启动，用derby库，会报错[migrate] config_info namespace migrate pre check failed的错误",
      },
      new Date("2026-11-26T12:00:00Z"),
      { includeDeploymentGuidance: true }
    );
    expect(derby.route).toBe("deployment");
    expect(derby.status).toBe("draft");
    expect(derby.guidance.map((g) => g.id)).toContain("nacos-3.2-cluster-embedded-derby");

    const driver = previewNacosIssue(
      {
        title: "使用 PostgreSQL 数据源启动失败",
        body: "Driver com.mysql.cj.jdbc.Driver claims to not accept jdbcUrl, jdbc:postgresql://127.0.0.1:5432/nacos",
      },
      new Date("2026-11-26T12:00:00Z"),
      { includeDeploymentGuidance: true }
    );
    expect(driver.status).toBe("draft");
    expect(driver.guidance.map((g) => g.id)).toContain("nacos-3.x-non-mysql-driver-class");

    const plugin = previewNacosIssue(
      {
        title: "Plugin availability API returns only self=true and all remote nodes=false in Nacos 3.2.4 cluster",
        body: "querying /v3/console/plugin/availability reports 1 / 3 nodes",
      },
      new Date("2026-11-26T12:00:00Z"),
      { includeDeploymentGuidance: true }
    );
    expect(plugin.route).toBe("deployment");
    expect(plugin.status).toBe("draft");
    expect(plugin.guidance.map((g) => g.id)).toContain("nacos-3.2-cluster-plugin-availability");

    const proposal = previewNacosIssue(
      {
        title: "[Refactor] Unify AI resource consumption across ARD",
        body: "In cluster mode we considered embedded storage.\nAnother section mentions error handling for derby.",
      },
      new Date("2026-11-26T12:00:00Z"),
      { includeDeploymentGuidance: true }
    );
    expect(proposal.status).toBe("needs-review");
    expect(proposal.guidance).toEqual([]);
  });

  it("接受 nacos-server 镜像标签中的 Derby 集群版本", () => {
    const preview = previewNacosIssue(
      {
        title: "[migrate] config_info namespace migrate pre check failed",
        body: "镜像：nacos/nacos-server:v3.2.4\n集群部署使用 Derby，启动时报错。",
      },
      new Date("2026-11-27T00:00:00Z"),
      { includeDeploymentGuidance: true }
    );

    expect(preview.reported.serverVersion).toBe("3.2.4");
    expect(preview.status).toBe("draft");
    expect(preview.guidance.map(({ id }) => id)).toEqual(["nacos-3.2-cluster-embedded-derby"]);
  });
});
