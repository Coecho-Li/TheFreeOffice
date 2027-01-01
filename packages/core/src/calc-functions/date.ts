/**
 * Date/time serial-number helpers for the Calc engine.
 * Uses the Excel/LibreOffice 1900 date system including the fictitious
 * 1900-02-29 (serial 60). SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import type { Scalar } from "./types.ts";
import { isError } from "./values.ts";

export const MS_PER_DAY = 86400000;
const EPOCH_MODERN_MS = Date.UTC(1899, 11, 30); // serial 1 = 1900-01-01 after adjustment
const EPOCH_EARLY_MS = Date.UTC(1899, 11, 31);

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  // month is 1..12 and may overflow; normalise through a UTC date.
  const d = new Date(Date.UTC(year, month, 0));
  return d.getUTCDate();
}

export function dateFromPartsUTC(year: number, month: number, day: number): Date {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d;
}

/** Convert a UTC date (day precision) to the 1900-system serial. */
export function dateToSerial(date: Date): number {
  const ms = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  if (ms >= Date.UTC(1900, 2, 1)) return Math.round((ms - EPOCH_MODERN_MS) / MS_PER_DAY);
  return Math.round((ms - EPOCH_EARLY_MS) / MS_PER_DAY);
}

export function serialFromYMD(year: number, month: number, day: number): number {
  return dateToSerial(dateFromPartsUTC(year, month, day));
}

/** Convert serial day number to UTC Date (serial 60 maps to Feb 28 for arithmetic). */
export function serialToDate(serial: number): Date {
  const whole = Math.floor(serial);
  if (whole >= 61) return new Date(EPOCH_MODERN_MS + whole * MS_PER_DAY);
  if (whole === 60) return new Date(Date.UTC(1900, 1, 28));
  return new Date(EPOCH_EARLY_MS + whole * MS_PER_DAY);
}

export interface DateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function serialToParts(serial: number): DateParts {
  const whole = Math.floor(serial);
  const fraction = serial - whole;
  let year: number;
  let month: number;
  let day: number;
  if (whole === 60) {
    year = 1900;
    month = 2;
    day = 29;
  } else {
    const d = serialToDate(whole);
    year = d.getUTCFullYear();
    month = d.getUTCMonth() + 1;
    day = d.getUTCDate();
  }
  let totalSeconds = Math.round(fraction * 86400);
  if (totalSeconds >= 86400) totalSeconds = 86399;
  if (totalSeconds < 0) totalSeconds = 0;
  const hour = Math.floor(totalSeconds / 3600);
  const minute = Math.floor((totalSeconds % 3600) / 60);
  const second = totalSeconds % 60;
  return { year, month, day, hour, minute, second };
}

export function normaliseYMD(year: number, month: number, day: number): { year: number; month: number; day: number; serial: number } {
  const d = dateFromPartsUTC(year, month, day);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    serial: dateToSerial(d)
  };
}

const DATE_PATTERNS: Array<{ re: RegExp; y: number; m: number; d: number }> = [
  { re: /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/, y: 1, m: 2, d: 3 },
  { re: /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/, y: 3, m: 1, d: 2 },
  { re: /^(\d{4})(\d{2})(\d{2})$/, y: 1, m: 2, d: 3 }
];

export interface ParsedDateTime {
  serial: number;
  hasDate: boolean;
  hasTime: boolean;
}

const MONTH_NAMES: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
};

function parseTimeToken(text: string): { fraction: number; hasTime: boolean } | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(AM|PM)?$/i.exec(text.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3] ?? 0);
  const frac = m[4] ? Number(`0.${m[4]}`) : 0;
  const ampm = m[5]?.toUpperCase();
  if (ampm) {
    if (h < 1 || h > 12) return null;
    if (ampm === "PM" && h !== 12) h += 12;
    if (ampm === "AM" && h === 12) h = 0;
  }
  if (min > 59 || sec > 59 || h > 23) return null;
  return { fraction: (h * 3600 + min * 60 + sec + frac) / 86400, hasTime: true };
}

