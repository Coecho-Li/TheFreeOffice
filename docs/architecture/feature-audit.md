# LibreOffice 客户端功能审计（start 分支参考实现）

状态：审计基线（2027-01-01）。许可证：文档 CC BY-SA 4.0；实现 LGPL-3.0-or-later。

本文件以 LibreOffice 客户端公开功能列表作为审计清单，记录当前 `start` 分支
参考实现（合成文档模型 + 共享编辑器 + View API v0）的覆盖情况、对应语义
命令、界面入口、协议/测试证据，以及接入真实 LibreOfficeKit（LOK）后的
后续工作。状态含义：

- **可用（参考引擎）**：端到端命令、状态回读、界面与自动化测试已具备，但文档
  权威仍是合成模型；生产环境需由 LOK 适配器替换。
- **可适配**：语义模型、命令、协议与 UI 已就绪，仍需真实 LOK/原生 Host 或 PDF
  手术层提供生产实现与 CI 证据。
- **后续版本**：v0 明确不实现或属于更大的独立能力域，已在路线图中登记。
- **进行中**：后端或协议已实现并经 CI 验证，前端 UI 或单 UI 合并仍在实现，不计为完成。

所有文档编辑命令由 `packages/core/src/types.ts` 的 `DOCUMENT_COMMAND_KINDS`
（43 项，含 Impress 真实形状命令）单一事实来源定义；AI Agent 白名单直接引用同一常量。命令详情与
payload 见 `spec/view-api-v0.md` §3，AI 契约见 `spec/ai-agent-v0.md`。

## 1. 通用客户端功能

