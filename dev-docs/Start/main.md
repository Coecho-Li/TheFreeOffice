# TheFreeOffice 实施计划

> 状态：**规划基线已完成；已进入架构准备与原型阶段**
>
> 本文件是唯一维护实施计划的入口。当前未解决冲突/待细化见 [open-issues.md](open-issues.md)；讨论背景见 `discussions/`，关键决策见 `decisions/`，已否定方案见 `rejected/rejected-options.md`。
>
> 实现级架构、差距清单、开放架构确认项与分阶段路线见仓库 [docs/architecture/](../../docs/architecture/README.md)（2026-12-31 起）。当前 `start` 分支为 TypeScript 协议/UI/安全骨架 + 合成参考引擎，尚未接入真实 LibreOfficeKit/Qt/Android。
>
> 最后更新：2026-12-31（架构准备：现状审计、架构文档与路线；产品决策仍以 0040–0050 为准）
>
> **2027-01-01 更新**：单一自适应 UI（`apps/ui-desktop`，自动检测桌面/手机）已取代原双 UI/双入口方案（U-019）；下文涉及“两套 UI / 两套壳 / 双构建”的早期确认与历史记录均以本更新为准。

## 1. 项目目标

- 基于 LibreOffice / LibreOfficeKit（LOK）构建文档引擎与类 DocumentServer 的协作服务。
- 自研现代化前端，目标是类似 ONLYOFFICE 的现代编辑体验，但品牌、视觉和实现独立。
- 覆盖**桌面、手机、浏览器**：前端为单一自适应 UI（自动检测桌面/手机），使用浏览器兼容的 Web 技术实现。
- 文档范围：Writer、Calc、Impress，以及 **PDF 查看 + 编辑**（0030）；不含独立 Base、独立 Draw/Math 应用。
- **客户端是一个完整的 Office 程序**：包装完整编辑功能（除协作处理外），不是只读或精简预览壳。
- 桌面（Linux/Windows）与 Android 客户端支持**断网编辑本地文件**：客户端内嵌本地 LOK 引擎，像普通 Office 一样打开、修改、保存本地文件。
- 项目追求**源代码及产品自由、使用不受限制**（自研代码 LGPL-3.0-or-later，见 0040），并把法律风险控制在可管理水平。
- 社区版 AI 为用户可选、自管理能力，不提供全局共享密钥。

## 2. 当前已确认的约束

### 2.1 许可证、自由与合规
- 基于 LibreOffice 修改，保持上游 MPL 2.0 / LGPLv3+ 混合许可证现状；保留原版权头、COPYING、NOTICE、修改说明。
- 不声称“整个项目是纯 LGPL”（R05 仍否决）；使用自己的项目名和品牌，注明“基于 LibreOffice”，避免商标混淆。
- 不购买 ONLYOFFICE 商业许可，不复制其 AGPL 代码、图标、素材和品牌视觉；不直接复制 Collabora Online 代码，只借鉴进程架构思想。
- **自研代码许可证已定稿（0040）**：自研客户端 Host（Linux/Windows Qt、Android Kotlin）、共享前端核心/两套 UI/输入代理/无障碍镜像、服务端主仓库（WSD/ForKit/Kit 包装、WOPI 模块、认证、存储、AI 适配）、扩展 SDK/头文件/示例代码统一采用 **LGPL-3.0-or-later**；Nextcloud 独立插件仓库保持 **AGPL-3.0-or-later**（0008/0025）；协议规范/设计文档 **CC BY-SA 4.0**；文档/测试数据 CC BY-SA 4.0 或 CC0/自制合成数据；字体仅自由许可（0050）；图标/素材 CC BY-SA 4.0 或 LGPL-3.0-or-later。
- 不设专有双许可/付费闭源许可；不附加 non-commercial/Commons Clause 等额外限制；**保证源代码及产品自由**：仅用自由/公开许可的依赖、字体、图标、工具链与可复现构建，无专有 SDK、字体、编解码器、云服务、DRM、遥测锁定。
- **自由/合规边界**：客户端、共享前端包与服务端链接闭包不得引入 AGPL 或与 LGPL-3.0+ 不兼容的 GPL 依赖；Nextcloud 插件独立仓库/独立进程、不链接自研代码；LO 自带/系统组件按 MPL/LGPL 在独立进程边界登记并履行义务；依赖白名单、SBOM、NOTICE、许可证扫描进 CI，不声称“零法律风险”。
- 贡献流程：公开仓库采用 **DCO 1.1 + Signed-off-by**、inbound=outbound，不使用 CLA/版权转让；发布提供对应源码/tag、构建配方、工具链/依赖锁定、可复现构建说明、SBOM、NOTICE 及 LGPL 可替换/重链接说明；F-Droid/公开仓库前置技术清单按 0040 执行（LICENSE/CONTRIBUTING/DCO、源码 tarball、fdroiddata 元数据、无 GMS/Firebase/跟踪/非自由 blob）。
- 用户已确认：**接受客户端内嵌 LibreOffice/LOK 带来的 MPL/LGPL 合规义务**，包括随客户端提供许可证、NOTICE、LO 修改源码、源码提供方式及允许替换/重链接 LGPL 库的说明。

### 2.2 引擎与构建
- 不编译或发布 LibreOffice 完整桌面前端。
- 服务端使用 LibreOfficeKit（LOK）无头模式，保留 svp 无头离屏渲染后端。
- 客户端本地引擎同样基于 LOK，用于离线打开/编辑/保存本地文件。
- 通过 `LibreOfficeKit.hxx` 调用 LOK；文档模型、排版和格式转换交给 LibreOffice。
- 不追求“零 VCL 编译”，保留无头渲染所需底层。

### 2.3 前端与客户端（用户已确认）
- 分两套 UI：**桌面 UI** 与 **手机 UI**。
- 两套 UI 只包含编辑/浏览（打开文档）的界面，使用浏览器兼容的 Web 技术实现，可直接在浏览器运行。
- **客户端不是完全 Web 应用**：
  - Linux/Windows 桌面：C++/Qt 6 原生 Host + Qt WebEngine；
  - Android：Kotlin 原生 Host + 系统 WebView；
  - 原生 Host 负责文件系统、文件选择/关联、本地缓存、云同步、凭据/Keychain、打印、通知、分享、后台生命周期等；
  - Web 编辑界面通过 WebView/桥接调用原生 Host，不直接访问 OS。
- **完整 Office 客户端**：客户端包装完整编辑功能（除协作处理外），包括本地文档编辑所需功能；**客户端不处理并行协作**，并行协作处理由服务端负责。
- **客户端分两层（已确认）**：
  1. **程序层**：应用程序与主界面 UI，负责 OS 集成、文件系统、文件关联、本地缓存、凭据/通知/打印等；**WebDAV 云存储/同步属于程序层，不属于文档编辑**；还负责 Server 连接/认证入口。
  2. **编辑器层**：查看/编辑/协作 UI（两套浏览器兼容 UI），与本地 LOK 交互；负责文档查看、编辑及协作 UI（并行协作处理仍在服务端）。
- **本地 LOK 运行形态（已确认）**：桌面/Android 使用**独立本地进程/服务**运行本地 LOK；**Web UI 不直连 LOK，连接 Host 本地 View API 网关，Host 通过本地 IPC（桌面 UDS/命名管道，Android Binder/AIDL 或本地 socket）控制 LOK 进程/服务**（P32）。
- **两套 UI 关系（已确认）**：桌面 UI 与手机 UI 是两套 UI，但**核心一样、权限和能力相同**，只是 UI 不同；不是三套、也不是能力不同的两套产品。
- **本地评论/修订（已确认）**：评论、修订追踪属于本地 Office 功能，客户端本地可处理；并行多人实时协作才是服务端功能。
- **云协作接入方向（已确认，0022 修订）**：云协作模式下客户端使用**本地打包的 Web 组件连接服务端权威 Kit 的 View API**（本地加载 UI 资源，减少拉取负担）；服务端 View 负责文档状态/渲染/事件，客户端不处理并行协作；本地 LOK 仍负责本地文件/WebDAV 的查看、渲染、打印与离线编辑（仅查看渲染、打印等不编辑场景也用 LOK）；云协作场景下仅查看/打印等也复用本地 LOK 渲染/打印/导出，以减小服务器压力。
- 云协作模式下浏览器与客户端共用服务端 View API 模型；客户端本地 Web 组件仅提供本地 UI 资源，不再与本地 LOK 同步操作。
- **Web UI 本地打包、无外部依赖**：客户端使用的 Web UI 资源（JS/CSS/字体/图标/静态资源）全部随客户端打包，不依赖 Server、CDN 或外网资源加载；打开本地文件/本地编辑不以连接 Server 为前提。
- **云有两种（已确认）**：
  1. **云存储（WebDAV）**：不受限制；客户端程序层可连接任意 WebDAV 存储/同步，不绑定自研 Server/Nextcloud，不需要连接协作平台即可本地打开/编辑/保存。
  2. **云协作（Server）**：必须连接到协作平台（自研 Server）才能编辑；多用户并行协作由服务端处理，客户端通过本地打包 Web 组件连接服务端 View API；断线可只读查看不可编辑。
- **离线要求**：Linux、Windows、Android 三端都要求断网编辑本地文件；客户端内嵌本地 LOK 引擎（独立进程）。
- 浏览器可直接运行同一套 Web 编辑/浏览界面，但仅具备受限本地能力（文件选择、上传/下载等），不能替代桌面/Android 客户端。
- 服务端不是“统一 Web”：WSD/协作核心是原生服务端；连接 Nextcloud、云存储、认证、转换等属于服务端集成模块/协议连接器，不是 Web 前端。
- 视觉和品牌独立，不复制 ONLYOFFICE 的图标、配色、像素布局和品牌表达。

- **前端共享内核与技术栈（0048/F13）**：单一前端 workspace/单入口 Vite 构建，**不做微前端**；共享纯 TypeScript `core`（状态/命令注册表/View API 客户端/权限/能力/i18n/无障碍语义模型）+ `platform` 适配器 + 共享 `input-proxy`/`doc-surface`/`a11y-mirror`；单一自适应 UI `apps/ui-desktop` 自动检测桌面/手机布局（已取代原两套壳层与双入口），不各自实现权限判断。技术栈：**React（MIT）+ TypeScript + React Aria（Apache-2.0）**、XState（MIT）显式状态机、CSS Modules + CSS 自定义属性（禁运行时 CSS-in-JS）、FormatJS/ICU（MIT）、Vite/Rollup/esbuild（MIT）；客户端运行时依赖限 MIT/ISC/Apache-2.0/BSD/MPL-2.0/LGPL-3.0+，禁 AGPL/不兼容 GPL/专有 UI/遥测/CDN。
- **运行时与 WebView 基线（0045/0048）**：桌面随包固定动态 Qt 6 LTS + Qt WebEngine（`C_qt` 为所有运行时硬下限）；Android 10（API 29）+ 系统 WebView Chromium ≥ **max(109, `C_qt`)**；Chrome/Edge 当前稳定+前一稳定，Firefox 当前+上一 ESR；Safari 不支持并显示不支持页。低于基线**阻止进入编辑并提示更新**（不做白屏或不可靠降级编辑）；能力探测为主、不靠 UA 嗅探；ES2022 起点，关键样式不依赖 `:has`/容器查询/`dvh`/`color-mix`；虚拟键盘用 `visualViewport` + Host 注入键盘高度 + CSS 变量回退；Canvas2D 必需、WebSocket `ArrayBuffer` 必需，存储权威在 Host FAL/服务端（不用 IndexedDB/Service Worker 做离线依赖）。
- **无障碍与设计系统（0042/0045）**：v1 按 **WCAG 2.1 AA**（A+AA 共 50 条）与欧盟公共采购 **EN 301 549**（第 9–12 章）自评/ACR；架构为 **Canvas 视觉 + 语义镜像双表示**（`aria-hidden` 画布 + 对辅助技术可见的隐藏语义 DOM 镜像、稳定节点 ID/修订号、窗口化与范围查询）、对 AT 可见的隐藏输入代理、壳层标准 DOM/ARIA；设 **A11y Lead** 对验收有否决权；范围 = 软件界面与编辑能力，不承诺用户文档内容合规。设计系统以 **DTCG JSON tokens** 为单一来源生成 CSS/Qt/Android 资源，自研可访问原语（WAI-ARIA APG），Storybook 组件状态；Playwright + pixelmatch + axe-core 视觉/无障碍回归；包体/内存/启动/输入延迟按 0045 初始预算（实测后只收紧）。详见 0042/0045。

