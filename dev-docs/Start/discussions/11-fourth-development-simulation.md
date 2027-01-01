# 第四次模拟开发流程冲突审查（2026-12-30）

> **后续状态（2026-12-30 确认）**：本文件为历史讨论记录；F1–F13 已全部关闭，最终结论见 `decisions/0039–0050`、`main.md` 与 `open-issues.md`。

> 前提更新：0034（仅版本 1/未来版本，M* 全属版本 1，全部完成前无发行版/预发行版）、0035（E5–E10 处理：UI 调研流程、CI 成本 0、WebDAV 采用 Syncthing/rclone 方案、E10 关闭）、0036（E8 云协作缓存/版本/WebSocket 模型已确认）。
> 本轮按实际开发顺序（准备 → M0 → M1 → M2 → M3 → M4）继续模拟，仅记录**新发现**的 F1–F13；已有未决 E 项（E1–E4、E9、E11–E13）不重复展开。

## 模拟步骤与假设

1. **准备/M0**：建仓库/CI（P1 许可证暂缓、E11）→ `tmpCI` 构建 LO core/LOK（Linux/Android 并行，Windows 后期）→ 服务端单用户 LOK 闭环 + 本地 LOK 离线闭环 → Writer/Calc/Impress + PDF 预览 → 中文 IME/旧格式验证。
2. **M1**：最小用户/权限（受 E1 影响）→ 文档级 Kit + 多 view + 单一权威事件流 + View API v0（E4）→ 双浏览器多用户编辑。
3. **M2**：程序层/编辑器层、Host 本地网关（E4/F3）、两套 Web UI、完整 Office 功能（F1）、完整 PDF 编辑（E2）、WebDAV 同步（0035/E7）、WCAG AA（E3）、UI 美观与调研（E5/E13）、本地评论/修订、离线编辑（F4/F5/F8）。
4. **M3**：独立用户认证/OIDC/PAT、直接访问（内置 WebDAV + 直连 View API）、WOPI + Nextcloud 连接器/插件、账号关联、云协作缓存模型（0036）、扩展宿主（E9）。
5. **M4**：AI Sidebar、合规/SBOM、Linux/Windows/Android/浏览器/服务端发布（F10/F12），F-Droid，全部 v1 完成后才发布（0034）。

---

## F1【阻断】完整 Office 功能矩阵与 LOK/UNO API 能力缺口未审计

**证据**
- 0027 要求 Writer/Calc/Impress/PDF 完整功能矩阵逐项验收（M2）；客户端/浏览器 UI 全部自研 Web 技术，不自建 LO 桌面 GUI。
- `main.md` 2.4 只确认通过 `LibreOfficeKit.hxx` 调用 LOK；未列出 LOK 对外 API 对每个功能项的支持情况。
- 实际需要：工具栏/菜单状态同步、对话框/属性面板、样式/格式刷、图表/数据透视表/条件格式/数据验证、公式栏/函数向导、邮件合并、拼写/词典、批注/修订、宏、表单控件、文档比较、导出等。

**冲突/风险**
- LOK 的 `postKeyEvent`/`postUnoCommand`/`getCommandValues` 等能力有限；不少 LO 桌面功能依赖 VCL 对话框、侧栏或内部实现，LOK 未必暴露对应命令/状态/回调。
- 自研 Web UI 要“承载完整功能”，必须把每个功能映射到 LOK/UNO 命令、状态查询和 UI 交互；未审计前无法估算工作量，M2 可能大面积缺功能或被迫修改 LO core（增加补丁/上游同步成本）。

**建议处理**
- M0/M1 做 **LOK 能力缺口审计矩阵**（功能项 × LOK API/UNO 命令 × 是否需核心补丁 × UI 自研工作量）；优先识别“无法通过 LOK 实现”的项。
- 明确核心补丁策略与可接受范围；对不可能的项给出替代/延期方案（需用户确认是否仍属 v1 完整功能）。

