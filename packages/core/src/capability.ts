/**
 * Capability registry (0047): machine-readable release gate.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import registryJson from "../capabilities.json" with { type: "json" };

export const CAPABILITY_STATUSES = ["可用", "可适配", "仅需 UI/Host", "需核心补丁", "缺失", "未验证", "版本外"] as const;
export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number];

export interface CapabilityEntry {
  id: string;
  matrix_ref: string;
  apps: ("client" | "browser" | "server")[];
  path: "LOK C++ API" | "postUnoCommand" | "dispatch" | "View API" | "UNO" | "Host/UI" | "Host/UI + View API";
  gap_type?: string;
  status: CapabilityStatus;
  evidence: string;
  test_ids: string[];
  owner: string;
  lo_baseline: string;
  patch_link?: string;
}

export interface CapabilityRegistry {
  schema: number;
  updated: string;
  entries: CapabilityEntry[];
}

export function loadCapabilityRegistry(): CapabilityRegistry {
  return registryJson as CapabilityRegistry;
}

export interface ValidationIssue {
  id: string;
  message: string;
}

export function validateCapabilityRegistry(reg: CapabilityRegistry): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const ids = new Set<string>();
  for (const e of reg.entries) {
    if (ids.has(e.id)) issues.push({ id: e.id, message: "duplicate id" });
    ids.add(e.id);
    if (!e.id) issues.push({ id: String(e.id), message: "missing id" });
    if (!CAPABILITY_STATUSES.includes(e.status)) issues.push({ id: e.id, message: `invalid status: ${e.status}` });
    if (!e.evidence) issues.push({ id: e.id, message: "missing evidence" });
    if (!e.test_ids || e.test_ids.length === 0) issues.push({ id: e.id, message: "missing automated test ids" });
    if (!e.owner) issues.push({ id: e.id, message: "missing owner" });
    if (!e.lo_baseline) issues.push({ id: e.id, message: "missing LO baseline" });
    if (e.status === "需核心补丁" && !e.patch_link) issues.push({ id: e.id, message: "core patch entries need patch_link" });
  }
  return issues;
}

export interface CapabilityReport {
  total: number;
  byStatus: Record<CapabilityStatus, number>;
  unverified: number;
  coverageWithEvidence: number;
  markdown: string;
}

export function buildCapabilityReport(reg: CapabilityRegistry): CapabilityReport {
  const byStatus = Object.fromEntries(CAPABILITY_STATUSES.map((s) => [s, 0])) as Record<CapabilityStatus, number>;
  for (const e of reg.entries) byStatus[e.status] = (byStatus[e.status] ?? 0) + 1;
  const verified = reg.entries.filter((e) => e.status !== "未验证" && e.test_ids.length > 0).length;
  const coverage = reg.entries.length ? verified / reg.entries.length : 1;
  const lines = [
    "| 功能 ID | 0027 条目 | 端 | 实现路径 | 状态 | 证据 | 自动化测试 | 责任人 | LO 基线 | 补丁 |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...reg.entries.map(
      (e) =>
        `| ${e.id} | ${e.matrix_ref} | ${e.apps.join("/")} | ${e.path} | ${e.status} | ${e.evidence} | ${e.test_ids.join(", ")} | ${e.owner} | ${e.lo_baseline} | ${e.patch_link ?? "—"} |`
    )
  ];
  return {
    total: reg.entries.length,
    byStatus,
    unverified: byStatus["未验证"] ?? 0,
    coverageWithEvidence: coverage,
    markdown: lines.join("\n")
  };
}

/** v1 release gate: no `未验证` rows are allowed in scope. */
export function releaseGatePasses(reg: CapabilityRegistry): boolean {
  return validateCapabilityRegistry(reg).length === 0 && reg.entries.every((e) => e.status !== "未验证");
}
