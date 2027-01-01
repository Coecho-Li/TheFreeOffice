/**
 * Clean-room, bounded HTML -> Markdown/text extractor. No DOM or regex
 * backtracking on untrusted input: a single-pass tokenizer builds a bounded
 * lightweight tree, then renders headings, paragraphs, lists, links and text.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

interface HtmlElement {
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
}
type HtmlNode = HtmlElement | string;

export interface ExtractedHtml {
  title: string;
  description: string;
  markdown: string;
  truncated: boolean;
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const SKIP_SUBTREE_TAGS = new Set(["script", "style", "noscript", "svg", "template", "iframe", "object", "canvas", "math"]);
const RAW_TEXT_SKIP_TAGS = new Set(["script", "style"]);
const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "dd", "details", "div", "dl", "dt", "fieldset", "figcaption", "figure",
  "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre",
  "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul"
]);

function decodeEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});?/g, (match, body: string) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "";
      }
    }
    const named: Record<string, string> = {
      amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ",
      mdash: "—", ndash: "–", hellip: "…", copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»",
      ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", middot: "·", bull: "•", times: "×", divide: "÷",
      euro: "€", pound: "£", yen: "¥", cent: "¢", deg: "°", plusmn: "±", para: "¶", sect: "§"
    };
    const key = body.toLowerCase();
    return Object.prototype.hasOwnProperty.call(named, key) ? named[key]! : match;
  });
}

function parseAttributes(source: string, start: number, end: number): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = start;
  let guard = 0;
  while (i < end && guard++ < 512) {
    while (i < end && /\s/.test(source[i]!)) i++;
    if (i >= end || source[i] === "/" || source[i] === ">") break;
    const nameStart = i;
    while (i < end && !/[\s=/>]/.test(source[i]!)) i++;
    const name = source.slice(nameStart, i).toLowerCase();
    if (!name) {
      i++;
      continue;
    }
    while (i < end && /\s/.test(source[i]!)) i++;
    let value = "";
    if (source[i] === "=") {
      i++;
      while (i < end && /\s/.test(source[i]!)) i++;
      const quote = source[i];
      if (quote === '"' || quote === "'") {
        i++;
        const valStart = i;
        while (i < end && source[i] !== quote) i++;
        value = source.slice(valStart, i);
        if (i < end) i++;
      } else {
        const valStart = i;
        while (i < end && !/[\s>]/.test(source[i]!)) i++;
        value = source.slice(valStart, i);
      }
    }
    if (name.length <= 64 && Object.keys(attrs).length < 64) attrs[name] = decodeEntities(value).slice(0, 4096);
  }
  return attrs;
}

function parseHtmlTree(html: string): HtmlElement {
  const root: HtmlElement = { tag: "#root", attrs: {}, children: [] };
  const stack: HtmlElement[] = [root];
  const lower = html.toLowerCase();
  let i = 0;
  let nodes = 0;
  const maxNodes = 60_000;
  const appendText = (text: string) => {
    if (!text) return;
    const parent = stack[stack.length - 1]!;
    const last = parent.children[parent.children.length - 1];
    if (typeof last === "string") parent.children[parent.children.length - 1] = last + text;
    else if (nodes++ < maxNodes) parent.children.push(text);
  };

  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      appendText(decodeEntities(html.slice(i)));
      break;
    }
    if (lt > i) appendText(decodeEntities(html.slice(i, lt)));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith("<![CDATA[", lt)) {
      const end = html.indexOf("]]>", lt + 9);
      if (end < 0) break;
      appendText(html.slice(lt + 9, end));
      i = end + 3;
      continue;
    }
    let j = lt + 1;
    if (j >= html.length) break;
    if (html[j] === "!" || html[j] === "?") {
      const end = html.indexOf(">", j + 1);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    const closing = html[j] === "/";
    if (closing) j++;
    const nameStart = j;
    while (j < html.length && /[A-Za-z0-9:_-]/.test(html[j]!)) j++;
    if (j === nameStart) {
      appendText("<");
      i = lt + 1;
      continue;
    }
    const tag = html.slice(nameStart, j).toLowerCase();
    // Find the end of the tag, respecting quoted attribute values.
    let end = j;
    let quote: string | null = null;
    while (end < html.length) {
      const ch = html[end]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      end++;
      if (end - lt > 65_536) break;
    }
    if (end >= html.length || html[end] !== ">") {
      // Malformed tag without a closing '>': ignore the remainder safely.
      break;
    }
    const rawInside = html.slice(j, end);
    const selfClosing = /\/\s*$/.test(rawInside) || VOID_TAGS.has(tag);
    i = end + 1;

    if (closing) {
      for (let s = stack.length - 1; s > 0; s--) {
        if (stack[s]!.tag === tag) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    if (SKIP_SUBTREE_TAGS.has(tag)) {
      if (RAW_TEXT_SKIP_TAGS.has(tag) || selfClosing) {
        if (!selfClosing) {
          const needle = `</${tag}`;
          const closeIdx = lower.indexOf(needle, i);
          if (closeIdx < 0) {
            i = html.length;
          } else {
            const closeEnd = html.indexOf(">", closeIdx + needle.length);
            i = closeEnd < 0 ? html.length : closeEnd + 1;
          }
        }
        continue;
      }
      // Non-raw skipped subtree: skip balanced occurrences of the same tag.
      let depth = 1;
      let scan = i;
      while (scan < html.length && depth > 0) {
        const nextLt = html.indexOf("<", scan);
        if (nextLt < 0) {
          scan = html.length;
          break;
        }
        if (lower.startsWith(`</${tag}`, nextLt)) {
          depth--;
          const closeEnd = html.indexOf(">", nextLt + 2 + tag.length);
          scan = closeEnd < 0 ? html.length : closeEnd + 1;
        } else if (lower.startsWith(`<${tag}`, nextLt) && /[\s/>]/.test(html[nextLt + 1 + tag.length] ?? "")) {
          depth++;
          const closeEnd = html.indexOf(">", nextLt + 1 + tag.length);
          scan = closeEnd < 0 ? html.length : closeEnd + 1;
        } else {
          scan = nextLt + 1;
        }
      }
      i = scan;
      continue;
    }

    if (nodes >= maxNodes) continue;
    const attrs = parseAttributes(html, j, end);
    const element: HtmlElement = { tag, attrs, children: [] };
    stack[stack.length - 1]!.children.push(element);
    nodes++;
    if (!selfClosing && !VOID_TAGS.has(tag) && stack.length < 256) stack.push(element);
  }
  return root;
}

function textOf(node: HtmlNode): string {
  if (typeof node === "string") return node;
  if (node.tag === "br") return "\n";
  let out = "";
  for (const child of node.children) out += textOf(child);
  return out;
}

function collapseInline(text: string): string {
  return text.replace(/[ \t\r\f\v]+/g, " ").replace(/ *\n */g, "\n").trim();
}