| LibreOffice 功能 | 状态 | 语义命令 / 界面入口 | 协议与证据 | 后续工作 |
| --- | --- | --- | --- | --- |
| 新建 Writer/Calc/Impress/PDF 文档与模板入口 | 可用（参考引擎） | 主页模板卡片（空白文档、最近文档）；`createDocData` | `core:document applyCommand`；`packages/editor/src/OfficeApp.tsx` | 接入真实模板库与 LOK 文档创建 |
| 打开/保存/另存/自动保存提示 | 可适配 | 文件菜单、保存按钮、`save.request`、WebDAV 同步 | `server:view-api collaboration`、`server:webdav lifecycle`；标准格式为主持久化：server `DocumentStore` 以 `rev-{rev}.{docx,xlsx,pptx,pdf}` + 仅元数据 `meta.json` 为权威，`ready()` 恢复并迁移归档旧 `docs/{id}.json`（`47102a9`/`f19f957`，CI 通过）；`.tfo`/`tfo-doc-v1` 仅 deprecated 只读兼容 | Host FAL/SAF 与 LOK 原生格式保存 |
| 撤销/重做（每用户独立） | 可用（参考引擎） | `undo`/`redo`；顶部栏、Ribbon、`Ctrl+Z`/`Ctrl+Y` | `core:document per-user undo`，43 命令逆操作、形状模型与查找/替换测试 | LOK undo manager 桥接 |
| 剪切/复制/粘贴 | 可用（参考引擎） | Ribbon 剪贴板组、命令面板 | `packages/editor/src/EditorWorkspace.tsx` | 原生剪贴板 MIME 与富文本/单元格区域 |
| 查找/替换（单个/全部） | 可用（参考引擎；工作区待 CI 验证） | `Ctrl+F`、查找栏（上一项/下一项、替换/全部替换、大小写/整词/正则开关与能力降级、只读/离线回退、`aria-live` 状态）；语义命令 `doc.find`/`doc.replace`；覆盖 Writer 块/表格、Calc 单元格、Impress 旧版标题/正文/备注与形状幻灯片真实形状字段/备注，以及 PDF 页面 | `core:find/replace`（`packages/core/test/find-replace.test.ts`）；`spec/view-api-v0.md` §3.2；`spec/schema/view/v0/{input-command,ack,welcome}.schema.json`；`conformance/view-api-v0.cases.json`（find/replace 用例）；`apps/server/test/server.test.ts`、`apps/host-gateway/test/gateway.test.ts`；`EditorWorkspace.tsx`/`DocumentSurface.tsx` | 真实 LOK search/replace API、富文本格式/选区替换；工作区改动待提交与 CI 构建测试证据 |
| 打印与打印预览 | 可适配 | `Ctrl+P`、文件菜单打印、导出 HTML | `packages/editor/src/editor.css` print 样式 | 原生打印管线与分页预览 |
| 导出（TXT/Markdown/HTML/CSV）与标准格式（DOCX/XLSX/PPTX/ODT/ODS/ODP） | 可用（参考引擎） | 文件菜单/命令面板按文档类型导出标准格式；主页卡片导出；`exportOfficeFile`/`exportDocument` | `core:clean-room office formats`、`core:clean-room exports`；`spec/office-formats-v0.md`；结构化格式报告 API（`exportDocumentReport`/`exportOfficeFileReport` 等，`c69b904`，CI 通过） | 更多版式/主题/图片保真、xlsx/pptx/ods/odp/CSV/PDF 警告覆盖、可执行 schema runner 与 LOK 原生转换 |
| 导入（DOCX/XLSX/PPTX/ODT/ODS/ODP/TXT/MD/CSV/HTML） | 可用（参考引擎） | 服务器/Host 主页“导入文件”按钮；`POST /api/docs/import`、`POST /host/files/import`；`importDocumentFile` | `core:clean-room office formats`、`server:office formats import export`、`host:local import`；`spec/office-formats-v0.md`；`importDocumentFileReport` 报告 API（`c69b904`，CI 通过） | 旧二进制 `.doc/.xls/.ppt` 与 PDF 导入明确返回 `E_IMPORT_UNSUPPORTED`；xlsx/pptx/ods/odp/CSV/PDF 警告覆盖、可执行 schema runner 与原生 LOK 转换待 CI |
| 文档标题改名 | 可用（参考引擎） | 顶部标题输入；`doc.setTitle` | `core:document applyCommand` | LOK 文档属性保存 |
| 界面语言与本地化（12 种，含 RTL） | 可用 | 顶部栏/登录页语言选择器；`zh-CN`、`zh-TW`、`en`、`ja`、`ko`、`fr`、`de`、`es`、`pt-BR`、`ru`、`it`、`ar` | `core:i18n locales`；`packages/core/src/i18n.ts` | 扩大覆盖包并接入翻译平台 |
| 主题（浅色/深色/跟随系统）与无障碍语义镜像 | 可用 | 顶部栏主题切换、A11y 面板、隐藏语义 DOM、跳过导航、键盘快捷键帮助、模态焦点陷阱与 `aria-live` 状态；触控目标 ≥44px 与移动端 `visualViewport` 适配 | `core:a11y mirror`、`core:design contrast` | XAccessible/LOK 树、axe 与屏幕阅读器实测 |
| 移动端与响应式界面（单一自适应 UI） | 可用（参考引擎） | 运行时自动检测桌面/移动 shell（`<OfficeApp shell="auto" />`）；`/m` 与 `/m/*` 在 server/Host/nginx 301 重定向到 `/`；移除 `apps/ui-mobile`，单构建/单 CI 产物 `tfo-ui`；移动端头部宽度统一与 Writer 布局“更多页面设置”折叠 | 提交 `55bd834`（CI run `53086878844` 通过）：单响应式 UI、移除 `apps/ui-mobile`、`npm run build -w @tfo/ui-desktop` 单构建、单 CI 产物 `tfo-ui`、server/Host/nginx `/m` 301 重定向、部署不再写入 `$DEST/m/`；`packages/editor/src/shell.ts` `6eeae60`（CI run `53095380178` 通过）移除旧 `/m` 强制移动壳检测规则；`OfficeApp.tsx`（`192c46a` CI 通过）；`EditorWorkspace.tsx`/`editor.css`（`8823b39` CI 通过） | 真实触屏/窄屏设备实测 |
| 触控与指针交互（双指缩放、长按/右键菜单） | 可用（参考引擎） | 文档区双指捏合缩放；长按（触控）/右键（桌面）上下文菜单 | `packages/editor/src/ContextMenu.tsx`、`DocumentSurface.tsx`、`EditorWorkspace.tsx`、`editor.css`；提交 `13a5613`（CI 通过） | 真实触屏设备手势与长按延时实测 |
| 协作、权限、多 view、冲突处理 | 可用（协议层） | 共享/权限/只读横幅、WebDAV 冲突对话框 | `server:view-api collaboration`、`core:sync conflict` | 真实多端 presence 与 LOK tile 渲染 |
| 对话式 AI 整篇文档编辑与内容署名 | 可用 | 右侧 AI 侧栏（英雄头部、上下文/署名状态、快捷操作、洞察、消息气泡、设置分段）；`attribution=user/ai`（会话级）；AI 常用工具（日期时间默认开；网页搜索/网页访问默认关并需用户明确开启 + 隐私提示；工具调用中/完成/失败/取消/截断状态；停止按钮；错误中文化）；账户设置“AI”分区管理多个 AI 提供商（`openai-compatible`/`ollama`，新增/编辑/删除/设默认/测试连接，密钥加密保存且只显示是否已保存） | `core:ai agent`、`core:ai full command catalog`、`server:ai attribution`、`core:ai tools`、`server:ai tools`、`server:ai providers`、`core:ai proxy`；`spec/ai-agent-v1-tools.md`、`spec/schema/ai/v1/agent-tools.schema.json`、`conformance/ai-agent-v0.cases.json`、`/api/ai/tools/*`、`/api/account/ai/*` | 流式响应、更多模型工具与真实外部搜索 provider 联调；Host/local 模式无服务端代理时网页工具优雅不可用并回退单轮，无账户设置入口时提示登录服务器版配置 AI |
| 扩展、宏、脚本 | 后续版本 | 扩展 manifest/broker 原型 | `ext:broker permission denied`、`core:ext manifest` | Wasmtime/WasmEdge ABI 与 Basic/Python 宏兼容策略 |
| 账户、安全与管理（注册/登录、邮箱验证、邮箱验证码登录、TOTP+恢复码、Passkey/WebAuthn、头像、会话/PAT、管理员设置/用户/角色/禁用/重置密码/配额/审计） | 可用（参考实现） | 认证面板（`/api/auth/config` 驱动注册开关/邮箱/验证码/密码/Passkey/OIDC/TOTP 挑战与退避）、顶部栏头像/姓名账户覆盖层（资料/头像/安全/会话/PAT/配额）、管理员设置/用户/审计/邮件 SMTP（完整字段、状态/来源/回退/能力展示、保存、清除密码、恢复默认、测试连接/发送测试邮件含冷却与状态提示）；host 模式仅退出登录，embed 模式隐藏账户 UI | 提交 `57495a0`（CI run `53085205299` 通过）后端 SQLite 账号/安全/管理/合计配额（413 `E_QUOTA_EXCEEDED`）、禁用拦截、SMTP/outbox、限流、审计；提交 `685c857`（CI run `53094992944` 通过）前端账号/安全/管理 UI（`AccountPanel.tsx`/`AccountProfile.tsx`/`AccountSecurity.tsx`/`AccountTokens.tsx`/`AccountAdmin.tsx`/`account.ts`/`account-ui.tsx`/`UserAvatar.tsx`，i18n `en`/`zh-CN` + 其余 10 语言英文回退，clean-room SVG，11/12/13px、无渐变/发光、`focus-visible`、移动端 44px 触控目标）；规范 `spec/server-api-v0.md`、`spec/openapi/server-v0.yaml`、`docs/architecture/security-accounts.md`；预发行不迁移旧 `auth.json`/`settings.json`。SMTP 管理增量（工作区未提交，待 CI）：`GET/PATCH/PUT/DELETE /api/admin/mail`、`POST /api/admin/mail/reset`、`POST /api/admin/mail/test`（密码 `tfo-smtp-v1` AES-256-GCM 加密且只写、动态生效优先于 env/outbox、STARTTLS/隐式 TLS/明文、测试限流 10/min 与审计、前端 SMTP 面板与 en/zh-CN 文案、OpenAPI/spec/catalog 更新、`apps/server/test/mail-settings.test.ts`） | 真实外部 SMTP 投递链路实测（outbox 与本地 fake SMTP 服务器测试已补，尚未实际运行）、邮件正文国际化、真实设备与 axe/屏幕阅读器实测、多实例 PostgreSQL/MySQL 适配、TOTP 重放/最后使用加固、头像公开 GET 评审 |
| 联机更新、云连接器（Nextcloud/WebDAV/OIDC/WOPI） | 进行中 | Nextcloud/WebDAV 最小实现、OIDC 最小流程；前端入口待接入 | `server:connectors`、`server:webdav lifecycle`、`server:auth dual session`；WebDAV 已接入 PAT/Basic、禁用账号拦截与合计配额（`57495a0`） | 完整 OIDC/真实 IdP、WOPI 端点、Host WebDAV 客户端、联机更新 |

