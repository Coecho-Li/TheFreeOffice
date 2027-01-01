# 冲突与待细化清单

> 本文件是**当前未解决冲突和待细化事项的唯一汇总入口**。
> 当前已确认基线见 [main.md](main.md)；单项决策见 [decisions/](decisions/)。
> 实现级架构、P0/P1 差距与分阶段路线见 [docs/architecture/README.md](../../docs/architecture/README.md)（2026-12-31 起；待确认架构项见 [decisions.md](../../docs/architecture/decisions.md)）。
> 规则：冲突解决或事项细化后，更新本文件对应状态，并同步更新 `main.md` 与 `decisions/`；已关闭项保留简短记录，不删除历史。
> **2027-01-01 更新**：单一自适应 UI（`apps/ui-desktop`，自动检测桌面/手机）已取代原双 UI/双入口方案（U-019）；下文涉及“两套 UI / 两套壳 / 双构建”的历史记录以本更新为准。

- 最后更新：2026-12-31
- 当前未决冲突：**0 项**。全部 E/F 项已关闭（详见下文及 [decisions/0040–0050](decisions/)）
- 2026-12-30 复核：用户已确认全部推荐方案；E11 许可证按用户选择定为 **LGPL-3.0-or-later**（0040）；其余 E2/E3/E4/E9/E12/E13/F1/F13 + F3 服务端/F5 分别由 0041–0050 确认
- 当前待细化：按领域分组，见第二节（均为执行项，不是待决策冲突）
- 版本划分/发布门槛：仅**版本 1** 与**未来版本**；**M0–M4 里程碑编号已废弃（0039）**，全部工作统一属于版本 1 按依赖推进；所有未推给未来的计划完成前不发布发行版或预发行版（0034）

---

## 一、当前冲突（未解决）

**无未决冲突。** 第三轮 E1–E13、第四轮 F1–F13 已全部关闭；后续实现阶段如发现新的依赖/验收/安全冲突，再在本节登记。

### 2026-12-30 确认决策索引（0040–0050）