### 2.4 协作服务端
- 自研类 DocumentServer 文档协作服务端。
- 架构参考 Collabora Online 的 WSD / ForKit / Kit 进程模型：每文档隔离 Kit、ForKit 孵化、WSD 负责路由/会话/tile 分发。
- 服务端负责文档会话生命周期、WebSocket/tile 广播、文件存取与转换、保存回调、多用户接入。
- 在线协作 MVP：多用户多 view 同时编辑 + 光标/选区 + 权限（拥有者/编辑者/只读）。
- 明确认识：LOK 只提供单文档渲染与编辑能力，不是完整 OT/CRDT 协作层。
- **服务端协议与安全基线**：统一 View API v0 见 0043（WSS 多路复用、票据/权限、语义输入与事务确认、tile/rev、重连重放、能力协商）；修订链/快照/缓存见 0036；会话/认证/CSP/审计等安全模型见 0049（下文 2.6）。

### 2.5 AI
- 不做全局 AI 密钥，不替用户出钱。
- 用户自配 API 密钥，或连接本地 Ollama / OpenAI 兼容端点。
- AI 第一版范围：Sidebar 选中文本改写/翻译/总结；用户自配密钥或本地 Ollama。
- AI 作为前端/Sidebar 侧的薄集成层，不重写模型逻辑。
- 服务端不保存全局密钥；用户自己安装、配置并负责。
- 社区版定位：AI 是用户可选、自管理能力。

### 2.6 云存储（WebDAV）、云协作（Server）、服务端直接访问与 Nextcloud
- **云存储（WebDAV）**：不受限制，客户端可配置任意 WebDAV 地址/凭据进行文件存取/同步；不要求是自研 Server 或 Nextcloud；用于文件存储与同步，不做并行协作处理。
- **云协作（Server）**：必须连接到协作平台（自研 Server）才能编辑；并行协作、会话、同步/广播由服务端处理；客户端不处理并行协作；协议按统一 View API v0（0043），缓存/修订链按 0036。
- **服务端直接访问（已确认，0025/0026）**：第一版最小入口 = **内置 WebDAV（文件存取/管理）+ 直连新 View API（直连协作）**，使用独立用户体系账号认证；不依赖 Nextcloud。WSD 是服务端内部组件，对外统一新 View API。HTTP API/服务端文件管理 UI 不列入第一版最小入口（后续可加）。
- 云存储与云协作是两条独立能力：WebDAV 文件可在客户端本地打开/编辑；冲突时提供多种处理方法、**可配置默认值**；**初始默认：询问用户**；询问对话框默认按钮为**搁置问题/回到上一级**，由用户选择方案；不按修改时间自动推荐较新版本；用 **ETag + 修改时间**检测冲突，后台同步发现冲突时**暂停该文件并通知用户**、其他文件继续同步（P14）；云协作文档需要连接协作平台编辑。
- **状态点语义（0031/0032/0045）**：状态语义枚举先定（synced/syncing/pending/offline/paused/failed/conflict/auth/quota/locked 等），组件只接语义状态；文件列表显示一个最高优先级状态点（冲突 > 失败 > 需认证 > 权限 > 配额 > 锁定 > 暂停 > 离线 > 同步中 > 待同步 > 已同步），详情面板列完整状态；只读为能力徽标；状态点必须配图标/形状/文字/可访问名称，不能只靠颜色；绿色/蓝色=没问题，其他颜色映射问题类型；**颜色/色号不提前定**，开发将完成时汇总各组件状态信息后统一制作 HTML 采样卡交用户确认（0032）。同步动画在 `prefers-reduced-motion` 下静态化。
- **Nextcloud 连接器（必须实现，已确认）**：形态为**服务端 WOPI 模块（主服务端仓库）+ 独立 Nextcloud 插件仓库**（AGPL-3.0-or-later）（0025）；目标 Nextcloud 版本为**当前稳定版 + 上一稳定大版本**；走自研 WOPI / 回调协议；不依赖 ONLYOFFICE 官方 Nextcloud 连接器；编辑结束后通过回调通知 Nextcloud 保存；不复制 Nextcloud/richdocuments 代码。Nextcloud iframe 会话按 0049 嵌入模式（见下）。
- **服务端认证（已确认，0025/0026）**：同时建设**独立用户体系**与**独立文档服务器**；第一版支持**本地用户名/密码 + 会话 Token、API Token/PAT、OIDC**。Nextcloud 登录通过连接器**自动注册并关联独立用户账户**；账号关联键已确认：**连接器实例 UUID + Nextcloud 用户 UID**（唯一即可；一个实例多域名不影响）。
- **服务端会话与安全（0049/F3，已确认）**：
  - **顶级同源模式**（直接访问/独立登录/新标签页）：同源 HTTPS/WSS + `HttpOnly + Secure + SameSite=Lax` 会话 Cookie（Path 限定）+ **CSRF 同步器 token**（绑定会话、服务端校验）+ Origin/Referer 白名单；长期 PAT 不进浏览器（仅 API/WebDAV/客户端）；登录、密码/权限变更时轮换会话 ID，登出/撤销即时失效，提供并发会话列表/撤销；默认不启用 CORS。
  - **嵌入模式（Nextcloud iframe）**：**不依赖第三方 Cookie / Storage Access API**；服务端间签名认证签发**一次性 View 票据**（高熵随机、约 60s、单次消费、绑定账号 ID/`file_id`/权限/连接器实例 UUID/WOPI token 引用与过期）；票据放 **URL fragment**（不进访问日志/Referer），页面 JS 读取后立即清除并交换**标签页内存短期 Bearer**（约 15–30 分钟可续期，仅存 JS 内存、不落 localStorage/Cookie，HTTP 用 `Authorization` 头、不放查询参数）。嵌入端点只接受 Bearer，顶级端点只接受 Cookie/CSRF，不混用；iframe 直接刷新显示“请从 Nextcloud 重新打开”，由 Nextcloud 页面重新引导签发；提供**“在新标签页打开”**入口进入顶级 Cookie 模式；iframe 内不提供账号设置/PAT 管理等敏感页；嵌入能力仅限单文档受限权限。
  - **WebSocket**：已认证 HTTP 换一次性 WS 票据（子协议或首帧传递，不放 URL），校验 Origin（同源+已登记嵌入来源）+ 会话，连接后逐消息鉴权；会话撤销立即断开。
  - **CSP/安全头**：`default-src 'self'`（或 `'none'`）；脚本仅 `'self'` + 构建期 hash/nonce，禁 inline/eval/CDN；`connect-src 'self' wss://<host>`；`base-uri 'none'`、`form-action 'self'`、`object-src 'none'`；`frame-ancestors` 按连接器注册表精确匹配已登记 Nextcloud 实例 origin（scheme+host+port，无通配符），未登记默认 `'none'`；HSTS、`nosniff`、`Referrer-Policy`、`Permissions-Policy`；静态资源随产物发布、版本化缓存。
  - **上传/下载/导出**：流式处理、大小/配额/类型限制、随机临时名、隔离目录、禁执行/宏；下载 `Content-Disposition: attachment` + `nosniff`；导出文件名净化防路径穿越；导出/下载凭证短时绑定会话。
  - **账号/限流/身份**：本地密码 Argon2id；登录按 IP+账号退避、统一错误防枚举；票据交换/WS/上传/导出限流；PAT 服务端哈希存储、可设作用域/过期/撤销/最后使用；OIDC 授权码 + PKCE、`state`/`nonce`、严格回调 URI 白名单、校验 `iss/aud/exp`、默认不按声明自动授管理员；Nextcloud 票据是受限委托能力、不是登录态；三种认证映射内部账号后共用服务端默认拒绝的授权判定。令牌分层：Cookie 会话、嵌入内存 Bearer、WS 票据、PAT、WOPI `access_token`、连接器凭证彼此独立。
  - **部署/多实例/密钥/审计**：默认不信任转发头，仅显式配置的可信代理 IP/CIDR 解析 `Forwarded`/`X-Forwarded-*`；强制外部 HTTPS、WS 升级/超时、请求体上限；文档提供 Caddy/nginx 示例与公共 URL 配置；多实例共享会话/票据/锁/存储状态，票据消费原子化，WS 跨实例广播或粘性路由；票据/CSRF 签名密钥用 `kid` 轮换、放仓库外 0600 secret 挂载、首启生成可备份；审计记录登录、票据签发/交换、会话撤销、权限变更、打开/保存/导出、管理员操作与关联 ID，**不记录文档内容、密码、完整 token**，IP/UA 保留期可配置。
  - **验证门禁**：以 OWASP ASVS L2/WSTG 为清单；CI 工具限宽松许可（Playwright Apache-2.0、OWASP ZAP Apache-2.0、Trivy Apache-2.0、gitleaks MIT、Semgrep LGPL-2.1 仅 CI 工具）；覆盖第三方 Cookie 被阻止时 iframe 仍可用、iframe 来源白名单、CSP 违规、Bearer 仅内存、Cookie 属性/CSRF/Origin、票据单次/过期/绑定错配、会话轮换/撤销、WS 跨站握手、代理头伪造、上传限制/路径穿越；中高危与 CSP 回归阻断合并；不声称零风险。
- **自研代码许可证（0040）**：自研服务端与客户端/共享前端统一 **LGPL-3.0-or-later**；Nextcloud 插件独立仓库 **AGPL-3.0-or-later**，只通过 View API/WOPI/协议交互、不链接自研代码；依赖白名单/SBOM/CI 依赖图扫描。

