/**
 * Date and time functions (DATE/TIME/TODAY/WEEKDAY/EDATE/EOMONTH/
 * NETWORKDAYS/WORKDAY/YEARFRAC/DATEDIF/DAYS360/EASTERSUNDAY...).
 * Behaviour follows LibreOffice Calc/Excel 1900 date system conventions.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CalcError } from "./errors.ts";
import { registerFunctions } from "./registry.ts";
import type { FunctionContext } from "./types.ts";
import {
  arg,
  argCountError,
  asBool,
  asNumber,
  asText,
  isError,
  numArg,
  scalarArg,
  scalarOf
} from "./values.ts";
import {
  addMonthsSerial,
  dateFromPartsUTC,
  dateToSerial,
  daysInMonth,
  endOfMonthSerial,
  isLeapYear,
  isWeekendDay,
  isoWeekNumber,
  parseDateTimeText,
  parseWeekendMask,
  scalarToSerial,
  serialFromYMD,
  serialToDate,
  serialToParts,
  weekNumber,
  weekdayFromSerial,
  MS_PER_DAY
} from "./date.ts";

function serialArg(ctx: FunctionContext, index: number): number | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return new CalcError("#VALUE!");
  const scalar = scalarOf(v);
  if (isError(scalar)) return scalar;
  const serial = scalarToSerial(scalar);
  if (serial === null) return new CalcError("#VALUE!");
  return serial;
}

function nullableSerial(ctx: FunctionContext, index: number): number | null | CalcError {
  const v = arg(ctx, index);
  if (v === undefined) return null;
  const scalar = scalarOf(v);
  if (isError(scalar)) return scalar;
  if (scalar === "") return null;
  const serial = scalarToSerial(scalar);
  if (serial === null) return new CalcError("#VALUE!");
  return serial;
}

function holidaySet(ctx: FunctionContext, index: number): Set<number> | CalcError | null {
  const v = arg(ctx, index);
  if (v === undefined) return null;
  const list = Array.isArray((v as { values?: unknown[] }).values)
    ? (v as { values: unknown[] }).values
    : [v];
  const set = new Set<number>();
  for (const item of list) {
    if (typeof item === "object" && item !== null && (item as { kind?: string }).kind === "omitted") continue;
    if (isError(item)) return item;
    if (item === "") continue;
    const serial = scalarToSerial(item as never);
    if (serial === null) return new CalcError("#VALUE!");
    set.add(Math.floor(serial));
  }
  return set;
}

/** NETWORKDAYS core. Returns count of working days inclusive. */
function networkDays(startSerial: number, endSerial: number, mask: boolean[], holidays: Set<number> | null): number | CalcError {
  let s = Math.floor(startSerial);
  let e = Math.floor(endSerial);
  let sign = 1;
  if (s > e) {
    const t = s;
    s = e;
    e = t;
    sign = -1;
  }
  if (e - s > 366 * 1000) return new CalcError("#NUM!");
  let count = 0;
  for (let serial = s; serial <= e; serial++) {
    const jsDay = serialToDate(serial).getUTCDay();
    if (isWeekendDay(jsDay, mask)) continue;
    if (holidays?.has(serial)) continue;
    count++;
  }
  return count * sign;
}

function workdaySerial(startSerial: number, days: number, mask: boolean[], holidays: Set<number> | null): number | CalcError {
  let serial = Math.floor(startSerial);
  let remaining = Math.trunc(days);
  if (Math.abs(remaining) > 1_000_000) return new CalcError("#NUM!");
  const step = remaining >= 0 ? 1 : -1;
  let guard = 0;
  while (remaining !== 0) {
    serial += step;
    guard++;
    if (guard > 2_000_000) return new CalcError("#NUM!");
    const jsDay = serialToDate(serial).getUTCDay();
    if (isWeekendDay(jsDay, mask)) continue;
    if (holidays?.has(serial)) continue;
    remaining -= step;
  }
  return serial;
}

