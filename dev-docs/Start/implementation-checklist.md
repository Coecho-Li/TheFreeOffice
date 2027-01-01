# 实现与需求清单（持续维护）

> 用途：记录用户零碎提出的需求、问题与验收项，避免遗漏。
> 新需求直接追加到「待处理」；完成后移至「已完成」并附提交/验证证据。
> 代码修改仅发生在 `start` 分支，构建/测试由 GitHub Actions 验证。

最后更新：2027-01-01

## 待处理

| 编号 | 来源 | 需求 / 问题 | 范围 | 状态 | 备注 |
| --- | --- | --- | --- | --- | --- |
| U-001 | 用户 | 无障碍访问：键盘 / 鼠标 / 触摸板 / 手机用户 | UI + 编辑器 + 协议 | 进行中 | 基础项已实现：统一 `:focus-visible`/高对比/减少动效；快捷键帮助（文件菜单/命令面板/`?`）与模态焦点陷阱、Esc 关闭、焦点恢复；命令面板 ARIA、Ribbon/菜单/侧栏标签与选中状态；`aria-live` 连接/查找/AI 回复/Toast 状态；触控目标 ≥44px、`100dvh`/`visualViewport` 软键盘适配；文档卡片整卡按钮化；跳过导航链接。待 CI 构建及 axe/真实屏幕阅读器/移动端实测 |
| U-004 | 用户 | 用 `ScreenShots.zip` 提炼功能列表并补齐功能（不是照搬 UI） | 功能审计 | 进行中 | 截图涵盖 WPS Writer：首页、新建模板、开始、插入、页面、引用、审阅、视图、工具；对照 `docs/architecture/feature-audit.md` 建缺口表并逐项实现。本增量已接入 Writer 页面设置/分栏/页码/页眉页脚槽位与域、分页/分节入口及模型驱动预览（P1-1 核心入口）；真实 LOK 排版/分页与其余 WPS 功能缺口仍待完成 |
| U-005 | 用户 | 维护本清单 | 流程 | 进行中 | 所有零碎需求/问题先登记，再实现与更新状态 |
| U-021 | P1-4 | 语义查找/替换（`doc.find`/`doc.replace`）端到端：Writer 块/表格、Calc、Impress 标题/正文/备注、PDF 页面；大小写/Unicode 整词/安全正则选项；limit/matchIndex/direction/结果元数据；只读查找与单事务可撤销替换、字面替换、无匹配/相同文本显式 no-op；View API/server/Host 网关/客户端能力与 schema/规范/一致性用例；编辑器查找栏快捷键/焦点/无障碍/i18n | 进行中 | 工作区已实现 core/服务端/Host 网关/editor UI/i18n/CSS/schema/规范/一致性与 core/server/gateway 测试（`packages/core/test/find-replace.test.ts` 等）；未提交，未在本地运行构建/测试/typecheck，待 CI 验证 |
| U-022 | 用户 | SMTP/邮件管理全面 API/UI：管理员读写完整 SMTP 字段、密码加密存储且只写/不泄露、连接/发送测试、恢复默认并回退 env/outbox、状态/来源/能力查询、动态运行时生效、权限/CSRF/审计/限流/字段级校验、OpenAPI/spec/协议目录/架构文档、en+zh-CN 文案与后端测试 | 后端 + 前端 + 规范 | 进行中 | 工作区已实现 `apps/server/src/{models,settings,mail,config,app}.ts`、`packages/editor/src/{AccountAdmin.tsx,account.ts}`、`packages/core/src/i18n.ts`、`spec/openapi/server-v0.yaml`、`spec/server-api-v0.md`、`spec/protocols/catalog.json`、`docs/architecture/interface-protocols.md`、`apps/server/test/mail-settings.test.ts`；未提交，未在本地运行构建/测试/typecheck，真实外部 SMTP 投递与邮件正文本地化待后续，待 CI 验证 |
| U-023 | 用户 | AI 常用工具：本地日期时间、原生 tool calling 多步循环、服务端同源网页搜索/网页访问（严格 SSRF/DNS 固定/重定向与大小/超时限制）、侧栏工具开关/隐私提示/状态/停止、协议 schema/catalog/conformance/OpenAPI/文档与测试 | Core + Server + Editor + 规范 | 进行中 | 工作区已实现 `packages/core/src/{ai,ai-tools,ai-datetime}.ts`、`apps/server/src/{ai-web,web-fetch,html-extract,config,app}.ts`、`packages/editor/src/{AiSidebar,EditorWorkspace,OfficeApp}.tsx`、`packages/core/src/i18n.ts`、schema/OpenAPI/catalog/conformance/文档与 core/server 测试（`packages/core/test/ai-tools.test.ts`、`apps/server/test/ai-tools.test.ts`）；未提交，未在本地运行构建/测试/typecheck，待 CI 验证与真实搜索 provider 联调 |
| U-006 | 用户（设计反馈截图） | 不要为了特效而特效：去掉刻意发光和渐变 | UI 设计 | 进行中 | 已移除认证页/助手侧栏/按钮/头像/演示主题的渐变、发光、模糊装饰；保留功能性阴影与加载指示 |
| U-007 | 用户（设计反馈截图） | 字号不用那么多；相同操作复用同一组件 | UI 设计 | 进行中 | 已把界面小字号收敛为 11/12/13 三档；组件复用仍需继续收敛 |
| U-008 | 用户（设计反馈截图） | 别用表情/符号当图标，用 SVG；注意许可证 | 图标/UI | 进行中 | 补齐原始 SVG 图标并替换 ✕/x²/x₂/⇤/⇥/Aa/⇄/≡/¶ 等符号；Tabler Icons 为 MIT，若复制其路径须在 NOTICE 署名，本次未复制 |
| U-009 | 用户（设计反馈截图） | 别让绿点假装在线；醒目标签只留给异常状态 | 状态/UI | 进行中 | AI 侧栏已去掉“已配置即绿点”；连接状态仍只按真实 WebSocket 连接态显示 |
| U-010 | 用户（设计反馈截图） | 别让边框套边框；别让 AI 编造数据 | UI/AI | 进行中 | AI 系统提示已加入禁止编造数据/数字/来源/引用的硬规则；嵌套边框继续收敛 |
| U-011 | 用户（设计反馈截图） | 整行都能点；文案说人话；删掉多余说明；弹窗里别再叠弹窗 | UI/文案 | 待处理 | 文档卡片已整行可点（内部按钮不触发）；文案精简与弹窗层级继续检查 |
| U-013 | 用户 | 保留克隆的参考源码供后续分析 | 调研 | 进行中 | 保留的参考源码位于 `~/Agent/help/core`（LibreOffice/core）与 `~/Agent/help/only/{sdkjs,web-apps,core,server}`（OnlyOffice 10.0.0），不得删除；报告记录路径、提交哈希与占用空间；旧 `~/Agent/tmp/research/` 下载已删除，不得使用 |
| U-014 | 用户 | 先理解文件基础格式的基础参数，再追求功能 | 格式/数据模型 | 进行中 | 先梳理纸型/方向/页边距/页眉页脚/页面样式/分节/分页/分栏等参数在文档模型与 ODF/OOXML 中的表示与继承，再扩展功能。本增量已把页面格式模型的核心参数、分节/分栏/页码/页眉页脚结构化槽位与分页/分节符接入编辑器 UI 和模型驱动预览；真实 LOK 排版/分页、DATE/TIME 域求值与完整往返验证仍待完成 |