### 2.7 平台、分发与离线策略
- 服务端部署与分发：**最终容器镜像与原生包等形态都要提供**（P28）；**开发期先用容器镜像（Docker/Podman + compose）测试**（0025）；**版本 1 正式发布时容器镜像与原生包都交付**（0028）；当前阶段先支持单机自部署。
- 桌面客户端：Linux（.deb）、Windows（GitHub Releases，同时提供便携 zip/exe 和 MSI 安装包）。
- 手机客户端：Android（.apk）。
- 浏览器：Chrome/Edge、Firefox。
- 分发渠道：组织自有软件源只放 `.deb` 和 `.apk`；Windows 等其他包只放 GitHub Releases；**Android 目标渠道为 F-Droid（官方或自建，优先自建仓库再争取官方仓库），不上国内商业应用市场**（0028）。
- **版本 1 发布范围（已确认，0028）**：除苹果三件套（macOS/iOS/Safari）外全部发布——Linux `.deb`、Windows zip/exe + MSI、Android `.apk`（自有源 + F-Droid）、浏览器 Chrome/Edge/Firefox、服务端容器镜像 + 原生包。
- **版本划分与发布门槛（0034/0039）**：计划只分**版本 1**与**未来版本**；**M0–M4 里程碑编号已废弃（0039）**，全部工作统一属于版本 1、按依赖顺序推进；所有现有计划中未明确推给未来的事项完成前，**不发布版本 1 发行版或预发行版**（CI 产物/内部测试包仅用于开发验证，不对外发布）。
- 离线平台：Linux、Windows、Android 全部支持断网编辑本地文件。
- 客户端 WebDAV 同步组件：**Host 内置 WebDAV 模块**（原生程序层，0025）。
- 完整 Office 功能定义（0025）：**同核心完整功能，仅 OS 集成按平台不同**；Android 与桌面共享功能核心、权限和能力相同；打印/分享/文件关联等由各平台 Host 实现；“精简模块”只裁构建中不影响核心功能的模块/资源。
- **版本 1 平台推进顺序（已确认）**：Linux 与 Android 并行推进；**Windows 在版本 1 后期交付**（主项目最后一个平台），早期持续 CI 编译冒烟；macOS/iOS 属于未来计划，不在当前主项目内。
- **WebDAV 冲突处理策略（P14 已确认）**：同步/保存发现本地与 WebDAV 云端版本冲突时，提供多种处理方法，**默认值可配置**；**初始默认：询问用户**；询问对话框默认按钮：**搁置问题/回到上一级**，由用户选择方案；不自动覆盖、不静默合并。候选选项至少包括使用本地覆盖云端、云端覆盖本地、保留两者/冲突副本、取消/稍后处理；具体选项 UI 与状态恢复见 open-issues。ETag + 修改时间用于检测冲突；后台同步冲突暂停该文件并通知、其他文件继续；文件名前使用**彩色状态点**（绿色/蓝色=没问题，其他颜色匹配不同问题类型，0031）；颜色/错误类型映射待开发将完成时汇总各组件状态信息后统一制作 HTML 采样卡确认（0032）。
- 云协作（Server）模式本身要求连接协作平台，由服务端处理并行协作；冲突仲裁也在服务端。
- 云协作查看/打印/导出使用**本地缓存**；每次更改保留**更改前一刻**的状态，可通过 **WebSocket 推送**状态（0026）；断线可只读查看缓存，不可编辑。
- WebDAV 本地保存时记录时间戳/哈希基线；远端未更改则推送本地版本；远端已更改则在**文件名前显示彩色状态点**提示问题（多颜色表示不同状态：绿色/蓝色=没问题，其他颜色匹配不同问题类型；具体映射待开发将完成时汇总各组件状态信息后统一采样卡确认，0032），按 P14 冲突规则由用户处理（0026/0031）。
- 在线协作采用文档级 Kit（每文档一个 Kit）、用户级 View（多用户多 view）、单一权威事件流；客户端通过本地 Web 组件连接服务端 **统一新 View API**（浏览器和客户端共用，本地 Host 网关复用同协议模型，0025）；**CRDT 预留接口/扩展点，v1 不实现；下一大版本在至少 5 人提交 issue 或 PR 后提供完整支持**（0033）。
- 评论/修订：本地模式本地处理；云协作经服务端权威 View/View API 同步（0025）。
- **包体/内存/启动/性能预算（0045/E12）**：初始基线（参考硬件 p95，实测后只收紧）——Linux `.deb` 150/175/200MB、Windows MSI 180/210/240MB、Android arm64 APK 120/140/160MB、Web 首屏 JS+CSS 500/700/1000KB gzip、编辑器按需代码 3/4/5MB gzip、本地 UI 资产 15/20/25MB、桌面空闲 250/300/400MB、桌面打开示例文档 700/850/1100MB、Android 空闲/打开 PSS 150/400→180/500→250/650MB、LOK 空/打开 RSS 100/300→130/400→160/512MB、桌面冷启动/打开示例 3/3→4/4→5/6s、Android 冷启动/打开示例 2.5/4→3.5/5.5→5/8s、输入反馈 100/150/250ms；示例文档 S = 10 页 Writer/1000 行 Calc/10 页 Impress；共享 runner 同环境连续 5 次取中位数/p95，相对退化 >10% 预警、>20% 阻断，绝对硬限在固定参考设备/发布候选执行。
- **字体与语言资源（0050/F5）**：只打包自由许可字体（OFL/Apache/BSD/MIT/LGPL/MPL 等），绝不打包/代下/自动安装 Arial/Times/Calibri 等专有字体；用户本机专有字体可本地使用但不随包分发/不代嵌入。v1 基线：Liberation Sans/Serif/Mono、Carlito/Caladea、DejaVu Sans、OpenSymbol（按所选 LO tag 核实许可，不用 GPL 版本）、Noto Sans/Serif CJK **SC（Regular+Bold，APK 默认内置，约 80MB）**、Noto Arabic/Hebrew/Devanagari、STIX Two Math、**Noto Emoji 单色**、子集化 OFL UI webfont；**TC/JP/KR CJK 作为可选语言包**（用户主动安装、展示许可/SHA-256，不自动下载），避免与 APK 160MB 上限冲突；彩色 emoji 不随包（用系统彩色 emoji，PDF 不嵌入）。`font-substitution.json` 为单一替换配置源（Arial→Liberation Sans、Times→Liberation Serif、Calibri→Carlito、Cambria→Caladea、Cambria Math→STIX Two Math、宋体/黑体/微软雅黑→Noto CJK SC、繁中→Noto CJK TC、日/韩→JP/KR、Wingdings/Webdings/Symbol→OpenSymbol 等）；缺失字体非阻塞横幅提示并默认保留原字体名，新文档默认 Carlito/Caladea；`fonts/manifest.json` 锁定版本/SHA-256/SPDX/上游/fsType，PDF 按 fsType 判定嵌入，CI 跑字体/语言矩阵与缺字检测。词典/断词/同义词只收自由兼容许可（剔 GPL-only）；输入法不捆绑（IME 由系统提供）。
- **内部测试构建（0046/E13）**：E5 UI 调研第三轮定义为**内部测试构建（testing build）**，**不是预发行版**；不创建 GitHub Release，不用 v1 语义版本/alpha/beta/RC 名称或标签，仅手动 `workflow_dispatch` 按 commit/平台构建，命名 `TheFreeOffice-testing-<sha7>-<platform>-<arch>-<runid>`；仅邀请少量测试者、不发公开链接/应用商店/F-Droid/自动更新；Artifact 默认保留 30 天（短期 14 天），对应源码/构建配方/许可证/NOTICE 长期保留并可向接收者提供；构建信息/关于页/随包说明标注“内部测试构建，未完成，不是预发行版；不提供支持或兼容性承诺；请备份数据”；反馈走模板/GitHub Issue/Discussion 或内部群、**无遥测**；FOSS 源码与许可权利仍完整适用（不附加禁止再分发条款）；Android 用独立开发/测试签名密钥（发布密钥不进 CI），Windows 未签名可能触发 SmartScreen；不公开宣传/上架/自动更新。

### 2.8 上游同步与工程推进
- 主体差异留在自己的分支；通用小修复尽量拆小 PR 回馈上游。
- 不指望大规模 UI 改动整体被上游接受。
- 使用独立 feature 分支，以上游 release tag 为基线同步，尽量保持 core 改动极小。
- **开发具体部件需要开各自的分支**（每个部件/模块独立分支推进）。
- **仓库布局与汇总（已确认，0028）**：主仓库负责汇总；其他仓库/组件各自编译（各自 CI）；主仓库以**带参数的 `workflow_dispatch`** 触发/收集/汇总产物（参数至少含组件、ref/tag、平台、产物/版本）。
- **两大主分支（已确认，0037）**：每个仓库长期保留 **`main`（稳定）** 与 **`dev`（最新）**；`dev` 实时跟随 LibreOffice 最新稳定版并开发最新改动，合适时机合并到 `main`；正式发布/标签从 `main` 产出（仍受 0034 门槛）。
- **扩展机制（0028 原则；0044/E9 MVP 已确认）**：v1 仅**离线安装、默认禁用、显式授权**；第三方扩展运行在**独立 worker 内的 Wasm 沙箱**（桌面/服务端 Wasmtime Apache-2.0 WITH LLVM-exception；Android 嵌入不达标时换 WasmEdge Apache-2.0，扩展 Wasm ABI 不变），**不开放 WASI 文件/网络/环境变量/进程能力**，外层再叠加 OS 沙箱（seccomp/Landlock、AppContainer+Job Object、Android 独立进程、服务端无网络命名空间），服务端按“扩展 × 用户”隔离。所有资源访问经宿主 **broker**（FAL 文件、带 SSRF/源校验的 HTTP 代理、文档句柄、仅声明式 UI），worker 与 supervisor 用 stdio 长度前缀 JSON-RPC 2.0；包格式 `.tfoext`（zip，防穿越/符号链接）+ 规范化 manifest JSON；权限清单覆盖 `doc.read/write`、`files.read/write`、`net.outbound`（精确 origin）、`clipboard`、`ai.provider`、`secret.use`、`ui.command/sidebar/settings`、服务端 `http.route`/`events.subscribe`/`user.read`；v1 禁止 `process.exec`、`native.load`、`net.listen`、原始 FS、任意 HTML/脚本 UI、`system.admin`。强制点：安装验签/哈希 → 启用授权 → 激活发句柄 → 每次 RPC 校验能力/作用域/参数/大小/频率 → 事件/UI 过滤 → 宿主提交变更；越权返回结构化错误（如 `E_EXT_PERMISSION_DENIED`/`E_EXT_SCOPE_DENIED`），不静默降级；审计写宿主不可写日志，记主体/扩展 ID/版本/哈希/能力/资源/允许拒绝/关联 ID，不记正文与密钥。签名用开放格式 Ed25519/minisign（可选 OpenPGP），不依赖专有 CA/商店；**服务端默认拒绝未签名包**（管理员显式放行需告警），v1 仅离线侧载；v1 扩展点白名单：客户端命令/菜单、声明式侧栏、AI provider、导入导出；服务端命名空间 HTTP 路由、只读事件钩子、声明式设置；不做市场/在线安装/任意 UI 注入/存储 Provider/内容写钩子。资源限制 128MiB 内存、命令 CPU 2s（导入导出 30s）、模块 32MB，超时/崩溃惰性重启与退避；参考扩展 `doc-stats`、`openai-compatible-provider`、`server-webhook` + 恶意测试扩展；官方参考扩展采用 **LGPL-3.0-or-later**（0040）。
- **接口协议化（2026-12-31 补充要求）**：**每个接口（公开、本地、内部、插件/扩展接口）都必须有标准、版本化、机器可读的协议规范**，便于插件与外部集成仅依据协议实现；统一索引 `spec/protocols/catalog.json`，架构规则见 [docs/architecture/interface-protocols.md](../../docs/architecture/interface-protocols.md)。优先采用外部标准：HTTP API 用 OpenAPI 3.1，WS/事件用 AsyncAPI 3 + JSON Schema 2020-12，本地/插件/内部 RPC 用 JSON-RPC 2.0 + JSON Schema，二进制帧用版本化 IDL，协议目录/错误码/能力协商/限流/取消/版本兼容规则必须成文；扩展 manifest 与 host ABI/RPC、各扩展点、Host API、Host↔engine IPC、WSD/Kit IPC、PDF worker、存储 Provider/Lock Manager、AI provider、WOPI/WebDAV 均纳入目录；每个稳定协议有可执行一致性用例并在 CI 运行；插件可据 schema 生成 SDK/类型，未声明的内部接口不得成为事实依赖。破坏性变更须新主版本/命名空间并记录决策。
- **能力登记表与核心补丁策略（0047/F1，已确认）**：机器可读 **capability registry（YAML/JSON → Markdown）** 作为版本 1 功能验收与发布门禁单一来源；逐项记录功能 ID、0027 条目、适用端、实现路径（LOK C++/UNO/dispatch/View API/Host-UI）、缺口类型、证据级别、自动化测试 ID、责任人、LO 基线与补丁链接。状态七档：**可用、可适配、仅需 UI/Host、需核心补丁、缺失、未验证、版本外**；仅“命令能执行 + 状态可读 + 结果可验证 + 自动化证据”才算可用，覆盖率只计有证据行，单列 `未验证` 数量。角色：能力登记表维护者 + Writer/Calc/Impress/PDF 功能负责人。CI 检查字段/证据/补丁上游链接、PR 改功能同步改行、LO 基线升级全量差异；版本 1 范围内不允许 `未验证`，缺口须记录并经用户确认。补丁策略 **U（上游）/A（适配）/P（维护补丁）/R（改路线）**：优先 UNO/dispatch/适配器，其次上游；≤300 行小补丁可维护、300–1500 行须隔离+测试+上游 issue+责任人、>1500 行或触及排版/撤销/渲染/无障碍树须架构决策+spike；spike 3–5 个工作日（PDF/无障碍 1–2 周）；clean-room 边界、禁止复制 AGPL 代码。P0 并行验证：a11y 树、多 view/undo/F2、PDF、剪贴板/IME、命令状态/事件/对话框。
- **所有编译（包括测试构建）必须通过 GitHub CI 执行**，不在本地直接编译。
- 先跑最小闭环（单文档渲染、编辑、保存、本地引擎），再增加会话管理和多用户协作。
- **测试与质量门禁**：所有构建/测试均在 GitHub CI；View API 一致性套件（0043）、E12 视觉/axe/预算检查（0045）、E3 人工读屏/键盘/缩放审计（0042）、F3 安全扫描（0049）、F1 能力证据（0047）、E9 扩展恶意负向测试（0044）共同构成合并/发布门禁；自动扫描不替代人工验收。
- 规划基线已完成；`start` 分支已实现 TypeScript 协议/UI/安全骨架与合成参考引擎（见 `docs/architecture/baseline-audit.md`），真实 LOK、原生 Host、PDF 手术层与扩展运行时尚未接入。后续实现按 `docs/architecture/roadmap.md` 推进，所有已验证约束仍以本文件与 0040–0050 为准。

