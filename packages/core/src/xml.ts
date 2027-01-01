/**
 * Minimal clean-room XML reader/writer helpers shared by OOXML and ODF
 * import/export. Works in browsers and Node without external dependencies.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TfoError } from "./types.ts";

export interface XmlNode {
  /** Qualified tag name as written (for example `w:p`). */
  name: string;
  /** Local name without namespace prefix (for example `p`). */
  local: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Direct text content of this element (entities already decoded). */
  text: string;
  /** Mixed content in document order (strings and child nodes). */
  content: (string | XmlNode)[];
}

const ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0"
};

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITY_MAP[entity] ?? whole;
  });
}

/** Escape text or an attribute value for XML output. */
export function xmlEscape(value: string, attribute = false): string {
  let out = value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  if (attribute) out = out.replace(/"/g, "&quot;").replace(/\r/g, "&#13;").replace(/\n/g, "&#10;").replace(/\t/g, "&#9;");
  return out;
}

function localNameOf(name: string): string {
  const idx = name.indexOf(":");
  return idx >= 0 ? name.slice(idx + 1) : name;
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source))) {
    const name = match[1]!;
    attrs[name] = decodeXmlEntities(match[2] ?? match[3] ?? "");
  }
  return attrs;
}

function makeNode(name: string, attrs: Record<string, string>): XmlNode {
  return { name, local: localNameOf(name), attrs, children: [], text: "", content: [] };
}

/** Parse an XML document into a lightweight element tree. Throws TfoError on malformed markup. */
export function parseXml(source: string): XmlNode {
  const src = source.replace(/^\uFEFF/, "");
  const stack: XmlNode[] = [];
  let root: XmlNode | undefined;
  let i = 0;
  const len = src.length;

  while (i < len) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      const tail = decodeXmlEntities(src.slice(i));
      if (stack.length > 0) {
        stack[stack.length - 1]!.text += tail;
        stack[stack.length - 1]!.content.push(tail);
      }
      break;
    }
    if (lt > i) {
      const text = decodeXmlEntities(src.slice(i, lt));
      if (stack.length > 0) {
        stack[stack.length - 1]!.text += text;
        stack[stack.length - 1]!.content.push(text);
      }
    }
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      if (end < 0) throw new TfoError("E_INVALID_XML", "Unterminated XML comment");
      i = end + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const end = src.indexOf("]]>", lt + 9);
      if (end < 0) throw new TfoError("E_INVALID_XML", "Unterminated CDATA section");
      if (stack.length > 0) {
        const cdata = src.slice(lt + 9, end);
        stack[stack.length - 1]!.text += cdata;
        stack[stack.length - 1]!.content.push(cdata);
      }
      i = end + 3;
      continue;
    }
    if (src.startsWith("<?", lt)) {
      const end = src.indexOf("?>", lt + 2);
      if (end < 0) throw new TfoError("E_INVALID_XML", "Unterminated processing instruction");
      i = end + 2;
      continue;
    }
    if (src.startsWith("<!", lt)) {
      // DOCTYPE and similar declarations; skip an optional internal subset.
      let j = lt + 2;
      let bracketDepth = 0;
      while (j < len) {
        const ch = src[j]!;
        if (ch === "[") bracketDepth++;
        else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
        else if (ch === ">" && bracketDepth === 0) break;
        j++;
      }
      i = j + 1;
      continue;
    }
    if (src.startsWith("</", lt)) {
      const end = src.indexOf(">", lt + 2);
      if (end < 0) throw new TfoError("E_INVALID_XML", "Unterminated closing tag");
      const name = src.slice(lt + 2, end).trim();
      const open = stack.pop();
      if (!open) throw new TfoError("E_INVALID_XML", `Unexpected closing tag </${name}>`);
      if (open.name !== name) throw new TfoError("E_INVALID_XML", `Mismatched closing tag </${name}> for <${open.name}>`);
      i = end + 1;
      continue;
    }
    // Start tag: scan to the matching `>` outside quotes.
    let j = lt + 1;
    let quote: string | null = null;
    while (j < len) {
      const ch = src[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j++;
    }
    if (j >= len) throw new TfoError("E_INVALID_XML", "Unterminated start tag");
    const raw = src.slice(lt + 1, j);
    const selfClosing = raw.endsWith("/");
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const nameMatch = /^([^\s/>]+)/.exec(body);
    if (!nameMatch) throw new TfoError("E_INVALID_XML", "Invalid start tag");
    const name = nameMatch[1]!;
    const attrs = parseAttributes(body.slice(name.length));
    const node = makeNode(name, attrs);
    if (stack.length > 0) {
      stack[stack.length - 1]!.children.push(node);
      stack[stack.length - 1]!.content.push(node);
    } else if (!root) {
      root = node;
    } else {
      throw new TfoError("E_INVALID_XML", "Multiple root elements");
    }
    if (!selfClosing) stack.push(node);
    i = j + 1;
  }
  if (stack.length > 0) throw new TfoError("E_INVALID_XML", `Unclosed XML element <${stack[stack.length - 1]!.name}>`);
  if (!root) throw new TfoError("E_INVALID_XML", "XML document has no root element");
  return root;
}

/** Direct children whose local name matches. */
export function childrenOf(node: XmlNode | undefined, local: string): XmlNode[] {
  if (!node) return [];
  return node.children.filter((c) => c.local === local || c.name === local);
}

export function firstChild(node: XmlNode | undefined, local: string): XmlNode | undefined {
  if (!node) return undefined;
  return node.children.find((c) => c.local === local || c.name === local);
}

/** Attribute lookup by exact name or local name (namespace-prefix agnostic). */
export function attrOf(node: XmlNode | undefined, name: string): string | undefined {
  if (!node) return undefined;
  if (node.attrs[name] !== undefined) return node.attrs[name];
  for (const [key, value] of Object.entries(node.attrs)) {
    if (localNameOf(key) === name) return value;
  }
  return undefined;
}

/** Recursively collect all descendant elements with a given local name. */
export function descendants(node: XmlNode | undefined, local?: string): XmlNode[] {
  if (!node) return [];
  const out: XmlNode[] = [];
  const walk = (n: XmlNode) => {
    for (const child of n.children) {
      if (!local || child.local === local) out.push(child);
      walk(child);
    }
  };
  walk(node);
  return out;
}

export function firstDescendant(node: XmlNode | undefined, local: string): XmlNode | undefined {
  if (!node) return undefined;
  for (const child of node.children) {
    if (child.local === local) return child;
    const deep = firstDescendant(child, local);
    if (deep) return deep;
  }
  return undefined;
}

/** Concatenate all descendant text (direct text included) in document order. */
export function textOf(node: XmlNode | undefined): string {
  if (!node) return "";
  if (node.content.length === 0) return node.text;
  let out = "";
  for (const part of node.content) out += typeof part === "string" ? part : textOf(part);
  return out;
}

/** Serialize an XML element tree back to markup (prefixes/attributes preserved). */
export function serializeXml(node: XmlNode): string {
  const attrs = Object.entries(node.attrs)
    .map(([key, value]) => ` ${key}="${xmlEscape(value, true)}"`)
    .join("");
  let inner = "";
  if (node.content.length > 0) {
    for (const part of node.content) inner += typeof part === "string" ? xmlEscape(part) : serializeXml(part);
  } else {
    inner = xmlEscape(node.text);
  }
  if (!inner) return `<${node.name}${attrs}/>`;
  return `<${node.name}${attrs}>${inner}</${node.name}>`;
}
