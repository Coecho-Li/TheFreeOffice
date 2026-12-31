# 页面格式模型设计（Writer 基础参数，P0）

> 状态：草案（设计子智能体产出，可直接交给实现子智能体）
> 分支：`start`；范围：`packages/core` 页面设置模型、DOCX/ODT 映射、协议/schema/conformance 同步
> 约束：clean-room（LGPL 兼容，不抄上游代码）、无外部依赖、向后兼容旧 `WriterPageSetup` 与现有 33 命令

## 目录

1. [目标与约束](#1-目标与约束)
2. [单位规范与换算](#2-单位规范与换算)
3. [最小完整页面基础参数模型（P0）](#3-最小完整页面基础参数模型p0)
4. [P1/P2 预留与不静默丢失策略](#4-p1p2-预留与不静默丢失策略)
5. [命令与事务](#5-命令与事务)
6. [DOCX 映射要点](#6-docx-映射要点)
7. [ODT 映射要点](#7-odt-映射要点)
8. [纯文本/MD/HTML 降级策略](#8-纯文本mdhtml-降级策略)
9. [协议/schema/conformance/测试改动清单](#9-协议schemaconformancetest-改动清单)
10. [实施任务拆分](#10-实施任务拆分)
11. [风险与未决问题](#11-风险与未决问题)
12. [附录：基线记录](#12-附录基线记录)

---

<!-- 分节追加写入 -->

## 1. 目标与约束

**目标**：为 Writer 定义一套可表达 WPS/Word 常见页面设置、可由 DOCX/ODT 双向保真往返、可由语义命令事务修改并撤销的最小页面格式模型（P0）。本设计覆盖页面几何、四边边距/装订线、页眉页脚距离与结构化内容、首页/奇偶页不同、分栏、页码起始/格式、单节兼容与多节最小结构、显式分页/分节符节点，以及页面边框/背景占位。

**约束**：

- **Clean-room**：只参考公开格式规范（ECMA-376 / ODF 1.2/1.3）与只读调研报告的概念，不复制 LibreOffice、OnlyOffice、WPS 源码或术语实现；实现保持 LGPL-3.0-or-later，新增文件带相同 SPDX 头。
- **零外部依赖**：仅使用仓库已有 `packages/core/src/xml.ts`、`zip.ts` 与标准 JS API，不引入第三方排版/解析库，不改变构建与打包方式。
- **向后兼容**：
  - 保留 `WriterPageSetup` 旧字段 `size`/`orientation`/`margin`/`header`/`footer`（全部必填），旧字段继续作为可读投影与旧客户端输入入口。
  - 保留 `writer.setPageSetup` 旧 payload `{size?, orientation?, margin?, header?, footer?}` 的语义、范围（margin 5..40 mm）与截断规则（header/footer 200 字符），现有 33 条语义命令全部保持可用且行为不变。
  - 旧快照可能没有新字段：所有读取方必须先经 `resolvePageSetup()` 归一化，不得因缺字段崩溃或把默认值写回破坏旧文档。
- **同步修改**：命令集合、payload 文档、JSON Schema、conformance 用例、core 测试、AI allowlist 与提示词必须同一变更内同步；`DOCUMENT_COMMAND_KINDS` 仍是唯一事实来源。
- **非目标（P0）**：不接入 LOK 真实排版/分页；不改 `packages/editor`/`packages/design`/`apps/ui-*`（避免与 U-001 并行冲突）；不实现完整命名样式/主题/水印/脚注/行号/网格/打印设置（仅预留与不静默丢失）。

## 2. 单位规范与换算

**内部规范单位：毫米（mm），十进制数，统一量化到 0.001 mm（`round(x * 1000) / 1000`）。**

选择理由：

1. 旧模型、协议、UI 与 `margin` 都使用 mm，纸型预设天然用 mm 表达；继续用 mm 不需要在协议边界做兼容换算，新字段 `widthMm`/`heightMm` 语义直白。
2. ODF 原生使用 1/100 mm 与 cm，mm 量化到 0.001 mm 可无损容纳 `mm100`（0.01 mm）与常见 cm 精度。
3. `1 twip = 25.4/1440 mm ≈ 0.0176389 mm`，0.001 mm 量化误差换算回 twips 最大约 `0.0005 × 56.693 = 0.028 twip < 0.5`，因此 twip 整数往返稳定（`round(twip -> mm -> twips) == twip`）。
4. 避免用 twips 作 JS 内部单位导致旧接口每次读写都要往返换算误差，且旧测试/旧文档中的 `margin: 20` 可保持精确的 `20`。
5. EMU 精度高于 0.001 mm（1 mm = 36000 EMU，1 EMU ≈ 0.0000353 mm）：P0 页面几何不出现 EMU；仅未来 DrawingML 页边框/水印等若需 EMU，在各自边界换算并允许微差，不为此改变页面主单位。

**统一处理规则**：

- 所有长度字段必须为有限数，否则命令抛 `E_INVALID_PAYLOAD`；导入时非法值回退默认并产生 warning。禁止 `NaN`/`Infinity`，`-0` 归一为 `0`。
- 归一化顺序：类型转换/校验 → 单位量化（3 位小数）→ 范围 clamp → 结构约束校验（如正文区宽度 ≥ 10 mm）。命令模式对结构约束违反抛错；导入模式 clamp/降级并记录 warning。
- 字段缺省（`undefined`）表示“未提供/继承默认”，与显式 `0` 不同；`0` 是合法边距/间距。`null` 仅用于命令中清除可选字段，归一化为 `undefined`/默认。
- 导出取整：DOCX twips = `Math.round(mm * 1440 / 25.4)`；ODF 长度用 cm 输出保留 4 位小数（`mm/10`，等价 0.001 mm 精度）；ODF 输入解析 mm/cm/in/pt/pc 后量化 3 位小数。

| 单位 | 到 mm 的换算 | 从 mm 换算 | 备注 |
| --- | --- | --- | --- |
| mm | `x` | `x` | 规范单位，量化 0.001 |
| cm | `x × 10` | `x / 10` | ODF 常用；导出 4 位小数 |
| in | `x × 25.4` | `x / 25.4` | Letter 等预设基准 |
| pt | `x × 25.4 / 72` | `x × 72 / 25.4` | 字号/线宽换算 |
| twip | `x × 25.4 / 1440` | `x × 1440 / 25.4` | OOXML `dxa`；导出 `Math.round` |
| ODF 1/100mm | `x / 100` | `x × 100` | `mm100`；量化后精确 |
| EMU | `x / 36000` | `x × 36000` | DrawingML；P0 页面字段不使用 |

**默认值与范围（归一化后）**：

| 项 | 默认 | 合法范围/规则 |
| --- | --- | --- |
| 页面宽/高 | A4 纵向 210×297 mm | 各 10..1000 mm；正文区宽/高均 ≥ 10 mm |
| 四边边距 | 各 20 mm | 各 0..100 mm；旧 `margin` 输入仍 clamp 5..40 |
| 装订线 gutter | 0 mm | 0..50 mm；`left+right+gutter` 与正文区约束一并检查 |
| 页眉/页脚距 | 各 12.7 mm（720 twips） | 各 0..100 mm |
| 分栏 | 1 栏、等宽、间距 10 mm、无分隔线 | 栏数 1..12；间距 0..50 mm；分隔线 P0 布尔 |
| 页码起始 | 未设置（续前一节/从 1） | 1..99999 的整数 |
| 页眉页脚内容 | 空/禁用 | 每槽最多 20 段、每段最多 50 run、全文最多 2000 字符 |

## 3. 最小完整页面基础参数模型（P0）

### 3.1 字段级 TypeScript 草案

建议新增 `packages/core/src/page-setup.ts` 承载常量、类型辅助、单位换算、归一化与校验；`types.ts` 只保留对外类型与 `DOCUMENT_COMMAND_KINDS`，避免 `document.ts` 膨胀。

```ts
// packages/core/src/types.ts（扩展，非替换）
export type PaperPreset = "a3" | "a4" | "a5" | "b5" | "16k" | "32k" | "letter" | "custom";
export type PageOrientation = "portrait" | "landscape";

/** 基准/最终物理尺寸 mm（已按当前方向给出宽高；geometry 为唯一几何事实）。 */
export const PAPER_PRESET_MM: Record<Exclude<PaperPreset, "custom">, { widthMm: number; heightMm: number }> = {
  a3: { widthMm: 297, heightMm: 420 },
  a4: { widthMm: 210, heightMm: 297 },
  a5: { widthMm: 148, heightMm: 210 },
  b5: { widthMm: 176, heightMm: 250 },     // ISO B5；JIS B5(182x257) 暂归 custom
  "16k": { widthMm: 184, heightMm: 260 }, // 正 16 开；大 16 开按 custom
  "32k": { widthMm: 130, heightMm: 184 },
  letter: { widthMm: 215.9, heightMm: 279.4 }
};

export interface PageMargins { top: number; right: number; bottom: number; left: number; }
export type GutterPosition = "left" | "right" | "top";
export type PageNumberFormat =
  | "decimal" | "decimalZero" | "upperRoman" | "lowerRoman"
  | "upperLetter" | "lowerLetter" | "chineseCounting" | "chineseLegal";
export interface WriterPageNumbering { format: PageNumberFormat; start?: number; }

export type HeaderFooterFieldName = "PAGE" | "NUMPAGES" | "DATE" | "TIME";
/** 最小内联单元：text 与 field 二选一。 */
export interface HeaderFooterRun { text?: string; field?: HeaderFooterFieldName; }
export interface HeaderFooterParagraph { align?: TextAlign; runs: HeaderFooterRun[]; }
export interface HeaderFooterSlot { enabled: boolean; paragraphs: HeaderFooterParagraph[]; }
export interface HeaderFooterSet { default: HeaderFooterSlot; first: HeaderFooterSlot; even: HeaderFooterSlot; }

export interface WriterColumns {
  count: number;                 // 1..12
  equalWidth: boolean;           // true 时忽略 relativeWidths
  gapMm: number;                 // 0..50
  separator: boolean;            // P0 仅开关；线型/颜色/高度 P1
  /** equalWidth=false 时必填；按权重归一化为 sum=100，长度=count */
  relativeWidths?: number[];
}

/** P0 占位：仅解析/保留简单值并往返，命令与 UI 编辑留到 P1。 */
export interface WriterPageBorderPlaceholder {
  sides: Array<"top" | "right" | "bottom" | "left">;
  style: "single" | "double" | "dotted" | "dashed";
  widthMm: number;               // 0.25..10
  color?: string;                // #rrggbb
  offsetFrom?: "text" | "page";
  paddingMm?: number;            // 0..50
}
export interface WriterPageBackgroundPlaceholder { color?: string; /* #rrggbb */ }

/** 未建模页面特性的受限原始片段；每片 <=64KiB，单文档总计 <=256KiB。 */
export interface WriterPageExtras {
  sourceFormat?: "docx" | "odt";
  docx?: { sectPrChildren?: Array<{ name: string; xml: string }>; settingsFlags?: string[] };
  odt?: { pageLayoutAttrs?: Record<string, string>; masterPageAttrs?: Record<string, string>; rawXml?: string[] };
}

/** 旧字段必填以保持源码兼容；新字段可选，缺省经 resolvePageSetup() 填充。 */
export interface WriterPageSetup {
  // —— 旧 v0 字段（保留，继续参与协议/UI/导出兼容） ——
  size: PaperPreset;             // 原 "a4"|"letter" 的放宽超集
  orientation: PageOrientation;
  margin: number;                // 旧单值 mm；兼容投影 = clamp(margins.top, 5, 40)
  header: string;                // 默认页眉纯文本投影，最多 200 字符
  footer: string;                // 默认页脚纯文本投影，最多 200 字符
  // —— P0 新增（均为可选，归一化后完整） ——
  widthMm?: number;              // 实际物理宽（已含方向）
  heightMm?: number;             // 实际物理高（已含方向）
  margins?: PageMargins;         // 四边独立
  gutter?: number;
  gutterPosition?: GutterPosition;
  headerDistance?: number;       // 页面顶边到页眉顶边
  footerDistance?: number;       // 页面底边到页脚底边
  differentFirstPage?: boolean;
  oddEven?: boolean;
  headers?: HeaderFooterSet;     // default/first/even；default 在 oddEven=true 时表示奇数页
  footers?: HeaderFooterSet;
  columns?: WriterColumns;
  pageNumbering?: WriterPageNumbering;
  pageBorder?: WriterPageBorderPlaceholder | null;
  pageBackground?: WriterPageBackgroundPlaceholder | null;
  extras?: WriterPageExtras;
}

// WriterBlockType 扩展为："paragraph"|"heading"|"list"|"table"|"pageBreak"|"sectionBreak"
// WriterBlock 增加：
//   /** 仅 type==="sectionBreak" 使用：紧接其后的节 id（见 writer.sections） */
//   sectionId?: string;

export type WriterSectionStartType = "continuous" | "nextPage" | "nextColumn" | "evenPage" | "oddPage";
export interface WriterSection {
  id: string;                    // 唯一，1..128 字符，不以 "sec-0" 冲突
  startType: WriterSectionStartType;
  page: WriterPageSetup;         // 该节完整的规范化页面设置
}
// DocData.writer 增加 sections?: WriterSection[]（仅第 2..N 节；第 1 节恒为 writer.page）。
// 不变式：sectionBreak 块数量 === sections.length；按出现顺序逐个匹配 sectionId；
// 每个 sectionId 恰好被引用一次；旧文档 sections 缺省/空数组 = 单节。
```

**纸型预设与方向约定**：`widthMm`/`heightMm` 始终是**当前实际方向**的物理宽高（A4 横向 = `widthMm:297, heightMm:210, orientation:"landscape"`）。`size` 是纸型语义标签，导入按宽高匹配预设（±0.5 mm，允许宽高交换）否则为 `"custom"`；`custom` 必须显式提供宽高。仅修改 `orientation` 且未提供宽高时交换当前宽高（方形页面除外）；显式提供宽高时以宽高推导方向（`width>height` 为 landscape，`width<height` 为 portrait，相等保持原方向），若同时给出矛盾的 `orientation` 返回 `E_INVALID_PAYLOAD`。仅修改 `size` 时按新预设尺寸 + 当前方向重算宽高。

### 3.2 字段默认值、校验与旧字段桥接

| 字段 | 默认 | 校验/归一化 | 旧字段桥接 |
| --- | --- | --- | --- |
| `size` | `"a4"` | 枚举；未知拒绝/导入转 `custom`+warning | 旧值直接保留；预设+方向决定宽高 |
| `orientation` | `"portrait"` | 枚举；与宽高一致性见上 | 旧值保留；旧 `size` 切换时按它交换宽高 |
| `widthMm`/`heightMm` | 预设按方向换算 | 10..1000，量化 0.001；正文区 ≥10 | 旧文档无值时由 `size`+`orientation` 推导 |
| `margins` | `{top:20,right:20,bottom:20,left:20}` | 各 0..100；`left+right+gutter` 等约束 | 旧 payload `margin` → 四边同值（仍 clamp 5..40）；旧文档无 `margins` 时四边取旧 `margin` |
| `margin`（旧） | `20` | 旧命令 5..40 clamp；新编辑产生投影 `clamp(margins.top,5,40)` | 保留；仅作兼容投影，旧客户端读取不丢 |
| `gutter` | `0` | 0..50 | 旧文档无值 = 0 |
| `gutterPosition` | `"left"` | `left|right|top` | 无旧字段 |
| `headerDistance`/`footerDistance` | `12.7`（720 twip） | 各 0..100 | 保留旧导出固定 720 twip 的等价默认 |
| `differentFirstPage`/`oddEven` | `false` | 布尔 | 旧文档 false；首页/偶页槽仍可保存但仅在开关为 true 时生效 |
| `headers`/`footers` | 三槽 `{enabled:false,paragraphs:[]}` | run 必须 text/field 二选一；text ≤1000；field 枚举；段落 ≤20；槽总文本 ≤2000；字段值安全 | 旧 `header`/`footer` 字符串 → default 槽启用 + 按 `\n` 拆段落的纯文本（不解析 `{PAGE}` 等 token，按字面）；新内容反向投影见下 |
| `columns` | `{count:1,equalWidth:true,gapMm:10,separator:false}` | count 1..12；gap 0..50；不等宽时 relativeWidths 长度=count、每项>0、归一化和=100（误差 0.01，末项取余） | 旧文档 = 单栏 |
| `pageNumbering` | `{format:"decimal"}`，`start` 缺省 | 格式枚举；start 1..99999 整数 | 旧文档 = decimal 连续 |
| `pageBorder`/`pageBackground` | `null`/缺省 | 仅简单值；复杂内容进 `extras`+warning | 无 |
| `extras` | 缺省 | 仅导入写入；大小限额；导出仅透传已知安全片段 | 无 |

**旧页眉页脚投影**：`headers.default` 的纯文本投影 = 各段落 run 文本拼接，`field` 渲染为字面 token `{PAGE}`/`{NUMPAGES}`/`{DATE}`/`{TIME}`，段落以 `\n` 连接，截断 200 字符；`headers.default` 为空或 disabled 时投影 `""`。旧 payload 写 `header:"{PAGE}"` 时按字面文本处理，不自动升级为域（避免旧客户端语义突变）。`differentFirstPage=false` 或 `oddEven=false` 时不清除 `first`/`even` 槽内容，仅不参与渲染/导出，避免切换开关丢内容。

**分页/分节符节点**：`pageBreak` 是显式手动分页，内容为空，不参与格式命令；`sectionBreak` 终止前一节并引入其后由 `sectionId` 指定的节配置，不参与渲染。`writer.deleteBlock` 删除 `pageBreak` 允许；删除 `sectionBreak` 必须返回 `E_INVALID_PAYLOAD` 并提示使用 `writer.deleteSectionBreak`。`text.insert`/`text.delete`/`format.block` 对 break 节点返回 `E_TARGET_NOT_FOUND` 或忽略（统一：`E_TARGET_NOT_FOUND`）。分页/分节符在 `plainText()` 中跳过。

## 4. P1/P2 预留与不静默丢失策略

**P1 预留（模型留口，不在 P0 命令/UI 开放）**：

- 页面装饰完整化：页面边框线型/阴影/四边独立/应用于节，页面背景图/渐变/水印（`pageBorder`/`pageBackground` 扩字段，水印独立 `watermark`）。
- 分栏细节：分隔线线型/宽度/颜色/高度/垂直对齐、每栏起止缩进、节级分栏覆盖。
- 页眉页脚：链接到前一节（`linkToPrevious`）、富内容（表格/图片/多 run 格式）、更多域（TITLE/AUTHOR/STYLEREF 等）、页眉页脚自身高度/边框/背景。
- 页面相关：垂直对齐、书写方向/RTL gutter、脚注区参数、行号（`lineNumbering`）、文本网格（`textGrid`）、页面作用范围（all/left/right/mirrored）、命名页面样式表与继承、页码在节内更细粒度重排。
- 样式/主题：命名段落/字符样式继承、主题字体/颜色、`styleId` 引用；与单独样式模型设计衔接，不塞进 `WriterPageSetup`。

**P2 预留**：纸张来源/纸盒、打印缩放（scale-to/pages/X/Y）、打印选项、`gutterAtTop` 文档级开关、CJK 字符单位缩进、竖排/复杂文种、Calc/Impress 共享页面设置、命名页面样式跟随、批注/修订相关页面标记。

**不静默丢失策略**：

1. **导入不得再把未知纸型折叠为 A4/Letter**：宽高能匹配预设（±0.5 mm，含旋转）则映射预设，否则 `size:"custom"` + 保留宽高；不因未知边距/页眉页脚类型丢弃数据。
2. **受限 raw 保留**：未建模的页面级 XML（DOCX `w:pgBorders` 复杂值、`w:lnNumType`、`w:docGrid`、`w:vAlign`、未知 `sectPr` 子元素/属性；ODT `style:layout-grid-*`、脚注区、背景图、未知 page-layout/master-page 属性）存入 `writer.page.extras` 的受限片段（单片段 ≤64 KiB，单文档总计 ≤256 KiB；超限丢弃该片段并 warning）。导出时按元素/属性合并回写；**不再保留整个 `sectPr`/`page-layout` 原文**，避免与已建模字段重复或互相覆盖。若同一节被新命令修改且 raw 片段与新值语义冲突，导出优先新值并产生 warning。
3. **导入/导出告警通道**：
   - 保留现有 `importDocumentFile` 返回 `DocData` 的签名；新增 `importDocumentFileReport(...)`（返回 `{ doc, warnings, errors }`，符合 `spec/schema/office-formats/v0/import-result.schema.json`）供 server/Host/测试使用；旧函数内部调用新函数并忽略警告，保持兼容。
   - 保留 `exportDocument(doc, format)`；新增 `exportDocumentReport(doc, format)` 返回 `{ content, mime, filename, warnings }`，text/md/html 降级时填充 warnings。
   - 稳定 warning code（满足 `^E_[A-Z0-9_]+$`）：`E_PAGE_VALUE_CLAMPED`、`E_PAGE_PRESET_INFERRED`、`E_PAGE_UNSUPPORTED_FEATURE`、`E_PAGE_DECOR_RAW_ONLY`、`E_PAGE_EXPORT_DEGRADED`、`E_PAGE_SECTION_APPROXIMATED`。
4. **命令拒绝 vs 导入降级**：命令遇到非法枚举/结构/超限返回 `E_INVALID_PAYLOAD`，不做静默截断（数值范围 clamp 除外，且按旧 `margin` 约定）；导入对超范围数值 clamp 并报 `E_PAGE_VALUE_CLAMPED`，不因单个坏字段失败整份文档（XML 畸形/包损坏仍抛 `T_IMPORT_*`）。
5. **页面边框/背景占位**：P0 导入简单单线边框与纯色背景可填入占位字段并原样导出；复杂边框/阴影/背景图/水印存 `extras` 并报 `E_PAGE_DECOR_RAW_ONLY`。`writer.setPageSetup` 的 P0 新 payload 不包含这两个字段（出现时按未知字段忽略，不报错）。

## 5. 命令与事务

### 5.1 扩展 `writer.setPageSetup`（向后兼容 + 新字段）

- **旧 payload 语义不变**：`{size?, orientation?, margin?, header?, footer?}` 仍被接受；`size` 放宽为 8 个预设（旧 `a4`/`letter` 仍合法），`margin` 仍 clamp 5..40 mm 并作用于四边，`header`/`footer` 仍截断 200 字符并写入 default 槽纯文本（按 `\n` 分段）；逆操作仍为 `writer.setPageSetup`。
- **新可选字段**：`widthMm?`、`heightMm?`、`margins?: Partial<PageMargins>`（提供哪边改哪边）、`gutter?`、`gutterPosition?`、`headerDistance?`、`footerDistance?`、`differentFirstPage?`、`oddEven?`、`columns?: WriterColumns | null`（`null` 重置单栏）、`pageNumbering?: {format?: PageNumberFormat; start?: number | null} | null`（`null` 重置 decimal 连续）、`sectionId?: string`（缺省 `"sec-0"`，可指向 `writer.sections` 中节）、`page?: WriterPageSetup`（整页替换/恢复形式，仅可与 `sectionId` 同用；用于所有命令的逆操作与引擎同步）。
- **冲突与校验**：
  - 同一 payload 同时出现 `margin` 与 `margins` → `E_INVALID_PAYLOAD`。
  - `size` 预设与显式 `widthMm`/`heightMm` 不一致（>0.5 mm）→ `E_INVALID_PAYLOAD`；导入模式改为 `size:"custom"` + warning。
  - `orientation` 与显式宽高方向矛盾 → `E_INVALID_PAYLOAD`；`widthMm === heightMm` 时保留当前方向。
  - `page` 出现时其他页面字段不得出现（`sectionId` 除外）→ `E_INVALID_PAYLOAD`。
  - 非 Writer 文档、`sectionId` 不存在 → `E_TARGET_NOT_FOUND`；未知 payload 键忽略（沿用现有命令风格，保证前向兼容）。
- **归一化与逆操作**：命令成功后将目标节页面写为规范化完整对象（含新字段与旧投影，保持 `margin`/`header`/`footer` 同步）。`changed: { targetId: sectionId === "sec-0" && 未显式传 sectionId ? "page" : sectionId }`（旧测试仍见 `"page"`）。逆操作：`inverse: "writer.setPageSetup"`，`inversePayload: { sectionId?, page: <命令前该节完整规范化页面对象> }`，确保嵌套字段、页眉页脚内容与旧字段一并完整还原。

### 5.2 新增命令（共 5 条，总命令数 33 → 38）

| 命令 | payload | 结果 / 逆操作 | 错误与限制 |
| --- | --- | --- | --- |
| `writer.setHeaderFooter` | `{sectionId?, kind:"header"\|"footer", variant:"default"\|"first"\|"even", slot: {enabled?: boolean, paragraphs?: HeaderFooterParagraph[]} \| null}`；`slot:null` 等价清空并禁用 | `changed.targetId = "page"`（或 sectionId）；逆操作为同命令 + 命令前该槽完整 `slot` | 非 Writer/节不存在 `E_TARGET_NOT_FOUND`；run 结构非法/超限 `E_INVALID_PAYLOAD`；更新后同步该槽对应 legacy `header`/`footer` 投影（仅 default 槽） |
| `writer.insertPageBreak` | `{id?, afterId?, index?}`；`afterId` 优先，否则 `index`（clamp 0..len），否则追加 | 插入 `WriterBlock{type:"pageBreak"}`；`changed.targetId = block.id`；逆操作 `writer.deleteBlock {targetId}` | 重复 `id`/超长 `E_INVALID_PAYLOAD`；`afterId` 不存在/指向 break `E_TARGET_NOT_FOUND`；非 Writer `E_TARGET_NOT_FOUND` |
| `writer.addSectionBreak` | `{id?, sectionId?, afterId?, index?, startType?, page?: Partial 页面字段或完整 PageSetup}`（也接受 `blockId?` 作为 break 块 id 以便逆操作保真） | 插入 `sectionBreak` 块并在对应顺序位置加入 `writer.sections`；`page` 缺省复制前一节页面；`startType` 缺省 `"nextPage"`；`changed.targetId = 新 section 的 id`；逆操作 `writer.deleteSectionBreak {targetId: breakId}` | 重复块/节 id、超过 50 节、无效枚举/数值 `E_INVALID_PAYLOAD`；位置目标不存在 `E_TARGET_NOT_FOUND` |
| `writer.updateSection` | `{sectionId, startType?, page?: Partial 页面字段, section?: {startType, page}}`（`section` 为完整替换/恢复形式，与 `startType`/`page` 互斥；`sectionId:"sec-0"` 时只允许更新 `page`，不得提供 `startType`） | 更新目标节；`changed.targetId = sectionId`；逆操作 `writer.updateSection {sectionId, section: 命令前完整节对象}`（`sec-0` 用 `writer.setPageSetup {page}` 形式的完整页面恢复） | 节不存在 `E_TARGET_NOT_FOUND`；非法值/对首节提供 `startType` `E_INVALID_PAYLOAD` |
| `writer.deleteSectionBreak` | `{targetId}`（必须是 `sectionBreak` 块 id） | 删除 break 块及其 `sectionId` 对应节（后一节内容并入前一节，前一节页面不变）；`changed.targetId = targetId`；逆操作 `writer.addSectionBreak`，携带 `blockId=targetId`、完整 `sectionId/startType/page` 与 `index=删除前 break 所在索引` | 目标不存在/不是 sectionBreak `E_TARGET_NOT_FOUND`/`E_INVALID_PAYLOAD`；仅剩一个 break 也可删（恢复单节） |

**撤销/重做**：所有命令都通过现有 `applyCommand` 返回逆操作并由 `DocSession` 按用户入栈；逆操作必须可再次正向执行（`undo`/`redo` 栈一致）。`writer.setPageSetup`/`updateSection`/`addSectionBreak`/`deleteSectionBreak` 的逆 payload 均携带完整规范化页面/节数据，禁止依赖当前全局状态推断旧值。`writer.deleteBlock` 删除 `sectionBreak` 被拒绝（见 §3.2），删除 `pageBreak` 正常入栈。

**权限与 AI**：新命令加入 `DOCUMENT_COMMAND_KINDS` 后自动进入 `AI_DOCUMENT_COMMAND_KINDS = DOCUMENT_COMMAND_KINDS`、AI 系统提示 `AI_DOCUMENT_COMMAND_GUIDE`、View API spec 与 `agent-reply.schema.json` 枚举。只读连接仍由服务器权威权限校验返回 `E_FORBIDDEN`；AI 只能修改页面/页眉页脚内容，不能修改 AI 配置、账号、权限、共享。AI 提示词需说明新命令 payload/限制，并要求 `sectionId`、`afterId`、`id` 使用文档中真实存在的值；AI 命令条目上限仍为 200。

## 6. DOCX 映射要点

**导出包装**：仍由 `packages/core/src/ooxml.ts` 的 clean-room XML/ZIP 写入。新增/维护：

- `word/headerN.xml`、`word/footerN.xml`（每个启用的节槽位一个部件，关系 + content-type override）。
- `word/settings.xml`：存在 `oddEven` 或 `gutterPosition:"top"` 时生成（或合并到既有生成链），写入 `<w:evenAndOddHeaders/>`、`<w:gutterAtTop/>`；补 content-type 与 document rels。
- 背景纯色使用 `w:document/w:background w:color` 并在 `settings.xml` 写 `<w:displayBackgroundShape/>`；简单页面边框写 `w:sectPr/w:pgBorders`。

**`w:sectPr` 子元素顺序（必须按 ECMA-376 schema 顺序输出，勿随意拼接）**：

`w:headerReference*`、`w:footerReference*`、`w:footnotePr?`、`w:endnotePr?`、`w:type?`、`w:pgSz?`、`w:pgMar?`、`w:paperSrc?`、`w:pgBorders?`、`w:lnNumType?`、`w:pgNumType?`、`w:cols?`、`w:formProt?`、`w:vAlign?`、`w:noEndnote?`、`w:titlePg?`、`w:textDirection?`、`w:bidi?`、`w:rtlGutter?`、`w:docGrid?`、`w:printerSettings?`、`w:sectPrChange?`。`extras.docx.sectPrChildren` 按元素名放回对应位置（未知元素放已知元素之后、`w:sectPrChange` 之前），解析时忽略不认识的命名空间但保留原文。

| TFO 字段 | DOCX 导出 | DOCX 导入 |
| --- | --- | --- |
| `widthMm`/`heightMm`/`orientation` | `<w:pgSz w:w="{twip(width)}" w:h="{twip(height)}"` + 横向写 `w:orient="landscape"`；单边输出上限 65500 twips，超出 clamp + warning | 读 `w:pgSz@w/@h/@orient`；宽高为物理尺寸；`orientation` 优先按 `w>h` 推导，与 `w:orient` 矛盾时以宽高为准 + warning；按 ±0.5 mm 匹配预设否则 `custom` |
| `margins` | `<w:pgMar w:top w:right w:bottom w:left w:header w:footer w:gutter/>`，全部 twip；`header/footer` 来自 `headerDistance/footerDistance` | 读全部属性换算 mm 量化 3 位；超出 0..100 clamp + `E_PAGE_VALUE_CLAMPED`；正文区不足时按比例收缩并 warning |
| `gutter`/`gutterPosition` | `w:gutter="{twip}"`；`right` 在 sectPr 写 `<w:rtlGutter/>`；`top` 在 settings 写 `<w:gutterAtTop/>`（仍保留 `w:gutter`）；`left` 无附加元素 | `w:gutter` + `w:gutterAtTop` → `top`；`w:rtlGutter` → `right`；否则 `left` |
| `differentFirstPage` | 启用时写空元素 `<w:titlePg/>` | 存在 `w:titlePg`（任意 val 非 false）→ true |
| `oddEven` | 任一节为 true 时 settings 写 `<w:evenAndOddHeaders/>`；节间不一致时以 OR 输出并 warning | 读 settings；文档级应用到所有节；若与节内容不一致记录 `E_PAGE_SECTION_APPROXIMATED` |
| `headers`/`footers` 槽 | 启用的 `default`/`even`/`first` 槽写 `w:headerReference`/`w:footerReference w:type="default\|even\|first" r:id`，`even` 仅 `oddEven`、`first` 仅 `differentFirstPage` 时写；部件根 `w:hdr`/`w:ftr` 内按 `HeaderFooterParagraph` 输出 `w:p`（`w:pPr/w:jc` 映射 align：left→left、center→center、right→right、justify→both），run 输出 `w:r/w:t xml:space="preserve"`，域输出 `<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>`（NUMPAGES/DATE/TIME 同理，缓存值可空/占位） | 读所有 `headerReference`/`footerReference` 按 `w:type` 归槽并解析关系目标；不支持类型（如 `w:type="odd"` 兼容旧值）映射 default + warning；解析段落对齐、run 文本、`w:fldSimple` 与复杂域 `w:fldChar begin/separate/end` + `w:instrText`；域代码取首个 token 匹配 PAGE/NUMPAGES/DATE/TIME（忽略 `\* MERGEFORMAT` 等开关）；未知域保留缓存文本/原文到 extras + `E_PAGE_UNSUPPORTED_FEATURE`；缺引用且非首节按 Word 语义继承上一节槽内容（复制到本节，P0 不建链接） |
| `columns` | 等宽：`<w:cols w:num="{n}" w:space="{twip(gap)}" w:equalWidth="1"` + `w:sep="1"`（separator 为真）；不等宽：`w:equalWidth="0"`，子元素 `<w:col w:w="{twip(相对宽度×正文区宽)}" w:space="{twip(gap)}"/>`；正文区宽 = 宽 - 左右边距 - gutter | 读 `w:cols@w:num/@w:space/@w:equalWidth/@w:sep` 与 `w:col@w:w/@w:space`；等宽直接映射，非等宽按各栏宽度归一化为 `relativeWidths`（sum=100，末项补差）；默认单栏 |
| `pageNumbering` | `<w:pgNumType w:fmt="..." w:start="..."/>`；映射 decimal→decimal、decimalZero→decimalZero、upperRoman/lowerRoman/upperLetter/lowerLetter 同名、chineseCounting→chineseCounting、chineseLegal→chineseLegal；`start` 仅显式存在时写 | 读 `w:pgNumType@w:fmt/@w:start`；未知 fmt 回退 decimal + warning；start 需 1..99999，0/越界 clamp + warning |
| `pageBorder` 占位 | 简单单线：`<w:pgBorders w:offsetFrom="text\|page"><w:top w:val="single\|double\|dotted\|dashed" w:sz="{round(widthMm / 25.4 * 72 * 8)}" w:space="{paddingMm→pt}" w:color="..." w:solidFill.../>...`；四边相同线型/宽度/颜色 | 读 `w:pgBorders` 简单统一值进占位；复杂阴影/每边不同/非支持线型原文进 `extras.docx.sectPrChildren` + `E_PAGE_DECOR_RAW_ONLY` |
| `pageBackground` 占位 | 纯色：`w:background w:color="{rrggbb}"` + settings `w:displayBackgroundShape` | 读 `w:background@w:color`；图片/渐变/纹理原文进 extras + warning |
| 分页符 | 输出 `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`（保留为独立占位段落，导入时识别并还原为 `pageBreak` 块） | 识别独立且仅含 `w:br w:type="page"` 的段落为 `pageBreak`；段内混排分页暂按普通换行 + warning |
| 分节与块流 | TFO 节数组 = `[writer.page] + writer.sections`；按 `sectionBreak` 块切分内容：第 i 节（i<last）结束时在该块位置输出空段落 `<w:p><w:pPr><w:sectPr>{第 i 节 sectPr}</w:sectPr></w:pPr></w:p>`；最后一节在 `w:body` 末尾输出 `w:sectPr`。第 i 节 `startType`（i>0）写入**第 i 节自己的 sectPr** 的 `w:type`（continuous/nextPage/nextColumn/evenPage/oddPage 同名），首节省略 `w:type` | 顺序扫描 `w:body`：遇到 `w:p/w:pPr/w:sectPr` 解析为当前节配置并在该段后生成 `sectionBreak` 块（若该段无文本/无其他 pPr/无 run 则视为导出占位段，不生成内容块）；`w:body/w:sectPr` 解析最后一节；按节顺序：第 1 节配置写入 `writer.page`，第 2..N 节写入 `writer.sections` 且其 `startType` 取各自 sectPr 的 `w:type`（缺省 nextPage）；`sectionBreak` 块 `sectionId` 顺序关联第 2..N 节 id；`sections` 为空时保持单节旧形态 |
| 未支持页面元素 | 不生成（除非来自 `extras` 透传） | `w:pgBorders` 复杂值、`w:lnNumType`、`w:docGrid`、`w:vAlign`、`w:textDirection`、`w:bidi`、未知 `sectPr` 子元素/属性进 `extras` + 对应 warning |

**页眉页脚文本转义与安全**：所有文本经 `xmlEscape`（含 `& < > "`），保留空白用 `xml:space="preserve"`；域 `instr` 只允许固定枚举，禁止拼接任意用户字符串进入指令；导入禁用外部实体/DTD（沿用 `xml.ts`）。导入的 `startType` 若为 `nextColumn`，TFO 模型已预留；若出现 Word 不支持/未知值回退 `nextPage` + warning。

## 7. ODT 映射要点

**容器与部件**：`styles.xml` 承载 `office:font-face-decls`、`office:styles`、`office:automatic-styles`、`office:master-styles`；`content.xml` 承载正文与段落/文本自动样式。保持 `office:version="1.2"`，在 `ODF_NAMESPACES` 中补充 loext 命名空间常量（UTF-8 XML 声明与转义规则不变）。多节时每节生成独立 `style:page-layout`（`pm1`..`pmN`）与 `style:master-page`（`Standard`/`TfoSection2`..）。

| TFO 字段 | ODT 导出 | ODT 导入 |
| --- | --- | --- |
| 页面宽高/方向 | `<style:page-layout-properties fo:page-width="{mm/10}cm" fo:page-height="{mm/10}cm" style:print-orientation="portrait\|landscape" ...>`；cm 保留 4 位小数（0.001 mm）；宽高已是物理尺寸 | 通用 ODF 长度解析器解析 `fo:page-width`/`fo:page-height`（支持 mm/cm/in/pt/pc/px，未知单位回退 cm + warning）；`style:print-orientation` 或宽高推导方向，宽高与 orientation 矛盾以宽高为准；预设匹配同 DOCX（±0.5 mm）否则 custom |
| 四边边距 | `fo:margin-top`/`fo:margin-right`/`fo:margin-bottom`/`fo:margin-left`（cm，4 位小数） | 读取各边换算 mm；旧文档只有 `fo:margin` 简写时四边同值；缺省 20 mm；超范围 clamp + warning |
| gutter/位置 | `loext:margin-gutter="{cm}"`（标准 ODF 1.2 无独立 gutter 属性）；`right` 额外增加右页边距表达、`top` 额外增加上边距表达，并在 `extras` 不重复存；导出/导入产生 `E_PAGE_SECTION_APPROXIMATED` 若位置非 left（ODF 无标准 gutter 位置） | 读 `loext:margin-gutter` 映射 `gutter`，`gutterPosition` 默认 `left`；无法表达的位置回退 left + warning |
| `headerDistance`/`footerDistance` | 在 `<style:page-layout>` 下按需输出 `<style:header-style><style:header-footer-properties fo:margin-bottom="{max(0, top - headerDistance)}cm" .../></style:header-style>` 与 `<style:footer-style><style:header-footer-properties fo:margin-top="{max(0, bottom - footerDistance)}cm" .../></style:footer-style>`；无页眉/页脚且为默认 12.7 mm 时可省略以保持旧文档最小输出；若距离 > 相应边距则仍输出 0 并 warning `E_PAGE_EXPORT_DEGRADED` | 读 `style:header-footer-properties@fo:margin-bottom`（页眉到正文距离）反推 `headerDistance = max(0, marginTop - marginBottom)`；页脚用 `fo:margin-top` 反推 `footerDistance = max(0, marginBottom - marginTop)`；缺省 12.7 mm；`svg:height`/`fo:min-height` 暂存 extras + warning（P1 页眉高度字段） |
| 页眉页脚槽 | `<style:master-page style:name="..." style:page-layout-name="pmN">` 内：default 槽写 `<style:header>`/`<style:footer>`；`even` 槽（仅 `oddEven=true`）写 `<style:header-left>`/`<style:footer-left>`；`first` 槽（仅 `differentFirstPage=true`）写 `<style:header-first>`/`<style:footer-first>`（ODF 1.2 兼容用 loext 前缀输出，导入同时接受 `style:` 与 `loext:` localName）；disabled 槽不输出；开关为 false 但槽内有隐藏内容时导出丢弃该隐藏内容并报 warning `E_PAGE_EXPORT_DEGRADED` | 按 localName 解析 `header`/`footer`/`header-left`/`footer-left`/`header-first`/`footer-first`；存在 left 槽时推断 `oddEven=true`，存在 first 槽时推断 `differentFirstPage=true`；`style:display="false"` → 槽 `enabled:false`；缺失槽 disabled/空；仅取当前/首个 `page-layout-name` 对应 master-page，多 master-page 见分节映射 |
| 页眉页脚内容/域 | 每段 `<text:p text:style-name="...">`；对齐通过 styles.xml 自动段落样式 `<style:style style:family="paragraph"><style:paragraph-properties fo:text-align="start\|center\|end\|justify"/>` 表达；文本 run 直接输出转义文本；域输出 `<text:page-number/>`、`<text:page-count/>`、`<text:date/>`、`<text:time/>`（PAGE/NUMPAGES/DATE/TIME）；不输出未知域 | 解析段落样式继承链上的 `fo:text-align` 映射 align；直接子元素/文本拼装 run；识别 `text:page-number`→PAGE、`text:page-count`→NUMPAGES、`text:date`→DATE、`text:time`→TIME；未知域/`text:bookmark`/表格/图片等降级为文本 + `E_PAGE_UNSUPPORTED_FEATURE`，原片段存 `extras.odt.rawXml`（受限） |
| `columns` | 在 `style:page-layout-properties` 内输出 `<style:columns fo:column-count="{n}" fo:column-gap="{gap}cm">`；`separator=true` 时加 `<style:column-sep style:style="solid" style:width="0.5pt" style:color="#000000" style:height="100%" style:vertical-align="middle"/>`；不等宽时每栏输出 `<style:column style:rel-width="{weight}%"/>`（按 ODF 相对宽度语法，权重归一化） | 解析 `style:columns@fo:column-count/@fo:column-gap`、`style:column-sep` 存在即 `separator:true`（线型/颜色/高度写 extras + warning）、`style:column@style:rel-width` 归一化为 `relativeWidths`；缺省单栏 10 mm 间距；count 超 12 clamp + warning |
| 页面边框/背景占位 | 简单边框：`fo:border-top/right/bottom/left="{width} {style} {color}"`（+ `fo:padding` 映射 paddingMm）；背景色：`fo:background-color="#rrggbb"` | 解析 `fo:border*` 简单统一值进占位，复杂值/`style:background-image`/`style:shadow` 原文进 `extras.odt.pageLayoutAttrs`/`rawXml` + `E_PAGE_DECOR_RAW_ONLY`；纯色背景读 `fo:background-color` |
| `pageNumbering` | `style:page-layout-properties` 上 `style:num-format` 映射（decimal→`1`、upperRoman→`I`、lowerRoman→`i`、upperLetter→`A`、lowerLetter→`a`；中文编号按 ODF 语言相关 token 映射，无法保证时回退 `1` + warning），`style:first-page-number="{start}"` 仅显式 start 时输出 | 解析 `style:num-format` 反查枚举，未知/缺失回退 decimal + warning；`style:first-page-number` 转 `start`（1..99999，越界 clamp + warning） |
| 多节/分节符 | 第 1 节默认 master-page `Standard`，其余节 master-page 名 `TfoSection{n}`；在每节首个块前输出空段落 `<text:p text:style-name="TfoSectN"/>`，其自动段落样式（content.xml）含 `style:master-page-name="TfoSectionN"` 与 `fo:break-before="page\|column\|auto"`：`nextPage→page`、`nextColumn→column`、`continuous→auto`（或省略 break-before）；`evenPage/oddPage` 用 `fo:break-before="page"` + 目标 page-layout `style:page-usage="left"/"right"` 近似并报 `E_PAGE_SECTION_APPROXIMATED`；同时导出对应 `sectionBreak` 节点位置 | 解析 `office:master-styles` 全部 master-page 及其 page-layout；顺序扫描 content.xml，遇到带 `style:master-page-name` 的段落样式切换或显式 `fo:break-before` 且空段落时生成 `sectionBreak` 块并绑定后续 master-page 的 page 配置；`text:section` 若无分栏/保护属性则透明展开内容，否则展开 + warning；分节数量与 `writer.sections` 对齐；无法确定的节 startType 回退 `nextPage` + warning |
| 显式分页符 | `pageBreak` 块导出为空段落 `<text:p text:style-name="TfoPageBreak"/>`，content.xml 自动样式含 `fo:break-before="page"` | 空段落且其样式含 `fo:break-before="page"` → `pageBreak` 块（不保留空段落）；有内容的段落样式含 `fo:break-before="page"` → 在该段前生成 `pageBreak` 块并保留段落；其他 break-before 值（column/even/odd）记录 warning 或映射为普通文本 |
| 未支持页面元素 | 不从 `extras` 盲写未知节点；仅回写确认可按位置合并的属性（page-layout-properties/master-page） | `style:layout-grid-*`、`text:linenumbering-configuration`、脚注区、`style:dynamic-spacing`、未识别 page-layout/master-page 属性进 extras + `E_PAGE_UNSUPPORTED_FEATURE`；超过限额丢弃 + warning |

**ODT 导入判定**：`parseOdtPage` 扩为 `parseOdtPages(stylesRoot, contentRoot)` 返回 `{ page, sections, blocks }`；保留旧单页/单节路径输出 `writer.page`（不生成 `sections`），多节才写 `writer.sections` + `sectionBreak` 块。样式解析沿用现有自动样式映射，但页眉页脚段落对齐需从 styles.xml 自动样式与 content.xml 自动样式合并查找（`collect` 同时收集两处）。

## 8. 纯文本/MD/HTML 降级策略

统一由 `resolvePageSetup()` 取规范化页面；`export.ts` 只消费旧投影与最小新字段，不直接读原始可选字段。

| 格式 | 导出降级 | 导入与 warning |
| --- | --- | --- |
| TXT | 仅输出块文本（`plainText` 跳过 break 节点）；不写页眉页脚/分栏/分节。若存在非默认页面设置或任何页眉页脚内容，`exportDocumentReport` 报 `E_PAGE_EXPORT_DEGRADED`（TXT 无法承载，保持纯文本可读） | 导入继续生成默认 A4 单节页面；不报错，必要时 `E_PAGE_EXPORT_DEGRADED` 仅导出侧 |
| Markdown | 保留现有 `<!-- header: ... -->` / `<!-- footer: ... -->` 注释，内容取 `headers.default`/`footers.default` 的 legacy 投影（字段保持 `{PAGE}` 等字面 token；多段落/换行以空格扁平化到单行，避免破坏注释正则）；仅 default 槽可保留，且插入在正文前后。`first`/`even` 槽、`differentFirstPage`/`oddEven`、`columns`、多节、`pageNumbering`、边框/背景无法表达：逐一报 `E_PAGE_EXPORT_DEGRADED` warning（不写非标准 JSON 注释，避免污染 Markdown） | 保持现有注释正则与字面文本导入（不把 `{PAGE}` 解析为域）；其余页面设置按默认 A4 单节导入，import report 报 `E_PAGE_UNSUPPORTED_FEATURE`（若源有扩展注释则忽略 + warning） |
| HTML | 保留 `<header>`/`<footer>`（default 槽 legacy 文本，转义 HTML）；`.page` 保留 `data-size/data-orientation`，新增 `data-width-mm`/`data-height-mm`/`data-margins="t,r,b,l"`、`data-columns`，`style` 写四边 `padding`（旧单值 `padding:{margin}mm` 兼容保留）；`@page { size: {widthMm}mm {heightMm}mm; margin: ... }`；分栏用 CSS `column-count`/`column-gap`/`column-rule`；多节用 `<section class="tfo-section" data-tfo-break-before="...">` 包裹；`pageBreak` 输出 `<hr class="tfo-page-break"/>`；页眉页脚域输出 `<span class="tfo-field" data-tfo-field="PAGE">{PAGE}</span>`；first/even 槽分别加 `data-tfo-variant`/class；复杂边框/背景仅写可用 CSS（背景色）其余报 `E_PAGE_EXPORT_DEGRADED` | 保持读取首个 `<header>`/`<footer>` 文本进 default 槽（字面文本，不解析域）；扩展解析 `.page` 的 `data-width-mm`/`data-height-mm`/`data-orientation`/`data-margins`/`style padding` 与简单 `data-columns`（能解析则复原，否则默认 + warning）；不解析 `<section>`/CSS `@page`，遇到 `data-tfo-break-before`/域 span 时降级并报 `E_PAGE_UNSUPPORTED_FEATURE` |

**原则**：可在文本格式中保留的（default 页眉/页脚纯文本）继续用兼容注释/标签保留；不能在文本格式中忠实表达的结构一律通过新报告 API 的 warnings 暴露，不新增隐藏语法，不静默丢弃而不告知。

## 9. 协议/schema/conformance/测试改动清单

**版本建议：`tfo-view` v0 向后兼容 minor 升级（major 0，minor 0 → 1），不升 v1；`tfo-office-formats` 保持 v0 文档版本并更新契约。** 理由：全部改动是新增可选字段/新增命令 kind/新增可选 capability/放宽枚举，旧 payload 与旧 33 条命令语义不变；破坏性替换（删除旧字段、改变旧 payload 语义）才需要 v1。

| 文件 | 改动 |
| --- | --- |
| `packages/core/src/types.ts` | 扩展 `WriterPageSetup`/`WriterBlockType`/`WriterBlock`，新增 §3 类型、`WriterSection`、`WriterPageExtras`；`DOCUMENT_COMMAND_KINDS` 追加 `writer.setHeaderFooter`、`writer.insertPageBreak`、`writer.addSectionBreak`、`writer.updateSection`、`writer.deleteSectionBreak`（33→38） |
| `packages/core/src/page-setup.ts`（新建） | 单位常量/换算表、预设表、`resolvePageSetup`/`normalizePageSetup`/`diffPageSetup`、`validateHeaderFooter`、投影/桥接辅助、警告构造；无 DOM/Node 依赖 |
| `packages/core/src/document.ts` | `defaultPageSetup()` 返回规范化默认；`writer.setPageSetup` 扩展字段与冲突校验；新增 5 条命令；break 节点校验/删除保护；`plainText` 跳过 break；`sanitizeWriterBlock` 支持 break 类型（仅受控字段，忽略格式字段） |
| `packages/core/src/ai.ts` | `AI_DOCUMENT_COMMAND_GUIDE` 更新 `writer.setPageSetup` 字段与 5 条新命令说明 |
| `packages/core/src/ooxml.ts` | §6 全部映射：多节 `sectPr`/`titlePg`/`settings.xml`/多 header-footer 部件/域/cols/pgNumType/pgBorders 占位/背景/分页符/预设匹配/extras/导入解析 |
| `packages/core/src/odf.ts` | §7 全部映射：多 page-layout/master-page、四边边距、loext gutter、header/footer-style、槽位、域、cols、页码格式、多节/分页符、扩展长度解析器、extras |
| `packages/core/src/office-formats.ts` | 新增 `importDocumentFileReport`（旧 `importDocumentFile` 委托并保持签名）；MD/HTML 导入兼容新投影，输出 warnings |
| `packages/core/src/export.ts` | `renderMarkdown`/`renderHtml` 使用 `resolvePageSetup` 与 §8 降级；新增 `exportDocumentReport`（旧 `exportDocument` 委托） |
| `packages/core/src/index.ts` | 导出新类型、`page-setup.ts` 辅助与 report 函数 |
| `packages/core/src/protocol.ts`、`apps/server/src/view-ws.ts`、`apps/host-gateway/src/app.ts` | `SERVER_CAPABILITIES` 与 welcome 增加可选 `page_format: 1`；`protocol.minor: 1`（welcome schema 同步） |
| `spec/view-api-v0.md` | §1 能力与 minor 说明；§3 命令数 33→38、`writer.setPageSetup` 新旧 payload/冲突规则/逆操作、5 条新命令表、错误与权限/AI 说明 |
| `spec/schema/view/v0/input-command.schema.json` | `kind.enum` 追加 5 条命令；描述更新（payload 仍为 `object`，不新增必填，保证旧客户端兼容） |
| `spec/schema/view/v0/welcome.schema.json` | `protocol.minor.const` 改 `1`；`capabilities` 增加可选 `page_format`（整数，1） |
| `spec/schema/ai/v0/agent-reply.schema.json` | `commands[].kind.enum` 同步 38 条 |
| `spec/ai-agent-v0.md` | “33 项”改 38 项，命令清单补 5 条；说明页面模型字段与新命令仍受统一权限/白名单约束 |
| `spec/office-formats-v0.md` | §4 语义往返契约补页面基础参数、页眉页脚域/槽、分栏、多节、页码；§8 增加 warning codes；§9 说明页面装饰/行号/网格 P0 仅保留或 warning；§2 记录 report API |
| `conformance/view-api-v0.cases.json` | 新增用例：`writer.page-setup-extended`（预设/自定义/方向/四边边距/gutter/页眉页脚距/分栏/页码）、`writer.page-setup-legacy-compatible`（旧 payload 与逆操作不变）、`writer.header-footer-structured`（三槽/首页/奇偶/域/逆操作）、`writer.page-break-and-section-break`（插入/删除/逆操作/删除保护）、`writer.section-page-setup`（多节独立页面/更新/删除恢复单节）、`ai.allowlist-page-commands`（38 条含新命令，越权命令仍丢弃） |
| `conformance/office-formats-v0.cases.json` | 新增：`writer.docx-page-foundations`（A3/B5/16K/自定义/横向/非对称边距/gutter/headerDistance）、`writer.docx-header-footer-variants-fields`（default/first/even + PAGE/NUMPAGES/DATE/TIME + 对齐/多段）、`writer.docx-sections-columns-pagenumber`（2 节不同纸型+页码起始+2 栏/不等宽）、`writer.odt-page-foundations`、`writer.odt-header-footer-variants-fields`、`writer.odt-sections-columns-pagenumber`、`writer.paper-preset-roundtrip`（预设不误判 custom、custom 不折叠 A4）、`writer.unknown-page-feature-warning`（未知边框/网格/域产生 warning + extras 保留）、`writer.text-export-degradation`（MD/TXT/HTML warnings） |
| `conformance/ai-agent-v0.cases.json` | `agent.full-command-catalog` 的 33 改为 38 |
| `spec/protocols/catalog.json` | 不改 schema 清单/版本号；若团队后续新增 payload schema 再登记（本轮不新增，保持 validate-protocols 通过） |
| `packages/core/test/core.test.ts` | 更新 `DOCUMENT_COMMAND_KINDS.length` 为 38 与 `allKinds` 列表；旧 `writer.setPageSetup` 测试保持通过（可加旧 payload 兼容断言） |
| `packages/core/test/page-format.test.ts`（新建） | 单位换算往返（mm↔twip↔mm100）、量化/clamp、预设尺寸、默认值、旧字段桥接与投影、冲突 payload 拒绝、命令逆操作/undo-redo、AI allowlist/guide、旧 33 命令回归 |
| `packages/core/test/page-format-formats.test.ts`（新建） | DOCX/ODT 构造样例（含多节/槽位/域/分栏/不等宽/自定义尺寸/未知特性）往返断言；隐藏槽开关警告；extras 保留与超限；MD/HTML/TXT 降级 warnings；旧 A4/Letter/margin/header/footer 旧样例往返不回归 |
| `apps/server/test/server.test.ts`、`apps/host-gateway/test/gateway.test.ts` | 增加 1 条新命令（如 `writer.setHeaderFooter` 或 `writer.insertPageBreak`）经权威 View API/Host 网关提交成功、只读连接被拒 `E_FORBIDDEN`、welcome 能力含 `page_format:1`/minor 1 |

## 10. 实施任务拆分

**总原则**：先冻结 §3 类型与 §5 命令语义（可先由 T1 提交 `page-setup.ts` + 类型），T2/T3 再并行；三个包文件边界尽量不重叠，新测试放新文件避免同文件冲突。全程不改 `packages/editor`、`packages/design`、`apps/ui-*`、`packages/core/src/i18n.ts`（U-001 区域）；不编译/测试期间不修改既有未提交变更（见 §12）。

### T1 — core 页面模型、单位/校验与语义命令

- **文件边界**：`packages/core/src/types.ts`、`packages/core/src/page-setup.ts`（新建）、`packages/core/src/document.ts`、`packages/core/src/ai.ts`、`packages/core/src/index.ts`、`packages/core/test/page-format.test.ts`（新建）、`packages/core/test/core.test.ts`（仅命令数量/allKinds 与旧 page 测试补充）。
- **实施要点**：§3 全部类型与默认值；预设/方向/边距/gutter/页眉页脚距/槽位/域/分栏/页码；`resolvePageSetup`/`normalizePageSetup`/桥接投影；扩展 `writer.setPageSetup`（含 `page` 全量恢复与冲突校验）；实现 5 条新命令、break 节点、逆操作与撤销重做；AI guide 与命令数 38；不碰 DOCX/ODT 导出器（暂时用规范化模型即可）。
- **验收**：① 单位换算往返误差 ≤0.001 mm 且 twip 整数往返稳定；② 旧 `writer.setPageSetup` 旧测试逐字段不回归；③ 所有新命令正向/逆操作/undo-redo 幂等；④ 非法枚举/冲突/超限返回正确 `TfoError`；⑤ 新测试与既有 core 测试目标通过；⑥ `DOCUMENT_COMMAND_KINDS`/`AI_DOCUMENT_COMMAND_KINDS` 均 38 项且同序同集合。
- **并行注意**：`types.ts`/`document.ts` 是共享热点，T2 只依赖其导出类型与函数，不反向修改；如 T2/T3 需要接口调整，先回写本设计并通知。

### T2 — DOCX/ODT 页面往返与文本格式降级

- **文件边界**：`packages/core/src/ooxml.ts`、`packages/core/src/odf.ts`、`packages/core/src/office-formats.ts`、`packages/core/src/export.ts`、`packages/core/test/page-format-formats.test.ts`（新建）。
- **实施要点**：§6 DOCX 映射（`sectPr` 顺序、多节/页眉页脚部件与槽、域、`cols`、`pgNumType`、`titlePg`、`settings.xml`、分页符、占位边框/背景、预设匹配、extras/warnings）；§7 ODT 映射（多 page-layout/master-page、`style:header-style/footer-style`、槽位、域、`style:columns`、页码、分节/分页符、长度解析、extras/warnings）；§8 TXT/MD/HTML 降级与 `importDocumentFileReport`/`exportDocumentReport`；旧 A4/Letter/margin/header/footer 往返保持。
- **验收**：① 构造 A3/B5/16K/32K/letter/custom、横向、非对称边距、gutter、headerDistance/footerDistance、首页/奇偶页眉页脚、PAGE/NUMPAGES/DATE/TIME、2 栏与不等宽、2 节不同纸型/页码起始的 DOCX/ODT，导入→导出→再导入关键字段一致（数值容差 ≤0.05 mm/twip 取整一致）；② 未知特性不静默丢失：extras 保留或 warning 列表非空；③ `importDocumentFile`/`exportDocument` 旧签名与旧测试不回归；④ 非法导入值 clamp 有 warning，命令不静默截断；⑤ clean-room/无新依赖。
- **并行注意**：不修改 `document.ts`/`types.ts`；若发现 T1 归一化缺口，记录并在 T1 修复，避免同文件冲突。

### T3 — 协议、schema、一致性用例与网关同步

- **文件边界**：`spec/view-api-v0.md`、`spec/office-formats-v0.md`、`spec/ai-agent-v0.md`、`spec/schema/view/v0/input-command.schema.json`、`spec/schema/view/v0/welcome.schema.json`、`spec/schema/ai/v0/agent-reply.schema.json`、`conformance/view-api-v0.cases.json`、`conformance/office-formats-v0.cases.json`、`conformance/ai-agent-v0.cases.json`、`packages/core/src/protocol.ts`、`apps/server/src/view-ws.ts`、`apps/host-gateway/src/app.ts`、`apps/server/test/server.test.ts`、`apps/host-gateway/test/gateway.test.ts`。
- **实施要点**：§9 全部条目；`protocol.minor=1` 与可选 `page_format:1` 能力；服务器/Host welcome 与能力协商同步；schema 枚举/`minor` 校验；一致性用例登记；网关新命令权威/只读测试；不改 `spec/protocols/catalog.json`（无新 schema 文件）并运行 `scripts/validate-protocols.mjs`（由有环境者/CI 执行）。
- **验收**：① `npm run protocols:validate`（或 `node scripts/validate-protocols.mjs`）通过；② 旧客户端旧 payload 测试不回归；③ schema 中 38 条命令集合与 `DOCUMENT_COMMAND_KINDS` 完全一致（可加静态检查/测试）；④ AI 白名单用例 38 项、非法/越权命令仍丢弃；⑤ welcome schema 与 server/host 实际响应一致。
- **并行注意**：T3 不改 core 文档逻辑与格式器；与 U-001 无文件重叠（U-001 主要在 editor/i18n/UI）。

## 11. 风险与未决问题（含推荐选项）

1. **B5/16K/32K 尺寸歧义**：ISO B5 176×250 与 JIS B5 182×257、正/大 16 开与 32 开尺寸在不同地区/Word 版本不同。**推荐**：P0 按 ISO B5 176×250、16K 184×260、32K 130×184；导入按几何 ±0.5 mm 匹配，不匹配一律 `custom` 而不丢尺寸；后续可增加 `jis-b5`/`16k-large` 别名预设。若产品明确要求 JIS B5，只需改预设表与测试，不改模型。
2. **`widthMm/heightMm` 与 `orientation` 的一致性**：物理尺寸已含方向，冗余 orientation 可能矛盾。**推荐**：物理宽高为唯一几何事实；命令冲突报 `E_INVALID_PAYLOAD`；导入以宽高为准 + warning；方形页面保留 orientation 原值。
3. **内部单位选择 mm vs twips**：DOCX 原生 twips、ODF 原生 mm100。**推荐**：保持 mm 0.001 量化（旧 API/UI 兼容、twip 往返稳定）；未来接 LOK 若需 twips，在引擎适配层转换，不迁移文档模型，避免全量历史快照迁移风险。
4. **DOCX 顶部装订线表达**：`w:pgMar@w:gutter` + `w:gutterAtTop`（settings）是否被目标 Word/WPS 完整识别需实测。**推荐**：按 ECMA 写 settings 标志并保留 `w:gutter`；导入识别该标志；若目标消费方忽略，导出/导入往返仍由模型保留，必要时在 P1 改用以 top margin 折算 + warning 的可选策略。实现前用真实 Word/WPS/LO 样例验证一次。
5. **ODF 首页/偶奇页眉元素与版本**：`style:header-first` 属 ODF 1.3，ODF 1.2 兼容需 `loext:` 扩展；gutter 也只能用 `loext:margin-gutter`。**推荐**：P0 保持 `office:version="1.2"` + `loext`（导入按 localName 同时接受 style/loext）；若验收要求严格 ODF 1.2 无扩展，则首页/偶奇页槽导出退化并报 warning，或整体升级到 `office:version="1.3"`（需评估现有解析器/测试断言）。
6. **ODF 分节/even-odd/页眉距离表达有损**：ODF 无 Word 式节起始 even/odd、页眉距离以“页眉到正文”而非“页边到页眉”，且 gutter 位置无标准。**推荐**：按 §7 公式换算并保留原语义，无法精确表达时用 `style:page-usage`/`fo:break-before` 近似并报 `E_PAGE_SECTION_APPROXIMATED`/`E_PAGE_EXPORT_DEGRADED`；P1 再评估 `text:section` 与自定义 master-page 策略。
7. **开关关闭时隐藏的 first/even 页眉页脚内容**：DOCX 可保留 `headerReference` 而仅由 `titlePg`/`evenAndOddHeaders` 控制显示；ODF 无独立 title/oddEven 标志，槽位存在即语义变化。**推荐**：模型保留隐藏内容；导出 ODF 时仅输出生效槽，被抑制内容不写并报 `E_PAGE_EXPORT_DEGRADED`（不改变语义）；文档说明关闭开关后的隐藏内容保存到 ODT 会丢失，P1 可通过扩展/链接模型改进。
8. **多节页眉页脚继承（linkToPrevious）**：Word 未写引用默认继承上一节，ODF 多 master-page 默认不继承。**推荐**：P0 导入时把继承内容实体化复制到当前节、导出时每节显式写引用/槽；语义往返一致但 XML 体积增加；P1 增加 `linkToPrevious` 字段与链接建模。
9. **`oddEven` 作用域**：DOCX `evenAndOddHeaders` 是文档级，模型暂放在每节 page setup。**推荐**：格式映射按文档级 OR 输出/导入时应用到所有节，不一致报 `E_PAGE_SECTION_APPROXIMATED`；P1 如确认产品只需文档级，可把字段提升到 `writer` 顶层并保留每节兼容读取。
10. **raw extras 安全与体积**：保存未知 XML 可能放大快照、被误用于注入或与已编辑字段冲突。**推荐**：仅存页面级白名单容器内的片段，硬上限 64 KiB/片、256 KiB/文档，超限丢弃 + warning；导出只做 XML 节点重序列化/转义，不信任原字符串；每次导出前校验节点名与命名空间白名单；新命令改动相关属性时优先新值并提示 stale raw。
11. **协议版本策略**：升 minor 会改 `welcome.protocol.minor` const，旧 schema 客户端可能严格校验失败。**推荐**：采用 v0 minor 1 + 可选 `page_format:1` 能力；客户端/测试对 minor 按“≥0 且主版本一致”协商；若发布窗口要求严格不改 welcome，则退回 minor 0 并仅依赖 `command_extensions`，但需在 spec 记录新增可选字段/命令。
12. **legacy `header`/`footer` 投影与域 token**：旧客户端只认识 200 字符字符串；新结构化内容可能含多段/域并超过 200 字符。**推荐**：旧 payload 字符串按字面文本（不解析 `{PAGE}`），新内容反向投影使用 `{PAGE}` 等 token 且截断 200 字符；旧客户端写回会覆盖 default 槽为字面文本，属兼容预期；文档与测试固定该行为。
13. **默认值选择**：新 `margins` 默认 20 mm、`headerDistance/footerDistance` 12.7 mm（匹配旧导出 720 twip）、分栏默认间距 10 mm、最大 12 栏。**推荐**：维持上述常量集中定义；实现前如产品有 WPS 默认值要求，只改 `page-setup.ts` 常量与测试，不改协议结构。
14. **页面边框/背景 P0 范围膨胀**：完整解析/导出易超出 P0 工期。**推荐**：严格按 §3/§4 占位：简单单线/纯色可往返，复杂值保留 extras + warning，不开放 P0 命令/UI；如工期紧张可先只做 raw+warn，但必须保留字段与 warning code。
15. **实现前需确认**：`w:gutterAtTop` 与 `w:pgBorders` 线宽单位换算、ODF `style:column@style:rel-width` 语法、ODF `style:first-page-number` 归属元素、loext 命名空间 URI 需以实际 OOXML/ODF 规范与干净样例验证后固化到常量与测试；本设计已给出字段语义，具体 XML 属性名以样例互操作测试为准。

## 12. 附录：基线记录

- 记录时间：2027-01-01（设计文档收尾时）
- 分支：`start`
- 基线提交（`git rev-parse HEAD`）：`a60796c3b5a25ea3d8df9dcdcd5365fc38169103`（`Fix aria-current type in accessibility mirror`）
- `git status --short`（原文）：

```text
?? dev-docs/Start/page-format-model-design.md
```

说明：本设计开始时 HEAD 为 `1f9162a42e1e96cc92d04e9178a66b605339ec9d`，工作区另有多项未提交的协议/规范改动；设计收尾时这些改动已不在工作区状态中（HEAD 前移），故以上记录以当前实际状态为准。本设计仅新增本文件，未修改其他文件，未执行提交、编译、测试或构建。