## F2【阻断】多用户协同下 undo/redo、选择/光标、修订/评论作者归属在 LOK 多 view 下未验证

**证据**
- P3/P34：文档级 Kit + 用户级 View + 单一权威事件流；M1 验收两客户端同时编辑、光标同步。
- 0027/0025：本地/云端评论、修订追踪由服务端 View API 同步；每个用户应只撤销自己的操作（常规协同预期）。

**冲突/风险**
- LOK 多 view 下 undo/redo 栈是文档级还是视图级、是否会把其他用户操作纳入撤销、选区/活动视图/活动工作表如何隔离，未验证。
- 修订/评论作者身份如何绑定到独立用户账号（而非匿名 view id）、接受/拒绝修订的权限与广播语义未定义；若 LOK 不满足，需要服务端 per-user undo 栈或 core 改动，直接影响 M1 协作验收。

**建议处理**
- M1 前先做 LOK 多 view 行为 spike：并发编辑、撤销归属、选区/光标、评论/修订作者、活动视图切换；输出验证结论与补丁/服务端方案。

## F3【严重】本地 Web UI 的加载方式、Host 本地网关来源与桥接安全模型未定义

**证据**
- P32：Web UI ↔ Host 本地 View API 网关 ↔ 本地 LOK；P42/0031：云协作也经 Host 本地网关代理远端 Server View API。
- 未说明 Web UI 在 Qt WebEngine/Android WebView 中如何加载（`file://`、自定义 scheme、本地 loopback HTTP）、本地网关监听方式、Origin/CORS/CSRF/混合内容策略、Host↔Web 桥接方式（Qt WebChannel / JS interface / postMessage）与权限白名单。

**冲突/风险**
- 本地网关若监听 `127.0.0.1`，需要一次性 token、Origin 校验、防 DNS rebinding/其他本机进程访问；若用 `file://` 或自定义 scheme，CORS、WebSocket、fetch 限制各平台不同。
- 桥接 API 若暴露文件系统/打印/凭据，必须防止页面注入/越权调用；Android WebView 与 Qt WebEngine 实现差异大。此安全/加载模型不先定，M0 本地闭环与 M2 双端 Host 无法开工。

**建议处理**
- 先出 **Host 本地 UI 加载与网关安全规范**：scheme/loopback 选择、token 生命周期、Origin 校验、端口分配、桥接方法白名单与参数校验、CSP；M0 最小实现，M2 扩展；写威胁模型与测试用例。

## F4【严重】Android SAF/URI 与独立本地 LOK 进程的文件访问冲突

**证据**
- Android Host 为 Kotlin + 系统 WebView，本地 LOK 为独立进程/服务（P22/P32）；Android 文件由 SAF 返回 `content://` URI，而非普通文件路径。
- 离线编辑要求打开/保存本地文件（M0/M2）；本地 LOK 进程需要路径/文件描述符。

**冲突/风险**
- 独立 LOK 进程无法直接按 `content://` 路径打开文件；若 Host 先复制到私有缓存，涉及大文件复制、临时空间、原文件权限丢失、保存回写 SAF（可能需用户确认/创建新文件）、并发修改与“保存失败”恢复。
- 需要统一文件抽象（路径/fd/stream/ContentProvider）与 Binder 传递 fd/临时安全目录策略；Linux/Windows 路径/文件锁差异也会影响同一接口。

**建议处理**
- 设计 **Host 文件抽象层 + Android SAF 适配**：打开时复制/fd 传递策略、原子保存回写、权限持久化、临时文件清理、错误处理；M0 Android 阶段验证。

## F5【严重】字体/语言资源与跨平台排版一致性未定义

**证据**
- 服务端容器、Linux/Windows/Android 客户端都需渲染文档；中文字体、日韩字体、西文字体、数学字体、回退字体由系统/包提供情况不同。
- 0027 要求完整功能与格式兼容；M0 验证中文 IME/旧格式；离线与云协作会分别在本地 LOK 与服务端 Kit 渲染。

