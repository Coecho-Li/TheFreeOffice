/**
 * Font substitution table (0050) + missing font detection.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export const FONT_SUBSTITUTIONS: Record<string, string> = {
  Arial: "Liberation Sans",
  "Arial Narrow": "Liberation Sans Narrow",
  "Times New Roman": "Liberation Serif",
  "Courier New": "Liberation Mono",
  Calibri: "Carlito",
  Cambria: "Caladea",
  "Cambria Math": "STIX Two Math",
  "Segoe UI": "Noto Sans",
  Verdana: "DejaVu Sans",
  Tahoma: "DejaVu Sans",
  Consolas: "DejaVu Sans Mono",
  宋体: "Noto Serif CJK SC",
  SimSun: "Noto Serif CJK SC",
  NSimSun: "Noto Serif CJK SC",
  黑体: "Noto Sans CJK SC",
  微软雅黑: "Noto Sans CJK SC",
  "Microsoft YaHei": "Noto Sans CJK SC",
  新細明體: "Noto Serif CJK TC",
  "Microsoft JhengHei": "Noto Sans CJK TC",
  "MS Gothic": "Noto Sans CJK JP",
  Mincho: "Noto Serif CJK JP",
  "Malgun Gothic": "Noto Sans CJK KR",
  바탕: "Noto Serif CJK KR",
  Wingdings: "OpenSymbol",
  Webdings: "OpenSymbol",
  Symbol: "OpenSymbol"
};

export interface FontManifestEntry {
  family: string;
  license: string;
  files?: { name: string; sha256: string; fsType?: number }[];
  optional?: boolean;
  purpose?: string;
}

export interface MissingFont {
  original: string;
  replacement: string;
  embeddedAllowed?: boolean;
}

export const BASELINE_FONTS: FontManifestEntry[] = [
  { family: "Liberation Sans", license: "OFL-1.1", purpose: "Arial metric compatible" },
  { family: "Liberation Serif", license: "OFL-1.1", purpose: "Times New Roman metric compatible" },
  { family: "Liberation Mono", license: "OFL-1.1", purpose: "Courier New metric compatible" },
  { family: "Carlito", license: "OFL-1.1", purpose: "Calibri metric compatible; new document default" },
  { family: "Caladea", license: "OFL-1.1", purpose: "Cambria metric compatible; new document default" },
  { family: "DejaVu Sans", license: "Bitstream-Vera", purpose: "Fallback/symbols" },
  { family: "OpenSymbol", license: "Apache-2.0", purpose: "Wingdings/Webdings replacement; verify against LO tag" },
  { family: "Noto Sans CJK SC", license: "OFL-1.1", purpose: "CJK SC Sans (default bundled)" },
  { family: "Noto Serif CJK SC", license: "OFL-1.1", purpose: "CJK SC Serif (default bundled)" },
  { family: "Noto Sans CJK TC", license: "OFL-1.1", optional: true, purpose: "TC language pack" },
  { family: "Noto Serif CJK TC", license: "OFL-1.1", optional: true, purpose: "TC language pack" },
  { family: "Noto Sans CJK JP", license: "OFL-1.1", optional: true, purpose: "JP language pack" },
  { family: "Noto Serif CJK JP", license: "OFL-1.1", optional: true, purpose: "JP language pack" },
  { family: "Noto Sans CJK KR", license: "OFL-1.1", optional: true, purpose: "KR language pack" },
  { family: "Noto Serif CJK KR", license: "OFL-1.1", optional: true, purpose: "KR language pack" },
  { family: "STIX Two Math", license: "OFL-1.1", purpose: "OMML/math" },
  { family: "Noto Emoji", license: "OFL-1.1", purpose: "Monochrome emoji only" }
];

export function detectMissingFonts(usedFonts: string[], installedFonts: string[]): MissingFont[] {
  const installed = new Set(installedFonts.map((f) => f.toLowerCase()));
  const out: MissingFont[] = [];
  for (const f of usedFonts) {
    if (installed.has(f.toLowerCase())) continue;
    const replacement = FONT_SUBSTITUTIONS[f] ?? (f.toLowerCase().includes("serif") ? "Liberation Serif" : "Liberation Sans");
    out.push({ original: f, replacement });
  }
  return out;
}