| 编号 | 主题 | 结论摘要 | 关闭项 |
|---|---|---|---|
| 0040 | 许可证/自由 | 自研客户端/共享前端/服务端/扩展 SDK 统一 **LGPL-3.0-or-later**；Nextcloud 独立插件 **AGPL-3.0-or-later**；LO 上游保持 MPL-2.0/LGPL-3.0+；文档 CC BY-SA 4.0；DCO 1.1（无 CLA/无专有双许可）；可复现构建/SBOM/源码义务；不声称零风险 | E11、P1 |
| 0041 | PDF 路线/验收 | 混合路线 C：LO Draw/LOK + QPDF/PDFium/Tesseract/OpenSSL 手术层；4 周 GitHub CI 时间盒 spike；对象级内容编辑/页面/批注/AcroForm/AES-256/基本签名/本地 OCR/原地保真阈值；禁 MuPDF/Ghostscript/商业 SDK；缺口须用户确认不得静默缺失 | E2 |
| 0042 | 无障碍架构/门禁 | WCAG 2.1 AA 50 条 + EN 301 549 自评/ACR；Canvas + 语义镜像双表示、AT 可见输入代理、View API `a11y` 能力；A11y Lead 否决权；自动 axe/契约 + 人工 Orca/NVDA/TalkBack/键盘/缩放；S0/S1 清零且范围内无“部分支持”；范围=软件 UI/编辑能力 | E3 |
| 0043 | View API v0 | 单一 WSS 多路复用 + HTTPS；JSON 控制 + 二进制帧（v0 PNG/zlib）；票据/能力协商/语义输入 txn 幂等确认/每用户 undo-redo/tile-rev/重连重放/resync_required；本地 Host 网关与远端服务端同契约、本地 LOK IPC 私有；schema + 契约/回放/fuzz 套件；CRDT/OT 延后 | E4 |
| 0044 | 扩展宿主 MVP | 离线安装/默认禁用/显式授权；第三方扩展 Wasm-in-worker（Wasmtime/Android WasmEdge，无 WASI）+ OS 外层沙箱 + host broker；`.tfoext`+规范化 manifest；权限白名单/v1 禁止项；Ed25519/minisign 或 OpenPGP 签名；服务端默认拒未签名；审计/资源限制/参考扩展；无市场/任意 UI/原生代码扩展 | E9 |
| 0045 | 设计/回归/预算/WebView | DTCG JSON tokens 单一来源、自研可访问原语（WAI-ARIA APG）、Penpot/HTML 原型、Storybook、Playwright+pixelmatch+axe；固定 CI 基线/显式批准/阈值；包体/内存/启动/输入延迟预算表；Android 10+ WebView ≥ max(109,`C_qt`)、低于基线阻止编辑；运行时矩阵年度评审 | E12 |
| 0046 | 内部测试构建 | 第三轮 UI 调研为**内部测试构建**（非预发行版/不创建 Release/不用 v1 语义版本/alpha/beta/RC）；手动 `workflow_dispatch`、commit SHA 命名、邀请制、Artifact 30 天（短期 14 天）、无遥测、免责声明；FOSS 源码/许可权利仍适用；Android 独立测试签名密钥（发布密钥不进 CI） | E13 |
| 0047 | 能力登记表/补丁策略 | 机器可读能力矩阵作为 v1 功能验收/发布门禁；七档状态（可用/可适配/仅需 UI-Host/需核心补丁/缺失/未验证/版本外）；“可用”须状态可读+自动化证据；维护者+四应用负责人；CI 字段/证据/基线检查；v1 无 `未验证`；U/A/P/R 补丁策略与 spike 时间盒；clean-room | F1 |
| 0048 | 前端共享内核/技术栈/运行时 | 不做微前端；单 workspace/Vite 单入口构建；共享纯 TS `core` + `platform` 适配器 + `input-proxy`/`doc-surface`/`a11y-mirror`；单一自适应 UI `ui-desktop`（自动检测桌面/手机，已取代双壳层/双入口）；React+TS+React Aria（Apache-2.0）+XState（MIT）+CSS Modules/自定义属性；FormatJS/ICU；运行时矩阵 `C_qt` 硬下限、Android WebView ≥ max(109,`C_qt`)、Chrome/Edge 当前+前版、Firefox 当前+ESR、Safari 不支持页；ES2022；虚拟键盘 `visualViewport`+Host 高度 | F13 |
| 0049 | F3 服务端认证/安全 | 双会话：顶级同源 Cookie（HttpOnly+Secure+SameSite=Lax）+CSRF 同步器 token+Origin；Nextcloud iframe 一次性 View 票据（60s/单次/绑定账号文件权限连接器 UUID/WOPI token）放 URL fragment → 标签页内存短期 Bearer（15–30min、Authorization 头、不落存储、只接受 Bearer）；iframe 刷新由 Nextcloud 重新引导 + 新标签页打开；WS 一次性票据+Origin+逐消息鉴权；CSP/`frame-ancestors` 精确白名单/默认无 CORS；Argon2id/限流/审计/密钥 `kid` 轮换/可信代理/多实例；ASVS L2 + Playwright/ZAP/Trivy/gitleaks/Semgrep（仅 CI 工具） | F3 服务端 |
| 0050 | 字体/语言资源 | 仅自由许可字体；Liberation/Carlito/Caladea/DejaVu/OpenSymbol/Noto CJK SC Sans+Serif/Noto 其他脚本/STIX Two Math/Noto 单色 Emoji/OFL UI webfont；**APK 默认内置 SC Sans+Serif（约 80MB），TC/JP/KR 为可选语言包**；彩色 emoji 不随包；`font-substitution.json` 统一替换表；缺字体非阻塞横幅/默认保留原字体名/新文档默认 Carlito+Caladea；PDF 按 fsType 嵌入；`fonts/manifest.json` 锁定哈希/许可；词典只收自由兼容许可；输入法不捆绑；CI 字体/语言矩阵与缺字检测 | F5 |

### 第三轮 E1–E13 关闭记录

| 编号 | 原问题 | 处理结果 |
|---|---|---|
| E1 | 里程碑依赖倒置 | **关闭（0039）**：M* 废弃，所有工作统一版本 1、按依赖顺序推进 |
| E2 | PDF 完整编辑路线未定/无 spike | **关闭（0041）**：混合路线 C + 4 周时间盒 spike + 对象级验收边界与失败处理 |
| E3 | WCAG AA 缺架构/负责人/验收 | **关闭（0042）**：语义镜像/View API `a11y`/A11y Lead/50 条追踪/ACR/EN 301 549/S0-S1 门禁 |
| E4 | View API 未定义阻塞全端 | **关闭（0043）**：View API v0 基线 + schema/一致性套件 + 冻结流程 |
| E5 | UI 美观缺设计系统/评审 | **已确认（0035/0045/0046）**：图片调研迭代流程 + DTCG tokens/自研原语/视觉回归；第三轮为内部测试构建 |
| E6 | tmpCI 多方案缺计划/runner 成本 | **成本已确认 0（0035）**；tmpCI 清单/成功标准/时间盒/runner 资源限制留待细化 |
| E7 | WebDAV 状态机/状态语义 | **方向已确认（0035/0045）**：Syncthing（MPL-2.0）状态/冲突模型 + rclone（MIT）传输思路；先定语义枚举，颜色采样卡后定；补全图标/形状/文字/ARIA |
| E8 | 云协作缓存/更改前状态/WS 语义 | **已确认（0036）**：事务粒度、`rev N-1` 快照（默认最近 20/≥24h 可配置）、WS 轻量状态、客户端只读快照缓存、浏览器服务端快照/PDF |
| E9 | 扩展机制缺可执行规范 | **关闭（0044）**：Wasm-in-worker + manifest/权限 broker + 审计 + 签名 + 参考扩展/恶意测试扩展；v1 无市场 |
| E10 | M3 过载 | **关闭（0039）**：不视作冲突，全部属版本 1；内部可拆子任务但不做版本分期 |
| E11 | 社区/F-Droid 依赖公开许可/贡献流程；P1 待定 | **关闭（0040）**：LGPL-3.0-or-later + DCO 1.1/无 CLA + 可复现构建/SBOM；公开仓库/F-Droid 技术与元数据清单转入第二节待细化（非冲突） |
| E12 | UI/无障碍/体积预算/WebView 缺基线 | **关闭（0045）**：tokens/回归/预算/WebView 基线/年度评审 |
| E13 | UI 第三轮“预发行版测试” vs 0034 | **关闭（0046）**：定义为内部测试构建（非预发行版，不创建 Release/不公开/无遥测，FOSS 权利仍适用） |

