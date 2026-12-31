# 0045 E12 设计系统、视觉/无障碍回归、预算与 WebView 基线

- 状态：**已确认**
- 日期：2026-12-30

## 1. 设计系统

- **单一来源**：仓库内 **DTCG JSON** 为设计 tokens 唯一权威来源，经 Style Dictionary（Apache-2.0）生成 CSS 变量、Qt/Android 原生主题资源与文档；设计工具只导入生成结果；CI 禁止组件硬编码原始色值/间距。可用 Penpot（MPL-2.0，自托管/离线）或真实组件 HTML 原型做 UI 调研。
- Token 层次：原始色板 → 语义色（背景/表面/文本/边框/危险/焦点/状态）→ 组件别名；浅/深色只替换语义映射，尊重 `prefers-color-scheme` 并支持持久显式选择/系统强制高对比；4px 间距网格、字号/行高阶梯、圆角、阴影/层级、120/180/240ms 动效及缓动、触控尺寸、z-index；文本对比 ≥4.5:1、非文本/焦点环 ≥3:1，单元测试校验；移动主要点击目标 44×44px。
- 组件库：自研设计系统包（tokens、样式层、组件状态约定、无样式可访问行为层），遵循 WAI-ARIA APG；每个组件具备 default/hover/focus/disabled/loading/error/empty 与固定键盘行为；不采用带专有主题/图标/字体的一体化 UI 套件。Storybook（MIT，关闭遥测）列组件状态，不用 Chromatic 等云。
- 桌面/手机共用 tokens、基础组件和业务能力，分开壳层（桌面菜单/工具栏/多面板/状态栏/悬停/右键/快捷键；手机单画布/底部命令栏/面板/安全区/触控/旋转分屏/F8 虚拟键盘）；不能靠一套响应式皮肤冒充两套 UI；原生 Host 标题栏/启动页/文件页读同一导出主题。
- 状态点/同步状态：组件只接语义状态（0035 枚举）；文件列表只显示一个“最高优先级”状态点，详情面板列完整状态；优先级：冲突 > 失败 > 需认证 > 权限 > 配额 > 锁定 > 暂停 > 离线 > 同步中 > 待同步 > 已同步；只读为能力徽标；状态点必须配图标/形状/文字/可访问名称/提示；同步动画在 `prefers-reduced-motion` 下静态化；颜色占位语义 token，开发将完成时按 0032 汇总采样卡确认，不提前定色号。
- 自由资产：UI 拉丁字体建议 Inter（OFL-1.1），CJK 复用 F5 打包字体（见 0050），等宽可选 JetBrains Mono（OFL）；图标用 Lucide（ISC）或 Tabler（MIT）按需内联 SVG，不用图标字体；自绘图标保留源文件/授权记录；字体/图标/工具传递依赖纳入 E11 许可白名单与 SBOM，OFL 遵守许可与保留字体名。

## 2. 视觉与无障碍回归

- 工具：Playwright（Apache-2.0）驱动真实壳层；Storybook（MIT）；截图用 Playwright 自带截图+pixelmatch（ISC）；axe-core（MPL-2.0）自动无障碍；只使用 GitHub 托管 CI，不依赖外部截图云。
- 基线：按“UI 壳层 × 平台/渲染器 × 视口 × 主题”存 PNG 基线，只保留代表页面/关键组件；基线只由固定环境标准 CI 生成；PR 更新须显式触发并附差异图，指定评审批准，不允许失败自动覆盖；遮罩文档画布/光标/时间/加载动画等动态区。
- 阈值：pixelmatch 色差 0.1；组件差异 >0.05% 或 100 像素、整页 >0.2% 或 500 像素失败；阈值内但布局/计算样式变化人工复核；颜色/间距/焦点环另用计算样式断言。
- 跨平台：统一字体版本/哈希、视口/DPR，截图时关闭动画；Linux Chromium/Firefox、Qt WebEngine、Windows、Android 分别维护基线，不跨系统直接像素比对；Qt WebEngine Linux 用虚拟显示、Windows 用真实 runner；Android 模拟器只验证布局/WebView 集成，不替代真机键盘验证。
- CI 分层：每 PR 跑 Chromium 下两套 UI 浅/深色关键页、组件 axe、截图快速验证；夜间跑 Firefox、最低 Chromium、Qt Linux/Windows 冒烟、Android 模拟器完整流程；候选发布前加人工读屏（NVDA/Orca/TalkBack）、纯键盘、200% 缩放/320 CSS px 重排、文本间距、减少动效、强制高对比。自动 axe 按 `wcag2a`/`wcag2aa` 规则，新增违规阻断；存量列基线限期清零，不能按影响等级自行过滤。
- 与 E3 分工：E3 负责 WCAG 合规范围、文档画布语义镜像、人工审计与 ACR；E12 负责设计系统、壳层/通用组件对比度/焦点/键盘回归与 CI 强制校验，不把自动扫描当合规证明。

## 3. 包体、内存、启动与性能预算（初始基线，实测后只收紧）

目标为参考硬件 p95：桌面 4 核/8GB/SSD/无独显；Android 2022 年中端 6GB；4GB 低端放宽 1.5 倍且不得被系统杀死；复杂文档分档单独测。