## 3. 决策/建议状态

| 编号 | 事项 | 原因/说明 | 状态 |
|---|---|---|---|
| P1 | 自研代码最终许可证：**LGPL-3.0-or-later**（0040）；Nextcloud 独立插件 AGPL-3.0-or-later；LO 上游 MPL-2.0/LGPL-3.0+；文档 CC BY-SA 4.0；DCO 1.1 无 CLA | 用户明确“LGPL吧”（0040）；保证源代码及产品自由，不设专有双许可 | 已确认 |
| P2 | 纯瘦客户端（客户端不内嵌 LOK） | 用户明确要求三端断网编辑本地文件，纯瘦客户端不再适用 | **已否决，改本地 LOK** |
| P3 | 在线协作采用**文档级 Kit**（每文档一个 Kit）+ **用户级 View**（多用户多 view）+ **客户端连接服务端 View**（本地 Web 组件连接 View API）+ 单一权威事件流 | 用户确认；补充“客户端本地处理文档渲染,但还是连接一个view” | 已确认 |
| P4 | CRDT 预留接口/扩展点，v1 不实现；完整支持推迟到下一大版本，条件：至少 5 人提交 issue 或 PR | 用户明确（0033）；避免 v1 高风险，保留社区演进空间 | 已确认（v1 预留接口；v2 条件触发） |
| P5 | 在分支创建 **tmpCI 同时测试多种方案**（含标准 LOK 构建 + 运行期 `--headless`/svp 等），据实测结果确定构建配方；CI runner 用 **GitHub 托管大规格 runner** | 用户确认（0031）；所有编译仍走 GitHub CI | 已确认（构建配方待 tmpCI 测试结果） |
| P6 | **自行编译 LibreOffice core**（项目开始即自编 LOK）；**所有编译（即使测试）必须用 GitHub CI**；验证时**下载 CI/预编译 LOK 产物**即可；开发具体部件开各自分支 | 用户明确要求并补充“下载下来验证啊,多简单” | 已确认 |
| P7 | **必须实现 Nextcloud 连接器**；Nextcloud 侧插件独立仓库并用 **AGPL-3.0-or-later**；服务端自研 LGPL-3.0-or-later，独立进程/协议边界 | 用户明确“记得做 Nextcloud 连接器”；0040 定稿 | 已确认 |
| P8 | 两套 Web UI 关系：**核心一样、权限和能力相同，只是两个 UI**（桌面 UI/手机 UI）；桌面 Qt6 Host、Android Kotlin Host 负责 OS 与程序层集成 | 用户明确“核心都一样啊,他们的权限和能力可以说一样啊,只是两个UI” | 已确认 |
| P9 | “零法律风险”不可保证；通过分层许可、依赖白名单、clean-room 和合规流程管理残余风险 | 专利、商标、安全责任等无法完全消除 | 原则说明 |
| P10 | 只有编辑/浏览界面是 Web；客户端 OS 集成在原生 Host，服务端 Nextcloud/存储等集成在服务端模块 | 避免把客户端/服务端整体当成 Web 应用 | 已确认 |
| P11 | Linux、Windows、Android 客户端内嵌本地 LOK，支持断网编辑本地文件 | 用户明确要求“像普通 Office 一样更改本地文件”且断网也要编辑 | 已确认 |
| P12 | 客户端内嵌 LO/LOK 的 MPL/LGPL 合规义务纳入设计 | 提供源码/许可证/Notice/可替换库说明等 | 已确认 |
| P13 | 版本 1 包含本地引擎；分阶段验收 Writer → Calc → Impress → PDF 预览/查看；完整 PDF 编辑按 0027/0030 验收 | 用户确认包含本地引擎；PDF 编辑已纳入范围（0030）；M* 已废弃（0039） | 已确认 |
| P14 | WebDAV/云端文件冲突处理：提供多种处理方法、**可配置默认值**；**初始默认：询问用户**；询问对话框默认按钮：**搁置问题/回到上一级**，由用户选择方案；不自动覆盖/不静默合并；ETag + 修改时间仅用于检测；后台同步冲突暂停该文件并通知、其他文件继续 | 用户明确完整默认规则 | 已确认（选项 UI/持久化细节待细化） |
| P15 | 分发：自有源只放 `.deb`/`.apk`；Windows 放 GitHub Releases（便携 zip/exe + MSI）；**Android 走 F-Droid（官方或自建），不上国内商业应用市场** | 用户确认；F-Droid 见 0028 | 已确认 |
| P16 | 客户端是完整 Office 程序，包装完整功能（除协作处理外）；客户端不处理并行协作，协作由服务端负责 | 用户明确“客户端包装完整功能（除了协作处理）”“客户端不处理并行协作” | 已确认 |
| P17 | 客户端 Web UI 随客户端本地打包、无外部依赖；不连接 Server 也能本地编辑；提供可选接口连接 Server 进行同步协作 | 用户明确澄清：客户端不是要连接 Server 才能显示/编辑；Server 仅用于同步协作 | 已确认 |
| P18 | 云协作接入方向（0022 修订）：**本地 Web 组件连接服务端 View API**；服务端采用权威 Kit 维护文档状态，负责并行协作协调/会话/广播/冲突仲裁/保存 | 用户明确“用本地Web组件连接服务器viewapi”；服务端权威 Kit 确认；View API v0 基线见 0043 | 已确认（协议 v0 基线 0043） |
| P19 | 云存储（WebDAV）不受限制：客户端可用任意 WebDAV 存储/同步，不绑定自研 Server/Nextcloud | 用户明确“云存储(WebDAV):不受限制” | 已确认 |
| P20 | 云协作（Server）必须连接协作平台才能编辑；客户端不处理并行协作 | 用户明确“云协作(Server):必须连接到协作平台才能编辑” | 已确认 |
| P21 | 服务端也提供直接访问（不依赖 Nextcloud）：第一版 = **内置 WebDAV（文件存取/管理）+ 直连新 View API（直连协作）**，独立账户认证 | 用户选择（0025）；0026 统一为新 View API | 已确认 |
| P22 | 客户端本地 LOK 以**独立本地进程/服务**运行，Host 通过本地 IPC 通信 | 用户确认独立本地进程，便于崩溃隔离 | 已确认 |
| P23 | 客户端分两层：**程序层**（应用/主界面/OS 集成/WebDAV 云存储同步/Server 连接认证）与**编辑器层**（查看/编辑/协作 UI + 本地 LOK）；WebDAV 属于程序层，不属于文档编辑 | 用户明确客户端分两个：程序层与编辑器；Dav 不属于文档编辑 | 已确认 |
| P24 | 评论、修订追踪属于本地 Office 功能，客户端本地可处理；并行多人实时协作才是服务端功能 | 用户确认本地可处理评论/修订 | 已确认 |
| P25 | 平台推进顺序：Linux 与 Android 并行；**Windows 在版本 1 后期交付**（主项目最后一个平台）；macOS/iOS 属未来计划 | 用户确认；M* 已废弃（0039） | 已确认 |
| P26 | Nextcloud 连接器：**服务端 WOPI 在主服务端仓库 + 独立 Nextcloud 插件仓库**（AGPLv3+）；目标版本为当前稳定版 + 上一稳定大版本 | 用户确认仓库拆分（0025） | 已确认 |
| P27 | 服务端认证：**独立用户体系** + 独立文档服务器；第一版支持本地用户名/密码+会话 Token、API Token/PAT、OIDC；Nextcloud 登录通过连接器**自动注册并关联独立用户账户** | 用户选择三种认证方式；关联键实例 UUID+用户 UID 已确认（唯一即可） | 已确认 |
| P31 | 云协作客户端通过**本地打包 Web 组件连接服务端 View API**；本地 LOK 负责本地/WebDAV 的查看/渲染/打印与离线编辑；云协作仅查看/打印等复用本地 LOK 以减小服务器压力 | 用户确认“用本地Web组件连接服务器viewapi”“不编辑如查看渲染/打印还是LOK”“是,这样减小服务器压力” | 已确认（View API v0 见 0043） |
| P32 | 本地 IPC 拓扑：**Web UI ↔ Host 本地 View API 网关 ↔ 独立本地 LOK 进程/服务**；Web UI 不直连 LOK；Host 用 UDS/命名管道（桌面）或 Binder/AIDL/本地 socket（Android）控制 LOK | 用户确认“可以,就这样” | 已确认 |
| P28 | 服务端部署/分发最终同时提供容器镜像与原生包等形态；**开发期先用容器镜像测试**；**版本 1 正式发布两者都交付** | 用户选择容器镜像（0025）；v1 发布范围见 0028 | 已确认 |
| P29 | 版本 1 文档格式范围：**ODF + OOXML + 旧格式**，PDF 查看/预览；**PDF 编辑纳入版本 1 范围并完整验收** | 用户确认；旧格式指 .doc/.xls/.ppt 等；0030/0041 | 已确认（验收基线见 0041） |
| P30 | **两套 Web UI**（桌面 UI/手机 UI）：核心一致、权限和能力相同，只是两个 UI；不是一套自适应 UI | 用户确认 | 已确认 |
| P33 | 客户端完整功能：**同核心完整功能，仅 OS 集成按平台不同**（关闭 C8） | 用户选择（0025） | 已确认 |
| P34 | View API 采用**统一新协议，浏览器和客户端共用**（本地 Host 网关复用） | 用户选择（0025）；v0 协议/冻结/一致性套件见 0043 | 已确认（0043） |
| P35 | 客户端 WebDAV 同步组件为 **Host 内置模块**；云协作评论/修订经服务端权威 View/View API 同步 | 用户选择（0025） | 已确认 |
| P36 | LibreOffice 基线：**`main` 稳定**（冻结/可复现）；**`dev` 实时跟随最新稳定版并找机会合并到 `main`** | 用户选择（0025）；分支策略 0037 | 已确认 |
| P37 | Android 分发：**F-Droid（官方或自建）**，不上国内商业应用市场；版本 1 建议先自建 F-Droid 仓库再争取官方仓库 | 用户明确（0028） | 已确认 |
| P38 | 版本 1 发布：**除苹果三件套（macOS/iOS/Safari）外全部发布**（含服务端容器+原生包） | 用户明确（0028） | 已确认 |
| P39 | 仓库汇总：主仓库负责汇总，其他各编译各的，带参数 `workflow_dispatch` 汇总 | 用户明确（0028） | 已确认 |
| P40 | 扩展机制：允许扩展添加多种功能，但必须有权限清单；逾越权限报错并审计 | 用户明确（0028）；MVP 规范见 0044 | 已确认（0044） |
| P41 | P5 构建/CI：分支 tmpCI 测试多种方案；runner 用 GitHub 托管大规格 runner | 用户确认（0031） | 已确认 |
| P42 | S2 Host 网关路由认证：客户端 Web UI 统一走 Host 本地网关，Host 代理远端 Server 新 View API；Server token 只在 Host | 用户确认（0029/0031） | 已确认 |
| P43 | 无障碍：v1 按公共采购 / WCAG 2.1 AA 完整合规 | 用户确认（0031）；架构/流程/发布门禁见 0042 | 已确认（0042） |
| P44 | 扩展执行模型：独立进程/沙箱 + manifest 运行时强制，越权报错并审计 | 用户确认（0031）；Wasm-in-worker + broker 强制见 0044 | 已确认（0044） |
| P45 | PDF：v1 完整功能一次到位、客户端+服务端同能力、支持原地保存；混合路线 C + 4 周时间盒 spike + 验收基线 | 用户确认（0031）；0041 定稿 | 已确认（0041） |
| P46 | WebDAV 状态点：多颜色表示状态，绿色/蓝色=没问题，其他颜色匹配不同问题类型；颜色映射待开发将完成时汇总各组件状态后统一采样卡确认 | 用户确认（0031/0032） | 已确认方向（映射后定） |
| P47 | **UI 美观为硬性要求**（统一设计系统、桌面/手机各自适配、浅深主题、动效与状态反馈、同时满足 WCAG AA） | 用户明确（0032） | 已确认 |
| P48 | 计划只分**版本 1**与**未来版本**；**M0–M4 里程碑编号废弃（0039）**，所有工作全属版本 1；所有未推给未来的计划完成前不发布版本 1 发行版或预发行版 | 用户明确（0034/0039） | 已确认 |
| P49 | 公有项目 GitHub CI 成本为 **0** | 用户明确（0035） | 已确认 |
| P50 | UI 调研迭代：先出初版图片（不做发行版）交用户调研 → 第一次修改再图片 → 重复一次 → 第三轮提供**内部测试构建**（不只图片，非预发行版） | 用户明确（0035）；0046 明确内部测试构建口径 | 已确认（0046） |
| P51 | WebDAV 同步状态机采用现有开源方案方向：Syncthing（MPL-2.0）状态/冲突模型 + rclone（MIT）传输/校验思路；不搬 GPL/AGPL 代码 | 用户要求现有方案（0035） | 已确认方向（细节待细化） |
| P52 | 云协作缓存/更改前状态/WebSocket 推送采用 0036 模型（事务粒度、服务端修订链、只读快照缓存、浏览器服务端快照） | 用户确认（0036） | 已确认 |
| P53 | **两大主分支**：`main` 稳定、`dev` 最新；`dev` 实时跟随 LO 最新稳定版并择机合并到 `main` | 用户确认（0037） | 已确认 |
| P54 | F2–F8 方案：F2 每用户独立 undo/redo、F4 FAL/SAF、F6 Storage Provider/Lock Manager、F7 WOPI/Nextcloud clean-room、F8 输入代理/IME/剪贴板/WCAG 焦点（含移动虚拟键盘）；F3 客户端 0039/服务端 0049；F5 0050 | 用户确认（0039/0049/0050） | 已确认 |
| P55 | Windows 早期持续 CI 冒烟；CI 生成未签名 APK，下载后签名上传已有 F-Droid 源；社团不设企业法务 | 用户确认（0035/0037/0038） | 已确认 |
| P56 | **废弃 M0–M4 里程碑编号**，全部工作统一属于版本 1、按依赖顺序推进 | 用户明确（0039） | 已确认 |
| P57 | F8 已确认，**移动端虚拟键盘必须做好适配**；E11 的 P1 许可证已在计划落地后定为 **LGPL-3.0-or-later** | 用户明确（0039）；0040 定稿 LGPL | 已确认 |
| P58 | E2 PDF：混合路线 C（LO Draw/LOK + QPDF/PDFium/Tesseract/OpenSSL 手术层），4 周 GitHub CI 时间盒 spike，明确对象级编辑/页面/批注/AcroForm/AES-256/基本签名/本地 OCR/原地保真边界，拒 MuPDF/Ghostscript/商业 SDK | 用户接受推荐（0041） | 已确认 |
| P59 | E3 无障碍：Canvas 视觉 + 语义镜像、View API `a11y` 能力、A11y Lead 否决权、WCAG 2.1 AA 50 条追踪、ACR/EN 301 549 自评、S0/S1 清零且无范围内“部分支持” | 用户接受推荐（0042） | 已确认 |
| P60 | E4 View API v0：单一 WSS 多路复用 + HTTPS、JSON 控制 + 二进制帧（v0 PNG）、票据/能力协商、语义输入+txn 幂等确认、每用户 undo/redo、tile/rev、重连重放、schema + 一致性/回放/fuzz 套件，本地/远端同一客户端 | 用户接受推荐（0043） | 已确认 |
| P61 | E9 扩展 MVP：离线安装/默认禁用/显式授权、Wasm-in-worker（Wasmtime/Android WasmEdge）、无 WASI、broker 资源访问、`.tfoext`+manifest、Ed25519/minisign 签名、服务端默认拒未签名、v1 扩展点白名单、审计/资源限制/参考扩展 | 用户接受推荐（0044） | 已确认 |
| P62 | E12 设计/预算/运行时：DTCG tokens、自研可访问原语、Penpot/HTML 原型、Storybook、Playwright+pixelmatch+axe、截图阈值、包体/内存/启动/输入延迟预算、Android 10+ WebView ≥ max(109,C_qt)、低于基线阻止编辑 | 用户接受推荐（0045） | 已确认 |
| P63 | E13 UI 第三轮：**内部测试构建**（非预发行版/不创建 Release/不公开），`workflow_dispatch`+commit SHA 命名、邀请制、Artifact 30 天、无遥测、明确免责声明、FOSS 权利仍适用、Android 测试签名（发布密钥不进 CI） | 用户接受推荐（0046） | 已确认 |
| P64 | F1 能力登记表：机器可读能力矩阵作为 v1 发布门禁（七档状态、证据/自动化测试/责任人/LO 基线/补丁链接），U/A/P/R 补丁策略与 spike 规则，v1 范围内无 `未验证` | 用户接受推荐（0047） | 已确认 |
| P65 | F13 前端架构：不做微前端；共享纯 TS core + platform 适配器 + input-proxy/doc-surface/a11y-mirror；单一自适应 UI `ui-desktop`（自动检测桌面/手机，已取代双壳层/双入口）；React+TS+React Aria+XState+CSS Modules；运行时矩阵 `C_qt` 硬下限、max(109,C_qt)、Chrome/Edge 当前+前版、Firefox 当前+ESR、Safari 不支持页 | 用户接受推荐（0048） | 已确认 |
| P66 | F3 服务端：顶级 Cookie（Lax+CSRF）/Nextcloud iframe 一次性票据→标签页内存 Bearer 双会话；不依赖第三方 Cookie；iframe 刷新重新引导 + 新标签页打开；WS 票据+Origin+逐消息鉴权；CSP/`frame-ancestors` 精确白名单；ASVS L2 + ZAP/Trivy/gitleaks/Semgrep CI | 用户接受推荐（0049） | 已确认 |
| P67 | F5 字体/语言：仅自由许可字体；Liberation/Carlito/Caladea/DejaVu/OpenSymbol/Noto CJK SC Sans+Serif/Noto 其他脚本/STIX Two Math/Noto 单色 Emoji；APK 默认 SC、TC/JP/KR 可选语言包；统一替换表；缺失字体横幅；PDF 按 fsType 嵌入；输入法不捆绑 | 用户接受推荐（0050） | 已确认 |