**冲突/风险**
- 容器/部分 Linux 环境缺中文字体 → 乱码/豆腐块；Windows/Android/Linux 字体不同 → 同一文档本地离线与云端/其他端排版分页不一致，用户看到“打开就变样”。
- 微软/苹果等系统字体不可再分发，能打包的字体（Noto CJK OFL 等）体积大；字体缺失的替换策略、字体嵌入/PDF 导出字体许可、字典/断词包许可均未定，影响包体与许可证审计。

**建议处理**
- 制定**字体/语言资源清单与许可审计**：默认打包可再分发字体（体积评估/子集化）、服务端字体与客户端一致基线、缺失字体回退/提示、字体替换表、PDF 字体嵌入策略；在 M0 渲染验收中加入中文字体/缺字体用例。

## F6【严重】服务端多源存储/文件模型与锁/版本语义未统一

**证据**
- 服务端需同时支持：① 独立文档服务器自己的存储 + 内置 WebDAV（直接访问，P21）；② Nextcloud 文件（WOPI GetFile/PutFile/Lock/Unlock 等，P26）；③ 客户端任意 WebDAV 同步（客户端侧）。
- 当前 open-issues 只列“Nextcloud 存储与独立文档服务器存储的关系/映射待细化”，没有统一存储抽象。

**冲突/风险**
- 文件 ID/路径、上传/下载、目录/配额、锁（文档锁、WOPI Lock、WebDAV LOCK）、版本/保存回调、权限/共享、删除/重命名在三种来源语义不同；直接访问和 Nextcloud 路径可能各自实现，导致锁冲突、保存覆盖、权限泄漏或版本不一致。
- 云协作会话与 WebDAV 文件修改并发（客户端同步 vs 服务端会话保存）缺少统一协调。

**建议处理**
- 定义服务端**存储适配接口**（open/read/write/lock/stat/version/callback/permission）与统一文档/文件元数据模型；内置存储/WebDAV、Nextcloud WOPI、会话保存都通过同一接口；明确锁与保存冲突规则。M1/M3 前完成接口设计。

## F7【严重】WOPI/Nextcloud 身份/会话引导与统一 View API 认证边界未定义

**证据**
- 0025/0026/0031：独立用户体系（本地密码+会话 Token、API Token/PAT、OIDC）；Nextcloud 连接器自动注册并关联独立账号，关联键=实例 UUID + Nextcloud 用户 UID；浏览器/客户端经统一 View API（浏览器同源，客户端 Host 网关代理）。
- Nextcloud 侧通过 WOPI 协议（access_token/文件回调）打开编辑；Nextcloud 插件独立 AGPL 仓库。

**冲突/风险**
- WOPI `access_token` 是文件级短时凭证，而独立账号体系有会话/PAT/OIDC；Nextcloud iframe 打开的编辑会话如何建立 View API 会话、映射到关联的独立用户、携带 comments/修订作者与权限？若每个 WOPI 会话都自动注册/登录，token 交换、自动跳转、登出/刷新、未关联账号/冲突处理流程复杂。
- 还有 WOPI 的 CheckFileInfo/锁/保存回调与我们的 direct access / Host 网关鉴权并存，边界不清易产生两套认证。

**建议处理**
- 画出完整认证/引导时序：Nextcloud 用户 → 插件 → WOPI → 服务端账号关联/会话票据 → View API（浏览器 iframe 或客户端）；定义 token 类型/寿命/刷新/撤销、实例 UUID 冲突/迁移；WOPI 层只做文件协议，View API 层做用户/协作权限，二者通过服务端绑定。

## F8【严重】输入法/剪贴板/触摸键盘桥接与 WCAG 键盘焦点模型未设计

**证据**
- M0 验收“中文 IME 风险”；M2 WCAG 2.1 AA 完整合规（E3）；前端运行于 Qt WebEngine/Android WebView/浏览器；文档由 LOK 渲染。
- LOK 输入走 key event/UNO 命令，Canvas 不原生接收 IME composition、剪切板富文本/图片、触摸键盘。

