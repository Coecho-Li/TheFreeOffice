/**
 * Generate the capability registry Markdown report.
 * Usage: tsx packages/core/src/capability-cli.ts [output.md]
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildCapabilityReport, loadCapabilityRegistry, releaseGatePasses, validateCapabilityRegistry } from "./capability.ts";

const reg = loadCapabilityRegistry();
const issues = validateCapabilityRegistry(reg);
const report = buildCapabilityReport(reg);
const out = process.argv[2];
const md = [
  "# Capability Registry Report",
  "",
  `- total: ${report.total}`,
  `- unverified: ${report.unverified}`,
  `- coverage with evidence: ${(report.coverageWithEvidence * 100).toFixed(1)}%`,
  `- release gate: ${releaseGatePasses(reg) ? "PASS" : "FAIL"}`,
  `- validation issues: ${issues.length}`,
  "",
  report.markdown,
  ""
].join("\n");
if (out) {
  const file = resolve(out);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, md);
  console.log(`wrote ${file}`);
} else {
  console.log(md);
}
if (issues.length > 0) {
  for (const i of issues) console.error(`${i.id}: ${i.message}`);
  process.exitCode = 1;
}