## 4. 目标架构（规划）

```text
桌面客户端（Linux .deb / Windows GitHub）              Android 客户端（.apk）              浏览器
+--------------------------------------+        +-------------------------------+   +-----------------------+
| 程序层：主界面/OS集成/文件/打印/凭据   |        | 程序层：主界面/文件/分享/Keychain |   | 浏览器宿主（能力受限） |
| 程序层：WebDAV 云存储/同步（任意）      |        | 程序层：WebDAV 云存储/同步（任意）|   | 文件选择/上传/下载     |
| 程序层：Server 连接/认证（Nextcloud优先）|        | 程序层：Server 连接/认证         |   |                       |
|        ↕ WebView / 本地桥接 / IPC       |        |        ↕ WebView / 本地桥接     |   |                       |
| 编辑器层：Web 查看/编辑/协作 UI         |        | 编辑器层：Web 查看/编辑/协作 UI |   | Web 编辑/浏览界面      |
| Web 资源随客户端打包（无外部依赖）      |        | Web 资源随客户端打包（无外部依赖）|   | 由服务端提供          |
| 编辑器层：本地 LOK 独立进程（离线编辑） |        | 编辑器层：本地 LOK 独立进程    |   | （无本地引擎）         |
| 不处理并行协作（协作走服务端）          |        | 不处理并行协作（协作走服务端）  |   |                        |
| 云协作：本地 Web 组件连接 View API     |        | 云协作：本地 Web 组件连接 View API     |   | 连接 Server 新 View API |
+--------------------------------------+        +-------------------------------+   +-----------------------+
               \                                          |                                  /
                +------------------- 在线：HTTPS / WebSocket / WOPI ----------------------+
                                             |
                              WSD 服务端（原生服务端，不是 Web UI）
        会话路由 | tile 缓存/广播 | 保存回调 | 服务端直接访问（文件存储/访问入口/直连协作）
        服务端集成模块：Nextcloud 连接器（WOPI/回调，必须实现）/ 存储 / 认证 / 转换
                                             |
                              ForKit（孵化 / 预热池）
                                             |
                        +--------------------+--------------------+
                        |                                         |
                   Kit（文档 A）                             Kit（文档 B）
              LibreOfficeKit + svp，多 view              LibreOfficeKit + svp，多 view
```

### 运行模式与边界

**客户端本地模式（默认）**
- 客户端加载随包打包的 Web UI 资源，不依赖 Server/CDN/外网；本地 LOK 引擎渲染和编辑，保存写回本地文件。
- 客户端不处理并行协作；没有网络也能完整使用本地编辑功能。

**云存储模式（WebDAV，不受限制）**
- 客户端可连接任意 WebDAV 存储进行文件上传/下载/同步，不绑定自研 Server/Nextcloud。
- 编辑由客户端本地 LOK 完成，不需要连接协作平台；发生 WebDAV 同步冲突时默认询问用户，提供多个处理选项（P14）。

**云协作模式（Server，必须连接协作平台）**
- 必须连接到协作平台（自研 Server）才能编辑；**断线时允许只读查看（能看不可编辑）**，重连后恢复可编辑。
- 客户端使用**本地打包 Web 组件连接服务端 View API**：服务端权威 Kit/View 负责文档状态与事件（本地 Web 资源减少拉取负担）；本地 LOK 负责本地/WebDAV 查看/渲染/打印/离线编辑；云协作仅查看/打印复用本地 LOK。
- **并行协作协调只在服务端**（会话、多用户同步/广播、冲突仲裁、保存协调）；客户端不处理并行协作逻辑，只连接服务端 View API（及非编辑场景本地 LOK）。
- View API v0 协议基线见 0043（单一 WSS 多路复用、票据/能力协商、语义输入事务确认、tile/rev、重连重放）；云协作冲突由服务端仲裁；WebDAV 冲突策略见 P14。

**浏览器在线模式**
- 浏览器由服务端提供 Web 编辑/浏览界面，连接 **Server 新 View API** 在线编辑（与客户端共用 View API 模型）；没有本地 LOK 引擎。
- 本地文件能力受限（文件选择/上传/下载等），不能替代桌面/Android 客户端。
- 浏览器端多人并行协作由服务端 Kit 多 view 处理。

### Web 与原生边界
- **仅编辑/浏览（打开文档）的界面是 Web**，两套 UI 都保持浏览器兼容。
- **客户端其余部分是原生 Host（程序层）**：主界面、文件系统、WebDAV 云存储/同步、本地缓存、文件关联、打印、通知、凭据、后台生命周期、Server 连接/认证等由原生代码负责；**WebDAV 不属于文档编辑，放程序层**。
- **编辑器层**：查看/编辑/协作 Web UI 与独立本地 LOK 进程；通过 WebView/本地桥接/IPC 调用程序层与本地引擎，不直接访问 OS。
- **服务端集成不是 Web 前端**：WSD/协作核心及 Nextcloud、云存储、认证、转换等连接器属于服务端模块/协议实现（HTTP/WOPI/WebDAV 等是协议，不代表 UI 是 Web）。
- 浏览器宿主仅能覆盖有限的本地能力（文件选择、上传/下载等），不能替代桌面/Android 原生 Host 的完整 OS 集成。