### 第四轮 F1–F13 关闭记录

| 编号 | 原问题 | 处理结果 |
|---|---|---|
| F1 | Office 功能矩阵与 LOK/UNO 能力缺口未审计 | **关闭（0047）**：能力登记表为发布门禁 + U/A/P/R 补丁策略 + spike 规则 + CI 证据检查 |
| F2 | 多用户 undo/redo/选区/修订归属 | **已确认（0039）**：每用户独立 undo/redo、光标/选区为视图态、评论/修订绑定账号；LOK 多 view spike 执行项 |
| F3 | 客户端加载/本地网关/服务端认证安全 | **关闭（0039/0049）**：客户端 loopback 网关/类型化桥接；服务端双会话（顶级 Cookie+CSRF / iframe 内存 Bearer）/票据/CSP/ASVS 安全测试 |
| F4 | Android SAF 与独立本地 LOK 访问冲突 | **已确认（0039）**：Host 统一 FAL + DocumentRef；SAF 缓存副本编辑并原子写回、失败保留缓存 |
| F5 | 字体/语言资源与跨端排版一致性 | **关闭（0050）**：自由字体清单/替换表/缺失字体 UX/PDF fsType 嵌入/许可清单/SBOM/CI 矩阵；APK 默认 SC + 可选 TC/JP/KR 语言包 |
| F6 | 多源存储/锁/版本语义 | **已确认（0039）**：统一 Storage Provider 接口 + DocumentRef + 统一 Lock Manager |
| F7 | WOPI/Nextcloud 身份/会话引导 | **已确认（0039/0049）**：clean-room、Nextcloud 关联账号 + WOPI access_token→一次性 View 票据→iframe 内存 Bearer（或顶级 Cookie 模式） |
| F8 | IME/剪贴板/触摸键盘/无障碍焦点 | **已确认（0039/0042/0048）**：隐藏输入代理（对 AT 可见，`compositionend` 一次提交）、多 MIME 剪贴板、WCAG 语义镜像/焦点；移动虚拟键盘硬要求（visualViewport+Host 高度、真机验收） |
| F9 | Windows 后期交付缺持续验证 | **已确认（0038/0039）**：早期持续 CI 冒烟、Host 平台抽象、文件/打印/安装包样例提前 |
| F10 | F-Droid 可复现构建/签名/打包 | **流程已确认（0038/0040/0046）**：CI 只出未签名 APK/按 ABI 拆分，已有发布源由维护者离线用发布密钥签名上传；测试构建用独立测试密钥；官方 F-Droid 重建签名；密钥不进 CI |
| F11 | LO 基线“跟随最新稳定版”与可复现冲突 | **已确认（0037）**：`main` 稳定/可复现，`dev` 实时跟随最新稳定版并择机合并到 `main`；发布从 `main` 产出 |
| F12 | 发布外部/法务/运维前置未排期 | **关闭/不设企业法务（0038）**：社团/社区模式；仅保留技术发布项（签名密钥/SBOM/许可证/NOTICE/简单隐私说明/原生包格式/安全披露）进待细化 |
| F13 | 两套 UI 共享内核与 Web 运行时矩阵 | **关闭（0048）**：共享纯 TS core + platform 适配器 + 单一自适应 UI（已取代双壳层），不做微前端；React+TS+React Aria/XState；运行时矩阵 `C_qt` 硬下限 + Android max(109,`C_qt`) + Chrome/Edge/Firefox 窗口 + Safari 不支持页 |

### 已确认/关闭的暂缓项（2026-12-30 细化）