## 2. Writer

| LibreOffice Writer 功能 | 状态 | 语义命令 / 界面入口 | 协议与证据 | 后续工作 |
| --- | --- | --- | --- | --- |
| 文本输入、删除、段落/标题/列表块 | 可用（参考引擎） | `text.insert`、`text.delete`、`writer.addBlock`、`writer.insertBlock`、`writer.deleteBlock`、`format.block`；Ribbon 段落与样式组 | `core:document applyCommand text`、`conformance/view-api-v0.cases.json` | LOK 文本/段落模型与输入法代理 |
| 字符格式：字体、字号、加粗、斜体、下划线、删除线、上下标、颜色、高亮 | 可用（参考引擎） | `format.block`（`fontFamily`/`fontSize`/`bold`/`italic`/`underline`/`strike`/`superscript`/`subscript`/`color`/`highlight`）；Ribbon 字体组与清除格式 | `core:writer tables block movement page setup` | 局部选区内联样式（当前为块级） |
| 段落格式：对齐、缩进、行距、段前段后、项目符号/编号列表 | 可用（参考引擎） | `format.block`（`align`/`indent`/`lineSpacing`/`spaceBefore`/`spaceAfter`/`listStyle`）；Ribbon 段落组 | 同上 | LOK 段落属性与多级列表 |
| 表格：插入、单元格编辑、增删行列 | 可用（参考引擎） | `writer.insertTable`、`table.setCell`、`table.addRow`、`table.deleteRow`、`table.addColumn`、`table.deleteColumn`；Ribbon 表格组 | `core:writer tables block movement page setup` | LOK 表格边框/合并单元格/列宽 |
| 块移动、复制、删除 | 可用（参考引擎） | `writer.moveBlock`、`writer.insertBlock`、`writer.deleteBlock`；Ribbon/命令面板 | 同上 | LOK 拖放与结构树 |
| 页面设置：纸型预设/自定义尺寸、方向、四边距、装订线、页眉页脚距、首页/奇偶页不同 | 可用（参考引擎） | `writer.setPageSetup`、`writer.setHeaderFooter`；布局 Ribbon（纸型 A3/A4/A5/B5/16K/32K/Letter/自定义、mm 尺寸/边距/gutter/页眉页脚距、分栏、页码格式/起始页、default/first/even 页眉页脚与 PAGE/NUMPAGES/DATE/TIME 域按钮；窄屏“更多页面设置”已折叠，`8823b39` CI 通过） | `core:writer tables block movement page setup`；`packages/core/test/page-format.test.ts`；`packages/editor/src/EditorWorkspace.tsx`、`DocumentSurface.tsx`（模型驱动页面/页眉页脚/分栏预览） | LOK 页面样式、真实排版与页眉页脚域求值；DATE/TIME 当前为安全占位 |
| 分页、分栏、分节与页码 | 可用（参考引擎，模型驱动预览） | `writer.insertPageBreak`、`writer.addSectionBreak`、`writer.updateSection`、`writer.deleteSectionBreak`；插入/布局 Ribbon 的分页符/分节符按钮、节选择与起始类型、删除分节符、分栏与页码控件 | `packages/core/test/page-format.test.ts`；`packages/editor/src/DocumentSurface.tsx`（按 mm 纸型/边距/分栏/页眉页脚几何与显式分页/分节边界分页） | LOK 真实排版/分页与节继承；当前分页高度为近似估算，非 LOK 行级布局 |
| 字数统计、大纲导航 | 可用（参考引擎） | 左侧导航、审阅 Ribbon；分页/分节符在导航中显示为独立节点 | `packages/editor/src/DocumentSurface.tsx`、`EditorWorkspace.tsx` | LOK 真实分页与目录/大纲 |
| 内嵌图片、图表、文本框、绘图对象 | 后续版本 | 无 | — | 需 LOK 对象模型与二进制资源上传协议 |
| 批注、修订/跟踪更改、拼写检查、邮件合并 | 后续版本 | 无 | — | 需新增语义命令与协议版本扩展 |

