# Calc formula function library

This directory contains TheFreeOffice's clean-room formula evaluator helpers and
LibreOffice-compatible spreadsheet function implementations.

## Layout

- `registry.ts` — case-insensitive function registry with alias and package
  prefix resolution (`_xlfn.`, `_xlws.`, `COM.MICROSOFT.`,
  `ORG.OPENOFFICE.`, `ORG.LIBREOFFICE.`, `COM.SUN.STAR.SHEET.ADDIN.*`).
- `../calc.ts` — lexer, parser and evaluator that dispatches function calls
  to this library (supports cell references, ranges, array constants, omitted
  arguments and error literals).
- `catalog.ts` and `addin-catalog.ts` — factual function metadata tables derived
  from LibreOffice Calc.
- Category modules: `logical.ts`, `math.ts`, `statistical.ts`, `date-time.ts`,
  `text.ts`, `lookup.ts`, `info.ts`, `array.ts`, `financial.ts`,
  `engineering.ts`, `database.ts`, `lambda.ts`.
- Shared infrastructure: `errors.ts`, `types.ts`, `values.ts`, `date.ts`,
  `stats-core.ts`, `distributions.ts`.

## Coverage and limitations

`catalogCoverage()` currently reports all 534 LibreOffice catalog entries as
registered (including Add-in functions). Implementations are original
TypeScript; where the headless evaluator lacks a document model, limited
implementations validate arguments and errors conservatively:

- `STYLE` validates its arguments and returns `0`; it does not mutate cell
  styles. `DDE` and `WEBSERVICE` validate inputs and return `#VALUE!` because no
  link/network manager is attached. `GETPIVOTDATA` returns `#REF!` because no
  pivot table model exists.
- `TABLE` / `MULTIPLE.OPERATIONS` validates its 3-or-5 single-cell references
  and returns `#VALUE!` (no input-substitution recalculation model).
  `GOALSEEK` is a menu-only placeholder in Calc and returns `#VALUE!`.
- `MULTIRANGE` preserves component areas in `RangeValue.areas` and `AREAS`
  counts them. XML/XPath support in `FILTERXML` is a bounded subset with node,
  attribute, predicate, union and common aggregate/string/number functions.
- `LAMBDA`/`LET` are lazy special forms in `calc.ts` with closures, immediate
  and named invocation, resource limits, and the `MAP`/`REDUCE`/`SCAN`/`BYROW`/
  `BYCOL`/`MAKEARRAY` higher-order helpers.
- `FORECAST.ETS.*` implements sorted/aggregated/completed timelines, EDS/ETS
  triple exponential smoothing, seasonality detection, statistics and analytic
  prediction intervals; it is not bit-for-bit identical to Calc's stochastic
  simulation. `GROUPBY`/`PIVOTBY` implement grouping/pivoting and common
  aggregate names/codes, but do not evaluate arbitrary LAMBDA function
  arguments. `ODDFPRICE`/`ODDFYIELD` use standard odd-first-coupon formulas
  because the reference LibreOffice add-in leaves them unimplemented.

Tests live in `packages/core/test/calc-functions-*.test.ts`; they are executed
by CI, not by local full builds.

## Licensing and attribution

TheFreeOffice is licensed under LGPL-3.0-or-later. The function catalog data in
`catalog.ts` and `addin-catalog.ts` is generated from the LibreOffice core
repository (`formula/inc/core_resource.hrc`, `sc/source/core/data/funcdesc.cxx`
and `sc/source/core/tool/odffmap.cxx`), which is distributed under the Mozilla
Public License 2.0 (MPL-2.0). The generated catalogs retain an MPL-2.0 SPDX
identifier. MPL-2.0 is compatible with the LGPL-3.0-or-later project when the
covered source files keep their MPL notice; see the LibreOffice source tree for
the original notices. No OnlyOffice (AGPL) code was used.

Function implementations are original TypeScript implementations guided by
publicly documented spreadsheet semantics and the LibreOffice function
documentation/source behaviour; they do not copy LibreOffice C++ code.
