/**
 * Calc formula error values.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
export class CalcError {
  constructor(public readonly code: string) {}
  toString(): string {
    return this.code;
  }
}

export const ERROR_CODES = [
  "#NULL!",
  "#DIV/0!",
  "#VALUE!",
  "#REF!",
  "#NAME?",
  "#NUM!",
  "#N/A",
  "#CIRC!",
  "#SPILL!",
  "#CALC!"
] as const;

export function isCalcError(value: unknown): value is CalcError {
  return value instanceof CalcError;
}

/** ERROR.TYPE() mapping, compatible with Excel/LibreOffice core codes. */
export function errorTypeNumber(code: string): number | null {
  switch (code) {
    case "#NULL!":
      return 1;
    case "#DIV/0!":
      return 2;
    case "#VALUE!":
      return 3;
    case "#REF!":
      return 4;
    case "#NAME?":
      return 5;
    case "#NUM!":
      return 6;
    case "#N/A":
      return 7;
    case "#SPILL!":
      return 9;
    case "#CALC!":
      return 14;
    case "#CIRC!":
      return 15;
    default:
      return null;
  }
}
