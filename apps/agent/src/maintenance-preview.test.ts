import { describe, expect, it } from "vitest";
import { previewNacosUpgrade } from "./maintenance-preview";

const checkedAt = new Date("2026-11-18T12:00:00Z");
const upgradeTo322 = { from: "3.2.1", to: "3.2.2" };

describe("Nacos 升级建议预览", () => {
  it("沿用已有版本，目标是 3.2.2 时只追问存储类型", () => {
    const preview = previewNacosUpgrade(upgradeTo322, checkedAt);
    expect(preview).toMatchObject({ status: "needs-info", known: upgradeTo322, guidance: [] });
    expect(preview.nextStep).toContain("存储类型");
  });

  it("只为匹配的 PostgreSQL 升级提供 tenant_id 检查和原始出处", () => {
    const postgres = previewNacosUpgrade({ ...upgradeTo322, storage: "postgresql" }, checkedAt);
    expect(postgres.status).toBe("draft");
    expect(postgres.guidance.map((entry) => entry.id)).toEqual([
      "nacos-3.2-schema-check",
      "nacos-3.2.2-postgresql-tenant-id",
    ]);
    expect(postgres.guidance[1]?.sources).toContain("https://github.com/alibaba/nacos/issues/15275");

    const mysql = previewNacosUpgrade({ ...upgradeTo322, storage: "mysql" }, checkedAt);
    expect(mysql.guidance.map((entry) => entry.id)).toEqual(["nacos-3.2-schema-check"]);
    const nextPatch = previewNacosUpgrade({ ...upgradeTo322, to: "3.2.3", storage: "postgresql" }, checkedAt);
    expect(nextPatch.guidance.map((entry) => entry.id)).toEqual(["nacos-3.2-schema-check"]);
  });

  it("同时区分旧主版本和 3.2.4 补丁专项检查", () => {
    const old = previewNacosUpgrade({ from: "v1.4.8", to: "3.2.4", storage: "postgresql" }, checkedAt);
    expect(old.known.from).toBe("1.4.8");
    expect(old.guidance.map((entry) => entry.id)).toEqual(["nacos-3.2-upgrade-from-0-or-1"]);

    const newPatch = previewNacosUpgrade({ from: "3.2.3", to: "3.2.4" }, checkedAt);
    expect(newPatch.guidance.map((entry) => entry.id)).toEqual([
      "nacos-3.2-schema-check",
      "nacos-3.2.4-upgrade-checks",
    ]);
  });

  it.each(["3.2", "3.2.x", "3.2.2-rc.1", "", "3.2.9007199254740992"])("要求确认完整正式版号 %j", (to) => {
    expect(previewNacosUpgrade({ from: "3.2.0", to }, checkedAt)).toMatchObject({
      status: "needs-info",
      known: { from: "3.2.0" },
      guidance: [],
    });
  });

  it.each(["3.3.0", "3.2.5", "3.2.1", "3.2.0"])("超出覆盖、重装或降级时交人工 %s", (to) => {
    expect(previewNacosUpgrade({ from: "3.2.1", to }, checkedAt)).toMatchObject({
      status: "needs-review",
      guidance: [],
    });
  });

  it("从复核日 00:00 UTC 起停止提供旧建议", () => {
    const input = { ...upgradeTo322, storage: "postgresql" } as const;
    expect(previewNacosUpgrade(input, new Date("2027-02-15T23:59:59Z")).status).toBe("draft");
    expect(previewNacosUpgrade(input, new Date("2027-02-16T00:00:00Z"))).toMatchObject({
      status: "needs-review",
      guidance: [],
    });
  });
});