- **D1/P5**：tmpCI 同时测试多种方案再定构建配方；runner 用 GitHub 托管大规格 runner（0031）。
- **D6/S2**：客户端 Web UI 统一走 Host 本地网关，Host 网关代理远端 Server 新 View API；Server token 只在 Host；浏览器同源连接（0029/0031）。
- **D11/S3**：仓库布局已确认（主仓库汇总 + 其他各编译各的 + 带参数 `workflow_dispatch`，0028）；自研许可证由 0040 定为 LGPL-3.0-or-later，Nextcloud 插件 AGPL 独立仓库。
- **Nextcloud 关联键已确认**：连接器实例 UUID + Nextcloud 用户 UID（唯一即可，一实例多域名无影响）。

---

## 二、待细化事项（按领域；均为执行项，非未决冲突）

### 1. 许可证、自由、合规与发布

- **已定（0040）**：自研客户端/共享前端/服务端/扩展 SDK = LGPL-3.0-or-later；Nextcloud 独立插件 = AGPL-3.0-or-later；LO 上游文件保持 MPL-2.0/LGPL-3.0+；协议规范/设计文档 CC BY-SA 4.0；文档/测试数据 CC BY-SA 4.0 或 CC0/自制合成；图标/素材 CC BY-SA 4.0 或 LGPL-3.0-or-later；字体/语言资源按 0050。DCO 1.1 + Signed-off-by，inbound=outbound，不使用 CLA/版权转让，不设专有双许可。
- 待落地的文件/流程：根 LICENSE、分目录许可说明、CONTRIBUTING、SECURITY、CODE_OF_CONDUCT、issue/PR 模板、SPDX 文件头与 DCO 检查、NOTICE/THIRD_PARTY、SBOM（SPDX/CycloneDX）生成与 CI、依赖白名单/许可证扫描（禁 AGPL/不兼容 GPL/专有 SDK/字体/编解码器/遥测）、clean-room 记录、商标/品牌基本检查、简单隐私说明。
- 发布义务：对应源码/tag、构建脚本、工具链/依赖锁定、可复现构建说明；MPL 修改文件公开；Qt 动态库可替换/重链接说明；Android APK 重建/重链接说明；不阻止用户修改/重装/重签名。
- F-Droid/公开仓库前置：源码 tarball、`fdroiddata` 元数据、无 GMS/Firebase/跟踪/广告、原生 `.so` 从源码构建；官方 F-Droid 重建签名；已有发布源维护者离线签名（F10）；CI 未签名 APK 与离线签名流程文档；内部测试构建使用独立测试签名密钥（0046）。
- 组件许可审计执行：PDF 组件（QPDF/PDFium 逐项 third_party/Tesseract+tessdata/OpenSSL/pdf.js/pdf-lib）许可与 SBOM；LO 自带/进程边界组件（含 poppler 如存在）单独登记义务，不进自研链接闭包；字体逐项（OpenSymbol 按所选 LO tag 核实许可，不用 GPL 版本；OFL/RFN/fsType）；词典/断词/同义词只收自由兼容许可、逐项剔除 GPL-only；图标/素材（Lucide ISC/Tabler MIT/自绘记录）。
- 发布技术项：Windows 代码签名/未签名提示与 SmartScreen 说明、原生包格式与脚本、签名密钥托管/轮换、安全披露渠道、SBOM 发布、版本发布流程与回滚。
- 不设法律主体/企业法务流程（F12 社团模式）；不声称“零法律风险”。

### 2. 引擎、构建与能力审计

- tmpCI：多方案清单/成功标准/时间盒与 GitHub 大规格 runner 资源限制（E6 成本已确认 0）；LO core/LOK Linux/Android/Windows 构建矩阵、缓存、交叉编译/NDK/工具链锁定、产物下载与回归测试；所有编译/测试走 GitHub CI。
- LO 基线：具体起始稳定版本、升级窗口、回归流程、补丁重放成本（0037 策略已定：`main` 稳定/`dev` 跟随最新稳定版并择机合并）。
- 精简模块范围：Writer/Calc/Impress/PDF 与客户端完整功能所需模块。
- **F1 能力登记表执行**：schema/工具/初版数据；解析 LO IDL/`.xhp`/SDI/LOK 头文件生成 dispatch/UNO/LOK 对照；headless LOK 探测 + Python UNO 桥 + 固定样例执行/读状态/保存重开；P0 并行验证（a11y 树、多 view/undo F2、PDF、剪贴板/IME、命令状态/事件/对话框）；U/A/P/R 选择、负责人、上游 issue、补丁规模评估；CI 字段/证据/基线差异检查；v1 目标无 `未验证`。
- **PDF 路线 C spike 执行（0041，4 周时间盒）**：独立语料库（文本/CJK/子集字体/扫描/表单/注释/加密/签名/图层/附件/书签/标签/大文件/畸形样本，自主制作或清晰许可）；W1 能力/许可盘点与 CI 构建；W2 LO Draw 内容编辑/保存保真/View API 映射；W3 QPDF/PDFium 页面/注释/AcroForm/加密/签名拼接；W4 集成/三端构建/路线决策；阈值校准（OCR 准确率、未改页 150dpi 差异 ≤0.1% 且 SSIM ≥0.995、PDF 基础依赖 ≤25MB/端、OCR 语言包单列）；缺口须用户确认，不得静默缺失或自动延期；备选 C-lite/纯 Draw/缺口延后按 0041 第 4 节交用户决定。
- 旧格式（.doc/.xls/.ppt）支持程度/损坏检查/验收样例；ODF/OOXML 往返保真测试样例。
- 本地 LOK 的 Windows/Android 构建/打包细节（ABI、最小 API 29、NDK、交叉编译、签名测试）；Android Wasm 运行时嵌入与包体 spike（Wasmtime/WasmEdge，0044 待细化）。