### 许可证边界
- 服务器 Kit 进程与客户端本地 LOK 进程/组件是仅有的 LibreOffice 链接点，使用动态链接/独立进程，不静态链接进自研主程序；Qt 采用动态链接、可替换/重链接。
- WSD、Web UI、原生 Host（除 LOK 部分）、WOPI、AI 适配层、扩展 SDK 通过协议与引擎通信，自研代码统一采用 **LGPL-3.0-or-later**（0040）；Nextcloud 插件独立仓库 **AGPL-3.0-or-later**，不链接自研代码；自研链接闭包只允许与 LGPL-3.0+ 兼容的宽松/弱 copyleft 依赖（MIT/BSD/ISC/Apache-2.0/MPL-2.0/LGPL-3.0+），禁 AGPL/不兼容 GPL/专有 SDK/字体/编解码器。
- 分发服务端引擎以及客户端 `.deb`/`.apk`/Windows zip/MSI 时附带 MPL/LGPL 许可证文本、NOTICE、修改说明、LGPL 对应源码或书面提供方式、允许替换/重链接库的说明；每个 release 提供源码/tag、构建配方、工具链锁定、SBOM 与可复现构建说明。
- Android APK 与 Qt 动态库的 LGPL 重链接/替换合规需专项设计；系统 WebView/系统读屏（TalkBack/讲述人）等 OS/运行环境组件不随包，合规文档披露其非项目源码依赖。
- Nextcloud 侧插件独立仓库、AGPL-3.0-or-later，不复制 richdocuments 等 AGPL 代码；PDF 组件按 0041 许可清单（QPDF/PDFium/Tesseract/OpenSSL/pdf.js/pdf-lib）；字体/语言资源按 0050 许可清单。
- 依赖白名单、SBOM、NOTICE、许可证扫描进 CI；不声称“零法律风险”。

## 5. 工作流

| 工作流 | 范围 | 主要输出 | 状态 |
|---|---|---|---|
| 许可证与自由/合规 | LGPL-3.0-or-later 自研许可（0040）、Nextcloud 插件 AGPL 独立仓库、DCO 1.1、依赖白名单、SBOM、可复现构建、商标/专利/隐私、clean-room | LICENSE/NOTICE/CONTRIBUTING/DCO 文件、依赖与资产许可清单、SBOM、源码/可复现构建说明、合规核查记录 | 原型已落地 LICENSE/DCO/NOTICE；SBOM/锁定/扫描待补 |
| 引擎与构建 | 服务端 LOK 无头构建、客户端 Linux/Windows/Android 本地 LOK 构建、svp、版本锁定、补丁策略（0047）、能力登记表 | 服务端 Kit 引擎、本地 LOK 进程、GitHub CI 构建矩阵、能力登记表、补丁集 | 仅合成参考引擎与能力登记表骨架；真实 LOK/CI 矩阵未开始 |
| 协议与安全 | View API v0（0043）+ schema/一致性套件、Host 本地网关（0039/0049）、服务端双会话与安全（0049） | 协议规范、一致性套件、本地/服务端网关、认证安全实现与安全测试 | 原型已有 WSS/双会话/WebDAV/网关与测试；schema/一致性 runner/多实例/硬安全门禁待补 |
| 协作服务端 | WSD/ForKit/Kit、会话、多 view、tile 广播、保存回调、沙箱、修订链/快照（0036） | 服务端骨架、协议实现、安全设计、运维部署文档 | 单进程原型；WSD/ForKit/Kit 隔离/沙箱/多实例未开始 |
| 客户端 | 程序层（主界面/OS 集成/文件/WebDAV/Server 认证）与编辑器层（查看/编辑/协作 UI + 独立本地 LOK 进程）；共享 core + 桌面/手机两套壳（0048）；完整 Office 功能（0027/0047）、PDF（0041）、字体（0050） | 两套浏览器兼容 Web UI、桌面/Android 完整 Office 客户端、deb/apk/Windows 包 | React 共享壳/两套 Vite UI 原型已有；Tile 渲染、原生 Host、离线同步、打包未开始 |
| 设计、无障碍与质量 | DTCG tokens/自研可访问原语/视觉回归（0045）、WCAG 2.1 AA 语义镜像/ACR（0042）、包体/性能预算、WebView 基线、内部测试构建（0046） | 设计系统、视觉/无障碍 CI 门禁、ACR/EN 301 549 自评、测试构建包、性能报告 | tokens/语义镜像原型已有；原语/Storybook/Playwright/axe/预算/内部构建未开始 |
| 云存储（WebDAV） | Host 内置 WebDAV（0025）、任意 WebDAV 连接/同步、凭据、冲突 P14、状态语义/采样卡 | WebDAV 客户端模块、同步状态机、冲突 UI/逻辑、状态点采样卡（开发将完成时） | 服务端 WebDAV + 纯函数同步规则原型；Host 同步模块未开始 |
| 云协作（Server） | 本地 Web 组件连接服务端 View API（0043）；服务端权威 Kit；修订链/缓存（0036）；断线只读 | View API 客户端、连接模块、快照缓存、冲突协调 | View API 客户端/服务端原型（合成引擎）；真实 Kit/缓存未开始 |
| 服务端直接访问 | 内置 WebDAV + 直连 View API；独立用户体系（本地/PAT/OIDC）+ Nextcloud 关联；F3 安全模型（0049） | 直接访问接口、认证/授权、安全测试、部署文档 | 原型已有本地账号/PAT/WebDAV/View API/embed 隔离；OIDC 真实联调/WOPI/多实例待补 |
| AI 集成 | 用户密钥、本地 Ollama/OpenAI 兼容端点、Sidebar 选中文本改写/翻译/总结；扩展 AI provider（0044） | 可选 AI 面板、密钥存储、provider 接口 | Sidebar 薄客户端原型；Host Keychain/Keystore 与 provider 集成未开始 |
| 扩展 | Wasm-in-worker 扩展宿主、manifest/权限 broker、审计、离线安装/侧载、参考扩展、服务端扩展点（0044） | 扩展宿主、SDK/文档、参考扩展、恶意负向测试 | manifest/broker/Node wasm-worker 原型；真实 Wasmtime/WasmEdge/签名/沙箱未开始 |
| Nextcloud/WOPI | 服务端 WOPI + 独立 AGPL Nextcloud 插件；当前稳定版+上一大版本；iframe 内存 Bearer（0049） | WOPI 端点、Nextcloud 插件、回调/锁/身份关联 | 仅 connector embed-ticket/HMAC 原型；WOPI 端点与独立插件未开始 |
| 上游与发布 | 上游同步、LO 基线（0037）、GitHub CI 汇总、F-Droid 前置（0040）、内部测试构建（0046）、发布门槛（0034） | 发布流程、版本策略、安全披露、各平台包与元数据 | Node CI/基础文档已有；LOK/原生构建、内部测试构建、发布配方未开始 |

## 6. 版本 1 工作范围与推进顺序（无里程碑编号）

> **M0–M4 里程碑编号已废弃（0039）**：计划只分**版本 1** 与**未来版本**。以下工作包均属于版本 1，只表示依赖关系与推进重点，不构成独立版本、功能分期或对外发布阶段；所有工作完成前不发布发行版/预发行版（0034）。历史文档中出现的 M0–M4 仅为当时标签。

### 版本 1 工作包与依赖顺序

1. **基础与构建**
   - GitHub CI 自编 LibreOffice core/LOK（`tmpCI` 多方案）；Linux 与 Android 并行，Windows 早期持续 CI 编译冒烟并在版本 1 后期交付；工具链/依赖锁定与可复现构建。
   - 服务端 LOK 与客户端本地 LOK（独立进程）最小闭环：加载、显示、编辑、保存；Writer → Calc → Impress → PDF 查看/预览；文档格式 ODF + OOXML + 旧格式（.doc/.xls/.ppt 等）。
   - 现行运行时矩阵与依赖白名单、字体清单（0050）、DTCG tokens、WebView 最低基线（0045/0048）建立；中文 IME/输入代理最小验证。
   - **版本 1 早期必做 spike（不新增里程碑）**：PDF 混合路线 C 4 周时间盒（0041）、无障碍语义/LOK a11y 桥 2–3 人月前期（0042）、F1 能力登记表与 P0 缺口审计（0047）、F2 多 view/每用户 undo（0039）、View API v0 单文档本地闭环 + 服务端多 view 验证（0043）。
2. **协议、能力与核心设计**
   - 冻结统一 View API v0 包络/生命周期 + 机器可读 schema + 回放/契约/fuzz 一致性套件（0043）；本地 Host 网关（0039）与服务端同一契约，Web UI 只认 endpoint；私有本地 LOK IPC（UDS/命名管道/Binder/socket）不进公开协议。
   - 能力登记表（0047）作为功能验收/发布门禁；LOK/UNO 能力缺口审计、U/A/P/R 补丁策略、clean-room。
   - Host 文件抽象 FAL/DocumentRef（F4）、输入代理/IME/剪贴板（F8，移动虚拟键盘）、统一 Storage Provider/Lock Manager（F6）、WOPI/Nextcloud 身份会话（F7）、字体/语言资源基线（0050）。
   - 设计系统/视觉回归/预算（0045）、无障碍语义镜像/隐藏输入代理/View API `a11y` 能力（0042）、前端共享 core + platform 适配器 + 两个壳（0048）。
   - 扩展宿主 MVP：Wasm-in-worker + broker/manifest/审计/参考扩展（0044）。
   - 许可证落地：自研 LGPL-3.0-or-later（0040）、根 LICENSE/CONTRIBUTING/DCO/SECURITY、依赖白名单/SBOM/许可证扫描。
3. **实时协作**
   - 文档级 Kit（每文档一个 Kit）、用户级 View、单一权威事件流；多用户同时编辑、光标/选区、权限（拥有者/编辑者/只读）；每用户独立 undo/redo（只撤自己的事务）、评论/修订作者归属。
   - 修订链/只读快照缓存/WebSocket 轻量状态（0036）；断线只读锁定/重连重放/resync_required；CRDT 仅预留接口/扩展点（0033）；浏览器服务端快照/PDF。
4. **完整客户端与两套 UI**
   - 程序层/编辑器层；桌面 UI/手机 UI 两套壳共享同一 core/权限/能力；不做微前端；共享 `input-proxy`/`doc-surface`/`a11y-mirror`，两套壳仅布局/导航/视觉组合不同。
   - 完整 Writer/Calc/Impress/PDF 编辑（客户端+服务端同能力；功能矩阵 0027 + 能力登记表 0047；PDF 按 0041 验收）；本地评论/修订、离线编辑。
   - WebDAV 云存储/同步（Syncthing/rclone 方向，0035；状态语义先定，采样卡后定）；P14 冲突策略。
   - **WCAG 2.1 AA 完整合规（0042）**：50 条追踪矩阵、Canvas + 语义镜像、隐藏输入代理对 AT 可见、A11y Lead 否决权、自动 axe/契约 + 人工 Orca/NVDA/TalkBack/全键盘/缩放/高对比、按平台 ACR + EN 301 549 自评；S0/S1 清零、范围内不得“部分支持”。
   - **UI 美观/设计系统/质量（0032/0045）**：DTCG tokens、自研可访问原语、浅/深主题、动效/状态反馈；Playwright+pixelmatch+axe 视觉/无障碍回归、固定 CI 基线、包体/内存/启动/延迟预算、WebView 低版本阻止编辑；第三轮 UI 调研用**内部测试构建（0046）**，非预发行版。
5. **服务端完整能力**
   - 会话生命周期、文件锁/保存回调；独立用户体系（本地密码+会话 Token、API Token/PAT、OIDC）+ Nextcloud 自动注册关联。
   - 服务端直接访问：内置 WebDAV + 直连新 View API（0025/0026）；统一权限/配额/限流/TLS/部署文档。
   - **F3 服务端安全（0049）**：顶级 Cookie+CSRF / Nextcloud iframe 一次性票据→标签页内存 Bearer 双会话；不依赖第三方 Cookie；iframe 刷新重新引导 + 新标签页打开；WS 一次性票据+Origin+逐消息鉴权；CSP/`frame-ancestors` 精确白名单；ASVS L2 + Playwright/ZAP/Trivy/gitleaks/Semgrep CI 门禁；多实例共享状态、可信代理、密钥轮换、审计。
   - WOPI + Nextcloud 连接器（服务端 WOPI 在主仓库 + 独立 AGPL 插件仓库，当前稳定版+上一大版本）；回写/锁/冲突/断线恢复；iframe 嵌入与内存 Bearer。
   - 云协作缓存模型（0036）；服务端扩展（0044：命名空间路由/只读钩子/声明式设置/按用户隔离 worker）。