| 指标 | 目标 | 预警 | 发布阻断上限 |
|---|---:|---:|---:|
| Linux `.deb`（amd64） | 150MB | 175MB | 200MB |
| Windows MSI | 180MB | 210MB | 240MB |
| Android arm64 APK（按 ABI 拆包，不发布通用包） | 120MB | 140MB | 160MB |
| Web 首屏 JS+CSS（gzip） | 500KB | 700KB | 1MB |
| 编辑器按需加载代码（gzip） | 3MB | 4MB | 5MB |
| 本地 UI 资产（不含文档字体） | 15MB | 20MB | 25MB |
| 桌面空闲内存（Host+WebEngine） | 250MB | 300MB | 400MB |
| 桌面打开示例文档总内存（含 LOK） | 700MB | 850MB | 1.1GB |
| Android 空闲 PSS / 打开文档 PSS | 150/400MB | 180/500MB | 250/650MB |
| LOK 空进程 / 打开示例文档 RSS | 100/300MB | 130/400MB | 160/512MB |
| 桌面冷启动到可交互 / 打开示例文档到首屏 | 3s / 3s | 4s / 4s | 5s / 6s |
| Android 冷启动 / 打开示例文档到首屏 | 2.5s / 4s | 3.5s / 5.5s | 5s / 8s |
| 输入到可见反馈延迟 | 100ms | 150ms | 250ms |

- 示例文档 S：10 页 Writer、1,000 行 Calc、10 页 Impress，四类格式各测一组；打开时间含 LOK 进程启动与第一页真正可见；内存汇总 Host/WebEngine 子进程/LOK（Linux PSS、Windows 私有工作集、Android `dumpsys meminfo`/Macrobenchmark，浏览器 Performance API）；不采集遥测，全部固定算例+CI。
- 包体确定性指标冻结基线后每 PR 阻断超限；性能在共享 runner 上同环境连续 5 次取中位数/p95，先看相对退化（>10% 预警、>20% 阻断），绝对值只在固定参考设备或发布候选测试作为硬限；超预算须调整实现或用户明确批准豁免并记录。
- 服务端每 Kit 内存上限参照 LOK 数值单设：软限额 → 硬上限只终止该文档会话，不因客户端预算放宽隔离。
- **F5 协调**：APK 默认只内置 SC CJK 字体（约 80MB 范围）+ 拉丁/符号等（见 0050），TC/JP/KR 作为用户主动安装的可选语言包，否则 130MB CJK 会与 160MB APK 上限冲突；其他平台是否预置完整 CJK 包在打包时按同一预算核算，默认基线一致。

## 4. WebView 最低版本策略

- 版本 1 基线：**Android 10（API 29）及以上 + 系统 WebView Chromium ≥ max(109, C_qt)**；`C_qt` 为锁定 Qt 6 LTS 所带 Qt WebEngine 的 Chromium 版本（见 0048）。Qt WebEngine 用随包固定、经验证的 Qt 6 LTS（现从 6.8 起步，以冻结时仍受维护的 LTS 为准），不承诺发行版任意旧 Qt；浏览器测 Chrome/Edge 当前稳定+前一稳定、Firefox 当前+上一 ESR，最低 Web 能力按 max(109, C_qt) 或 ESR 基线取可行交集（F13 统一）。
- **不白屏**：主应用包前加载极小兼容脚本，检查模块脚本、Promise/fetch、CSS 自定义属性/`CSS.supports`、ResizeObserver、visualViewport 等；Host 等待 Web 侧 `ui-ready` 握手，超时/能力不足由原生界面显示“WebView 过旧，请更新系统 WebView”，**低于基线阻止编辑**（不做不可靠降级编辑）。
- 功能探测与降级：版本门槛只决定核心能否启动；VirtualKeyboard API、特定输入/文件能力运行时探测，缺失时用 `visualViewport` + Host 桥接回退，不以 UA 嗅探为主；F8 软键盘/候选栏/完成键/旋转/分屏真机验收，浏览器模拟器不通过即阻断。
- CI：静态检查构建目标/browserslist 阻止新语法/新 CSS 泄漏；Playwright 锁定旧 Chromium 容器测最低引擎、当前 Chromium、Firefox ESR/当前；Qt WebEngine Linux/Windows 冒烟；Android 模拟器 API 29 与当前版验证启动握手/桥接/主要布局，虚拟键盘/IME 真机抽样；旧 WebView 用锁定引擎+能力探测补足并在文档注明限制。
- 更新规则：最低版本在 v1 功能冻结时锁定，小版本不提高；每年或重大版本评审一次；安全原因必须提高时在发行说明/升级页提前说明；构建产物/字体哈希/最低版本写入 `runtime-matrix.json` 作为 F13 输入。

## 5. 优先级与质量门禁

- **Q0**（大量界面开工前）：tokens/基础组件/状态语义、WebView 启动保护、CI 回归骨架，实测首个最小 UI 单元校准预算。
- **Q1**（第一轮 UI 图片调研前）：真实组件产出原型，设计规范与浅/深主题成型。
- **Q2**（第三轮内部测试构建前，0036/0046）：两套 UI 浅/深色自动无障碍/截图/包体检查启用，虚拟键盘真机测试。
- **Q3**（v1 发布前）：人工 WCAG 审计、绝对预算硬限、全平台矩阵、资产许可清单。

## 待细化（执行项，非冲突）

- 首轮最小 UI 单元实测后校准预算；截图基线数量/稳定化；真机测试设备清单；Inter 与 F5 CJK 复用后的 UI 字体子集方案；F5 可选语言包下载/验签 UI。

## 影响

- E12 关闭；P47/P50 及 0032/0035 的 UI 要求由本决策落到可执行基线；与 E3、E13、F5、F13 接口对齐。