## 3. Calc

| LibreOffice Calc 功能 | 状态 | 语义命令 / 界面入口 | 协议与证据 | 后续工作 |
| --- | --- | --- | --- | --- |
| 单元格编辑与清除 | 可用（参考引擎） | `calc.set`、`clearCell`；表格/公式栏输入、键盘导航 | `core:document applyCommand calc`、`core:a11y grid` | LOK 单元格输入与范围选择 |
| 公式与常用函数（引用、区域、算术、比较、SUM/AVERAGE/ROUND/IFERROR/VLOOKUP/XLOOKUP/COUNTIF/SUMIF/TEXT 等） | 可用（参考引擎） | `=...` 输入；clean-room 求值器；公式栏显示结果；XLSX 共享公式展开、ODS OpenFormula 引号/绝对引用/参数分隔符转换 | `core:calc formats row/column commands`；`packages/core/src/calc.ts`、`ooxml.ts`、`odf.ts` | 接入 LOK 公式引擎与完整函数库；未知函数保留原公式文本并显示 `#NAME?` |
| 自动求和 | 可用（参考引擎） | `autoSumFormula`；Ribbon/命令面板 | 同上 | LOK AutoSum |
| 单元格格式：加粗/斜体/下划线/对齐/颜色/填充/字号 | 可用（参考引擎） | `calc.format`；Ribbon 字体组与颜色控件 | 同上；`DocumentSurface.tsx` | LOK 单元格样式与条件格式 |
| 数字格式：常规/数字/货币/百分比/日期/文本 | 可用（参考引擎） | `calc.format.numberFormat`；Ribbon 数字格式下拉 | 同上；`formatCellDisplay` 本地化 | LOK 数字格式代码与区域设置 |
| 插入/删除行与列 | 可用（参考引擎） | `calc.insertRows`、`calc.deleteRows`、`calc.insertCols`、`calc.deleteCols`；Ribbon 单元格组 | 同上；撤销恢复被删内容 | LOK 行列操作与公式引用重算（当前公式按字面保存） |
| 多工作表、排序/筛选、透视表、图表、条件格式 | 后续版本 | 仅单工作表原型 | — | 扩展 Calc 数据模型与 LOK 适配 |