**冲突/风险**
- 中文输入法需要 composition 事件、候选窗定位、隐藏输入框同步；直接 `postKeyEvent` 无法正确处理 IME，会丢字/重复/顺序错。剪贴板富文本（HTML/RTF/图片/表格）与系统剪贴板权限（浏览器）不同。
- WCAG 要求完整键盘操作/焦点可见，而 Canvas 编辑区与隐藏输入桥接的焦点/读屏语义耦合；不先设计，M0 中文验收和 M2 无障碍都会失败。

**建议处理**
- M0 建立 **输入桥接规范**（隐藏 textarea/contenteditable + composition 事件 + 光标定位 + 候选窗位置 + key mapping + 剪贴板 MIME 适配）；各平台 Host/WebView 实现与测试（中文/日文/emoji/死键/触摸键盘）；与 E3 无障碍层共用输入语义。

## F9【中等】Windows 后期交付与“全部 v1 完成才发布”下的持续验证缺失

**证据**
- P25/0012：Windows 在 M0 后期交付（主项目最后一个平台）；P38：v1 必须发布 Windows zip/exe + MSI；0034：所有 v1 计划完成前不发布/预发行。
- 现有关于 Windows 的计划主要是“后期构建/打包”。

**冲突/风险**
- Windows 本地 LOK 构建、Qt6 Host、Qt WebEngine、文件对话框/打印/剪贴板/文件锁、MSI/便携包与 Linux/Android 差异大；若 M0 后期才首次做 Windows 构建，编译/运行问题可能在项目末尾集中爆发，阻塞“全部 v1 完成”的发布门槛。
- Windows 签名证书、MSI 打包与 QtWebEngine 资源部署也需提前验证。

**建议处理**
- Windows **持续 CI 编译冒烟**从 M0 早期开始（哪怕交付验收在后期）；Host 抽象层从一开始就保留平台接口；Windows 文件/打印/安装包验证样例提前建立；签名证书等发布外部依赖尽早排期（见 F12）。

## F10【中等】F-Droid 可复现构建/自建仓库签名与 Android 本地 LOK 打包未排期

**证据**
- 0028/0034：Android 分发目标 F-Droid（优先自建仓库、争取官方）；v1 发布 `.apk`；本地 LOK 交叉编译/系统 WebView；P1 许可证待定。
- E11 只覆盖许可证/贡献流程，F-Droid 的可复现构建、仓库签名、APK 多 ABI/体积未列入执行计划。

**冲突/风险**
- F-Droid 官方要求可复现构建、源码、无跟踪/反特性、无不应分发依赖；LO Android 交叉编译环境/NDK/工具链版本漂移、构建时间/磁盘大、APK 体积大（本地 LOK + 字体等），自建 F-Droid 仓库需长期维护签名密钥/索引/更新通道。
- 若到 M4 才处理，APK 可能无法满足自建/官方要求，Android 发布被卡。

**建议处理**
- 早期确定 Android 版本/ABI/最低 WebView、构建环境固定/可复现参数、自建 F-Droid 仓库签名密钥与更新流程；在 M0/M1 就开始出可安装 APK 测试包（内部验证用），M4 完成元数据/F-Droid 官方材料。

## F11【中等】LibreOffice 基线“跟随最新稳定版”与可复现构建/长期稳定冲突

**证据**
- P36：LO 基线跟随最新稳定版；P6：自行编译 core、所有编译走 GitHub CI；P5：tmpCI 多方案测试；风险表已列 LOK ABI 不稳定。

**冲突/风险**
- “跟随最新稳定版”若在 v1 开发周期内持续追新，会导致构建配置/补丁/行为/测试基线反复变动、CI 缓存失效、回归难度加大；与 0034 全部完成才发布的长周期叠加，可能永远追不上/无法冻结发布版本。
- 未定义起始版本、升级节奏、升级门槛、补丁 rebase 流程与回归测试集。

