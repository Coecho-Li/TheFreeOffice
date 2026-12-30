# 0050 F5 字体与语言资源基线

- 状态：**已确认**
- 日期：2026-12-30

## 原则

- 仅随包分发自由许可字体与语言资源（OFL-1.1、Apache-2.0、BSD、MIT、LGPL、MPL 等）；**不打包、不代下、不自动安装 Arial/Times New Roman/Calibri 等专有字体**。
- 用户本机已有专有字体可本地使用（不随产品分发、不代嵌入）；Linux/Windows/Android/服务端使用同一字体清单与哈希（按包体策略裁剪时清单标明包含/可选）。
- 输入法不捆绑：Android 用系统 IME，桌面用 OS IME（IBus/Fcitx/微软拼音）；F5 只管字体与文字显示，IME 组合由 F8 输入代理处理。

## 1. v1 基线字体清单

| 类别 | 字体 | 许可证/限制 | 用途 | 体积参考 |
|---|---|---|---|---:|
| 正文三体 | Liberation Sans/Serif/Mono | OFL-1.1 | Arial/Times/Courier 度量兼容 | 约 4MB |
| Office 度量兼容 | Carlito / Caladea | OFL-1.1 | 替代 Calibri/Cambria | 各约 2MB |
| 回退/符号 | DejaVu Sans；OpenSymbol | Bitstream Vera 宽松许可；OpenSymbol 按所选 LO tag LICENSE 核实（Apache-2.0 等，不用 GPL 版本） | 生僻符号、Wingdings/Webdings、公式符号 | 约 1MB |
| CJK | **Noto Sans CJK SC / Noto Serif CJK SC（Regular+Bold）** | OFL-1.1，无 RFN | 中文及 CJK 基础；v1 APK 默认内置 | 约 80MB |
| 其他脚本 | Noto Sans/Serif Arabic、Hebrew、Devanagari 等主要印度语系 Regular | OFL-1.1 | RTL、印度语系正文 | 约 5–8MB |
| 数学 | STIX Two Math | OFL-1.1，OpenType MATH | OMML/公式、Cambria Math 替代 | 约 1MB |
| Emoji | **Noto Emoji 单色**（v1 仅此） | OFL-1.1（字体 OFL，工具 Apache-2.0） | 确定性回退/PDF 可嵌入 | 约 1.5MB |
| Web UI | 子集化 OFL webfont（如 Inter woff2） | OFL-1.1 | 界面文字，避免 WebView 系统字体差异 | <0.5MB |

- **CJK 取舍（与 E12 APK 160MB 预算协调）**：v1 默认基线内置 **SC Sans + SC Serif**；**TC/JP/KR 作为可选语言包**（用户主动安装/应用内语言包页，展示许可与 SHA-256，不自动下载）；其他平台按同预算与包体决定是否预置完整 CJK，默认与客户端一致，避免同一文档在不同端无提示变样（缺包时给出缺失字体提示/替换说明）。
- **彩色 Emoji 不随包**：Noto Color Emoji（CBDT/COLR，约 10–24MB）依赖平台彩色渲染、PDF 不可嵌入；Windows/Android 用系统彩色 emoji，Linux/服务端默认单色回退。
- 不做 CJK 按频率子集化（缺字风险）；只裁字重/非核心脚本；额外字重/语言/彩色 emoji 仅作可选包，绝不按需自动下载。

## 2. 替换与回退

- 仓库内 `font-substitution.json` 为单一配置源，生成 Linux/服务端 fontconfig 与 Windows LO VCL 替换表（xcu）并由 LOK 层缺失检测，三处一致；字体注入应用私有目录，不写系统字体目录。
- 替换表：Arial→Liberation Sans；Arial Narrow→Liberation Sans Narrow；Times New Roman→Liberation Serif；Courier New→Liberation Mono；Calibri→Carlito；Cambria→Caladea；Cambria Math→STIX Two Math；Segoe UI/Verdana/Tahoma→Noto Sans/DejaVu Sans；Consolas→DejaVu Sans Mono；宋体/NSimSun→Noto Serif CJK SC；黑体/微软雅黑→Noto Sans CJK SC；新細明體→Noto Serif CJK TC；微軟正黑體→Noto Sans CJK TC；MS Gothic/Mincho→Noto Sans/Serif CJK JP；Malgun Gothic/바탕→Noto Sans/Serif CJK KR；Wingdings/Webdings/Symbol→OpenSymbol；系统 Arabic/Hebrew/Indic→对应 Noto。
- 预期管理：度量兼容只保证字宽/行高近似，不保证与 MS Office/SimSun 分页完全一致（CJK、符号尤甚）；新文档默认用 **Carlito/Caladea**（Office 度量兼容、交换友好）。
- **缺失字体 UX**：打开时检测（OOXML/ODF 字体表 + LOK），非阻塞横幅“缺失 N 种字体，已用 X 替代查看，可能影响分页”；清单展示“原字体→替代字体→嵌入许可”；操作：**保留原字体名继续编辑（默认）**、永久替换、查看系统安装指引；保存默认不改字体名，导出 PDF 再提示。
- **内嵌字体**：docx/odt 内嵌字体仅解到文档级临时目录/本会话使用，不装系统、不外溢；读取/嵌入受 fsType 与许可约束；禁止自动安装任何字体（含内嵌/非自由字体）；非自由字体仅用户自行 OS 安装后可被枚举使用，产品不代嵌入/不打包。
- PDF/文档导出：默认嵌入允许嵌入的字体子集；按 fsType 判定；非白名单/专有字体默认拒绝嵌入，仅保留字体名引用。