## 4. Impress

| LibreOffice Impress 功能 | 状态 | 语义命令 / 界面入口 | 协议与证据 | 后续工作 |
| --- | --- | --- | --- | --- |
| 新建/新增/插入/删除/复制/移动幻灯片 | 可用（参考引擎） | `impress.addSlide`、`impress.insertSlide`、`impress.deleteSlide`、`impress.duplicateSlide`、`impress.moveSlide`；Ribbon 幻灯片组、左侧缩略图 | `core:impress layout/move/duplicate` | LOK 幻灯片管理与母版 |
| 标题/正文/备注编辑 | 可用（参考引擎） | `slide.update`、`text.insert`/`text.delete`（标题/正文经表面编辑走语义命令）；备注面板 | 同上；`DocumentSurface.tsx` | LOK 占位符与富文本 |
| 版式与背景 | 可用（参考引擎） | `slide.update.layout`（`title`/`title-content`/`section`/`blank`）、`slide.update.background`；Ribbon 布局组 | 同上 | LOK 母版版式与填充/图片背景 |
| 演示模式 | 可用（参考引擎） | 全屏演示 overlay、方向键/PageUp/PageDown/Space/Esc 导航、备注 | `EditorWorkspace.tsx`、`editor.css` | LOK slideshow 与多屏演示 |
| 形状、图片、图表、动画、切换效果 | 进行中（参考引擎） | `impress.addShape`、`impress.updateShape`、`impress.deleteShape`；Real `Slide.shapes[]` shape tree, PPTX/ODP shape roundtrip (text boxes, shapes, images, grouped transforms, bounded raw XML), canvas render/select/edit/delete/insert text box, find/replace shape fields, a11y shape children | `core:impress shapes`；`packages/core/src/{impress,ooxml,odf,document,a11y,ai}.ts`、`packages/core/test/core.test.ts`；`docs/architecture/impress-shapes.md` | Charts, animation/transitions, full DrawingML/ODF style fidelity, native LOK DrawingLayer |

## 5. PDF