**建议处理**
- 明确策略：**每个发布/里程碑冻结一个稳定版本**，仅在计划窗口评估升级（安全/必要修复），升级必须跑完整回归并记录；启动时选择具体稳定版并写入构建矩阵；补丁尽量小、与上游同步流程化。

## F12【中等】发布外部/法务/运维前置项未排期（签名、密钥、主体、隐私、SBOM、原生服务端包格式）

**证据**
- 0028/0034：v1 发布除苹果外全部（Linux .deb、Windows zip/exe+MSI、Android .apk + F-Droid、浏览器、服务端容器+原生包）；P1 许可证暂缓；P28/S4 原生包具体格式未定；风险表列商标/专利/隐私/合规。
- E11 已列公开许可证/贡献流程；此处是**发布所需外部资源/运维物项**。

**冲突/风险**
- Windows 代码签名证书（EV/普通）、F-Droid 仓库签名密钥、TLS/域名、法律主体/隐私政策/最终用户条款、SBOM/依赖许可扫描、第三方字体/词典/图标许可、服务端原生包格式（建议 .deb + tar.gz）与 systemd 脚本、发布自动化和回滚/安全披露渠道，均需时间/费用/主体资质；如果 M4 才启动，会阻塞 v1 正式发布（0034 无预发行缓冲）。
- 社区 issue/PR 条件需要公开仓库/许可证/CONTRIBUTING（E11），与发布法务同源。

**建议处理**
- 在 M4 前建立**发布准备清单与负责人/时间表**：签名证书申请、密钥托管/轮换、法律主体与政策文档、SBOM/许可证扫描工具链、原生包构建/安装验收、安全披露流程；按 v1 全部完成门槛安排提前量。

## F13【中等】两套 UI 共享内核的代码架构与 Web 运行时兼容矩阵未落成

**证据**
- P30/P8：桌面 UI 与手机 UI 是两套 UI，但核心一样、权限和能力相同，只是 UI 不同；E12 已指出验证/预算缺口。
- 运行时：Qt WebEngine（桌面 Linux/Windows）、Android 系统 WebView、浏览器 Chrome/Edge/Firefox；Web 技术都需要浏览器兼容但版本差异大。

**冲突/风险**
- 若没有明确的共享包划分（核心状态/权限/协议/编辑器适配 vs 仅 UI 视图层），两套 UI 容易重复实现业务逻辑/权限判断，出现“核心一样”名不副实；各运行时对 ES 特性、WebSocket 二进制、剪贴板、IME、Canvas/字体渲染、存储配额支持不同，需要最低版本与特性检测/降级矩阵。
- 与 E12 的无障碍/视觉回归叠加，若架构不先分好，测试和修复成本指数增长。

**建议处理**
- 先定前端架构：共享 core 包（无 UI 依赖）+ 桌面/手机两套 UI 壳；统一设计系统/组件；定义运行时基线（Qt WebEngine 版本、Android WebView 最低版本、浏览器最低版本）与特性检测/降级；在 M2 前建立跨端共享测试。

---

## 非冲突但需记录

- **E13 仍待确认**：UI 调研第三轮“预发行版测试”与 0034 发布门槛冲突；建议内部测试构建。
- **Nextcloud 实例 UUID 备份/恢复/克隆**：可能导致同键冲突，需要冲突检测/轮换；并入 F7 账号/会话边界。
- **浏览器本地缓存/打印导出**：0036 已确认走服务端快照/PDF，无本地 LOK；与桌面端能力差异按 0027/0036 验收。
- **CRDT 预留接口**：只需在文档模型/事件流适配层留出可插拔点，不实现算法，也不应成为 M1 阻塞。
- **LaTeX/macOS/iOS/Safari**：未来版本，不参与 v1 验收（0034）。

## 复核更新（2026-12-30 用户意见）

