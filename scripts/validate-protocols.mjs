#!/usr/bin/env node
/**
 * Validate spec/protocols/catalog.json so every interface protocol has the
 * required metadata and existing spec/evidence paths.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const catalogPath = resolve(root, "spec/protocols/catalog.json");
const errors = [];

function fail(message) {
  errors.push(message);
}

function requireFile(path, label) {
  const full = resolve(root, path);
  if (!existsSync(full) || !statSync(full).isFile()) {
    fail(`${label}: path does not exist or is not a file: ${path}`);
  }
}

let catalog;
try {
  catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
} catch (error) {
  console.error(`protocol catalog: invalid JSON: ${error.message}`);
  process.exit(1);
}

if (catalog.catalogVersion !== 1) fail("catalogVersion must be 1");
if (!Array.isArray(catalog.protocols) || catalog.protocols.length === 0) {
  fail("protocols must be a non-empty array");
}

const statuses = new Set(["draft", "stable", "planned", "deprecated"]);
const visibilities = new Set(["public", "internal", "plugin"]);
const required = [
  "id",
  "version",
  "status",
  "visibility",
  "boundary",
  "transport",
  "auth",
  "spec",
  "conformance",
  "notes"
];
const seen = new Set();

for (const [index, entry] of (catalog.protocols ?? []).entries()) {
  const label = entry?.id ? `${entry.id}@${entry.version ?? "?"}` : `protocols[${index}]`;
  if (!entry || typeof entry !== "object") {
    fail(`${label}: entry must be an object`);
    continue;
  }
  for (const field of required) {
    if (typeof entry[field] !== "string" || entry[field].trim() === "") {
      fail(`${label}: missing/non-string field "${field}"`);
    }
  }
  if (!statuses.has(entry.status)) fail(`${label}: invalid status "${entry.status}"`);
  if (!visibilities.has(entry.visibility)) fail(`${label}: invalid visibility "${entry.visibility}"`);
  if (!Array.isArray(entry.standards) || entry.standards.length === 0) {
    fail(`${label}: standards must be a non-empty array`);
  }
  if (!Array.isArray(entry.schemas)) fail(`${label}: schemas must be an array`);

  const key = `${entry.id}@${entry.version}`;
  if (seen.has(key)) fail(`${label}: duplicate id/version`);
  seen.add(key);

  if (typeof entry.spec === "string") requireFile(entry.spec, `${label}.spec`);

  const conformance = entry.conformance ?? "";
  if (!conformance.startsWith("planned")) {
    requireFile(conformance, `${label}.conformance`);
  }

  for (const schema of Array.isArray(entry.schemas) ? entry.schemas : []) {
    if (typeof schema !== "string") fail(`${label}: schema entries must be strings`);
    else requireFile(schema, `${label}.schemas`);
  }

  if (entry.status === "stable") {
    if (!Array.isArray(entry.schemas) || entry.schemas.length === 0) {
      fail(`${label}: stable protocol must reference at least one machine-readable schema`);
    }
    if (typeof conformance === "string" && conformance.startsWith("planned")) {
      fail(`${label}: stable protocol must have executable conformance evidence`);
    }
  }
}

if (errors.length > 0) {
  console.error(`protocol catalog validation failed (${errors.length} issue(s)):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log(
  `protocol catalog: ok (${catalog.protocols.length} protocols; ` +
    `${catalog.protocols.filter((p) => p.visibility === "plugin").length} plugin-facing; ` +
    `${catalog.protocols.filter((p) => p.status === "stable").length} stable)`
);
