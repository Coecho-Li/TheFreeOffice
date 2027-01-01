/**
 * Shared value and function-registry types for the Calc formula engine.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { CalcSheet } from "../types.ts";
import type { CalcError } from "./errors.ts";

export type Scalar = number | string | boolean | CalcError;

/** A reference/array result. row0/col0 are zero-based sheet coordinates when isRef is true. */
export interface RangeValue {
  kind: "range";
  values: Scalar[];
  rows: number;
  cols: number;
  row0?: number;
  col0?: number;
  sheet?: string;
  /** True for cell/range references, false for array constants and computed matrices. */
  isRef?: boolean;
  /** Component areas for MULTIRANGE / union references; values contains them stacked. */
  areas?: RangeValue[];
}

/** Marker for an omitted optional function argument such as IF(TRUE,,2). */
export interface OmittedValue {
  kind: "omitted";
}

export type EvalValue = Scalar | RangeValue | OmittedValue;

export interface FunctionContext {
  args: EvalValue[];
  sheet?: CalcSheet;
  /** Evaluate a referenced cell (used by INDIRECT/OFFSET/ROW/COLUMN). */
  evaluateCell?: (row: number, col: number) => Scalar;
  /** Current formula cell, zero-based. */
  currentRow?: number;
  currentCol?: number;
  /** Deterministic clock hook for tests; defaults to new Date(). */
  now?: () => Date;
}

export type CalcFunction = (ctx: FunctionContext) => EvalValue;

export interface FunctionDefinition {
  name: string;
  /** Alternate spellings/aliases (uppercase, without helper prefixes). */
  aliases?: string[];
  category?: string;
  minArgs?: number;
  maxArgs?: number | null;
  fn: CalcFunction;
}