- **主分支模型**：两大主分支 `main`（稳定）/ `dev`（最新）；`dev` 实时跟随 LO 最新稳定版并找机会合并到 `main`（0037）。F11 关闭。
- **F1**：用户暂未给出处理意见（“...”），保留待决策。
- **F2–F8**：用户要求分别给方案；已写入 [decisions/0038](../decisions/0038-schemes-f2-f8-f10.md)（协同每用户撤销、Host 本地网关/桥接安全、Host 文件抽象/SAF、字体基线、统一存储/锁、WOPI/Nextcloud 身份引导、输入/IME/剪贴板/WCAG 桥接），待确认。
- **F9**：用户“也可以”——确认 Windows 早期持续 CI 冒烟等（0038）。
- **F10**：用户说明已有 F-Droid 发布源；CI 只生成未签名 APK，下载后签名再上传已有源（0038）；冲突关闭。
- **F11**：由 0037 关闭（main 稳定 / dev 跟随最新并择机合并 main）。
- **F12**：用户“我们就是个社团，哪有法务”——关闭企业法务要求；只保留必要技术发布清单（签名密钥/SBOM/许可证/简单隐私说明/原生包）进待细化。
- **F13**：用户“一会儿定”——暂留待定。
- 当前未决/待确认：待决策 10 项（E1–E4、E9、E11–E13、F1、F13）+ 方案待确认 7 项（F2–F8）；已关闭 F9–F12 及 E5–E8/E10。

## 结论

- 第四轮新发现 **13 项冲突 F1–F13**：阻断 2 项（F1、F2），严重 6 项（F3–F8），中等 5 项（F9–F13）。
- 最关键的根因：
  1. **从“能用 LOK 打开/编辑”到“自有完整 Office Web UI”之间的 LOK API 缺口（F1）与协同语义缺口（F2）尚未验证**；
  2. **本地 Host/Web/Android 文件与输入桥接（F3/F4/F8）是跨端离线体验的地基，未做设计**；
  3. **服务端多源存储/身份（F6/F7）会把直接访问、Nextcloud、WebDAV 的锁/权限/会话搅在一起**；
  4. **发布前置与长期维护（F5/F9–F13）需要在 M0 就并行启动，否则会撞上 0034 无预发行的发布门槛**。
- 建议优先级：F1/F2 与 E4（View API v0）一起在 M0/M1 做 spike；F3/F4/F8 在 M0/M2 前出规范；F6/F7 在 M3 前出设计；F5/F9–F13 建立持续工作流，不拖到 M4。

## 复核更新（2026-12-30 确认；0040–0050，历史保留）