### 3. 协议、服务端与云协作

- **View API v0 执行/冻结（0043）**：`spec/` 文档 + JSON Schema + 二进制帧 IDL；帧头字段/错误码/命令命名空间/能力表细稿；`conformance/` 场景用例、期望事件轨迹、确定性 mock 服务与 NDJSON/二进制回放；双 View 编辑/各用户 undo/断线只读/重连补发去重/resync/权限撤销/票据过期/限流/慢客户端背压/IME 顺序/多标签；fuzz/属性测试；冻结评审在单文档 Writer 本地闭环 + 服务端多 View spike 跑通后、UI 开发前进行；破坏性变更须用户/项目负责人确认。
- 本地 LOK IPC 私有实现细节（桌面 UDS/命名管道、Android Binder/AIDL/local socket、帧头复用但非公开协议）；Host 本地网关端口/bootstrap 票据/Origin/loopback 配置与崩溃重连。
- F2 多 view/每用户 undo/光标选区/作者身份的 LOK spike；服务端权威 Kit 输入串行、广播粒度、tile 缓存；保存策略（自动保存/退出保存/WOPI 回写/版本冲突/锁）；修订链/快照具体格式、保留清理、加密存储（0036：默认最近 20/≥24h 可配置）；断线只读锁定与重连恢复细节；资源限制/沙箱（每 Kit 内存/CPU、非 root、seccomp/namespace、禁网、禁宏）；崩溃恢复/自动保存/会话磁盘或对象存储。
- 账户/认证执行细节：初始管理员、权限模型（拥有者/编辑者/只读）、会话/Token 过期与撤销列表、PAT 作用域/最后使用、OIDC 提供商配置/声明映射/回调白名单、Nextcloud 自动注册触发/解绑/冲突/迁移、实例 UUID 备份恢复/克隆冲突检测或轮换；F3 服务端实现细稿：Cookie Path/CSRF 绑定、票据 60s/15–30min 续期参数、iframe 消息与“在新标签页打开”UI、连接器注册表 `frame-ancestors`、WS 子协议/首帧格式、CSP hash/nonce 构建、限流阈值、审计保留期、`kid` 轮换流程、Caddy/nginx 示例与公共 URL 配置、多实例共享存储/票据原子消费/WS 路由、ZAP 完整扫描策略。
- 直接访问：内置 WebDAV 路径/认证/配额；直连 View API 入口/端口/TLS/权限/限流；HTTP API/文件管理 UI 不在 v1 最小入口。
- Nextcloud/WOPI：目标版本支持矩阵与插件维护；WOPI CheckFileInfo/GetFile/PutFile/Lock/Unlock/RefreshLock 冲突/断线恢复；回调通知与 WOPI token 绑定/失效联动；独立 AGPL 插件仓库发布/CI。
- 服务端扩展：按用户隔离 worker、路由 `/ext/<id>/*`、只读钩子/事件、声明式设置、管理员签名/放行策略与告警、审计存储权限（0044 细化）。

### 4. 客户端、UI、本地 IPC 与质量