function safeHref(href: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (!["http:", "https:", "mailto:"].includes(url.protocol)) return null;
    return url.toString().slice(0, 1000);
  } catch {
    return null;
  }
}

function renderInline(node: HtmlNode): string {
  if (typeof node === "string") return node;
  const tag = node.tag;
  if (tag === "br") return "\n";
  if (tag === "a") {
    const inner = collapseInline(node.children.map(renderInline).join("")).replace(/\n+/g, " ");
    const href = safeHref(node.attrs.href ?? "");
    if (!inner) return href ? href : "";
    return href ? `[${inner}](${href})` : inner;
  }
  if (tag === "code" || tag === "kbd" || tag === "samp") {
    const inner = collapseInline(node.children.map(renderInline).join("")).replace(/`/g, "'");
    return inner ? `\`${inner}\`` : "";
  }
  if (tag === "strong" || tag === "b") {
    const inner = collapseInline(node.children.map(renderInline).join(""));
    return inner ? `**${inner}**` : "";
  }
  if (tag === "em" || tag === "i") {
    const inner = collapseInline(node.children.map(renderInline).join(""));
    return inner ? `*${inner}*` : "";
  }
  if (tag === "img") {
    const alt = collapseInline(node.attrs.alt ?? "");
    return alt ? alt : "";
  }
  return node.children.map(renderInline).join("");
}

function isBlock(node: HtmlNode): boolean {
  return typeof node !== "string" && BLOCK_TAGS.has(node.tag);
}

function renderBlocks(node: HtmlElement, depth = 0): string[] {
  if (depth > 80) return [];
  const tag = node.tag;
  if (tag === "head") return [];
  if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4" || tag === "h5" || tag === "h6") {
    const text = collapseInline(renderInline(node)).replace(/\n+/g, " ");
    return text ? [`${"#".repeat(Number(tag[1]))} ${text}`] : [];
  }
  if (tag === "pre") {
    const raw = textOf(node).replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "");
    return raw ? ["```\n" + raw.slice(0, 20_000) + "\n```"] : [];
  }
  if (tag === "blockquote") {
    const inner = renderBlocks({ ...node, tag: "div" }, depth + 1).join("\n\n");
    return inner ? [inner.split("\n").map((line) => `> ${line}`).join("\n")] : [];
  }
  if (tag === "ul" || tag === "ol") {
    const out: string[] = [];
    let index = 1;
    for (const child of node.children) {
      if (typeof child === "string") {
        const text = collapseInline(child);
        if (text) out.push(`- ${text}`);
        continue;
      }
      if (child.tag !== "li") continue;
      const inlineParts: string[] = [];
      const subBlocks: string[] = [];
      for (const part of child.children) {
        if (isBlock(part)) subBlocks.push(...renderBlocks(part as HtmlElement, depth + 1));
        else inlineParts.push(renderInline(part));
      }
      const inline = collapseInline(inlineParts.join(" ")).replace(/\n+/g, " ");
      const prefix = tag === "ol" ? `${index++}. ` : "- ";
      const body = [inline, ...subBlocks].filter(Boolean).join("\n  ");
      if (body) out.push(prefix + body.replace(/\n/g, "\n  "));
    }
    return out.length ? [out.join("\n")] : [];
  }
  if (tag === "table") {
    const lines: string[] = [];
    const walkRow = (el: HtmlElement) => {
      for (const child of el.children) {
        if (typeof child === "string") continue;
        if (child.tag === "tr") {
          const cells: string[] = [];
          for (const cell of child.children) {
            if (typeof cell !== "string" && (cell.tag === "td" || cell.tag === "th")) {
              cells.push(collapseInline(renderInline(cell)).replace(/\n+/g, " "));
            }
          }
          if (cells.some(Boolean)) lines.push(cells.join(" | "));
        } else if (child.tag === "thead" || child.tag === "tbody" || child.tag === "tfoot") {
          walkRow(child);
        }
      }
    };
    walkRow(node);
    return lines.length ? [lines.join("\n")] : [];
  }
  if (tag === "hr") return ["---"];
  if (tag === "tr") {
    const cells = node.children
      .filter((c): c is HtmlElement => typeof c !== "string" && (c.tag === "td" || c.tag === "th"))
      .map((c) => collapseInline(renderInline(c)).replace(/\n+/g, " "));
    return cells.some(Boolean) ? [cells.join(" | ")] : [];
  }
  if (tag === "td" || tag === "th") {
    const inline = collapseInline(renderInline(node)).replace(/\n+/g, " ");
    return inline ? [inline] : [];
  }

  const blocks: string[] = [];
  let inlineBuffer = "";
  const flush = () => {
    const text = collapseInline(inlineBuffer);
    if (text) blocks.push(text);
    inlineBuffer = "";
  };
  for (const child of node.children) {
    if (isBlock(child)) {
      flush();
      blocks.push(...renderBlocks(child as HtmlElement, depth + 1));
    } else {
      inlineBuffer += renderInline(child);
    }
  }
  flush();
  return blocks;
}