- **F1 关闭（0047）**：机器可读能力登记表作为版本 1 功能验收与发布门禁（七档状态：可用/可适配/仅需 UI-Host/需核心补丁/缺失/未验证/版本外；“可用”须状态可读+自动化证据）；维护者 + Writer/Calc/Impress/PDF 负责人；CI 字段/证据/基线差异检查；v1 范围内无 `未验证`；补丁策略 U/A/P/R（≤300 行、300–1500 隔离+测试+上游 issue+owner、>1500 或架构敏感先 spike）；clean-room。
- **F2 关闭（0039）**：每用户独立 undo/redo（只撤自己的事务）、光标/选区为视图状态、评论/修订绑定独立账号；LOK 多 view spike 为执行项。
- **F3 关闭（0039 客户端 / 0049 服务端）**：客户端 Host 回环本地 View API 网关 + 一次性 bootstrap/Origin/token + 类型化白名单桥接 + CSP；服务端双会话——顶级同源 Cookie（HttpOnly+Secure+SameSite=Lax）+ CSRF 同步器 token + Origin；Nextcloud iframe 不依赖第三方 Cookie，一次性 View 票据放 URL fragment → 标签页内存短期 Bearer（15–30min 可续期），嵌入端点只认 Bearer；iframe 刷新由 Nextcloud 重新引导 + 提供“在新标签页打开”；WS 一次性票据 + Origin + 逐消息鉴权；CSP/`frame-ancestors` 精确白名单；ASVS L2 + Playwright/ZAP/Trivy/gitleaks/Semgrep CI 门禁。
- **F4 关闭（0039）**：Host 统一文件抽象层 FAL + DocumentRef；Android SAF 缓存副本编辑并原子写回，失败保留缓存。
- **F5 关闭（0050）**：仅自由许可字体；Liberation/Carlito/Caladea/DejaVu/OpenSymbol/Noto CJK SC Sans+Serif/Noto 其他脚本/STIX Two Math/Noto 单色 Emoji/OFL UI webfont；**APK 默认内置 SC Sans+Serif，TC/JP/KR 为可选语言包**；彩色 emoji 不随包；`font-substitution.json` 统一替换表；缺字体非阻塞横幅/默认保留原名/新文档默认 Carlito+Caladea；PDF 按 fsType 嵌入；`fonts/manifest.json` 锁定版本/哈希/许可/fsType；词典剔除 GPL-only；输入法不捆绑；CI 字体/语言矩阵与缺字检测。
- **F6 关闭（0039）**：统一 Storage Provider 接口 + DocumentRef + 统一 Lock Manager。
- **F7 关闭（0039/0049）**：clean-room 参考 ONLYOFFICE 概念；Nextcloud 关联账号 + WOPI `access_token` → 一次性 View 票据 → iframe 标签页内存 Bearer（顶级模式 Cookie）；不复制 AGPL 代码。
- **F8 关闭（0039/0042/0048）**：隐藏输入代理（每文档视图单挂载，`compositionend` 一次提交）、剪贴板多 MIME、WCAG 语义镜像/焦点；**移动端虚拟键盘必须做好适配**（`visualViewport` + Host 注入键盘高度 + CSS 变量回退、旋转/分屏、候选栏/完成键、软硬件键盘切换、旧 WebView Host 原生输入桥回退、真机验收）。
- **F9 关闭（0038/0039）**：Windows 从版本 1 早期持续 CI 编译冒烟、Host 平台抽象、文件/打印/安装包样例提前；版本 1 后期交付。
- **F10 关闭（0038/0040/0046）**：已有 F-Droid 发布源；CI 只生成未签名 APK（按 ABI 拆分）；下载后维护者离线用发布密钥签名上传已有源；发布密钥不进 CI；内部测试构建用独立测试签名密钥；官方 F-Droid 重建签名。
- **F11 关闭（0037）**：两大主分支 `main`（稳定/可复现）/`dev`（实时跟随 LO 最新稳定版并择机合并到 `main`）；发布从 `main` 产出。
- **F12 关闭（0038/0039）**：按社团/社区模式，不设法律主体/企业法务；仅保留必要技术发布项（签名密钥、SBOM、许可证/NOTICE、简单隐私说明、原生包格式、安全披露）。
- **F13 关闭（0048）**：不做微前端；单一 workspace/Vite 多入口；共享纯 TS `core`（状态/命令/View API 客户端/权限/能力/i18n/无障碍语义模型）+ `platform` 适配器 + 共享 `input-proxy`/`doc-surface`/`a11y-mirror`；两套壳 `apps/ui-desktop` 与 `apps/ui-mobile` 仅布局/导航/视觉组合不同（2027-01-01 已取代：合并为单一自适应 UI）；React（MIT）+ TypeScript + React Aria（Apache-2.0）+ XState（MIT）+ CSS Modules/自定义属性（禁运行时 CSS-in-JS）+ FormatJS/ICU；运行时矩阵 `C_qt` 硬下限、Android 10+ WebView ≥ max(109,`C_qt`)、Chrome/Edge 当前+前一稳定、Firefox 当前+上一 ESR、Safari 不支持页；ES2022 基线；低于基线阻止编辑并提示更新。
- **E13 关闭（0046）**：UI 第三轮“预发行版测试”改为**内部测试构建**（非预发行版/不创建 Release/不公开/无遥测/邀请制/30 天 Artifact/独立测试签名）。

**当前未决：0 项。** 详见 [open-issues.md](../open-issues.md) 与 decisions 0039–0050。