## 已完成

| 编号 | 需求 | 证据 |
| --- | --- | --- |
| C-001 | 标准格式导入导出（DOCX/XLSX/PPTX/ODT/ODS/ODP/TXT/MD/CSV/HTML） | 提交 `d806b5f`；CI 修复见后续提交 |
| C-002 | 接口协议与格式报告补齐（View 二进制帧 IDL/AsyncAPI 3、格式警告报告 API） | 提交 `c69b904`（CI 通过）；`spec/idl/view-frame-v0.md`、`spec/asyncapi/view-v0.yaml`、`spec/office-formats-v0.md`、`spec/protocols/catalog.json`；可执行 schema/AsyncAPI runner 与二进制 golden vectors 仍待补 |
| U-002 | 定期把项目覆盖部署到 `~/Agent/web-for-tfo` | 部署脚本 + 定期同步（静态 UI 产物），不得手工维护端口 |
| U-003 | 提供 nginx 配置文件，免去手动维护端口 | 测试配置 `deploy/nginx/thefreeoffice.conf`：HTTP 9076 / HTTPS 9077，`server_name _`；已启用 `tfo-test`；后端 systemd 用户服务 `tfo-server.service` 监听 127.0.0.1:8787 |
| U-012 | 测试页报 “Origin not allowed” | 提交 `b9bfd2c`：nginx `/api` 与 `/view` 代理改为 `Host $http_host`（保留 9076/9077 端口），避免 Origin 校验失败；`/etc/nginx/sites-available/tfo-test` 已含该配置，nginx 运行中 |
| U-015 | 标准格式主文件架构；`.tfo`/`tfo-doc-v1` 仅 legacy 只读 | 提交 `47102a9`（A：core 标准格式 helper、local-engine/Host 标准格式主持久化，拒绝 `.tfo` 保存）、`f19f957`（B：embedded server `DocumentStore` 改为标准格式版本文件 `rev-{rev}.{docx,xlsx,pptx,pdf}` + 仅元数据 `meta.json`，`ready()` 恢复、历史/删除清理与旧 `docs/{id}.json` 迁移归档）、`b5fd040`（Writer 页面设置 UI 与模型驱动预览）、`c69b904`（格式报告 API）；CI 通过 |
| U-016 | 账号、安全与管理后端：SQLite 账号/设置、注册开关、邮箱验证码与邮件码登录、TOTP+恢复码、Passkey/WebAuthn、头像上传、会话/PAT、管理员设置/用户/角色/禁用/重置密码/配额覆盖/审计、文档+WebDAV 合计配额（413 `E_QUOTA_EXCEEDED`）、禁用账号拦截、SMTP/outbox 与限流 | 提交 `57495a0`；CI run `53085205299` 通过（含 `auth-features.test.ts`、typecheck、UI build、protocol validation）；预发行阶段不读取/迁移旧 `auth.json`/`settings.json`，文档 `docs/{id}.json` 迁移保留；规格 `spec/server-api-v0.md`、`spec/openapi/server-v0.yaml`、架构 `docs/architecture/security-accounts.md`；前端账号/设置/管理 UI 见 U-020 |
| U-017 | 运行时自动检测桌面/移动 shell | 提交 `192c46a`（CI 通过）：`packages/editor/src/shell.ts` 新增 `detectShell`/`useDetectedShell`/`resolveShell`，两入口改为 `<OfficeApp shell="auto" />`；当时 `/m` 路径强制移动壳；单 UI 合并见 U-019 |
| U-018 | 触摸双指缩放与长按/右键上下文菜单 | 提交 `13a5613`（CI 通过）：`ContextMenu.tsx`、`DocumentSurface.tsx`、`EditorWorkspace.tsx`、`editor.css`、i18n；真实触屏设备手势待实测 |
| U-019 | 合并桌面/移动为单一自适应 UI；移除 `/m/` 双入口、双构建与 `apps/ui-mobile` | 提交 `55bd834`；CI run `53086878844` 通过（completed/success）：移除 `apps/ui-mobile`，单构建 `npm run build -w @tfo/ui-desktop`、单 CI 产物 `tfo-ui`，部署不再写入 `$DEST/m/`；server/Host/nginx 提供单一 UI，旧 `/m`、`/m/*` 301 重定向到 `/`；提交 `6eeae60`（CI run `53095380178` 通过）移除 `packages/editor/src/shell.ts` 旧 `/m` 强制移动壳检测规则；真实触屏/窄屏设备实测待后续 |
| U-020 | 前端账号/设置/管理 UI（注册/登录/邮箱验证、邮箱验证码登录、TOTP+恢复码、Passkey、资料/头像、配额用量、管理员设置/用户/审计） | 提交 `685c857`；CI run `53094992944` 通过：`/api/auth/config` 驱动认证面板（注册开关/邮箱字段/待验证邮箱与重发、密码/邮箱码/Passkey/OIDC 登录、TOTP+恢复码挑战、Passkey 不支持/取消处理、退避倒计时）；顶部栏头像/姓名打开账户覆盖层（资料显示名/邮箱增改删验证、头像上传/删除 PNG/JPEG/WebP ≤2 MiB、安全密码/TOTP 设置与恢复码/Passkey 列表增删/会话列表撤销、配额条与文档/WebDAV 分项、PAT 创建/撤销仅显示一次、管理员设置开关/默认配额/用户搜索分页创建编辑角色禁用配额重置密码删除/审计过滤）；host 模式仅保留退出登录，embed 模式隐藏账户 UI；新文件 `AccountPanel.tsx`、`AccountProfile.tsx`、`AccountSecurity.tsx`、`AccountTokens.tsx`、`AccountAdmin.tsx`、`account.ts`、`account-ui.tsx`、`UserAvatar.tsx`；i18n 增加 `en`/`zh-CN` 基础键，其余 10 语言回退英文；SVG 图标 clean-room；字号 11/12/13px、无渐变/发光、`focus-visible`、移动端 44px 触控目标 |