- Host ↔ Web UI 桥接能力 API 最小集合（打开/保存/文件选择/最近文件/凭据/剪贴板/打印/通知/同步状态/键盘高度/引擎版本）与浏览器降级；本地网关 token/端口/Origin 校验、Android WebView loopback 配置；Host 本地 LOK 生命周期/前台服务/后台回收。
- **WebDAV 同步（Host 内置模块）**：凭据存储、同步单位/缓存/离线队列/重试、打开中文件协调、journal/持久化、状态语义枚举与上报协议（Syncthing/rclone 方向）；P14 冲突对话框选项/文案、默认值可配置（初始询问；默认焦点“搁置问题/回到上一级”）、冲突副本命名与位置、未解决状态重启恢复；**状态点采样卡**待开发将完成、汇总各组件状态信息后统一制作（绿/蓝=正常，其他颜色映射问题类型，含浅/深背景、对比度、图标/形状/文字/ARIA，不只靠颜色；0032/0045）。
- 评论/修订 UI/数据一致性与版本追踪；本地/云协作切换；客户端 Server 认证/离线排队/重连策略。
- **F3/F4/F8 执行**：本地网关安全与类型化桥接；FAL/DocumentRef 与 Android SAF 缓存副本原子写回；隐藏输入代理、IME 组合事件、剪贴板多 MIME、触摸/虚拟键盘（`visualViewport`+Host 键盘高度、旋转/分屏、候选栏/完成键、软硬件键盘切换、旧 WebView Host 原生输入桥回退）真机验收。
- **无障碍执行（0042）**：WCAG 2.1 AA 50 条追踪矩阵（准则→界面/文档类型→步骤→预期→方法→证据，不适用写理由）；View API `a11y` schema/快照/增量/范围查询/稳定 ID/与 rev 同序；语义镜像窗口化/焦点不回收/Writer/Calc/Impress/PDF 角色与阅读顺序；`XAccessible*` 小时限 spike（可用则薄桥，否则模型提取并记录缺口）；人工 Orca/NVDA/TalkBack/键盘/缩放 200%-400%/减少动效/高对比测试脚本与设备；按平台 ACR（ITI VPAT）、EN 301 549 第 9–12 章自评、无障碍声明、证据归档；A11y Lead 独立预算/缺陷清单；S0/S1（数据丢失、焦点陷阱、核心任务不可完成/A/AA 失败）清零流程。
- **设计/质量/预算执行（0045/0048）**：DTCG tokens 分层（原始/语义/组件）、4px 网格、浅深/系统高对比、4.5:1/3:1 对比度单测、44×44 点击目标；自研无样式可访问原语 + 状态 + 键盘行为、Storybook（关闭遥测）；Penpot/HTML 原型、UI 三轮调研（0035/0046）；Playwright+pixelmatch 截图阈值（色差 0.1、组件 0.05%/100px、整页 0.2%/500px）、axe `wcag2a`/`wcag2aa`、固定 CI 基线/显式批准/遮罩动态区、Qt WebEngine Linux Xvfb/Windows、Android 模拟器+真机键盘；`runtime-matrix.json` 锁定 `C_qt`/最低版本/字体哈希、browserlist/静态语法检查、启动握手与能力不足页、低于基线阻止编辑；预算首轮最小 UI 单元实测校准后只收紧、共享 runner 5 次取中位数/p95、相对退化 >10% 预警/>20% 阻断、固定参考设备/候选发布绝对硬限；性能采集 PSS/私有工作集/RSS/Android meminfo/Performance API，无遥测。
- **F13 前端架构落地**：workspace/包边界、core 纯 TS 无 DOM、platform 适配器同一 `PlatformPort`、命令注册表与 `{enabled, reason}`（core 计算，Host/View API 权威）、路由 ID 参数共享、单一自适应 UI 视图不重复业务/权限、`input-proxy` 每文档视图单挂载、`a11y-mirror` 由 core 语义树生成；React+TS+React Aria、XState（连接/同步/只读状态机）、`useSyncExternalStore`、CSS Modules（无运行时 CSS-in-JS）、FormatJS/ICU、Vite/Rollup/esbuild、Vitest/Playwright/axe-core；客户端运行时依赖白名单与 SBOM；Canvas 多 tile/Canvas2D 必需/OffscreenCanvas/WebGL/WebP 可选回退；WebSocket `ArrayBuffer` 必需、无 base64 降级；存储以 Host FAL/服务端为准，不用 IndexedDB/Service Worker 离线依赖，localStorage 仅偏好；Safari 不支持页。
- **F5 字体执行（0050）**：`font-substitution.json` 单一来源生成 fontconfig/Windows VCL xcu/LOK 缺失检测；字体注入私有目录不写系统目录；`fonts/manifest.json` 字段/哈希/SPDX/RFN/fsType/上游/版权/覆盖；下载/打包脚本锁定 URL+SHA-256；OFL 修改（子集/格式转换）遵守 RFN 重命名；OpenSymbol 按 LO tag 核实许可；词典/断词/同义词逐项审计（剔除 GPL-only）；默认基础语言（en+zh-CN 或按首版目标）与可选语言包页面（许可/哈希/不自动下载）；缺失字体横幅“保留原名继续/永久替换/安装指引”；新文档默认 Carlito/Caladea；PDF fsType（0x0002/0x0100/0x0200）与 FontFile/ToUnicode 校验；CI 格式×语言×场景×端矩阵（含 `.notdef`/缺字检测）；APK 默认 SC + 可选 TC/JP/KR 语言包包体校准；UI webfont 子集。
- **扩展执行（0044）**：manifest v1 schema/规范化 JSON、`.tfoext` 校验（zip 防穿越/符号链接/模块哈希/大小）、Wasm host ABI/RPC schema、broker 各权限作用域/参数/频率校验、写操作由宿主事务提交、网络代理 SSRF/IDN/DNS 重绑定/重定向校验、密钥注入不暴露明文、签名信任 UI/密钥轮换/来源变化重确认、服务端默认拒未签名+管理员放行告警、资源限制（128MiB/2s/30s/32MB/并发 2）/fuel+epoch/看门狗/惰性重启/3 次崩溃挂起、审计格式/不可写日志/权限、离线安装/升级回滚/卸载数据策略；SDK/开发者文档；参考扩展 `doc-stats`/`openai-compatible-provider`/`server-webhook` + 恶意测试扩展；负向矩阵/fuzz CI。
- F6/F7 执行：Storage Provider/DocumentRef/Lock Manager 具体接口与冲突状态；WOPI 回写/锁/版本；Nextcloud 账号关联/解绑/迁移。
- UI 调研流程（0035/0046）：初版图片 → 第一次修改图片 → 重复一次 → 第三轮内部测试构建；测试清单（桌面/手机浅深色、关键页面状态、冒烟、基础无障碍检查）；测试者邀请、反馈模板、Artifact 30 天、免责声明文案、无遥测；Android 测试签名与正式渠道切换卸载说明；Windows 未签名 SmartScreen 预告。
- **AI 细节**：Sidebar 功能范围/优先级、文档上下文提取/是否经服务端/整篇发送确认、多提供商/模型配置、Ollama 最小版本与网络策略、密钥存储 Keychain/Keystore、日志最小化、扩展 `ai.provider` 与 `secret.use` 配合。