function days360(startSerial: number, endSerial: number, european: boolean): number {
  const s = serialToParts(startSerial);
  const e = serialToParts(endSerial);
  let y1 = s.year, m1 = s.month, d1 = s.day;
  let y2 = e.year, m2 = e.month, d2 = e.day;
  if (european) {
    if (d1 === 31) d1 = 30;
    if (d2 === 31) d2 = 30;
  } else {
    if (d1 === 31) d1 = 30;
    if (d2 === 31 && d1 >= 30) d2 = 30;
    if (m1 === 2 && d1 === daysInMonth(y1, 2)) {
      if (m2 === 2 && d2 === daysInMonth(y2, 2)) d2 = 30;
      d1 = 30;
    }
  }
  return (y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1);
}

function yearFrac(startSerial: number, endSerial: number, basis: number): number | CalcError {
  let s = Math.floor(startSerial);
  let e = Math.floor(endSerial);
  if (s > e) {
    const t = s;
    s = e;
    e = t;
  }
  const ps = serialToParts(s);
  const pe = serialToParts(e);
  switch (basis) {
    case 0:
      return days360(s, e, false) / 360;
    case 1: {
      // Actual/actual: denominator depends on span / leap years.
      if (ps.year === pe.year) {
        const denom = isLeapYear(ps.year) ? 366 : 365;
        return (e - s) / denom;
      }
      const yearsSpanned = pe.year - ps.year + 1;
      if (yearsSpanned <= 2) {
        // Include leap day check.
        let denom = 365;
        const hasLeap = yearsSpanned === 1 ? isLeapYear(ps.year) : (isLeapYear(ps.year) || isLeapYear(pe.year));
        if (hasLeap) {
          const startInYear = serialFromYMD(ps.year, 1, 1);
          const endInYear = serialFromYMD(ps.year, 12, 31);
          if (s >= startInYear && e <= endInYear) denom = isLeapYear(ps.year) ? 366 : 365;
          else if (isLeapYear(ps.year) || isLeapYear(pe.year)) {
            const leapYear = isLeapYear(ps.year) ? ps.year : pe.year;
            const feb29 = serialFromYMD(leapYear, 2, 29);
            if (s <= feb29 && e >= feb29) denom = 366;
          }
        }
        return (e - s) / denom;
      }
      // Average year length over full years in span.
      let totalDays = 0;
      for (let y = ps.year; y <= pe.year; y++) totalDays += isLeapYear(y) ? 366 : 365;
      return (e - s) / (totalDays / yearsSpanned);
    }
    case 2:
      return (e - s) / 360;
    case 3:
      return (e - s) / 365;
    case 4:
      return days360(s, e, true) / 360;
    default:
      return new CalcError("#NUM!");
  }
}

function easterSerial(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return serialFromYMD(year, month, day);
}

function datedif(startSerial: number, endSerial: number, unit: string): number | CalcError {
  const s = Math.floor(startSerial);
  const e = Math.floor(endSerial);
  if (s > e) return new CalcError("#NUM!");
  const ps = serialToParts(s);
  const pe = serialToParts(e);
  const key = unit.trim().toUpperCase();
  let years = pe.year - ps.year;
  let months = pe.month - ps.month;
  let days = pe.day - ps.day;
  if (days < 0) {
    months--;
    const pm = pe.month === 1 ? 12 : pe.month - 1;
    const py = pe.month === 1 ? pe.year - 1 : pe.year;
    days += daysInMonth(py, pm);
  }
  if (months < 0) {
    months += 12;
    years--;
  }
  switch (key) {
    case "Y":
      return years;
    case "M":
      return years * 12 + months;
    case "D":
      return e - s;
    case "MD": {
      if (ps.day <= pe.day) return pe.day - ps.day;
      const pm = pe.month === 1 ? 12 : pe.month - 1;
      const py = pe.month === 1 ? pe.year - 1 : pe.year;
      return daysInMonth(py, pm) - ps.day + pe.day;
    }
    case "YM": {
      let m = pe.month - ps.month;
      if (pe.day < ps.day) m--;
      if (m < 0) m += 12;
      return m;
    }
    case "YD": {
      let start = s;
      // Same year as end, adjust start year to be within end year.
      if (ps.year !== pe.year) {
        const month = ps.month;
        const day = ps.day;
        const y = pe.year;
        const maxDay = daysInMonth(y, month);
        start = serialFromYMD(y, month, Math.min(day, maxDay));
        if (start > e) start = serialFromYMD(y - 1, month, Math.min(day, daysInMonth(y - 1, month)));
      }
      return e - start;
    }
    default:
      return new CalcError("#NUM!");
  }
}