6. **收尾与发布准备**
   - AI Sidebar（用户自配密钥/Ollama/OpenAI 兼容端点，选中文本改写/翻译/总结）；扩展参考实现与开发者文档。
   - 许可证/合规产物：LICENSE/NOTICE/THIRD_PARTY、SBOM、源码/tag、可复现构建配方、DCO/贡献流程、字体/PDF/依赖许可清单、clean-room 记录。
   - 公开仓库/F-Droid 前置：LICENSE/CONTRIBUTING/DCO、源码 tarball、fdroiddata 元数据、无 GMS/Firebase/跟踪/广告/非自由 blob；官方 F-Droid 重建签名，已有源维护者离线签名（F10）。
   - 平台包：Linux `.deb`、Windows zip/exe+MSI、Android `.apk`（按 ABI 拆分）、浏览器 Chrome/Edge/Firefox、服务端容器镜像+原生包；预算绝对值在固定参考设备/发布候选验收。
   - 发布门槛：版本 1 所有未推给未来的工作完成且能力登记表/无障碍/安全/性能/许可门禁全部通过后才发布（0034/0039）；内部测试构建（0046）不算发布。

### 平台与验收要点

- 平台推进：Linux 与 Android 并行；Windows 早期持续 CI 冒烟、版本 1 后期交付；macOS/iOS/Safari 属未来计划（Safari 在 v1 显示不支持页/按 0048 检测）。
- 验收按完整功能矩阵（0027）+ 能力登记表证据（0047）逐项验收 Writer/Calc/Impress/PDF 与通用功能；平台差异仅 OS 集成。
- 无障碍按 WCAG 2.1 AA / EN 301 549（0042）；设计/性能按 0045；PDF 按 0041；字体按 0050；运行时按 0048。
- 历史文档/决策中的 M0–M4 均为历史标签，当前不再作为执行分期。

## 7. 开放决策（无未决冲突）

> 2026-12-30 用户已确认其余全部推荐方案（E2/E3/E4/E9/E11/E12/E13/F1/F3 服务端/F5/F13；E11 选择 LGPL）；当前无待决策冲突，以下为决策状态汇总。

| 问题 | 备选 | 当前结论 | 状态 |
|---|---|---|---|
| 自研代码许可证 | Apache-2.0/MIT/LGPL 等 | **LGPL-3.0-or-later**（0040）；Nextcloud 插件 AGPL-3.0-or-later；LO 上游 MPL/LGPL；文档 CC BY-SA 4.0；DCO 1.1 无 CLA | 已确认 |
| 离线/WebDAV 冲突策略 | 多选项 + 可配置默认值；初始默认询问 | 可配置默认值；初始默认询问用户；对话框默认按钮搁置/回到上一级；ETag+修改时间检测；后台冲突暂停该文件并通知 | 已确认（P14） |
| CRDT 是否引入 | 仅在线单 Kit 多 view / 自动合并用 CRDT | v1 不实现，预留接口；下一大版本在 5 人提交 issue 或 PR 后完整支持（0033） | 已确认（P4/0033） |
| 在线协作模型 | 文档级 Kit + 用户级 View + 客户端连接服务端 View；单一权威事件流 | 已确认；View API v0 基线 0043 | 已确认（P3/P31/0043） |
| 客户端本地 LOK 形态 | 独立本地进程 / 嵌入 Host 进程 / Android 服务 | **独立本地进程/服务**，Host 通过本地 IPC 通信；Web UI 经 Host 本地 View API 网关 | 已确认（P22/P32） |
| 客户端分层 | 程序层 + 编辑器层 | 程序层：主界面/OS/文件/WebDAV/Server 认证；编辑器层：查看/编辑/协作 UI + 本地 LOK；WebDAV 放程序层 | 已确认（P23） |
| 评论/修订归属 | 本地功能 / 协作功能 | 本地可处理评论/修订；并行实时协作归服务端 | 已确认（P24） |
| 平台推进顺序 | Linux/Android 并行 → Windows；macOS/iOS 未来 | Linux/Android 并行，Windows 版本 1 后期交付（早期 CI 冒烟）；macOS/iOS/Safari 未来 | 已确认（P25/0048） |
| 云协作接入/协议 | 本地 Web 组件连接服务端 View API；统一协议 | View API v0（0043）：单 WSS 多路复用、票据/能力协商、语义输入+txn 确认、tile/rev、重连重放、一致性套件 | 已确认（P18/P34/0043） |
| 服务端认证/安全 | 独立用户体系 + OIDC + Nextcloud 关联；Cookie/iframe 会话 | 独立用户体系（本地密码/PAT/OIDC）；**双会话**：顶级 Cookie+CSRF / iframe 一次性票据→标签页内存 Bearer；WS 票据+Origin；CSP/审计/ASVS（0049） | 已确认（P27/0049） |
| 桌面 Windows 打包 | 便携 zip/exe + MSI | 两者都要 | 已确认（P15） |
| Nextcloud 连接器 | 服务端 WOPI（主仓库）+ 独立 Nextcloud 插件仓库（AGPL-3.0-or-later） | 必须实现；目标版本 = 当前稳定版 + 上一稳定大版本；iframe 内存 Bearer（0049） | 已确认（P7/P26/0049） |
| 服务端直接访问协议 | 内置 WebDAV + 直连新 View API | 已确认；独立账户认证；WSD 内部；扩展见 0044 | 已确认（P21） |
| 服务端分发形态 | 容器镜像 / 原生包 | 开发期容器镜像测试；v1 正式发布容器+原生包都发 | 已确认（P28） |
| 版本 1 文档格式 | ODF / OOXML / 旧格式 | ODF + OOXML + 旧格式，PDF 查看/预览+编辑完整验收（0041） | 已确认（P29/0041） |
| PDF 实现路线 | 纯 Draw / 纯 PDF 库 / 混合 C | **混合路线 C**（LO Draw/LOK + QPDF/PDFium/Tesseract/OpenSSL 手术层）；4 周时间盒 spike；对象级验收边界与备选失败处理见 0041 | 已确认（P45/0041） |
| 桌面/手机 UI | 两套 UI + 核心一致/能力相同 | **核心一样、权限和能力相同，只是两个 UI**；共享 core + 两套壳，不做微前端；React+TS+React Aria（0048） | 已确认（P30/0048） |
| 设计系统/预算/运行时 | 设计系统 + 视觉/无障碍回归 + 预算 + WebView 基线 | DTCG tokens、自研可访问原语、Playwright/pixelmatch/axe、0045 预算表、Android 10+ WebView ≥ max(109,C_qt)、低于基线阻止编辑 | 已确认（P47/P62/0045） |
| LibreOffice 基线 | `main` 稳定 / `dev` 跟随最新稳定版 | `main` 稳定、`dev` 实时跟随最新稳定版并择机合并到 `main`（0037） | 已确认（P36/0037） |
| 无障碍目标/架构 | 公共采购合规 | WCAG 2.1 AA 50 条 + EN 301 549 自评/ACR；Canvas+语义镜像；A11y Lead；S0/S1 清零、无范围内“部分支持”；范围=软件界面/编辑能力（0042） | 已确认（P43/0042） |
| 扩展宿主 | 独立进程/沙箱 + manifest 运行时强制 | Wasm-in-worker（Wasmtime/Android WasmEdge）+ manifest/权限 broker + 审计 + 可选签名；v1 离线侧载/默认禁用白名单；无市场（0044） | 已确认（P40/P44/0044） |
| 客户端 Web UI 与 Server | 本地打包无外部依赖 + 可选 Server 协作 | 本地资源全部打包、离线可编辑；Server 只用于云协作/API | 已确认（P17） |
| 移动端功能覆盖 | Android 与桌面核心一致 | 同核心完整功能，仅 OS 集成按平台不同 | 已确认（P33） |
| UI 调研第三轮 | 预发行版测试 / 内部测试构建 | **内部测试构建**（非预发行版，不创建 Release/不公开；邀请制、30 天 Artifact、无遥测、测试签名；0046） | 已确认（P50/0046） |
| 字体/语言资源 | 主流方案 | 仅自由许可字体；SC Sans+Serif 默认 + TC/JP/KR 可选语言包；统一替换表；缺失字体横幅；PDF 按 fsType 嵌入；输入法不捆绑（0050） | 已确认（P67/0050） |

## 8. 主要风险

| 风险 | 影响 | 应对 |
|---|---|---|
| 客户端本地 LOK 构建矩阵（Linux/Windows/Android） | 极高 | 所有编译走 GitHub CI；固定版本；评估 CI 构建时长/缓存/交叉编译依赖 |
| 客户端完整 Office 功能覆盖与跨平台一致性 | 极高 | 功能清单化；按阶段验收；评估 Android 与桌面功能对齐成本 |
| 完整客户端带来更多第三方组件/字体/字典 | 中高 | 资产清单+许可证审计；只打包可再分发字体/字典并附许可 |
| 客户端 Web UI 误引入外链/CDN/Server 依赖 | 中 | 构建产物离线检查、禁止远程资源；客户端资源本地打包完整 |
| 移动端/Windows 包体、内存、启动与 WebView 碎片化 | 高 | 0045 预算表（APK 上限 160MB 等，实测后只收紧）、APK 按 ABI 拆分、APK 默认仅 SC CJK + TC/JP/KR 可选语言包；0048 运行时矩阵 `C_qt` 硬下限、能力探测、低于基线阻止编辑；CI 自动化与固定参考设备验收 |
| LGPL 自研/LO MPL/LGPL/Qt 合规（APK/Qt 打包） | 高 | 按 0040 自研 LGPL-3.0-or-later、Nextcloud 插件独立 AGPL、依赖白名单/SBOM/许可证扫描、DCO 1.1；动态链接/可替换重链接说明、源码提供；发布前人工复核（社团模式不设企业法务）；不声称零风险 |
| 离线/WebDAV 同步冲突处理 | 高 | 默认询问用户并提供多选项；默认取消/搁置直到用户解决；避免按修改时间默认推荐/默认覆盖/静默合并；冲突状态持久化 |
| 云协作与云存储边界混淆 | 中 | 明确 WebDAV 仅存储/同步；云协作必须连 Server 平台才能编辑；UI/协议中区分入口 |
| 服务端直接访问的认证/权限/安全 | 中高 | 直接访问入口需认证、权限、TLS、限流；与 Nextcloud 集成路径隔离 |
| Nextcloud 连接器兼容性与维护 | 中高 | 明确目标 Nextcloud 版本；独立仓库 AGPLv3+；不复制 richdocuments；集成测试 |
| 独立用户账户与 Nextcloud 账号关联/合并 | 中 | 连接器自动注册 + 关联独立账户；明确关联键、冲突/解绑、迁移流程 |
| 协作/多 view 适配复杂度 | 高 | 版本 1 早期验证单 Kit 多 view + View API；避免 CRDT 主线 |
| 云协作断线只读锁定 | 中 | 断线后禁止编辑、保留只读查看；由 Host/Web 组件在 View API 断开时强制锁定，重连后恢复编辑 |
| LOK ABI 跨版本不稳定 | 中高 | 锁定版本、回归测试、保持 core 补丁极小 |
| 中文 IME/剪贴板与虚拟键盘 | 中高 | F8 隐藏输入代理（`compositionend` 一次提交）、Host/浏览器剪贴板 MIME 桥接、`visualViewport` + Host 键盘高度；旧 WebView 用 Host 原生输入桥回退；真机软/硬键盘验收 |
| tile 渲染延迟与带宽 | 中 | 视口级 tile 缓存、压缩、区域失效、预热池 |
| 文档内容无障碍/语义镜像与 LOK a11y 树 | 高 | 0042：Canvas+语义镜像双表示、View API `a11y` 能力、`XAccessible*` 早期 spike、A11y Lead 否决权、WCAG 50 条追踪、人工 Orca/NVDA/TalkBack 审计、ACR/EN 301 549 自评；S0/S1 清零且范围内无“部分支持” |
| Web/原生桥接与服务端认证安全 | 高 | 客户端：loopback 网关一次性 bootstrap/Origin/token、类型化白名单桥接、CSP；服务端 0049：双会话（顶级 Cookie+CSRF / iframe 内存 Bearer，不依赖第三方 Cookie）、一次性票据、WS 票据+逐消息鉴权、CSP/`frame-ancestors` 精确白名单、ASVS L2 + ZAP/Trivy/gitleaks 门禁；不声称零风险 |
| 桌面/Android Host 双实现维护 | 中 | 两套 UI 共享核心/权限/能力，仅 UI 不同；Host 能力接口抽象一致，按平台分别实现 |
| 客户端云同步边界 | 中 | 明确同步组件与 Web UI、服务端 WOPI/存储职责；避免与编辑会话冲突 |
| AGPL 污染 | 高 | 禁止复制 ONLYOFFICE/Nextcloud 代码；依赖白名单与 CI 扫描 |
| 第三方专利（WOPI、编解码器等） | 中 | 核实 OSP 覆盖范围；禁用高风险媒体编解码器；按市场评估 |
| 商标与素材 | 中 | 独立品牌；不使用 LO/ONLYOFFICE/Collabora/Nextcloud 图标；保留许可文件 |
| AI 数据与隐私 | 中 | 用户密钥、最小化日志、用户同意、本地端点选项 |
| 服务端资源与安全 | 中高 | 每文档 Kit 资源上限、沙箱、非 root、禁网、崩溃恢复/自动保存 |
| PDF 混合路线实现/保真/许可 | 高 | 0041：混合路线 C + 4 周 GitHub CI 时间盒 spike（W1–W4 通过阈值）；对象级验收边界、原地保存保真阈值、备选 C-lite/退回 Draw/缺口用户确认延后；拒绝 MuPDF/Ghostscript/商业 SDK；QPDF/PDFium/Tesseract/OpenSSL 许可审计与 SBOM；spike 超期不自动延期 |
| 扩展沙箱/越权/供应链 | 高 | 0044：Wasm-in-worker + 无 WASI + OS 外层沙箱 + broker 逐次权限校验 + manifest/签名/审计/资源限制；服务端默认拒绝未签名包；恶意测试扩展与 fuzz 进 CI；v1 无市场/任意 UI/原生代码扩展 |
| 字体/语言资源许可与包体 | 中高 | 0050：只打包自由许可字体与词典（剔 GPL-only）、`fonts/manifest.json` 锁定哈希/许可/fsType、OFL 合规/Notice、PDF fsType 嵌入、缺字体横幅、APK 默认 SC + 可选 TC/JP/KR 语言包、CI 字体/语言矩阵与缺字检测；OpenSymbol 按 LO tag 核实 |
| 前端框架/运行时兼容与测试矩阵 | 中高 | 0048：共享 core + 两套壳（不做微前端）、React/React Aria/XState、CSS Modules、依赖白名单；0045 运行时锁定与 CI Playwright/Qt WebEngine/Android 模拟器+真机；Safari 不支持页；ES2022 基线 |
| 视觉回归/无障碍回归/预算执行成本 | 中 | 0045：GitHub CI 分层（PR 快速 Chromium 关键页+组件 axe/截图、夜间 Firefox/最低 Chromium/Qt/Android、候选前人工读屏/键盘/缩放/高对比）；固定 CI 生成基线、显式批准、阈值内人工复核；性能先相对退化（>10% 预警/>20% 阻断）绝对限固定设备验收 |
| 能力登记表/LO 补丁漂移 | 中高 | 0047：能力登记表作为发布门禁、证据/测试/责任人/基线/补丁链接 CI 检查、v1 无 `未验证`；U/A/P/R 策略与补丁规模门槛、上游优先、spike 时间盒；clean-room |
| “零法律风险”预期 | — | 文档中明确不可保证，以风险管理和许可证/合规审查替代 |