### 5. 平台与版本 1 验收

- 平台验收细节：Linux/Android 并行，Windows 在版本 1 后期；Writer → Calc → Impress → PDF 分阶段验证；按 0027 + 0047 能力证据验收桌面/Android/服务端。
- 直接访问实现细节（WebDAV 路径/认证/配额、View API 入口/客户端/浏览器接入）、旧格式验收样例、中文 IME/剪贴板/高 DPI/触摸缩放测试方案。
- 单一自适应 UI 共享内核边界落地与能力测试（F13）；浏览器能力受限说明。
- 版本 1 发布前门禁汇总：F1 无 `未验证`、E3 S0/S1 清零且无范围内“部分支持”+ ACR/EN 301 549 自评、E12 预算硬限与视觉/无障碍回归、F3 安全门禁（ASVS L2/ZAP/Trivy/gitleaks/Semgrep）、许可/SBOM/NOTICE/源码/可复现构建、字体/PDF manifest、F-Droid 前置、所有平台包；全部完成前不发布发行版/预发行版（0034/0039）；内部测试构建（0046）不属于发布。

---

## 三、已关闭冲突（保留记录）

| 编号 | 原冲突 | 解决结果 |
|---|---|---|
| C1 | 本地 LOK 操作同步 vs 客户端不处理并行协作 | 云协作改为本地 Web 组件连接服务端 View API；本地 LOK 仅负责本地/非编辑能力 |
| C2 | 浏览器与客户端双状态源 | 统一服务端 View API 模型 |
| C3 | Nextcloud 登录优先 vs 独立部署认证 | 独立用户体系 + 连接器自动注册并关联独立账户 |
| C5 | 自编 core vs 旧文档先用发行版 LOK | GitHub CI 自编，验证下载 CI/预编译产物；旧文档已对齐 |
| C6 | 两套独立 UI vs 旧共享内核文案 | 核心一致、权限/能力相同，只是两套 UI（桌面/手机） |
| C7 | M0 格式/Windows 顺序不清 | 版本 1 包含所有格式；Windows 在版本 1 后期交付 |
| C9 | 本地 LOK IPC 拓扑不清 | Web UI ↔ Host 本地 View API 网关 ↔ 独立本地 LOK 进程/服务 |
| C10 | “较新版本优先”依赖修改时间 | 可配置默认值、初始默认询问用户、对话框默认搁置/回到上一级 |
| C11 | WebDAV 冲突默认/状态规则 | 默认规则已定；持久化/采样卡等列待细化 |
| C12 | 云协作断线是否可看 | 可只读查看、不可编辑；重连恢复 |
| C4 | 直接访问协议搁置 vs M3 验收 | 第一版最小入口：内置 WebDAV + 直连新 View API（0025/0026） |
| C8 | 完整 Office 功能 vs Android 对齐 | 同核心完整功能，仅 OS 集成按平台不同（0025） |
| D2/D4/D5/D8 | 第一阶段里程碑顺序 vs 功能范围/依赖 | 所有已确认内容都属版本 1；M* 已废弃（0039） |
| D3 | 统一新 View API vs 直连 WSD | 浏览器/客户端统一新 View API；直接访问=内置 WebDAV+直连新 View API（0026） |
| D7 | 云协作本地快照/只读 | 查看打印用本地缓存，保留更改前一刻状态，WebSocket 推送（0026；0036 细化） |
| D9 | WebDAV 同步与打开中文件 | 本地保存记录时间戳/哈希；远端未变推送，已变文件名前状态点（0026；0031/0032/0045） |
| D10 | 完整 Office 功能验收缺矩阵 | 功能矩阵与 OS 集成差异已定（0027；0047 能力登记表） |
| E1–E13 | 第三轮 13 项 | 全部关闭；见第一节关闭记录与 0040–0046 |
| F1–F13 | 第四轮 13 项 | 全部关闭；见第一节关闭记录与 0040/0049/0050 |

