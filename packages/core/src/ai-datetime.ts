/**
 * Local host-clock date/time tool for the AI agent. No network access.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export const AI_DATETIME_TOOL_NAME = "get_current_datetime";

export interface CurrentDateTimeResult {
  iso: string;
  unixMs: number;
  timeZone: string;
  utcOffsetMinutes: number;
  localDate: string;
  localTime: string;
  weekday: string;
  source: "host-clock";
  [key: string]: unknown;
}

export class AiDateTimeInputError extends Error {
  code = "E_AI_TOOL_INVALID_ARGS";
  constructor(message: string) {
    super(message);
    this.name = "AiDateTimeInputError";
  }
}

/** Validate an IANA time zone identifier via Intl (rejects arbitrary offsets/labels). */
export function isValidIanaTimeZone(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const tz = value.trim();
  if (!tz || tz.length > 100 || tz !== value) return false;
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) return false;
  // Reject bare numeric offsets which some engines accept in addition to IANA names.
  if (/^[+-]/.test(tz) || /^\d/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function resolveDefaultTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && isValidIanaTimeZone(tz)) return tz;
  } catch {
    /* fall through */
  }
  return "UTC";
}

function part(parts: Intl.DateTimeFormatPart[], type: string): string {
  return parts.find((p) => p.type === type)?.value ?? "";
}

/** Return the host clock in ISO/UTC and in the requested (or host) time zone. */
export function getCurrentDateTime(
  input: unknown = {},
  opts: { now?: Date; timeZone?: string } = {}
): CurrentDateTimeResult {
  if (input !== undefined && input !== null && (typeof input !== "object" || Array.isArray(input))) {
    throw new AiDateTimeInputError("Arguments for get_current_datetime must be an object");
  }
  const args = (input ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(args)) {
    if (key !== "timeZone") throw new AiDateTimeInputError(`Unknown argument: ${key}`);
  }
  let timeZone: string;
  if (args.timeZone !== undefined && args.timeZone !== null && args.timeZone !== "") {
    if (!isValidIanaTimeZone(args.timeZone)) {
      throw new AiDateTimeInputError("timeZone must be a valid IANA time zone identifier (for example Asia/Shanghai or UTC)");
    }
    timeZone = args.timeZone;
  } else {
    timeZone = opts.timeZone && isValidIanaTimeZone(opts.timeZone) ? opts.timeZone : resolveDefaultTimeZone();
  }
  const source = opts.now instanceof Date ? opts.now : opts.now ? new Date(opts.now) : new Date();
  const nowMs = source.getTime();
  if (!Number.isFinite(nowMs)) throw new AiDateTimeInputError("Host clock is invalid");
  const date = new Date(nowMs);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      weekday: "long"
    }).formatToParts(date);
  } catch {
    throw new AiDateTimeInputError("timeZone must be a valid IANA time zone identifier");
  }
  const year = Number(part(parts, "year"));
  const month = Number(part(parts, "month"));
  const day = Number(part(parts, "day"));
  const hour = Number(part(parts, "hour"));
  const minute = Number(part(parts, "minute"));
  const second = Number(part(parts, "second"));
  const weekday = part(parts, "weekday");
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const utcOffsetMinutes = Math.round((localAsUtc - Math.floor(nowMs / 1000) * 1000) / 60000);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return {
    iso: date.toISOString(),
    unixMs: nowMs,
    timeZone,
    utcOffsetMinutes,
    localDate: `${pad(year, 4)}-${pad(month)}-${pad(day)}`,
    localTime: `${pad(hour)}:${pad(minute)}:${pad(second)}`,
    weekday,
    source: "host-clock"
  };
}

/** Short deterministic line injected into the system prompt for grounding. */
export function formatCurrentDateTimePrompt(opts: { now?: Date | (() => Date); timeZone?: string } = {}): string {
  const now = typeof opts.now === "function" ? opts.now() : opts.now ?? new Date();
  const current = getCurrentDateTime({}, { now, timeZone: opts.timeZone });
  const offset = current.utcOffsetMinutes;
  const offsetText = `UTC${offset >= 0 ? "+" : "-"}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;
  return `Current local date/time from the host clock: ${current.localDate} ${current.localTime} (${current.weekday}), time zone ${current.timeZone} (${offsetText}); UTC ISO ${current.iso}.`;
}