registerFunctions([
  {
    name: "DATE",
    category: "datetime",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const y = numArg(ctx, 0);
      const m = numArg(ctx, 1);
      const d = numArg(ctx, 2);
      if (isError(y)) return y;
      if (isError(m)) return m;
      if (isError(d)) return d;
      let year = Math.trunc(y);
      if (year >= 0 && year < 1900) year += 1900;
      if (year < 0 || year > 9999) return new CalcError("#NUM!");
      const date = dateFromPartsUTC(year, Math.trunc(m), Math.trunc(d));
      if (!Number.isFinite(date.getTime())) return new CalcError("#NUM!");
      return dateToSerial(date);
    }
  },
  {
    name: "TIME",
    category: "datetime",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const h = numArg(ctx, 0);
      const m = numArg(ctx, 1);
      const s = numArg(ctx, 2);
      if (isError(h)) return h;
      if (isError(m)) return m;
      if (isError(s)) return s;
      const total = Math.trunc(h) * 3600 + Math.trunc(m) * 60 + Math.trunc(s);
      if (total < 0) return new CalcError("#NUM!");
      let frac = (total % 86400) / 86400;
      if (frac < 0) frac += 1;
      return frac;
    }
  },
  {
    name: "DATEVALUE",
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = scalarArg(ctx, 0);
      if (isError(text)) return text;
      const parsed = parseDateTimeText(asText(text));
      return parsed && parsed.hasDate ? Math.floor(parsed.serial) : new CalcError("#VALUE!");
    }
  },
  {
    name: "TIMEVALUE",
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const text = scalarArg(ctx, 0);
      if (isError(text)) return text;
      const parsed = parseDateTimeText(asText(text));
      if (!parsed) return new CalcError("#VALUE!");
      return parsed.serial - Math.floor(parsed.serial);
    }
  },
  {
    name: "TODAY",
    category: "datetime",
    minArgs: 0,
    maxArgs: 0,
    fn: (ctx) => {
      const now = ctx.now ? ctx.now() : new Date();
      return dateToSerial(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
    }
  },
  {
    name: "NOW",
    category: "datetime",
    minArgs: 0,
    maxArgs: 0,
    fn: (ctx) => {
      const now = ctx.now ? ctx.now() : new Date();
      const day = dateToSerial(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
      const frac = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400;
      return day + frac;
    }
  },
  {
    name: "YEAR",
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      return isError(s) ? s : serialToParts(s).year;
    }
  },
  {
    name: "MONTH",
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      return isError(s) ? s : serialToParts(s).month;
    }
  },
  {
    name: "DAY",
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      return isError(s) ? s : serialToParts(s).day;
    }
  },
  {
    name: "HOUR",
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      return isError(s) ? s : serialToParts(s).hour;
    }
  },
  {
    name: "MINUTE",
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      return isError(s) ? s : serialToParts(s).minute;
    }
  },
  {
    name: "SECOND",
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      return isError(s) ? s : serialToParts(s).second;
    }
  },
  {
    name: "WEEKDAY",
    category: "datetime",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      if (isError(s)) return s;
      const typeRaw = numArg(ctx, 1, 1);
      if (isError(typeRaw)) return typeRaw;
      return weekdayFromSerial(s, Math.trunc(typeRaw));
    }
  },
  {
    name: "WEEKNUM",
    category: "datetime",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      if (isError(s)) return s;
      const typeRaw = numArg(ctx, 1, 1);
      if (isError(typeRaw)) return typeRaw;
      return weekNumber(s, Math.trunc(typeRaw));
    }
  },
  {
    name: "WEEKNUM_OOO",
    aliases: ["ORG.OPENOFFICE.WEEKNUM_OOO", "ORG.LIBREOFFICE.WEEKNUM_OOO"],
    category: "datetime",
    minArgs: 1,
    maxArgs: 2,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      if (isError(s)) return s;
      const typeRaw = numArg(ctx, 1, 2);
      if (isError(typeRaw)) return typeRaw;
      return weekNumber(s, Math.trunc(typeRaw));
    }
  },
  {
    name: "ISOWEEKNUM",
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      return isError(s) ? s : isoWeekNumber(s);
    }
  },
  {
    name: "DAYS",
    category: "datetime",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const end = serialArg(ctx, 0);
      const start = serialArg(ctx, 1);
      if (isError(end)) return end;
      if (isError(start)) return start;
      return Math.trunc(end) - Math.trunc(start);
    }
  },
  {
    name: "DAYS360",
    category: "datetime",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const start = serialArg(ctx, 0);
      const end = serialArg(ctx, 1);
      if (isError(start)) return start;
      if (isError(end)) return end;
      const method = arg(ctx, 2) !== undefined ? asBool(arg(ctx, 2)) : false;
      if (isError(method)) return method;
      return days360(start, end, method);
    }
  },
  {
    name: "DATEDIF",
    category: "datetime",
    minArgs: 3,
    maxArgs: 3,
    fn: (ctx) => {
      const start = serialArg(ctx, 0);
      const end = serialArg(ctx, 1);
      if (isError(start)) return start;
      if (isError(end)) return end;
      const unit = scalarArg(ctx, 2);
      if (isError(unit)) return unit;
      return datedif(start, end, asText(unit));
    }
  },
  {
    name: "EDATE",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETEDATE"],
    category: "datetime",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const start = serialArg(ctx, 0);
      const months = numArg(ctx, 1);
      if (isError(start)) return start;
      if (isError(months)) return months;
      return addMonthsSerial(start, months);
    }
  },
  {
    name: "EOMONTH",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETEOMONTH"],
    category: "datetime",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const start = serialArg(ctx, 0);
      const months = numArg(ctx, 1);
      if (isError(start)) return start;
      if (isError(months)) return months;
      return endOfMonthSerial(start, months);
    }
  },
  {
    name: "YEARFRAC",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETYEARFRAC"],
    category: "datetime",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const start = serialArg(ctx, 0);
      const end = serialArg(ctx, 1);
      if (isError(start)) return start;
      if (isError(end)) return end;
      const basisRaw = numArg(ctx, 2, 0);
      if (isError(basisRaw)) return basisRaw;
      return yearFrac(start, end, Math.trunc(basisRaw));
    }
  },
  {
    name: "NETWORKDAYS",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETNETWORKDAYS"],
    category: "datetime",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const start = serialArg(ctx, 0);
      const end = serialArg(ctx, 1);
      if (isError(start)) return start;
      if (isError(end)) return end;
      const holidays = holidaySet(ctx, 2);
      if (isError(holidays)) return holidays;
      const mask = [false, false, false, false, false, true, true];
      return networkDays(start, end, mask, holidays as Set<number> | null);
    }
  },
  {
    name: "NETWORKDAYS.INTL",
    category: "datetime",
    minArgs: 2,
    maxArgs: 4,
    fn: (ctx) => {
      const start = serialArg(ctx, 0);
      const end = serialArg(ctx, 1);
      if (isError(start)) return start;
      if (isError(end)) return end;
      let weekendMask: boolean[] = [false, false, false, false, false, true, true];
      if (arg(ctx, 2) !== undefined) {
        const w = scalarOf(arg(ctx, 2));
        if (isError(w)) return w;
        const parsed = parseWeekendMask(w);
        if (isError(parsed)) return parsed;
        weekendMask = parsed;
      }
      const holidays = holidaySet(ctx, 3);
      if (isError(holidays)) return holidays;
      return networkDays(start, end, weekendMask, holidays as Set<number> | null);
    }
  },
  {
    name: "WORKDAY",
    aliases: ["COM.SUN.STAR.SHEET.ADDIN.ANALYSIS.GETWORKDAY", "COM.MICROSOFT.WORKDAY"],
    category: "datetime",
    minArgs: 2,
    maxArgs: 3,
    fn: (ctx) => {
      const start = serialArg(ctx, 0);
      const days = numArg(ctx, 1);
      if (isError(start)) return start;
      if (isError(days)) return days;
      const holidays = holidaySet(ctx, 2);
      if (isError(holidays)) return holidays;
      return workdaySerial(start, days, [false, false, false, false, false, true, true], holidays as Set<number> | null);
    }
  },
  {
    name: "WORKDAY.INTL",
    aliases: ["COM.MICROSOFT.WORKDAY.INTL"],
    category: "datetime",
    minArgs: 2,
    maxArgs: 4,
    fn: (ctx) => {
      const start = serialArg(ctx, 0);
      const days = numArg(ctx, 1);
      if (isError(start)) return start;
      if (isError(days)) return days;
      let mask = [false, false, false, false, false, true, true];
      if (arg(ctx, 2) !== undefined) {
        const w = scalarOf(arg(ctx, 2));
        if (isError(w)) return w;
        const parsed = parseWeekendMask(w);
        if (isError(parsed)) return parsed;
        mask = parsed;
      }
      const holidays = holidaySet(ctx, 3);
      if (isError(holidays)) return holidays;
      return workdaySerial(start, days, mask, holidays as Set<number> | null);
    }
  },
  {
    name: "EASTERSUNDAY",
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const y = numArg(ctx, 0);
      if (isError(y)) return y;
      const year = Math.trunc(y);
      if (year < 1583 || year > 9956) return new CalcError("#NUM!");
      return easterSerial(year);
    }
  },
  // LibreOffice Analysis/Date add-in compatibility helpers.
  {
    name: "ISLEAPYEAR",
    aliases: ["ORG.OPENOFFICE.ISLEAPYEAR"],
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      if (isError(s)) return s;
      return isLeapYear(serialToParts(s).year);
    }
  },
  {
    name: "DAYSINMONTH",
    aliases: ["ORG.OPENOFFICE.DAYSINMONTH"],
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      if (isError(s)) return s;
      const p = serialToParts(s);
      return daysInMonth(p.year, p.month);
    }
  },
  {
    name: "DAYSINYEAR",
    aliases: ["ORG.OPENOFFICE.DAYSINYEAR"],
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      if (isError(s)) return s;
      return isLeapYear(serialToParts(s).year) ? 366 : 365;
    }
  },
  {
    name: "WEEKSINYEAR",
    aliases: ["ORG.OPENOFFICE.WEEKSINYEAR"],
    category: "datetime",
    minArgs: 1,
    maxArgs: 1,
    fn: (ctx) => {
      const s = serialArg(ctx, 0);
      if (isError(s)) return s;
      const year = serialToParts(s).year;
      const dec31 = serialFromYMD(year, 12, 31);
      return isoWeekNumber(dec31) === 53 ? 53 : 52;
    }
  },
  {
    name: "MONTHS",
    aliases: ["ORG.OPENOFFICE.MONTHS"],
    category: "datetime",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = serialArg(ctx, 0);
      const b = serialArg(ctx, 1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      const start = Math.floor(Math.min(a, b));
      const end = Math.floor(Math.max(a, b));
      const ps = serialToParts(start);
      const pe = serialToParts(end);
      return (pe.year - ps.year) * 12 + (pe.month - ps.month);
    }
  },
  {
    name: "YEARS",
    aliases: ["ORG.OPENOFFICE.YEARS"],
    category: "datetime",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = serialArg(ctx, 0);
      const b = serialArg(ctx, 1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      const start = Math.floor(Math.min(a, b));
      const end = Math.floor(Math.max(a, b));
      return serialToParts(end).year - serialToParts(start).year;
    }
  },
  {
    name: "WEEKS",
    aliases: ["ORG.OPENOFFICE.WEEKS"],
    category: "datetime",
    minArgs: 2,
    maxArgs: 2,
    fn: (ctx) => {
      const a = serialArg(ctx, 0);
      const b = serialArg(ctx, 1);
      if (isError(a)) return a;
      if (isError(b)) return b;
      return Math.trunc((b - a) / 7);
    }
  }
]);