/** Parse date/time text into a serial number; returns null if unrecognised. */
export function parseDateTimeText(raw: string): ParsedDateTime | null {
  let text = raw.trim();
  if (text === "") return null;
  let fraction = 0;
  let hasTime = false;
  // ISO with T or space separator.
  const iso = /^(.+?)[ T](.+)$/.exec(text);
  if (iso) {
    const datePart = iso[1]!.trim();
    const timePart = iso[2]!.trim();
    const parsed = parseDateTimeText(datePart);
    const t = parseTimeToken(timePart);
    if (parsed && t) {
      return { serial: Math.floor(parsed.serial) + t.fraction, hasDate: true, hasTime: true };
    }
  }
  // Pure time text.
  const t = parseTimeToken(text);
  if (t) return { serial: t.fraction, hasDate: false, hasTime: true };
  // Remove trailing time if separated by whitespace (e.g. "1/2/2020 13:00").
  const tokens = text.split(/\s+/);
  if (tokens.length > 1) {
    const last = parseTimeToken(tokens[tokens.length - 1]!);
    if (last) {
      fraction = last.fraction;
      hasTime = true;
      text = tokens.slice(0, -1).join(" ");
    }
  }
  for (const p of DATE_PATTERNS) {
    const m = p.re.exec(text);
    if (m) {
      const year = Number(m[p.y]);
      const month = Number(m[p.m]);
      const day = Number(m[p.d]);
      if (month < 1 || month > 12 || day < 1 || day > 31) continue;
      const check = dateFromPartsUTC(year, month, day);
      if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) {
        // Overflowing dates in text are rejected, unlike DATE().
        continue;
      }
      return { serial: dateToSerial(check) + fraction, hasDate: true, hasTime };
    }
  }
  // "15 Jan 2020" or "Jan 15, 2020"
  const words = text.replace(/,/g, " ").trim().split(/\s+/);
  if (words.length >= 2) {
    let day: number | null = null;
    let month: number | null = null;
    let year: number | null = null;
    for (const w of words) {
      const lower = w.toLowerCase();
      if (MONTH_NAMES[lower] !== undefined) month = MONTH_NAMES[lower]!;
      else if (/^\d{4}$/.test(w)) year = Number(w);
      else if (/^\d{1,2}$/.test(w) && day === null) day = Number(w);
    }
    if (day !== null && month !== null && year !== null) {
      const check = dateFromPartsUTC(year, month, day);
      if (check.getUTCFullYear() === year && check.getUTCMonth() + 1 === month && check.getUTCDate() === day) {
        return { serial: dateToSerial(check) + fraction, hasDate: true, hasTime };
      }
    }
  }
  return null;
}

/** Interpret a scalar date argument as a serial number, or null on failure. */
export function scalarToSerial(value: Scalar): number | null {
  if (isError(value)) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  const parsed = parseDateTimeText(String(value));
  return parsed ? parsed.serial : null;
}

export function serialWeekday(serial: number): number {
  const whole = Math.floor(serial);
  if (whole === 60) return 3; // fictitious 1900-02-29 was treated as Wednesday in Excel
  return serialToDate(whole).getUTCDay(); // 0 Sunday .. 6 Saturday
}

/** WEEKDAY() return types supported by Calc/Excel. */
export function weekdayFromSerial(serial: number, returnType: number): number | CalcError {
  const jsDay = serialWeekday(serial); // 0=Sun
  switch (returnType) {
    case 1:
    case 17:
      return jsDay + 1;
    case 2:
    case 11:
      return ((jsDay + 6) % 7) + 1;
    case 3:
      return (jsDay + 6) % 7;
    case 12:
      return ((jsDay + 5) % 7) + 1;
    case 13:
      return ((jsDay + 4) % 7) + 1;
    case 14:
      return ((jsDay + 3) % 7) + 1;
    case 15:
      return ((jsDay + 2) % 7) + 1;
    case 16:
      return ((jsDay + 1) % 7) + 1;
    default:
      return new CalcError("#NUM!");
  }
}

