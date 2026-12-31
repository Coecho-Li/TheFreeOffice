#!/usr/bin/env node
// Generate CSS custom properties from DTCG tokens (single source of truth).
// SPDX-License-Identifier: LGPL-3.0-or-later
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const tokensPath = resolve(here, "../tokens/tokens.json");
const outPath = resolve(here, "../src/tokens.css");
const tokens = JSON.parse(readFileSync(tokensPath, "utf8"));

function resolveRef(value, root) {
  if (typeof value === "string") {
    const m = /^\{(.+)\}$/.exec(value);
    if (!m) return value;
    const node = m[1].split(".").reduce((o, k) => o?.[k], root);
    if (node && typeof node === "object" && "$value" in node) return resolveRef(node.$value, root);
    throw new Error(`Unresolved token reference: ${value}`);
  }
  return value;
}

function flatten(obj, prefix, out, root) {
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith("$")) continue;
    const next = prefix ? `${prefix}-${k}` : k;
    if (v && typeof v === "object" && "$value" in v) {
      const val = resolveRef(v.$value, root);
      out.set(next, val);
    } else if (v && typeof v === "object") {
      flatten(v, next, out, root);
    }
  }
}

function kebab(s) {
  return s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

function cssValue(v) {
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "number") return String(v);
  return String(v);
}

const flat = new Map();
flatten(tokens, "tfo", flat, tokens);

function varsFor(theme, rawPrefixes) {
  const lines = [];
  for (const [name, val] of flat.entries()) {
    const parts = name.split("-");
    const group = parts[1];
    if (theme === "light") {
      if (group === "color" && parts[2] === "semantic" && parts[3] === "light") {
        const short = parts.slice(4).join("-");
        lines.push(`  --tfo-color-${kebab(short)}: ${cssValue(val)};`);
      } else if (group === "color" && parts[2] === "status") {
        lines.push(`  --tfo-color-status-${parts[3]}: ${cssValue(val)};`);
      } else if (!rawPrefixes.includes(group)) {
        lines.push(`  --${kebab(name)}: ${cssValue(val)};`);
      }
    } else if (group === "color" && parts[2] === "semantic" && parts[3] === "dark") {
      const short = parts.slice(4).join("-");
      lines.push(`  --tfo-color-${kebab(short)}: ${cssValue(val)};`);
    }
  }
  return lines.join("\n");
}

const light = varsFor("light", ["color"]);
const dark = varsFor("dark", ["color"]);
const palette = [...flat.entries()]
  .filter(([name]) => name.startsWith("tfo-color-base"))
  .map(([name, val]) => `  --${kebab(name)}: ${cssValue(val)};`)
  .join("\n");

const css = `/* Generated from packages/design/tokens/tokens.json — do not edit by hand. */
:root {
${palette}
${light}
  color-scheme: light;
}
:root[data-theme="dark"] {
${dark}
  color-scheme: dark;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${dark.split("\n").map((l) => "  " + l).join("\n")}
    color-scheme: dark;
  }
}
@media (prefers-reduced-motion: reduce) {
  :root {
    --tfo-motion-fast: 0ms;
    --tfo-motion-normal: 0ms;
    --tfo-motion-slow: 0ms;
  }
}
`;
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, css);
console.log(`generated ${outPath}`);
void tokensPath;