## 3. 语言资源

- 随包/可选：Hunspell 拼写词典（en_US SCOWL 宽松；de/fr/es 等多为 GPL/LGPL/MPL 混合，**只收 OFL/MIT/BSD/Apache/LGPL/MPL/CC-BY 等兼容项，剔除 GPL-only**）；Libhyphen 断词（逐个审计）；MyThesaurus 同义词（en_US WordNet 宽松）；LO 自动更正表（MPL-2.0）；CJK 断行/分词用随 LO 的 ICU（UAX #14/break iterator），无需额外 CJK 词典。
- 默认基础语言：en + zh-CN（或按首版语言目标确定）内置；其他语言词/断词/同义词放入应用内“语言包”页，用户主动下载、展示许可/哈希、可离线使用；离线编辑不因未装词典受阻，只影响对应拼写检查；语法检查 v1 不强制（仅收许可兼容 Lightproof 规则，默认关）。
- 输入法不捆绑。

## 4. 跨端渲染一致性与测试

- `fonts/manifest.json` 锁定字体精确版本与 SHA-256，同时锁定 LO 版本及随附 HarfBuzz/ICU；四端构建用同一清单；字体升级须过视觉回归。
- 差异来源：分页/换行由 LO+HarfBuzz 决定，同版本同字体应一致；差异主要来自光栅化（FreeType hinting/抗锯齿/DPI/平台后端）；几何/分页严格比较（PDF 页数、行框/坐标），截图允许阈值。
- PDF 子集：CI 用 fontTools 检查 fsType：0x0002 restricted→不嵌入并替换；0x0100 禁止子集→全字体嵌入或拒绝；0x0200 位图→不嵌入；导出后校验 FontFile/ToUnicode 与嵌入清单；彩色 emoji 不写入 PDF。
- 视觉回归与 E12 共用截图管线/容差/基线；UI 用打包 webfont，文档用 LOK tile。
- 测试矩阵：格式（odt/ods/odp/docx/xlsx/pptx/doc/xls/ppt/pdf 往返）× 语言（en、zh-Hans、zh-Hant、ja、ko、ar、he、hi、混排）× 场景（分页、行距、缺字体替换、缺字豆腐块、公式、符号、emoji、内嵌字体读取/保存）× 端（服务端 svp、Linux、Windows、Android 模拟器）；headless LOK 输出 PDF/PNG 对比，检测 `.notdef`/缺字；全部 GitHub CI 并存基线；Android 仍只产出未签名 APK（F10）。

## 5. 合规产物

- `fonts/manifest.json`：家族、字重、文件名、版本、上游 URL、许可证 SPDX、版权、RFN、fsType、SHA-256、用途、覆盖文字。
- 每种字体附 LICENSE 全文与版权，汇总 NOTICE；记录上游源地址/commit；OFL 不得单独售卖；含 RFN 的字体若修改（裁剪/格式转换/子集化）必须重命名并登记；不改名则保持原二进制。
- SBOM（CycloneDX/SPDX）包含字体/词典组件及版本/哈希/许可/上游，随各发布包提供；CI 许可扫描拦截 GPL/AGPL/专有资源（按 0040 例外规则）。
- 可复现：字体下载脚本锁定 URL+SHA-256（或 vendored 二进制+源），哈希不符失败；打包后再次校验；服务端镜像/`.deb`/APK/Windows 包共用清单；排除 LO 自带 GPL 字体。

## 风险与待细化（执行项，非冲突）

- 包体（CJK 为主，Android 最敏感）按 0045 预算在最小 UI 单元实测校准；词典许可逐项复核；OpenSymbol 按 LO tag 核实；fontconfig 误选系统字体用私有目录+回归兜底；TC/JP/KR 语言包下载/验签 UI 与缺字体提示实现。