/** Decode WORKDAY.INTL / NETWORKDAYS.INTL weekend argument. Return 7 booleans Mon..Sun. */
export function parseWeekendMask(value: Scalar | null | undefined): boolean[] | CalcError {
  const defaultMask = [false, false, false, false, false, true, true]; // Mon..Sun
  if (value === null || value === undefined || value === "") return defaultMask;
  if (typeof value === "number") {
    const code = Math.trunc(value);
    const single: Record<number, number> = { 11: 0, 12: 1, 13: 2, 14: 3, 15: 4, 16: 5, 17: 6 };
    const pairs: Record<number, [number, number]> = { 1: [5, 6], 2: [6, 0], 3: [0, 1], 4: [1, 2], 5: [2, 3], 6: [3, 4], 7: [4, 5] };
    if (single[code] !== undefined) {
      const mask = [false, false, false, false, false, false, false];
      mask[single[code]!] = true;
      return mask;
    }
    if (pairs[code]) {
      const mask = [false, false, false, false, false, false, false];
      for (const d of pairs[code]!) mask[d] = true;
      return mask;
    }
    return new CalcError("#NUM!");
  }
  const s = String(value).trim();
  if (s === "") return defaultMask;
  if (/^[01]{7}$/.test(s)) {
    // String is Monday..Sunday, 1 = non-working.
    return s.split("").map((ch) => ch === "1");
  }
  const num = Number(s);
  if (Number.isFinite(num)) return parseWeekendMask(num);
  return new CalcError("#NUM!");
}

export function isWeekendDay(jsDay: number, mask: boolean[]): boolean {
  // jsDay 0=Sun .. 6=Sat; mask 0=Mon .. 6=Sun
  const idx = (jsDay + 6) % 7;
  return mask[idx] === true;
}

export function isoWeekNumber(serial: number): number {
  const d = serialToDate(Math.floor(serial));
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNr = (target.getUTCDay() + 6) % 7;
  target.setUTCDate(target.getUTCDate() - dayNr + 3);
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const firstDayNr = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNr + 3);
  return 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * MS_PER_DAY));
}

export function weekNumber(serial: number, returnType: number): number | CalcError {
  const date = serialToDate(Math.floor(serial));
  const year = date.getUTCFullYear();
  let startDay = 0; // 0=Sunday, 1=Monday
  if (returnType === 21) return isoWeekNumber(serial);
  switch (returnType) {
    case 1:
    case 17:
      startDay = 0;
      break;
    case 2:
    case 11:
      startDay = 1;
      break;
    case 12:
      startDay = 2;
      break;
    case 13:
      startDay = 3;
      break;
    case 14:
      startDay = 4;
      break;
    case 15:
      startDay = 5;
      break;
    case 16:
      startDay = 6;
      break;
    default:
      return new CalcError("#NUM!");
  }
  const jan1 = new Date(Date.UTC(year, 0, 1));
  let offset = (jan1.getUTCDay() - startDay + 7) % 7;
  const dayOfYear = Math.floor((Date.UTC(year, date.getUTCMonth(), date.getUTCDate()) - jan1.getTime()) / MS_PER_DAY);
  // Excel WEEKNUM counts week 1 as the week containing Jan 1.
  return Math.floor((dayOfYear + offset) / 7) + 1;
}

export function addMonthsSerial(serial: number, months: number): number {
  const parts = serialToParts(serial);
  const totalMonth = parts.year * 12 + (parts.month - 1) + Math.trunc(months);
  const year = Math.floor(totalMonth / 12);
  const month = ((totalMonth % 12) + 12) % 12 + 1;
  const maxDay = daysInMonth(year, month);
  const day = Math.min(parts.day, maxDay);
  return serialFromYMD(year, month, day);
}

export function endOfMonthSerial(serial: number, months: number): number {
  const parts = serialToParts(serial);
  const totalMonth = parts.year * 12 + (parts.month - 1) + Math.trunc(months);
  const year = Math.floor(totalMonth / 12);
  const month = ((totalMonth % 12) + 12) % 12 + 1;
  return serialFromYMD(year, month, daysInMonth(year, month));
}
