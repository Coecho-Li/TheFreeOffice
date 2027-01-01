#!/usr/bin/env node
/**
 * Validate spec/protocols/catalog.json, JSON/JSON Schema structure and
 * OpenAPI YAML basic presence so every interface protocol has the required
 * metadata and existing machine-readable artifacts.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

const root = resolve(import.meta.dirname, "..");
const catalogPath = resolve(root, "spec/protocols/catalog.json");
const errors = [];

const JSON_SCHEMA_2020_12 = "https://json-schema.org/draft/2020-12/schema";
const TFO_SPEC_BASE_URL = "https://thefreeoffice.org/";
const SCHEMA_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

function fail(message) {
  errors.push(message);
}

function relPath(full) {
  return relative(root, full).split(sep).join("/");
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function walk(dir, predicate, out = []) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return out;
  for (const dirent of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, dirent.name);
    if (dirent.isDirectory()) walk(full, predicate, out);
    else if (dirent.isFile() && predicate(full)) out.push(full);
  }
  return out;
}

function requireFile(path, label) {
  const full = resolve(root, path);
  if (!existsSync(full) || !statSync(full).isFile()) {
    fail(`${label}: path does not exist or is not a file: ${path}`);
    return false;
  }
  return true;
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

// ---------------------------------------------------------------------------
// 1. Parse every JSON artifact under spec/ and conformance/.
// ---------------------------------------------------------------------------
const jsonFiles = [
  ...walk(resolve(root, "spec"), (f) => f.endsWith(".json")),
  ...walk(resolve(root, "conformance"), (f) => f.endsWith(".json"))
];
const parsedJson = new Map();
for (const file of jsonFiles) {
  const rel = relPath(file);
  try {
    parsedJson.set(rel, JSON.parse(readFileSync(file, "utf8")));
  } catch (error) {
    fail(`invalid JSON (${rel}): ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// 2. Validate JSON Schema 2020-12 files under spec/schema/.
// ---------------------------------------------------------------------------
const schemaFiles = walk(resolve(root, "spec/schema"), (f) => f.endsWith(".schema.json")).sort();

function checkSchemaNode(node, where) {
  if (!isPlainObject(node)) {
    fail(`${where}: schema node must be an object`);
    return;
  }
  if ("type" in node) {
    const type = node.type;
    const validSingle = typeof type === "string" && SCHEMA_TYPES.has(type);
    const validArray =
      Array.isArray(type) &&
      type.length > 0 &&
      type.every((item) => typeof item === "string" && SCHEMA_TYPES.has(item));
    if (!validSingle && !validArray) {
      fail(`${where}: invalid JSON Schema type ${JSON.stringify(type)}`);
    }
  }
  if ("required" in node) {
    if (!Array.isArray(node.required) || !node.required.every((item) => typeof item === "string" && item.length > 0)) {
      fail(`${where}: "required" must be an array of non-empty strings`);
    }
  }
  for (const key of ["properties", "$defs", "definitions"]) {
    if (key in node) {
      if (!isPlainObject(node[key])) {
        fail(`${where}.${key}: must be an object`);
      } else {
        for (const [name, child] of Object.entries(node[key])) {
          checkSchemaNode(child, `${where}.${key}.${name}`);
        }
      }
    }
  }
  for (const key of ["items", "additionalProperties", "contains", "not", "if", "then", "else", "propertyNames"]) {
    if (key in node) {
      const child = node[key];
      if (typeof child !== "boolean") checkSchemaNode(child, `${where}.${key}`);
    }
  }
  for (const key of ["oneOf", "anyOf", "allOf", "prefixItems"]) {
    if (key in node) {
      if (!Array.isArray(node[key]) || node[key].length === 0) {
        fail(`${where}.${key}: must be a non-empty array of schemas`);
      } else {
        node[key].forEach((child, index) => checkSchemaNode(child, `${where}.${key}[${index}]`));
      }
    }
  }
  if ("$ref" in node) {
    if (typeof node.$ref !== "string" || node.$ref.length === 0) {
      fail(`${where}: "$ref" must be a non-empty string`);
    } else if (node.$ref.startsWith("https://thefreeoffice.org/")) {
      const target = node.$ref.slice(TFO_SPEC_BASE_URL.length);
      requireFile(target, `${where}.$ref`);
    }
  }
}

for (const file of schemaFiles) {
  const rel = relPath(file);
  const schema = parsedJson.get(rel);
  if (schema === undefined) continue; // parse error already reported
  if (!isPlainObject(schema)) {
    fail(`${rel}: JSON Schema root must be an object`);
    continue;
  }
  if (schema.$schema !== JSON_SCHEMA_2020_12) {
    fail(`${rel}: "$schema" must be ${JSON_SCHEMA_2020_12}`);
  }
  if (typeof schema.$id !== "string" || !schema.$id.startsWith("https://thefreeoffice.org/spec/schema/")) {
    fail(`${rel}: "$id" must start with https://thefreeoffice.org/spec/schema/`);
  }
  const hasType = "type" in schema;
  const hasComposition = ["oneOf", "anyOf", "allOf", "$ref"].some((key) => key in schema);
  if (!hasType && !hasComposition && !("const" in schema) && !("enum" in schema)) {
    fail(`${rel}: schema must declare type or a composition keyword`);
  }
  checkSchemaNode(schema, `schema ${rel}`);
}

// ---------------------------------------------------------------------------
// 3. Basic OpenAPI 3.1 YAML checks (no YAML dependency; text checks only).
// ---------------------------------------------------------------------------
const openapiFiles = walk(resolve(root, "spec/openapi"), (f) => /\.ya?ml$/i.test(f)).sort();
const checkedOpenapi = new Set();

function checkOpenapiFile(path, label) {
  const full = resolve(root, path);
  if (checkedOpenapi.has(full)) return;
  checkedOpenapi.add(full);
  if (!existsSync(full) || !statSync(full).isFile()) {
    fail(`${label}: OpenAPI file does not exist or is not a file: ${path}`);
    return;
  }
  const text = readFileSync(full, "utf8");
  if (text.trim() === "") {
    fail(`${label}: OpenAPI file is empty: ${path}`);
    return;
  }
  const meaningful = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#") && line !== "---");
  if (meaningful.length === 0) {
    fail(`${label}: OpenAPI file has no content: ${path}`);
    return;
  }
  if (!/^openapi:\s*["']?3\.1(?:\.[0-9]+)?["']?\s*$/.test(meaningful[0])) {
    fail(`${label}: OpenAPI file must start with "openapi: 3.1.x": ${path}`);
  }
  if (!/^paths:\s*$/m.test(text)) {
    fail(`${label}: OpenAPI file is missing a top-level "paths:" section: ${path}`);
  }
}

for (const file of openapiFiles) {
  checkOpenapiFile(relPath(file), "openapi");
}

// ---------------------------------------------------------------------------
// 4. Validate catalog metadata, referenced files and planned-entry policy.
// ---------------------------------------------------------------------------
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
const referencedSchemas = new Set();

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
  } else if (!entry.standards.every((item) => typeof item === "string" && item.trim() !== "")) {
    fail(`${label}: standards entries must be non-empty strings`);
  }
  if (!Array.isArray(entry.schemas)) fail(`${label}: schemas must be an array`);

  const key = `${entry.id}@${entry.version}`;
  if (seen.has(key)) fail(`${label}: duplicate id/version`);
  seen.add(key);

  if (typeof entry.spec === "string") requireFile(entry.spec, `${label}.spec`);

  for (const field of ["asyncapi", "idl"]) {
    if (field in entry) {
      if (typeof entry[field] !== "string" || entry[field].trim() === "") {
        fail(`${label}: "${field}" must be a non-empty string`);
      } else {
        requireFile(entry[field], `${label}.${field}`);
      }
    }
  }

  const conformance = entry.conformance ?? "";
  if (!conformance.startsWith("planned")) {
    requireFile(conformance, `${label}.conformance`);
  }

  const schemas = Array.isArray(entry.schemas) ? entry.schemas : [];
  if (entry.status === "planned" && schemas.length > 0) {
    fail(`${label}: planned protocol must keep schemas empty until artifacts exist (no dangling planned schemas)`);
  }
  for (const schema of schemas) {
    if (typeof schema !== "string" || schema.trim() === "") {
      fail(`${label}: schema entries must be non-empty strings`);
      continue;
    }
    if (requireFile(schema, `${label}.schemas`)) referencedSchemas.add(schema);
    if (/\.ya?ml$/i.test(schema)) checkOpenapiFile(schema, `${label}.schemas`);
    if (schema.endsWith(".schema.json") && schema.startsWith("spec/schema/") && !parsedJson.has(schema)) {
      if (!schemaFiles.includes(resolve(root, schema))) fail(`${label}: schema is not under spec/schema/*.schema.json: ${schema}`);
    }
  }

  if (entry.status === "stable") {
    if (schemas.length === 0) {
      fail(`${label}: stable protocol must reference at least one machine-readable schema`);
    }
    if (typeof conformance === "string" && conformance.startsWith("planned")) {
      fail(`${label}: stable protocol must have executable conformance evidence`);
    }
  }
}

for (const file of schemaFiles) {
  const rel = relPath(file);
  if (!referencedSchemas.has(rel)) {
    fail(`schema file is not referenced by any catalog entry: ${rel}`);
  }
}

if (errors.length > 0) {
  console.error(`protocol catalog validation failed (${errors.length} issue(s)):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

const protocolCount = catalog.protocols.length;
console.log(
  `protocol catalog: ok (${protocolCount} protocols; ` +
    `${catalog.protocols.filter((p) => p.visibility === "plugin").length} plugin-facing; ` +
    `${catalog.protocols.filter((p) => p.status === "stable").length} stable; ` +
    `${schemaFiles.length} schema files; ${checkedOpenapi.size} OpenAPI file(s))`
);