## 9. 下一步（架构准备与实现推进）

当前未解决冲突和全部待细化事项统一维护在 [open-issues.md](open-issues.md)。实现级架构边界、差距清单、开放确认项与分阶段路线统一见 [docs/architecture/README.md](../../docs/architecture/README.md)、[decisions.md](../../docs/architecture/decisions.md)、[baseline-audit.md](../../docs/architecture/baseline-audit.md)、[roadmap.md](../../docs/architecture/roadmap.md)。

- **当前状态**：`start` 分支已实现 TypeScript 协议/UI/安全骨架与合成参考引擎（`DocData`/`DocSession`）；真实 LOK、Qt/Android Host、PDF 手术层、真实 Wasm 扩展运行时与原生打包尚未接入。架构审查识别 8 项 P0 / 6 项 P1 缺口，见 [baseline-audit.md](../../docs/architecture/baseline-audit.md)。
- **需确认的架构决策（docs/architecture/decisions.md，待用户确认）**：LOK 为生产文档唯一权威（TS core 降为协议/UI/测试参考引擎）；多实例共享状态后端选型；共享 Kit 上每用户 undo 的事务日志/补偿策略；PDF 手术层独立 worker 边界；a11y 数据源 LOK `XAccessible*`/模型提取 go-no-go；`start` 原型分支治理；扩展运行时 Wasmtime/WasmEdge 基线。
- **下一步优先级**：确认上述决策 → 提交 lockfile + CI 可复现/SBOM/许可证/敏感信息门禁 → 引擎契约与假引擎适配层 + 一致性 runner + View API 客户端/IME/乐观回滚修复 → 并行启动 LOK CI 构建与 `LokEngineAdapter` 骨架 → `font-substitution.json` 单一来源与能力登记表诚实化 → 排期 a11y 与 PDF 时间盒 spike；详细验收见 [roadmap.md](../../docs/architecture/roadmap.md) 阶段 0–5。

- **当前未决冲突：0 项**。2026-12-30 用户已确认全部推荐方案：E2/E3/E4/E9/E11/E12/E13/F1/F13 + F3 服务端/F5（0040–0050）；E11 许可证按用户选择定为 **LGPL-3.0-or-later**；原未决 E/F 全部关闭（历史记录保留在 [open-issues.md](open-issues.md) 与 [decisions/0039](decisions/0039-unified-v1-and-confirmations.md) 后的 0040–0050）。
- **许可与自由（0040）**：自研客户端/共享前端/服务端/扩展 SDK 为 LGPL-3.0-or-later；Nextcloud 插件独立仓库 AGPL-3.0-or-later；LO 上游 MPL-2.0/LGPL-3.0+；文档 CC BY-SA 4.0；DCO 1.1（无 CLA）；发布提供源码/构建配方/SBOM/NOTICE/可复现构建；公开仓库/F-Droid 前置技术清单进 open-issues 待细化（不是未决冲突）。
- **版本划分与发布门槛（0034/0039）**：计划仅分**版本 1** 与**未来版本**；**M0–M4 里程碑编号已废弃**，所有工作统一属于版本 1、按依赖推进；所有未明确推给未来的计划完成前，**不发布版本 1 发行版或预发行版**；UI 第三轮为**内部测试构建**（0046，不创建 Release/不公开/无遥测/邀请制/30 天 Artifact），不属于发布。
- **已确认的关键架构/基线（0041–0050）**：
  - **PDF（0041/E2）**：混合路线 C（LO Draw/LOK + QPDF/PDFium/Tesseract/OpenSSL 手术层），4 周 GitHub CI 时间盒 spike，对象级编辑/页面/批注/AcroForm/AES-256/基本签名/本地 OCR/原地保真阈值；拒 MuPDF/Ghostscript/专有 SDK；缺口不得静默缺失，需用户确认延期/调整。
  - **无障碍（0042/E3）**：WCAG 2.1 AA 50 条 + EN 301 549 自评/ACR；Canvas+语义镜像、对 AT 可见输入代理、View API `a11y` 能力；A11y Lead 否决权；S0/S1 清零且范围内无“部分支持”；范围=软件 UI/编辑能力。
  - **View API v0（0043/E4）**：单一 WSS 多路复用 + HTTPS；JSON 控制 + 二进制帧（v0 PNG）；票据/能力协商/语义输入 txn 幂等确认/每用户 undo-redo/tile-rev/重连重放；schema + 回放/契约/fuzz 套件；本地 Host 网关与远端服务端同契约。
  - **扩展（0044/E9）**：离线安装/默认禁用/显式授权；Wasm-in-worker（Wasmtime/Android WasmEdge）+ 无 WASI + OS 沙箱 + broker；`.tfoext`/manifest/权限白名单/签名/审计；服务端默认拒未签名；无市场/任意 UI/原生代码扩展；参考扩展 + 恶意测试扩展。
  - **设计/质量/预算（0045/E12）**：DTCG tokens 单一来源、自研可访问原语、Playwright+pixelmatch+axe 回归、固定基线/显式批准、包体/内存/启动/输入延迟预算、Android 10+ WebView ≥ max(109,`C_qt`)、低于基线阻止编辑。
  - **内部测试构建（0046/E13）**：手动 `workflow_dispatch`、commit SHA 命名、邀请制、30 天 Artifact、无遥测、免责声明、FOSS 权利仍适用、Android 测试签名密钥（发布密钥不进 CI）。
  - **能力登记表/补丁策略（0047/F1）**：机器可读能力矩阵作为发布门禁，七档状态+证据/测试/责任人/LO 基线/补丁链接；v1 范围内无 `未验证`；U/A/P/R 补丁策略与 spike 时间盒；clean-room。
  - **前端架构/运行时（0048/F13）**：不做微前端；共享纯 TS core + platform 适配器 + 单一自适应 UI `ui-desktop`（自动检测桌面/手机，已取代双壳层/双入口）；React+TS+React Aria（Apache-2.0）+XState+CSS Modules；运行时矩阵 `C_qt` 硬下限、max(109,`C_qt`)、Chrome/Edge 当前+前版、Firefox 当前+ESR、Safari 不支持页。
  - **F3 服务端安全（0049）**：顶级 Cookie+CSRF / Nextcloud iframe 一次性票据→标签页内存 Bearer 双会话；不依赖第三方 Cookie；iframe 刷新重新引导 + 新标签页打开；WS 票据+Origin+逐消息鉴权；CSP/`frame-ancestors` 精确白名单；ASVS L2 + ZAP/Trivy/gitleaks/Semgrep CI。
  - **字体/语言（0050/F5）**：仅自由许可字体；Liberation/Carlito/Caladea/DejaVu/OpenSymbol/Noto CJK SC Sans+Serif/Noto 其他脚本/STIX Two Math/Noto 单色 Emoji；APK 默认 SC + TC/JP/KR 可选语言包；统一替换表、缺字体横幅、PDF fsType 嵌入、输入法不捆绑。
  - **F7/F2/F4/F6/F8/F9–F12**：见 0038/0039（每用户 undo、FAL/SAF、Storage Provider/Lock Manager、WOPI 身份、输入代理；Windows 早期 CI 冒烟；F-Droid 未签名 CI+离线签名；社团模式不设企业法务）。
- **优先启动的版本 1 技术工作（依赖顺序，仍仅规划）**：F1 能力登记表与 P0 缺口审计（0047）、View API v0 schema/一致性套件与单文档本地+服务端多 view 验证（0043）、PDF 4 周时间盒 spike（0041）、无障碍语义镜像/`XAccessible*` 早期 spike 与工程（0042）、F2 多 view/undo、设计 tokens/组件/WebView 启动保护/CI 回归骨架（0045）、字体清单与替换表（0050）、许可证文件/DCO/SBOM/依赖白名单（0040）、扩展宿主 MVP（0044）。
- **近期 UI 流程**：按 0035/0046，先出初版图片调研 → 修改图片 → 重复一次 → 第三轮内部测试构建；视觉/无障碍/预算门禁按 0045/0042 同步建立；WebDAV 状态颜色采样卡在开发将完成、汇总各组件状态信息后统一制作确认（0032/0045）。
- **未来/搁置**：S7 macOS/iOS/Safari（v1 Safari 仅不支持页）；S10 LaTeX（未来功能，不在版本 1，具体范围待定）；CRDT 完整支持（0033：v1 仅预留接口，下一大版本且至少 5 人提交相关 issue/PR 后规划）。
- **待细化（非冲突、执行项）**：统一见 [open-issues.md](open-issues.md) 第二节（构建矩阵/缓存、PDF spike 执行细节、A11y 50 条追踪与 ACR 文本、扩展 SDK/Android Wasm 包体、字体词典逐项审计/语言包 UI、性能预算校准/截图基线/真机清单、服务端部署/多实例/代理配置、F-Droid 元数据与可复现配方、状态点采样卡、AI 细节等）。
- 下一步实现按 [docs/architecture/roadmap.md](../../docs/architecture/roadmap.md) 的阶段 0–5 推进；任何阶段开始前需先确认 [decisions.md](../../docs/architecture/decisions.md) 中的待确认架构项。

> 规划基线与架构准备已完成；后续实现/构建须遵守本文件已确认约束，真实 LOK/原生构建仅在 GitHub CI 执行。