---

## 四、搁置/暂缓/未来版本问题（不含许可证）

> 按用户要求单独列出；**不包含许可证相关事项**（许可证已由 0040 定稿）。

| 编号 | 事项 | 当前状态/来源 | 说明/重提条件 |
|---|---|---|---|
| S6 | **CRDT** | P4/R09/0033：v1 不实现但**预留接口/扩展点**；完整支持推迟到**下一大版本** | 条件：**至少 5 人提交相关 issue 或 PR** 后，在下一大版本规划完整支持；View API v0 仅留扩展点（0043） |
| S7 | **macOS / iOS / Safari** | P25/0012/0048：用户明确“对,搁置”，属未来计划，不在当前主项目 | 主项目完成后另立计划；v1 在 Safari 显示不支持页 |
| S10 | **LaTeX（未来功能，不在版本 1）** | 用户提出作为未来功能；当前版本 1 不做，具体范围（LaTeX 公式输入/渲染、`.tex` 编辑/编译、导出 LaTeX 等）待后续明确 | 版本 1 之后另立计划；届时再定具体功能边界与实现路线 |

### 已从搁置转已确认/已解决

- **S3 仓库布局与分支/CI（不含许可证）**：主仓库负责汇总，其他各编译各的，带参数 `workflow_dispatch`（0028）；自研许可证 0040。
- **S4 服务端最终原生包**：版本 1 发布除苹果三件套外全部发布，服务端容器镜像与原生包都在 v1 发布（0028；原生包具体格式待实现前细化）。
- **S5 服务端直接访问扩展入口**：允许开发扩展但必须有权限清单，逾越权限报错并审计（0028）；MVP 规范 0044。
- **S8 应用商店上架相关**：Android 目标为 F-Droid（官方或自建，优先自建再争取官方），不去国内商业应用市场（0028）；v1 内部测试构建不上架（0046）。
- **PDF**（0030/0031/0041）：v1 完整功能一次到位、客户端+服务端同能力、原地编辑保存；混合路线 C + 4 周时间盒 spike + 验收边界（0041）。
- **无障碍 S9**（0031/0042）：v1 按公共采购/WCAG 2.1 AA + EN 301 549 自评完整合规；语义镜像/A11y Lead/发布门禁（0042）。
- **WebDAV 状态指示**（0031/0032/0045）：多颜色状态点，绿/蓝=没问题，其他颜色匹配问题类型；先定语义枚举与优先级，**现在不制作采样卡**——开发将完成时汇总各组件状态信息后统一制作 HTML 采样卡交用户确认（含颜色/用途/色号/浅深背景/对比度/图标/文字/ARIA）。
- **UI 美观**（0032/0045）：硬性要求；DTCG tokens/自研原语/视觉回归/预算（0045）。
- **许可证**（0040）：自研 LGPL-3.0-or-later；Nextcloud 插件 AGPL-3.0-or-later；LO 上游保持 MPL/LGPL；文档 CC BY-SA；不设专有双许可/CLA；保证源代码及产品自由；不声称零风险。
- **UI 第三轮测试构建**（0046）：内部测试构建（非预发行版/不创建 Release/不公开/无遥测/邀请制/30 天 Artifact）。

---

## 五、维护方式

1. 解决冲突/细化事项时，在 `main.md`/`decisions/` 更新结论；
2. 在本文件把对应项移入“已关闭”或删除待细化条目（保留必要索引）；
3. 不删除 `decisions/` 旧记录，修订用新决策或“最新状态”注明；
4. 历史讨论见 `discussions/`，其中结论可能过期，以 `main.md`、`decisions/`、本文件为准。
