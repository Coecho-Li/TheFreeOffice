/**
 * Text functions (LEFT/RIGHT/MID/FIND/SEARCH/SUBSTITUTE/TEXT/TEXTJOIN/
 * TEXTBEFORE/TEXTAFTER/REGEX/NUMBERVALUE/BASE/DECIMAL/ROMAN...).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { EvalValue, FunctionContext } from "./types.ts";
import {
  arg,
  argCountError,
  asBool,
  asNumber,
  asText,
  flatten,
  formatNumeric,
  hasWildcard,
  isError,
  isOmitted,
  isRange,
  numArg,
  parseLocaleNumber,
  scalarArg,
  scalarOf,
  textArg,
  wildcardRegex
} from "./values.ts";
import { parseDateTimeText } from "./date.ts";

function groupDigits(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function roundHalfAway(x: number): number {
  return x >= 0 ? Math.floor(x + 0.5) : Math.ceil(x - 0.5);
}

function pad(n: number, width: number, ch = "0"): string {
  return String(Math.abs(n)).padStart(width, ch);
}

/** Format date/time tokens inside a TEXT pattern. */
function formatDatePattern(serial: number, pattern: string): string {
  const whole = Math.floor(serial);
  // Use the 1900 serial system; Date.UTC(1899,11,30)+serial*days matches modern dates.
  const d = new Date(Date.UTC(1899, 11, 30) + whole * 86400000);
  const frac = serial - whole;
  let totalSeconds = Math.round(frac * 86400);
  if (totalSeconds >= 86400) totalSeconds = 86399;
  const h24 = Math.floor(totalSeconds / 3600);
  const minute = Math.floor((totalSeconds % 3600) / 60);
  const second = totalSeconds % 60;
  const hasAmPm = /AM\/PM|A\/P/i.test(pattern);
  const h = hasAmPm ? (h24 % 12 === 0 ? 12 : h24 % 12) : h24;
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const monthsShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const daysShort = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === '"') {
      const end = pattern.indexOf('"', i + 1);
      if (end < 0) {
        out += pattern.slice(i + 1);
        break;
      }
      out += pattern.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (ch === "\\" && i + 1 < pattern.length) {
      out += pattern[i + 1]!;
      i += 2;
      continue;
    }
    const rest = pattern.slice(i);
    const lower = rest.toLowerCase();
    const matchToken = (re: RegExp): string | null => {
      const m = re.exec(rest);
      return m && m.index === 0 ? m[0] : null;
    };
    if (lower.startsWith("am/pm")) {
      out += h24 < 12 ? "AM" : "PM";
      i += 5;
      continue;
    }
    if (lower.startsWith("a/p")) {
      out += h24 < 12 ? "A" : "P";
      i += 3;
      continue;
    }
    const tok = matchToken(/^(yyyy|yyy|yy|y|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|00)/i);
    if (tok) {
      const t = tok.toLowerCase();
      if (t === "yyyy" || t === "yyy") out += pad(d.getUTCFullYear(), 4);
      else if (t === "yy" || t === "y") out += pad(d.getUTCFullYear() % 100, 2);
      else if (t === "mmmm") out += months[d.getUTCMonth()]!;
      else if (t === "mmm") out += monthsShort[d.getUTCMonth()]!;
      else if (t === "mm") {
        // Heuristic: mm following h or before s is minutes; approximate by preceding char.
        const prev = pattern[i - 1];
        if (prev && /[hs:]/i.test(prev)) out += pad(minute, 2);
        else out += pad(d.getUTCMonth() + 1, 2);
      } else if (t === "m") {
        const prev = pattern[i - 1];
        if (prev && /[hs:]/i.test(prev)) out += String(minute);
        else out += String(d.getUTCMonth() + 1);
      } else if (t === "dddd") out += days[d.getUTCDay()]!;
      else if (t === "ddd") out += daysShort[d.getUTCDay()]!;
      else if (t === "dd") out += pad(d.getUTCDate(), 2);
      else if (t === "d") out += String(d.getUTCDate());
      else if (t === "hh") out += pad(h, 2);
      else if (t === "h") out += String(h);
      else if (t === "ss") out += pad(second, 2);
      else if (t === "s") out += String(second);
      else out += tok;
      i += tok.length;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Format a number with an Excel/Calc number format pattern (practical subset). */
export function formatNumberPattern(value: number, pattern: string): string {
  const sections = pattern.split(";");
  let section: string;
  let useAbs = false;
  if (sections.length === 1) section = sections[0]!;
  else if (value > 0) section = sections[0]!;
  else if (value < 0) {
    section = sections[1] ?? sections[0]!;
    useAbs = sections.length > 1;
  } else section = sections[2] ?? sections[0]!;
  if (/^general$/i.test(section.trim())) return formatNumeric(value);
  if (section.includes("@")) return section.replace(/@/g, formatNumeric(value));
  const isDateLike = /(?:y|d|h|s|am\/pm|a\/p)/i.test(section) && !/[#0]/.test(section);
  if (isDateLike) return formatDatePattern(value, section);
  // Time-only tokens "hh:mm" or "mm:ss"
  if (/(?:h|s)/i.test(section) && /:/.test(section) && !/[#0]/.test(section)) {
    return formatDatePattern(value, section);
  }
  const negative = value < 0 && !useAbs && sections.length === 1;
  let num = useAbs ? Math.abs(value) : value;
  if (negative) num = Math.abs(num);
  // Strip quoted literals for structure analysis but preserve them for output.
  const literals: string[] = [];
  let work = section.replace(/"([^"]*)"/g, (_m, s: string) => {
    literals.push(s);
    return `\u0000${literals.length - 1}\u0000`;
  });
  work = work.replace(/\\(.)/g, (_m, c: string) => {
    literals.push(c);
    return `\u0000${literals.length - 1}\u0000`;
  });
  const percentCount = (work.match(/%/g) ?? []).length;
  num *= Math.pow(100, percentCount);
  const sciMatch = /[Ee]([+-])(0+)/.exec(work);
  if (sciMatch) {
    const mantissaPattern = work.slice(0, sciMatch.index);
    const dec = /\.([0#]+)/.exec(mantissaPattern)?.[1]?.length ?? 0;
    const expDigits = sciMatch[2]!.length;
    const exp = num === 0 ? 0 : Math.floor(Math.log10(Math.abs(num)));
    const mantissa = num / Math.pow(10, exp);
    let fixed = mantissa.toFixed(dec);
    if (dec === 0) fixed = String(roundHalfAway(mantissa));
    const expStr = `${exp < 0 ? "-" : sciMatch[1] === "+" ? "+" : ""}${pad(Math.abs(exp), expDigits)}`;
    let result = `${fixed}E${expStr}`;
    if (negative) result = `-${result}`;
    return result.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => literals[Number(i)] ?? "");
  }
  const decimalPos = work.indexOf(".");
  let intPattern = decimalPos >= 0 ? work.slice(0, decimalPos) : work;
  let fracPattern = decimalPos >= 0 ? work.slice(decimalPos + 1) : "";
  // Remove currency symbols/literals from pattern ends but keep track of prefix/suffix.
  const prefixMatch = /^[^#0?,.]*/.exec(intPattern);
  const prefix = (prefixMatch?.[0] ?? "").replace(/[()]/g, "");
  intPattern = intPattern.slice(prefix.length);
  const numericIntTokens = intPattern.replace(/[^#0?,]/g, "");
  const useGrouping = numericIntTokens.includes(",");
  const minIntDigits = (numericIntTokens.match(/0/g) ?? []).length;
  const fracDigits = (fracPattern.match(/[0#?]/g) ?? []).length;
  const minFracDigits = (fracPattern.match(/0/g) ?? []).length;
  const maxFracDigits = fracDigits;
  let fixed = num.toFixed(Math.max(0, maxFracDigits));
  if (maxFracDigits > 0) {
    // Trim optional trailing zeros down to minFracDigits.
    let [ip, fp = ""] = fixed.split(".");
    while (fp.length > minFracDigits && fp.endsWith("0")) fp = fp.slice(0, -1);
    fixed = fp.length ? `${ip}.${fp}` : ip!;
  }
  let [intPart = "0", fracPart] = fixed.split(".");
  if (intPart === "0" && minIntDigits === 0 && maxFracDigits > 0) intPart = "";
  if (intPart.length < minIntDigits) intPart = intPart.padStart(minIntDigits, "0");
  if (useGrouping) intPart = groupDigits(intPart);
  let result = `${intPart}${fracPart !== undefined ? `.${fracPart}` : ""}`;
  const percent = "%".repeat(percentCount);
  result = `${prefix}${result}${percent}`;
  if (negative) result = `-${result}`;
  // Preserve simple suffix after numeric tokens (e.g. " kg").
  const suffixMatch = /([#0?,][^#0?,.]*)$/.exec(work);
  if (suffixMatch) {
    const tail = suffixMatch[1]!.replace(/^[#0?,]+/, "");
    if (tail && !/[0#%]/.test(tail)) result += tail;
  }
  result = result.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => literals[Number(i)] ?? "");
  return result;
}

function parseNumericText(raw: string): number | null {
  let s = raw.trim();
  if (s === "") return null;
  // Dates in VALUE().
  const dt = parseDateTimeText(s);
  if (dt && dt.hasDate) return dt.serial;
  if (dt && dt.hasTime) return dt.serial;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[$€£¥₹\s\u00a0]/g, "");
  const n = parseLocaleNumber(s);
  if (n === null) return null;
  return negative ? -n : n;
}

function charToHalfWidth(s: string): string {
  return s.replace(/[\uff01-\uff5e]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, " ");
}

function charToFullWidth(s: string): string {
  return s.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)).replace(/ /g, "\u3000");
}

function romanNumeral(num: number, form: number): string | CalcError {
  if (num < 0 || num > 3999) return new CalcError("#VALUE!");
  if (num === 0) return "";
  const table: Array<[number, string]> = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
    [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]
  ];
  let n = Math.trunc(num);
  let out = "";
  for (const [v, sym] of table) {
    while (n >= v) {
      out += sym;
      n -= v;
    }
  }
  if (form === 0) return out;
  // Simplified forms 1..4 by replacing repeated subtractive sequences.
  if (form === 1 && out.includes("IIII")) out = out.replace("IIII", "IV");
  if (form === 2) out = out.replace("IIII", "IV").replace("VIIII", "IX").replace("XXXX", "XL").replace("LXXXX", "XC").replace("CCCC", "CD").replace("DCCCC", "CM");
  if (form === 3) out = out.replace("VIIII", "IX").replace("LXXXX", "XC").replace("DCCCC", "CM");
  if (form === 4) out = out.replace("IIII", "IV").replace("VIIII", "IX").replace("XXXX", "XL").replace("LXXXX", "XC").replace("CCCC", "CD").replace("DCCCC", "CM")
    .replace("V", "IIIII").replace("L", "XXXXX").replace("D", "CCCCC");
  return out;
}

function arabicNumeral(text: string): number | CalcError {
  const s = text.trim().toUpperCase();
  if (s === "") return 0;
  const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  let prev = 0;
  for (let i = s.length - 1; i >= 0; i--) {
    const ch = s[i]!;
    const v = values[ch];
    if (v === undefined) {
      if (ch === "-") return new CalcError("#VALUE!");
      continue;
    }
    if (v < prev) total -= v;
    else {
      total += v;
      prev = v;
    }
  }
  return total < 0 ? new CalcError("#VALUE!") : total;
}

function textBeforeAfter(ctx: FunctionContext, after: boolean): EvalValue {
  const textRaw = textArg(ctx, 0);
  const delimRaw = textArg(ctx, 1);
  if (isError(textRaw)) return textRaw;
  if (isError(delimRaw)) return delimRaw;
  const text = textRaw as string;
  const delim = delimRaw as string;
  if (delim === "") return after ? text : "";
  const instanceRaw = arg(ctx, 2) !== undefined ? numArg(ctx, 2, 1) : 1;
  if (isError(instanceRaw)) return instanceRaw;
  const instance = Math.trunc(instanceRaw);
  if (instance === 0) return new CalcError("#VALUE!");
  const matchModeRaw = arg(ctx, 3) !== undefined ? numArg(ctx, 3, 0) : 0;
  if (isError(matchModeRaw)) return matchModeRaw;
  const matchMode = Math.trunc(matchModeRaw);
  const matchEnd = arg(ctx, 4) !== undefined ? asBool(arg(ctx, 4)) : false;
  if (isError(matchEnd)) return matchEnd;
  const notFound = arg(ctx, 5);
  const hay = matchMode === 1 ? text.toLowerCase() : text;
  const needle = matchMode === 1 ? delim.toLowerCase() : delim;
  const positions: number[] = [];
  let from = 0;
  for (;;) {
    const at = hay.indexOf(needle, from);
    if (at < 0) break;
    positions.push(at);
    from = at + Math.max(1, needle.length);
  }
  let idx: number;
  if (instance > 0) {
    if (instance > positions.length) {
      if (matchEnd && instance === positions.length + 1) {
        return after ? "" : text;
      }
      return notFound !== undefined ? notFound : new CalcError("#N/A");
    }
    idx = positions[instance - 1]!;
  } else {
    const count = -instance;
    if (count > positions.length) {
      if (matchEnd && count === positions.length + 1) return after ? "" : text;
      return notFound !== undefined ? notFound : new CalcError("#N/A");
    }
    idx = positions[positions.length - count]!;
  }
  return after ? text.slice(idx + delim.length) : text.slice(0, idx);
}


// --- BAHTTEXT, FILTERXML and WEBSERVICE hooks -------------------------------

const BAHT_DIGITS = ["ศูนย์", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"];
const BAHT_POW10 = ["", "", "ร้อย", "พัน", "หมื่น", "แสน"];

function bahtDigit(digit: string): string {
  return BAHT_DIGITS[Number(digit)] ?? "";
}

function bahtBlock(block: string): string {
  let out = "";
  for (let i = 0; i < block.length - 2; i++) {
    const ch = block[i]!;
    if (ch !== "0") {
      const pow = block.length - 1 - i;
      out += bahtDigit(ch) + (BAHT_POW10[pow] ?? "");
    }
  }
  const ten = block.length > 1 ? block[block.length - 2]! : "0";
  const one = block[block.length - 1]!;
  if (ten >= "1") {
    if (ten >= "3") out += bahtDigit(ten);
    else if (ten === "2") out += "ยี่";
    out += "สิบ";
  }
  if (ten > "0" && one === "1") out += "เอ็ด";
  else if (one > "0") out += bahtDigit(one);
  return out;
}

/** Convert a number to Thai Baht text using Calc's BAHTTEXT rules. */
function bahtText(value: number): string | CalcError {
  if (!Number.isFinite(value)) return new CalcError("#NUM!");
  const fixed = Math.abs(value).toFixed(2);
  if (!/^\d+\.\d{2}$/.test(fixed)) return new CalcError("#NUM!");
  const dot = fixed.length - 3;
  let baht = fixed.slice(0, dot).replace(/^0+(?=\d)/, "");
  const satang = fixed.slice(dot + 1);
  const noBaht = baht === "0";
  const noSatang = satang === "00";
  if (noBaht && noSatang) return "ศูนย์บาทถ้วน";
  let out = value < 0 ? "ลบ" : "";
  if (!noBaht) {
    let blockSize = baht.length % 6 || 6;
    let rest = baht;
    while (rest.length > 0) {
      out += bahtBlock(rest.slice(0, blockSize));
      rest = rest.slice(blockSize);
      blockSize = 6;
      if (rest.length > 0) out += "ล้าน";
    }
    out += "บาท";
  }
  if (noSatang) out += "ถ้วน";
  else out += bahtBlock(satang) + "สตางค์";
  return out;
}

interface XmlNode {
  kind: "element" | "text" | "attribute";
  name: string;
  localName: string;
  value?: string;
  attrs?: Record<string, string>;
  children?: XmlNode[];
  parent?: XmlNode | null;
}

const XML_ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeXmlText(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z]+);/g, (whole, ent: string) => {
    if (ent.startsWith("#x") || ent.startsWith("#X")) {
      const code = parseInt(ent.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (ent.startsWith("#")) {
      const code = Number(ent.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return XML_ENTITY[ent] ?? whole;
  });
}

function parseXmlDocument(xml: string): XmlNode | CalcError {
  if (xml.length === 0 || xml.length > 2_000_000) return new CalcError("#VALUE!");
  const doc: XmlNode = { kind: "element", name: "#document", localName: "#document", children: [], parent: null };
  const stack: XmlNode[] = [doc];
  let i = 0;
  let nodeCount = 0;
  const addNode = (parent: XmlNode, node: XmlNode): void => {
    node.parent = parent;
    (parent.children ??= []).push(node);
    nodeCount++;
    if (nodeCount > 200_000) throw new Error("xml node limit");
  };
  try {
    while (i < xml.length) {
      if (xml.startsWith("<!--", i)) {
        const end = xml.indexOf("-->", i + 4);
        if (end < 0) return new CalcError("#VALUE!");
        i = end + 3;
        continue;
      }
      if (xml.startsWith("<![CDATA[", i)) {
        const end = xml.indexOf("]]>", i + 9);
        if (end < 0) return new CalcError("#VALUE!");
        addNode(stack[stack.length - 1]!, { kind: "text", name: "#text", localName: "#text", value: xml.slice(i + 9, end) });
        i = end + 3;
        continue;
      }
      if (xml.startsWith("<?", i)) {
        const end = xml.indexOf("?>", i + 2);
        if (end < 0) return new CalcError("#VALUE!");
        i = end + 2;
        continue;
      }
      if (xml.startsWith("<!", i)) {
        let depth = 1;
        let j = i + 2;
        while (j < xml.length && depth > 0) {
          if (xml[j] === "[") depth++;
          else if (xml[j] === "]") depth--;
          else if (xml[j] === ">" && depth === 1) break;
          j++;
        }
        if (j >= xml.length) return new CalcError("#VALUE!");
        i = j + 1;
        continue;
      }
      if (xml[i] === "<") {
        const closing = xml[i + 1] === "/";
        const nameStart = i + (closing ? 2 : 1);
        const nameMatch = /^[A-Za-z_][A-Za-z0-9_.:-]*/.exec(xml.slice(nameStart));
        if (!nameMatch) return new CalcError("#VALUE!");
        const name = nameMatch[0];
        const localName = name.includes(":") ? name.slice(name.indexOf(":") + 1) : name;
        let j = nameStart + name.length;
        if (closing) {
          while (j < xml.length && /\s/.test(xml[j]!)) j++;
          if (xml[j] !== ">") return new CalcError("#VALUE!");
          const top = stack[stack.length - 1]!;
          if (top === doc || top.name !== name) return new CalcError("#VALUE!");
          stack.pop();
          i = j + 1;
          continue;
        }
        const attrs: Record<string, string> = Object.create(null);
        let selfClosing = false;
        for (;;) {
          while (j < xml.length && /\s/.test(xml[j]!)) j++;
          if (j >= xml.length) return new CalcError("#VALUE!");
          if (xml[j] === ">" ) { j++; break; }
          if (xml[j] === "/" && xml[j + 1] === ">") { selfClosing = true; j += 2; break; }
          const attrMatch = /^[A-Za-z_][A-Za-z0-9_.:-]*/.exec(xml.slice(j));
          if (!attrMatch) return new CalcError("#VALUE!");
          const attrName = attrMatch[0];
          j += attrName.length;
          while (j < xml.length && /\s/.test(xml[j]!)) j++;
          if (xml[j] !== "=") return new CalcError("#VALUE!");
          j++;
          while (j < xml.length && /\s/.test(xml[j]!)) j++;
          const quote = xml[j];
          if (quote !== '"' && quote !== "'") return new CalcError("#VALUE!");
          const end = xml.indexOf(quote, j + 1);
          if (end < 0) return new CalcError("#VALUE!");
          attrs[attrName] = decodeXmlText(xml.slice(j + 1, end));
          j = end + 1;
        }
        if (stack.length > 256) return new CalcError("#VALUE!");
        const parent = stack[stack.length - 1]!;
        const node: XmlNode = { kind: "element", name, localName, attrs, children: [], parent };
        addNode(parent, node);
        if (!selfClosing) stack.push(node);
        i = j;
        continue;
      }
      const nextTag = xml.indexOf("<", i);
      const raw = nextTag < 0 ? xml.slice(i) : xml.slice(i, nextTag);
      i = nextTag < 0 ? xml.length : nextTag;
      const text = decodeXmlText(raw);
      if (text.length > 0) addNode(stack[stack.length - 1]!, { kind: "text", name: "#text", localName: "#text", value: text });
    }
  } catch {
    return new CalcError("#VALUE!");
  }
  if (stack.length !== 1) return new CalcError("#VALUE!");
  const root = (doc.children ?? []).find((n) => n.kind === "element");
  return root ?? new CalcError("#VALUE!");
}

function xmlTextContent(node: XmlNode): string {
  if (node.kind === "text") return node.value ?? "";
  if (node.kind === "attribute") return node.value ?? "";
  let out = "";
  for (const child of node.children ?? []) {
    if (child.kind === "text") out += child.value ?? "";
    else if (child.kind === "element") out += xmlTextContent(child);
  }
  return out;
}

function allDescendants(node: XmlNode, includeSelf: boolean): XmlNode[] {
  const out: XmlNode[] = [];
  const walk = (n: XmlNode): void => {
    if (n.kind === "element") out.push(n);
    for (const c of n.children ?? []) if (c.kind === "element") walk(c);
  };
  if (includeSelf) walk(node);
  else for (const c of node.children ?? []) if (c.kind === "element") walk(c);
  return out;
}

function nodeParent(node: XmlNode): XmlNode | null {
  return node.parent ?? null;
}

function parseXPathSteps(expr: string): Array<{ descendant: boolean; step: string }> | null {
  const steps: Array<{ descendant: boolean; step: string }> = [];
  let i = 0;
  let pendingDescendant = false;
  if (expr.startsWith("//")) {
    pendingDescendant = true;
    i = 2;
  } else if (expr.startsWith("/")) {
    i = 1;
  }
  if (i >= expr.length) return null;
  while (i < expr.length) {
    if (expr.startsWith("//", i)) {
      pendingDescendant = true;
      i += 2;
      continue;
    }
    if (expr[i] === "/") {
      pendingDescendant = false;
      i++;
      continue;
    }
    const start = i;
    let bracket = 0;
    let quote: string | null = null;
    while (i < expr.length) {
      const ch = expr[i]!;
      if (quote) {
        if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        i++;
        continue;
      }
      if (ch === "[") bracket++;
      else if (ch === "]") bracket--;
      else if (ch === "/" && bracket === 0) break;
      i++;
    }
    const step = expr.slice(start, i).trim();
    if (!step) return null;
    steps.push({ descendant: pendingDescendant, step });
    pendingDescendant = false;
  }
  return steps;
}

function splitStepPredicates(step: string): { base: string; predicates: string[] } | null {
  const at = step.indexOf("[");
  if (at < 0) return { base: step.trim(), predicates: [] };
  const base = step.slice(0, at).trim();
  const predicates: string[] = [];
  let i = at;
  while (i < step.length) {
    if (step[i] !== "[") return null;
    let depth = 1;
    let j = i + 1;
    let quote: string | null = null;
    while (j < step.length && depth > 0) {
      const ch = step[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "[") depth++;
      else if (ch === "]") depth--;
      j++;
    }
    if (depth !== 0) return null;
    predicates.push(step.slice(i + 1, j - 1).trim());
    i = j;
    while (i < step.length && /\s/.test(step[i]!)) i++;
  }
  return { base, predicates };
}

function matchStepNodes(context: XmlNode[], base: string, descendant: boolean): XmlNode[] {
  const candidates: XmlNode[] = [];
  if (descendant) {
    if (base === ".") return [...context];
    if (base === "..") {
      for (const ctx of context) {
        const p = nodeParent(ctx);
        if (p) candidates.push(p);
      }
      return candidates;
    }
    if (base === "text()") {
      for (const ctx of context) {
        for (const n of allDescendants(ctx, true)) {
          for (const c of n.children ?? []) if (c.kind === "text") candidates.push(c);
        }
      }
      return candidates;
    }
    if (base === "node()") {
      for (const ctx of context) {
        const collect = (n: XmlNode): void => {
          for (const c of n.children ?? []) {
            candidates.push(c);
            if (c.kind === "element") collect(c);
          }
        };
        collect(ctx);
      }
      return candidates;
    }
    if (base.startsWith("@")) {
      const wanted = base.slice(1);
      const wantedLocal = wanted.includes(":") ? wanted.slice(wanted.indexOf(":") + 1) : wanted;
      for (const ctx of context) {
        for (const n of allDescendants(ctx, true)) {
          if (n.kind !== "element") continue;
          for (const [k, v] of Object.entries(n.attrs ?? {})) {
            const local = k.includes(":") ? k.slice(k.indexOf(":") + 1) : k;
            if (wanted === "*" || k === wanted || local === wantedLocal) {
              candidates.push({ kind: "attribute", name: k, localName: local, value: v, parent: n });
            }
          }
        }
      }
      return candidates;
    }
    const wantedLocal = base.includes(":") ? base.slice(base.indexOf(":") + 1) : base;
    for (const ctx of context) {
      for (const n of allDescendants(ctx, true)) {
        if (n.kind !== "element") continue;
        if (base === "*" || n.name === base || n.localName === wantedLocal) candidates.push(n);
      }
    }
    return candidates;
  }
  for (const ctx of context) {
    if (base === ".") candidates.push(ctx);
    else if (base === "..") {
      const p = nodeParent(ctx);
      if (p) candidates.push(p);
    } else if (base === "text()") {
      for (const c of ctx.children ?? []) if (c.kind === "text") candidates.push(c);
    } else if (base === "node()") {
      for (const c of ctx.children ?? []) candidates.push(c);
    } else if (base === "*") {
      for (const c of ctx.children ?? []) if (c.kind === "element") candidates.push(c);
    } else if (base.startsWith("@")) {
      const attr = base.slice(1);
      if (ctx.kind === "element") {
        for (const [k, v] of Object.entries(ctx.attrs ?? {})) {
          const local = k.includes(":") ? k.slice(k.indexOf(":") + 1) : k;
          if (attr === "*" || k === attr || local === attr) {
            candidates.push({ kind: "attribute", name: k, localName: local, value: v, parent: ctx });
          }
        }
      }
    } else {
      const wantedLocal = base.includes(":") ? base.slice(base.indexOf(":") + 1) : base;
      for (const c of ctx.children ?? []) {
        if (c.kind === "element" && (c.name === base || c.localName === wantedLocal)) candidates.push(c);
      }
    }
  }
  return candidates;
}

function evalXPathPredicate(nodes: XmlNode[], predicate: string): XmlNode[] {
  const p = predicate.trim();
  if (/^\d+$/.test(p)) {
    const idx = Number(p) - 1;
    return idx >= 0 && idx < nodes.length ? [nodes[idx]!] : [];
  }
  if (p === "last()") return nodes.length ? [nodes[nodes.length - 1]!] : [];
  if (/^position\(\)\s*=\s*\d+$/.test(p)) {
    const idx = Number(/=\s*(\d+)/.exec(p)![1]) - 1;
    return idx >= 0 && idx < nodes.length ? [nodes[idx]!] : [];
  }
  const eq = /^(@?[A-Za-z_][A-Za-z0-9_.:-]*|text\(\))\s*(?:=|!=)\s*(['"])(.*?)\2$/.exec(p);
  if (eq) {
    const needle = eq[3]!;
    const op = p.includes("!=") ? "!=" : "=";
    return nodes.filter((n, index) => {
      void index;
      const lhs = eq[1]!;
      let value: string;
      if (lhs === "text()") value = xmlTextContent(n);
      else if (lhs.startsWith("@")) {
        const attr = lhs.slice(1);
        if (n.kind === "attribute") value = n.localName === attr || n.name === attr ? n.value ?? "" : "";
        else value = n.attrs?.[attr] ?? Object.entries(n.attrs ?? {}).find(([k]) => (k.includes(":") ? k.slice(k.indexOf(":") + 1) : k) === attr)?.[1] ?? "";
      } else {
        value = "";
        for (const c of n.children ?? []) if (c.kind === "element" && (c.name === lhs || c.localName === lhs)) value = xmlTextContent(c);
      }
      return op === "=" ? value === needle : value !== needle;
    });
  }
  const attrExists = /^@([A-Za-z_][A-Za-z0-9_.:-]*)$/.exec(p);
  if (attrExists) {
    const attr = attrExists[1]!;
    return nodes.filter((n) => {
      if (n.kind === "attribute") return n.localName === attr || n.name === attr;
      return Object.keys(n.attrs ?? {}).some((k) => k === attr || (k.includes(":") && k.slice(k.indexOf(":") + 1) === attr));
    });
  }
  // Numeric comparisons on text content: [text() = 3] etc. handled by eq above for strings;
  // support [path='value'] minimally.
  const childEq = /^([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(['"])(.*?)\2$/.exec(p);
  if (childEq) {
    const name = childEq[1]!;
    const needle = childEq[3]!;
    return nodes.filter((n) => {
      for (const c of n.children ?? []) if (c.kind === "element" && (c.name === name || c.localName === name)) {
        if (xmlTextContent(c) === needle) return true;
      }
      return false;
    });
  }
  return [];
}

interface XPathResult {
  type: "nodes" | "string" | "number" | "boolean";
  nodes?: XmlNode[];
  string?: string;
  number?: number;
  boolean?: boolean;
}

function evaluateXPathNodeSet(doc: XmlNode, expression: string): XmlNode[] | CalcError {
  const expr = expression.trim();
  if (!expr) return new CalcError("#VALUE!");
  // Split top-level union paths.
  const parts: string[] = [];
  let start = 0;
  let bracket = 0;
  let paren = 0;
  let quote: string | null = null;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket--;
    else if (ch === "(") paren++;
    else if (ch === ")") paren--;
    else if (ch === "|" && bracket === 0 && paren === 0) {
      parts.push(expr.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(expr.slice(start).trim());
  const result: XmlNode[] = [];
  for (const part of parts) {
    if (!part) return new CalcError("#VALUE!");
    const steps = parseXPathSteps(part);
    if (!steps) return new CalcError("#VALUE!");
    let context: XmlNode[] = [{ kind: "element", name: "#document", localName: "#document", children: [doc], parent: null }];
    const absolute = part.startsWith("/");
    if (!absolute) context = [doc];
    for (const seg of steps) {
      const parsed = splitStepPredicates(seg.step);
      if (!parsed) return new CalcError("#VALUE!");
      let nodes = matchStepNodes(context, parsed.base, seg.descendant);
      for (const pred of parsed.predicates) nodes = evalXPathPredicate(nodes, pred);
      context = nodes;
    }
    result.push(...context);
  }
  return result;
}

function evalXPath(doc: XmlNode, expression: string): XPathResult | CalcError {
  const expr = expression.trim();
  if (!expr) return new CalcError("#VALUE!");
  const fn = /^([A-Za-z_][A-Za-z0-9_-]*)\s*\(([\s\S]*)\)$/.exec(expr);
  if (fn) {
    const name = fn[1]!.toLowerCase();
    const inner = fn[2]!.trim();
    const allowed = new Set(["count", "string", "number", "boolean", "sum", "true", "false"]);
    if (allowed.has(name)) {
      if (name === "true") return { type: "boolean", boolean: true };
      if (name === "false") return { type: "boolean", boolean: false };
      if (inner === "") {
        if (name === "count" || name === "sum") return { type: "number", number: 0 };
        if (name === "string") return { type: "string", string: "" };
        if (name === "boolean") return { type: "boolean", boolean: false };
      }
      const quoted = /^(['"])([\s\S]*)\1$/.exec(inner);
      if (quoted) {
        if (name === "string") return { type: "string", string: quoted[2]! };
        if (name === "number") {
          const n = Number(quoted[2]!);
          return Number.isFinite(n) ? { type: "number", number: n } : new CalcError("#NUM!");
        }
        if (name === "boolean") return { type: "boolean", boolean: quoted[2]!.length > 0 };
      }
      const nodes = evaluateXPathNodeSet(doc, inner);
      if (isError(nodes)) return nodes;
      const list = nodes as XmlNode[];
      switch (name) {
        case "count": return { type: "number", number: list.length };
        case "sum": {
          let total = 0;
          for (const n of list) {
            const v = Number(xmlTextContent(n).trim());
            if (Number.isFinite(v)) total += v;
          }
          return { type: "number", number: total };
        }
        case "string": return { type: "string", string: list.length ? xmlTextContent(list[0]!) : "" };
        case "number": {
          const n = list.length ? Number(xmlTextContent(list[0]!).trim()) : NaN;
          return Number.isFinite(n) ? { type: "number", number: n } : new CalcError("#NUM!");
        }
        case "boolean": return { type: "boolean", boolean: list.length > 0 };
      }
    }
  }
  const maybeNum = /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(expr);
  if (maybeNum) return { type: "number", number: Number(expr) };
  const maybeStr = /^(['"])([\s\S]*)\1$/.exec(expr);
  if (maybeStr) return { type: "string", string: maybeStr[2]! };
  const nodes = evaluateXPathNodeSet(doc, expr);
  if (isError(nodes)) return nodes;
  return { type: "nodes", nodes: nodes as XmlNode[] };
}

function filterXml(xml: string, xpath: string): string | number | CalcError {
  if (!xml || !xpath) return new CalcError("#VALUE!");
  const root = parseXmlDocument(xml);
  if (isError(root)) return root;
  const result = evalXPath(root as XmlNode, xpath);
  if (isError(result)) return result;
  const r = result as XPathResult;
  switch (r.type) {
    case "number": return r.number ?? 0;
    case "boolean": return r.boolean ? 1 : 0;
    case "string": return r.string ?? "";
    case "nodes": {
      const nodes = r.nodes ?? [];
      if (!nodes.length) return new CalcError("#N/A");
      return xmlTextContent(nodes[0]!);
    }
  }
}

registerFunctions([
  {
    name: "LEN",
    aliases: ["LENB"],
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      return isError(text) ? text : (text as string).length;
    }
  },
  {
    name: "LEFT",
    aliases: ["LEFTB"],
    category: "text",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      const countRaw = numArg(ctx, 1, 1);
      if (isError(countRaw)) return countRaw;
      const count = Math.trunc(countRaw);
      if (count < 0) return new CalcError("#VALUE!");
      return (text as string).slice(0, count);
    }
  },
  {
    name: "RIGHT",
    aliases: ["RIGHTB"],
    category: "text",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      const countRaw = numArg(ctx, 1, 1);
      if (isError(countRaw)) return countRaw;
      const count = Math.trunc(countRaw);
      if (count < 0) return new CalcError("#VALUE!");
      return count === 0 ? "" : (text as string).slice(-count);
    }
  },
  {
    name: "MID",
    aliases: ["MIDB"],
    category: "text",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      const startRaw = numArg(ctx, 1);
      const countRaw = numArg(ctx, 2);
      if (isError(text)) return text;
      if (isError(startRaw)) return startRaw;
      if (isError(countRaw)) return countRaw;
      const start = Math.trunc(startRaw);
      const count = Math.trunc(countRaw);
      if (start < 1 || count < 0) return new CalcError("#VALUE!");
      return (text as string).slice(start - 1, start - 1 + count);
    }
  },
  {
    name: "LOWER",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      return isError(text) ? text : (text as string).toLowerCase();
    }
  },
  {
    name: "UPPER",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      return isError(text) ? text : (text as string).toUpperCase();
    }
  },
  {
    name: "PROPER",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      return (text as string).replace(/[A-Za-z]+(?:'[A-Za-z]+)?/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
    }
  },
  {
    name: "TRIM",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      return isError(text) ? text : (text as string).trim().replace(/ +/g, " ");
    }
  },
  {
    name: "CLEAN",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      return isError(text) ? text : (text as string).replace(/[\x00-\x1F]/g, "");
    }
  },
  {
    name: "CHAR",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const n = numArg(ctx, 0);
      if (isError(n)) return n;
      const code = Math.trunc(n);
      if (code < 1 || code > 255) return new CalcError("#VALUE!");
      return String.fromCharCode(code);
    }
  },
  {
    name: "CODE",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      return (text as string).length ? (text as string).charCodeAt(0) : new CalcError("#VALUE!");
    }
  },
  {
    name: "UNICHAR",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const n = numArg(ctx, 0);
      if (isError(n)) return n;
      const code = Math.trunc(n);
      if (code < 1 || code > 0x10ffff) return new CalcError("#VALUE!");
      try {
        return String.fromCodePoint(code);
      } catch {
        return new CalcError("#VALUE!");
      }
    }
  },
  {
    name: "UNICODE",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      if (!(text as string).length) return new CalcError("#VALUE!");
      return (text as string).codePointAt(0)!;
    }
  },
  {
    name: "REPT",
    category: "text",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      const countRaw = numArg(ctx, 1);
      if (isError(countRaw)) return countRaw;
      const count = Math.trunc(countRaw);
      if (count < 0 || (text as string).length * count > 32767) return new CalcError("#VALUE!");
      return (text as string).repeat(count);
    }
  },
  {
    name: "SUBSTITUTE",
    category: "text",
    minArgs: 3,
    maxArgs: 4,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      const oldText = textArg(ctx, 1);
      const newText = textArg(ctx, 2);
      if (isError(text)) return text;
      if (isError(oldText)) return oldText;
      if (isError(newText)) return newText;
      const source = text as string;
      const search = oldText as string;
      if (search === "") return source;
      if (arg(ctx, 3) === undefined) return source.split(search).join(newText as string);
      const instanceRaw = numArg(ctx, 3);
      if (isError(instanceRaw)) return instanceRaw;
      const instance = Math.trunc(instanceRaw);
      if (instance < 1) return new CalcError("#VALUE!");
      let from = 0;
      let count = 0;
      let foundAt = -1;
      for (;;) {
        const at = source.indexOf(search, from);
        if (at < 0) break;
        count++;
        if (count === instance) {
          foundAt = at;
          break;
        }
        from = at + search.length;
      }
      if (foundAt < 0) return source;
      return source.slice(0, foundAt) + (newText as string) + source.slice(foundAt + search.length);
    }
  },
  {
    name: "REPLACE",
    aliases: ["REPLACEB"],
    category: "text",
    minArgs: 4,
    maxArgs: 4,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      const startRaw = numArg(ctx, 1);
      const countRaw = numArg(ctx, 2);
      const newText = textArg(ctx, 3);
      if (isError(text)) return text;
      if (isError(startRaw)) return startRaw;
      if (isError(countRaw)) return countRaw;
      if (isError(newText)) return newText;
      const start = Math.trunc(startRaw);
      const count = Math.trunc(countRaw);
      if (start < 1 || count < 0) return new CalcError("#VALUE!");
      const s = text as string;
      return s.slice(0, start - 1) + (newText as string) + s.slice(start - 1 + count);
    }
  },
  {
    name: "FIND",
    aliases: ["FINDB"],
    category: "text",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const needle = textArg(ctx, 0);
      const haystack = textArg(ctx, 1);
      if (isError(needle)) return needle;
      if (isError(haystack)) return haystack;
      let start = 1;
      if (arg(ctx, 2) !== undefined) {
        const s = numArg(ctx, 2, 1);
        if (isError(s)) return s;
        start = Math.trunc(s);
      }
      const h = haystack as string;
      if (start < 1 || start > h.length + 1) return new CalcError("#VALUE!");
      const found = h.indexOf(needle as string, start - 1);
      return found >= 0 ? found + 1 : new CalcError("#VALUE!");
    }
  },
  {
    name: "SEARCH",
    aliases: ["SEARCHB"],
    category: "text",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const needle = textArg(ctx, 0);
      const haystack = textArg(ctx, 1);
      if (isError(needle)) return needle;
      if (isError(haystack)) return haystack;
      let start = 1;
      if (arg(ctx, 2) !== undefined) {
        const s = numArg(ctx, 2, 1);
        if (isError(s)) return s;
        start = Math.trunc(s);
      }
      const h = haystack as string;
      if (start < 1 || start > h.length + 1) return new CalcError("#VALUE!");
      const n = needle as string;
      if (hasWildcard(n)) {
        const source = wildcardRegex(n).source.replace(/^\^/, "").replace(/\$$/, "");
        const re = new RegExp(source, "i");
        const slice = h.slice(start - 1);
        const m = re.exec(slice);
        return m ? m.index + start : new CalcError("#VALUE!");
      }
      const lowerH = h.toLowerCase();
      const found = lowerH.indexOf(n.toLowerCase(), start - 1);
      return found >= 0 ? found + 1 : new CalcError("#VALUE!");
    }
  },
  {
    name: "EXACT",
    category: "text",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = textArg(ctx, 0);
      const b = textArg(ctx, 1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      return a === b;
    }
  },
  {
    name: "TEXT",
    category: "text",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const value = scalarArg(ctx, 0);
      if (isError(value)) return value;
      const fmtRaw = textArg(ctx, 1);
      if (isError(fmtRaw)) return fmtRaw;
      const fmt = fmtRaw as string;
      if (isError(value)) return value;
      if (typeof value === "number") return formatNumberPattern(value, fmt);
      if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
      const num = parseNumericText(value);
      if (num !== null) return formatNumberPattern(num, fmt);
      return value;
    }
  },
  {
    name: "DOLLAR",
    aliases: ["USDOLLAR"],
    category: "text",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const n = numArg(ctx, 0);
      if (isError(n)) return n;
      const decRaw = numArg(ctx, 1, 2);
      if (isError(decRaw)) return decRaw;
      const decimals = Math.trunc(decRaw);
      const factor = Math.pow(10, decimals);
      const rounded = roundHalfAway(n * factor) / factor;
      const negative = rounded < 0;
      const abs = Math.abs(rounded);
      let fixed = abs.toFixed(Math.max(0, decimals));
      let [ip, fp] = fixed.split(".");
      ip = groupDigits(ip ?? "0");
      fixed = fp !== undefined ? `${ip}.${fp}` : ip!;
      return `${negative ? "-" : ""}$${fixed}`;
    }
  },
  {
    name: "FIXED",
    category: "text",
    minArgs: 1,
    maxArgs: 3,
    fn: (ctx) => {
      const n = numArg(ctx, 0);
      if (isError(n)) return n;
      const decRaw = numArg(ctx, 1, 2);
      if (isError(decRaw)) return decRaw;
      const noCommas = arg(ctx, 2) !== undefined ? asBool(arg(ctx, 2)) : false;
      if (isError(noCommas)) return noCommas;
      const decimals = Math.trunc(decRaw);
      const factor = Math.pow(10, decimals);
      const rounded = roundHalfAway(n * factor) / factor;
      const negative = rounded < 0;
      const fixed = Math.abs(rounded).toFixed(Math.max(0, decimals));
      const [ip, fp] = fixed.split(".");
      const intPart = noCommas ? ip ?? "0" : groupDigits(ip ?? "0");
      return `${negative ? "-" : ""}${intPart}${fp !== undefined ? `.${fp}` : ""}`;
    }
  },
  {
    name: "VALUE",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = scalarArg(ctx, 0);
      if (isError(text)) return text;
      if (typeof text === "number") return text;
      const parsed = parseNumericText(asText(text));
      return parsed === null ? new CalcError("#VALUE!") : parsed;
    }
  },
  {
    name: "NUMBERVALUE",
    category: "text",
    minArgs: 1,
    maxArgs: 3,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      const decSepRaw = arg(ctx, 1) !== undefined ? textArg(ctx, 1) : ".";
      const grpSepRaw = arg(ctx, 2) !== undefined ? textArg(ctx, 2) : ",";
      if (isError(decSepRaw)) return decSepRaw;
      if (isError(grpSepRaw)) return grpSepRaw;
      const decSep = (decSepRaw as string).charAt(0) || ".";
      const grpSep = (grpSepRaw as string).charAt(0) || ",";
      let s = (text as string).replace(/\s/g, "");
      if (!s) return 0;
      const percentCount = (s.match(/%/g) ?? []).length;
      s = s.replace(/%/g, "");
      if (s.includes(grpSep)) s = s.split(grpSep).join("");
      const parts = s.split(decSep);
      if (parts.length > 2) return new CalcError("#VALUE!");
      s = parts.join(".");
      const n = Number(s);
      if (!Number.isFinite(n)) return new CalcError("#VALUE!");
      return n / Math.pow(100, percentCount);
    }
  },
  {
    name: "BASE",
    category: "text",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const nRaw = numArg(ctx, 0);
      const radixRaw = numArg(ctx, 1);
      if (isError(nRaw)) return nRaw;
      if (isError(radixRaw)) return radixRaw;
      const n = Math.trunc(nRaw);
      const radix = Math.trunc(radixRaw);
      if (n < 0 || radix < 2 || radix > 36) return new CalcError("#NUM!");
      const minLenRaw = arg(ctx, 2) !== undefined ? numArg(ctx, 2, 0) : 0;
      if (isError(minLenRaw)) return minLenRaw;
      const minLen = Math.trunc(minLenRaw);
      if (minLen < 0 || minLen > 255) return new CalcError("#NUM!");
      const out = n.toString(radix).toUpperCase();
      return out.padStart(minLen, "0");
    }
  },
  {
    name: "DECIMAL",
    category: "text",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      const radixRaw = numArg(ctx, 1);
      if (isError(text)) return text;
      if (isError(radixRaw)) return radixRaw;
      const radix = Math.trunc(radixRaw);
      if (radix < 2 || radix > 36) return new CalcError("#NUM!");
      const trimmed = (text as string).trim();
      if (trimmed === "") return 0;
      const n = parseInt(trimmed, radix);
      return Number.isFinite(n) && /^[0-9A-Za-z]+$/.test(trimmed) ? n : new CalcError("#NUM!");
    }
  },
  {
    name: "ROMAN",
    category: "text",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const n = numArg(ctx, 0);
      if (isError(n)) return n;
      let form = 0;
      if (arg(ctx, 1) !== undefined) {
        const f = scalarOf(arg(ctx, 1));
        if (isError(f)) return f;
        if (typeof f === "boolean") form = f ? 0 : 4;
        else if (typeof f === "number") form = Math.trunc(f);
        else {
          const v = parseNumericText(asText(f));
          if (v !== null) form = Math.trunc(v);
        }
      }
      return romanNumeral(n, form);
    }
  },
  {
    name: "ARABIC",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      return isError(text) ? text : arabicNumeral(text as string);
    }
  },
  {
    name: "CONCAT",
    category: "text",
    minArgs: 0,
    fn: (ctx) => {
      const parts: string[] = [];
      for (const a of ctx.args) {
        if (isOmitted(a)) continue;
        if (isError(a)) return a;
        if (isRange(a)) {
          for (const v of a.values) {
            if (isError(v)) return v;
            parts.push(asText(v));
          }
        } else {
          parts.push(asText(a));
        }
      }
      return parts.join("");
    }
  },
  {
    name: "CONCATENATE",
    category: "text",
    minArgs: 0,
    fn: (ctx) => {
      const parts: string[] = [];
      for (const a of ctx.args) {
        if (isOmitted(a)) continue;
        if (isError(a)) return a;
        parts.push(asText(a));
      }
      return parts.join("");
    }
  },
  {
    name: "TEXTJOIN",
    category: "text",
    minArgs: 3,
    fn: (ctx) => {
      const delimiter = textArg(ctx, 0);
      if (isError(delimiter)) return delimiter;
      const ignoreEmptyRaw = asBool(arg(ctx, 1));
      if (isError(ignoreEmptyRaw)) return ignoreEmptyRaw;
      const ignoreEmpty = ignoreEmptyRaw as boolean;
      const parts: string[] = [];
      for (let i = 2; i < ctx.args.length; i++) {
        const a = ctx.args[i]!;
        if (isOmitted(a)) continue;
        if (isError(a)) return a;
        if (isRange(a)) {
          for (const v of a.values) {
            if (isError(v)) return v;
            const t = asText(v);
            if (ignoreEmpty && t === "") continue;
            parts.push(t);
          }
        } else {
          const t = asText(a);
          if (ignoreEmpty && t === "") continue;
          parts.push(t);
        }
      }
      return parts.join(delimiter as string);
    }
  },
  {
    name: "T",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = scalarOf(arg(ctx, 0));
      if (isError(v)) return v;
      return typeof v === "string" ? v : "";
    }
  },
  {
    name: "TEXTBEFORE",
    category: "text",
    minArgs: 2,
    maxArgs: 6,
    fn: (ctx) => textBeforeAfter(ctx, false)
  },
  {
    name: "TEXTAFTER",
    category: "text",
    minArgs: 2,
    maxArgs: 6,
    fn: (ctx) => textBeforeAfter(ctx, true)
  },
  {
    name: "ARRAYTOTEXT",
    category: "text",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const v = arg(ctx, 0);
      if (v === undefined) return "";
      const modeRaw = arg(ctx, 1) !== undefined ? numArg(ctx, 1, 0) : 0;
      if (isError(modeRaw)) return modeRaw;
      const mode = Math.trunc(modeRaw);
      if (mode !== 0 && mode !== 1) return new CalcError("#VALUE!");
      const cells = isRange(v) ? v.values : [v];
      const parts = cells.map((item) => {
        if (isError(item)) return item.code;
        if (isOmitted(item)) return "";
        if (mode === 1) {
          if (typeof item === "string") return `"${item.replace(/"/g, '""')}"`;
          if (typeof item === "boolean") return item ? "TRUE" : "FALSE";
          return formatNumeric(item);
        }
        return asText(item);
      });
      return parts.join(mode === 1 ? "," : ", ");
    }
  },
  {
    name: "VALUETOTEXT",
    category: "text",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const v = scalarOf(arg(ctx, 0));
      if (isError(v)) return v;
      const modeRaw = arg(ctx, 1) !== undefined ? numArg(ctx, 1, 0) : 0;
      if (isError(modeRaw)) return modeRaw;
      const mode = Math.trunc(modeRaw);
      if (mode !== 0 && mode !== 1) return new CalcError("#VALUE!");
      if (mode === 1 && typeof v === "string") return `"${v.replace(/"/g, '""')}"`;
      if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
      return asText(v);
    }
  },
  {
    name: "ENCODEURL",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      if (isError(text)) return text;
      return encodeURIComponent(text as string).replace(/'/g, "%27");
    }
  },
  {
    name: "ASC",
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      return isError(text) ? text : charToHalfWidth(text as string);
    }
  },
  {
    name: "JIS",
    aliases: ["DBCS"],
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      return isError(text) ? text : charToFullWidth(text as string);
    }
  },
  {
    name: "REGEX",
    category: "text",
    minArgs: 2,
    maxArgs: 4,
    fn: (ctx) => {
      const text = textArg(ctx, 0);
      const pattern = textArg(ctx, 1);
      if (isError(text)) return text;
      if (isError(pattern)) return pattern;
      const flagsRaw = arg(ctx, 2) !== undefined ? textArg(ctx, 2) : "g";
      if (isError(flagsRaw)) return flagsRaw;
      const flagsText = (flagsRaw as string) || "g";
      let jsFlags = "";
      if (/i/i.test(flagsText)) jsFlags += "i";
      if (/m/i.test(flagsText)) jsFlags += "m";
      if (/s/i.test(flagsText)) jsFlags += "s";
      const globalReplace = /g/i.test(flagsText) || arg(ctx, 3) !== undefined;
      let re: RegExp;
      try {
        re = new RegExp(pattern as string, jsFlags + (globalReplace ? "g" : ""));
      } catch {
        return new CalcError("#VALUE!");
      }
      if (arg(ctx, 3) !== undefined) {
        const replacement = textArg(ctx, 3);
        if (isError(replacement)) return replacement;
        return (text as string).replace(re, replacement as string);
      }
      const m = re.exec(text as string);
      return m ? m[0] : new CalcError("#N/A");
    }
  },
  {
    name: "BAHTTEXT",
    aliases: ["COM.MICROSOFT.BAHTTEXT"],
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const v = scalarOf(arg(ctx, 0));
      if (isError(v)) return v;
      const n = numArg(ctx, 0);
      if (isError(n)) return n;
      return bahtText(n);
    }
  },
  {
    name: "FILTERXML",
    aliases: ["COM.MICROSOFT.FILTERXML"],
    category: "text",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const xml = textArg(ctx, 0);
      const xpath = textArg(ctx, 1);
      if (isError(xml)) return xml;
      if (isError(xpath)) return xpath;
      return filterXml(xml as string, xpath as string);
    }
  },
  {
    name: "WEBSERVICE",
    aliases: ["COM.MICROSOFT.WEBSERVICE"],
    category: "text",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const raw = textArg(ctx, 0);
      if (isError(raw)) return raw;
      const url = (raw as string).trim();
      if (!url || !/^https?:\/\//i.test(url)) return new CalcError("#VALUE!");
      // Network access is intentionally disabled in the headless evaluator;
      // Calc returns #VALUE! when no web-service link manager is available.
      return new CalcError("#VALUE!");
    }
  }
]);