| LibreOffice/PDF 功能 | 状态 | 语义命令 / 界面入口 | 协议与证据 | 后续工作 |
| --- | --- | --- | --- | --- |
| 页面文本查看与编辑 | 可用（参考引擎） | `text.insert`/`text.delete` 作用于 PDF page；页面表面、导航缩略图 | `core:document pdf` | PDFium 文本层定位与重排 |
| 页面新增/插入/删除/重排 | 可用（参考引擎） | `pdf.addPage`、`pdf.insertPage`、`pdf.deletePage`、`pdf.movePage`；Ribbon/导航按钮 | `core:pdf page operations` | QPDF/PDFium 手术层（见 `docs/architecture/pdf.md`） |
| 查找/替换、导出 TXT/MD/HTML | 可用（参考引擎） | 查找栏替换；文件菜单导出 | `core:clean-room exports` | 保留原 PDF 版式的导出管线 |
| 注释/签名/表单/OCR、PDF 转 Office | 后续版本 | 无 | — | 0041 4 周 spike 与独立 worker 契约 |

## 6. Draw / Base / Math

| 模块 | 状态 | 说明 |
| --- | --- | --- |
| Draw 矢量绘图 | 后续版本 | 当前仅以 Impress 幻灯片承载演示内容；绘图对象模型、LOK DrawingLayer 与插件契约待后续阶段 |
| Base 数据库 | 后续版本 | 不在 v0 文档编辑范围；需要独立数据源/表单/报表协议与连接器 |
| Math 公式编辑 | 后续版本 | 当前仅支持 Calc 公式求值；Writer 内嵌 Math 对象需扩展 ODF/OOXML 适配与 LOK 对象模型 |

## 7. 审计结论与下一步

1. v0 已把「用户可编辑语义命令集」扩展为 43 项（新增 `doc.find`/`doc.replace` 与 3 条 Impress 形状命令）并作为单一事实来源；AI 白名单、
   View API Schema、规范、一致性用例与核心测试同步；P1-4 语义查找/替换的 core/服务端/Host 网关/编辑器 UI、规范与测试已在工作区完成，尚未提交，构建与测试以 CI 为准。
2. Writer/Calc/Impress/PDF 的常用编辑、格式、结构、查找替换、导出与演示能力已
   在合成参考引擎中端到端可用；但所有「可用（参考引擎）」能力的生产状态仍是
   **可适配**，不得在 capabilities 中标记为真实 LOK「可用」。
3. 账号/安全/管理后端与前端 UI 已实现并通过 CI：后端 `57495a0`（run `53085205299`），前端账号/安全/管理 UI `685c857`（run `53094992944`）；标准格式主持久化与 `.tfo` 只读 legacy 已落地（`47102a9`/`f19f957`/`b5fd040`）。预发行阶段允许破坏性变更：不读取/迁移旧 `auth.json`/`settings.json`，仅保留 `docs/{id}.json` 文档迁移。单一自适应 UI 合并（U-019）已提交 `55bd834`（CI run `53086878844` 通过）：移除 `apps/ui-mobile` 与双构建、单构建/产物 `tfo-ui`、server/Host/nginx 将旧 `/m`、`/m/*` 301 重定向到 `/`、部署不再写入 `$DEST/m/`；随后 `6eeae60`（CI run `53095380178` 通过）移除 `packages/editor/src/shell.ts` 旧 `/m` 强制移动壳检测规则。剩余跟进：真实 SMTP 投递链路实测、真实设备与 axe/屏幕阅读器实测、多实例 PostgreSQL/MySQL 适配、TOTP 重放/最后使用加固、头像公开 GET 评审，尚未完成。
4. 接口协议文档已补齐 View 二进制帧 IDL/AsyncAPI 3 与格式报告 API（`c69b904`，CI 通过）；可执行 schema/AsyncAPI runner 与二进制 golden vectors 仍待补。
5. 下一步优先级：
   - 在 GitHub Actions 接入 LOK 构建，按 `docs/architecture/engine-adapter.md`
     将 43 项命令映射到 `EnginePort`/`KitSession`；
   - Qt6/Android Host 与原生剪贴板、打印、文件选择；
   - Writer 内联图片/批注/修订、Calc 多工作表/完整公式、Impress 图表/动画/切换/母版、
     PDF 手术层；
   - 扩展插件协议与 Draw/Base/Math 的版本化接口；
   - 完成真实触屏/窄屏设备与 axe/屏幕阅读器实测、真实 SMTP 链路与多实例数据库适配、TOTP 重放/最后使用加固及头像公开 GET 评审。