function normalizeMarkdown(blocks: string[]): string {
  return blocks
    .map((block) => block.split("\n").map((line) => line.replace(/[ \t]+$/g, "")).join("\n").trim())
    .filter(Boolean)
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function findPrimary(root: HtmlElement): HtmlElement {
  const findTag = (node: HtmlElement, tag: string): HtmlElement | null => {
    for (const child of node.children) {
      if (typeof child === "string") continue;
      if (child.tag === tag && textOf(child).trim().length > 0) return child;
      const found = findTag(child, tag);
      if (found) return found;
    }
    return null;
  };
  return findTag(root, "main") ?? findTag(root, "article") ?? findTag(root, "body") ?? root;
}

function collectHead(root: HtmlElement, out: { title: string; description: string }): void {
  let titleSeen = false;
  const visit = (node: HtmlElement) => {
    for (const child of node.children) {
      if (typeof child === "string") continue;
      if (child.tag === "title" && !titleSeen) {
        const text = collapseInline(textOf(child)).replace(/\n+/g, " ");
        if (text) {
          out.title = text.slice(0, 300);
          titleSeen = true;
        }
      } else if (child.tag === "meta") {
        const name = (child.attrs.name ?? child.attrs.property ?? "").toLowerCase();
        if (["description", "og:description", "twitter:description"].includes(name)) {
          const desc = collapseInline(child.attrs.content ?? "").replace(/\n+/g, " ");
          if (desc && (!out.description || name === "description")) out.description = desc.slice(0, 500);
        }
      } else if (child.tag === "head" || child.tag === "html") {
        visit(child);
      }
    }
  };
  visit(root);
}

export function extractHtml(rawHtml: string, maxChars = 6000): ExtractedHtml {
  const html = String(rawHtml ?? "");
  const root = parseHtmlTree(html);
  const meta = { title: "", description: "" };
  collectHead(root, meta);
  const primary = findPrimary(root);
  let blocks = renderBlocks(primary);
  let markdown = normalizeMarkdown(blocks);
  if (!markdown) {
    // Fall back to whole document body text when main/article only held empty scaffolding.
    const body = root.children.find((c): c is HtmlElement => typeof c !== "string" && c.tag === "body") ?? root;
    blocks = [];
    let buffer: string[] = [];
    for (const child of body.children) {
      if (typeof child === "string") buffer.push(child);
      else if (child.tag !== "head") buffer.push(renderBlocks(child, 0).join("\n\n"));
    }
    markdown = normalizeMarkdown([...buffer]);
  }
  let truncated = false;
  const limit = Math.max(1, maxChars);
  if (markdown.length > limit) {
    const marker = "\n...[truncated]";
    markdown = limit <= marker.length
      ? markdown.slice(0, limit)
      : markdown.slice(0, limit - marker.length) + marker;
    truncated = true;
  }
  return { ...meta, markdown, truncated };
}
