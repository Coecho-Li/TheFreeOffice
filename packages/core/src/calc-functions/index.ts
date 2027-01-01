/**
 * Calc function library entry point.
 *
 * Importing this module registers all implemented Calc functions with the
 * shared registry. Function metadata/catalogs are derived from LibreOffice
 * Calc sources (MPL-2.0); see README.md in this directory for attribution.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import "./logical.ts";
import "./math.ts";
import "./statistical.ts";
import "./date-time.ts";
import "./text.ts";
import "./lookup.ts";
import "./info.ts";
import "./array.ts";
import "./financial.ts";
import "./engineering.ts";
import "./database.ts";
import "./lambda.ts";

export { CalcError, ERROR_CODES, isCalcError, errorTypeNumber } from "./errors.ts";
export type { Scalar, RangeValue, OmittedValue, EvalValue, FunctionContext, CalcFunction, FunctionDefinition } from "./types.ts";
export {
  normalizeFunctionName,
  stripFunctionPrefixes,
  resolveFunctionName,
  registerFunction,
  registerFunctions,
  getFunction,
  isFunctionImplemented,
  implementedFunctionNames,
  catalogCoverage,
  callFunction,
  catalogEntries
} from "./registry.ts";
export type { CatalogCoverage } from "./registry.ts";
export { LIBREOFFICE_FUNCTION_CATALOG } from "./catalog.ts";
export type { CalcFunctionCategory, LibreOfficeFunctionInfo } from "./catalog.ts";
export { LIBREOFFICE_ADDIN_FUNCTIONS } from "./addin-catalog.ts";
export * from "./date.ts";
export * from "./values.ts";
export {
  isLambdaValue,
  MAX_LAMBDA_DEPTH,
  MAX_LAMBDA_PARAMS,
  MAX_LAMBDA_ARRAY_CELLS,
  MAX_LAMBDA_CALLS
} from "./lambda.ts";
export type { LambdaValue, LambdaEvalValue } from "./lambda.ts";
