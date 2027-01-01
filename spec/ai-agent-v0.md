# AI Provider and Document Agent Protocol v0（草案）

- **协议 ID**：`tfo-ai-provider` / agent contract `tfo-ai-agent.v0`（catalog 条目 `tfo-ai-provider@0`）
- **版本**：0（主版本 0；v0 内仅允许向后兼容的新增可选字段）
- **状态**：draft
- **Owner**：AI Lead / Architecture
- **许可证**：文档 CC BY-SA 4.0；实现 LGPL-3.0-or-later

本协议定义 TheFreeOffice 对话式 AI 文档 Agent 与 AI 提供商配置之间的边界，以及模型输出如何受控地进入 View API 的单一权威编辑流。AI 能直接修改**整篇文档**，命令集覆盖用户可用的全部语义文档命令；AI 不能修改用户配置（AI 提供商、服务地址、密钥、模型、语言、AI 内容署名开关）、账号、权限或共享设置。登录用户的长期 AI 提供商配置与加密 API 密钥保存在服务端“账户设置”中，可按账户保存多个提供商并选择默认；浏览器只持有易变的会话状态（当前提供商选择、语言与内容署名开关）。

## 1. 身份、版本与命名规则

- 真实账号用户名规则：`^[a-zA-Z0-9.-]{3,64}$`。允许 ASCII 字母、数字、`.`、`-`；**禁止 `_`**。
- 下划线 `_` 保留给系统身份扩展。AI 内容署名使用非真实账号的伪身份：`${username}_AI`（例如 `alice` → `alice_AI`）。`username_AI` 不能登录、不能拥有文档、不能被分享，也不作为普通账号写入用户表。
- 新账号注册、OIDC 自动创建与 Nextcloud 自动创建均必须满足真实用户名规则（不合法字符规范化为 `-`）。已有遗留账号仍可登录；若其用户名不符合规则，AI 署名返回结构化错误而非创建新账号。
- AI 内容署名模式（`AiAttribution`）只允许 `"user"`（默认，以当前登录用户身份署名）或 `"ai"`（伪身份 `${username}_AI`）。该开关只保留在易变的会话状态（`sessionStorage`，按标签页/会话生效）；模型输出、AI 命令和远端协作者都不能修改它。语言与当前选择的提供商同样只作为会话状态。

## 2. 传输、请求与限制

- 无全局 AI 密钥。登录服务器版时，每个用户可在“账户设置 → AI”中保存多个 AI 提供商配置（`openai-compatible`、`ollama`），API 密钥使用服务端密钥经 AES-256-GCM 加密存库（context `tfo-ai-key-v1`），公共 API 只返回 `apiKeySet` 布尔值而不返回任何密钥明文或密文；浏览器不再读取或保存明文密钥。
- 浏览器通过同源受保护代理 `POST /api/account/ai/chat`（Cookie + `x-csrf-token`，按用户限流 60/min）调用所选提供商；服务端解密密钥后访问上游，兼容 CSP `connect-src 'self'`。代理不保存对话内容，审计只记录 provider/id/消息与工具数量/上游状态，绝不记录密钥、URL 查询参数或文档内容。
- 上游请求目标：
  - `openai-compatible`：HTTPS REST Chat Completions，`POST <endpoint>/v1/chat/completions`（endpoint 已以 `/v1` 结尾时为 `<endpoint>/chat/completions`；以 `/chat/completions` 结尾时直接使用）；`Authorization: Bearer <user key>`。
  - `ollama`：本地或远程 Ollama `POST <endpoint>/api/chat`（本机 loopback 允许 HTTP，如 `http://localhost:11434`）。
- Host/local 与 embed 等无 `/api/account/*` 的模式不提供账户代理：Host/local 可回退直连用户配置服务地址（密钥由 Host Keychain/Keystore 或会话内存持有），embed/Host 无账户能力时侧栏提示需登录服务器版配置；直连模式仍遵循同一请求/响应与隐私规则。
- 服务地址必须为 HTTPS；仅 `127.0.0.1`、`localhost`、`::1` 的 loopback HTTP 允许用于 Ollama。地址不得包含账号密码、查询参数（query）、片段（fragment）、空白或控制字符；`file:`、远程明文 HTTP 等一律拒绝。`openai-compatible` 必须配置 API 密钥（`E_AI_PROVIDER_KEY_REQUIRED`）。
- v0 使用非流式（`stream: false`）；`model` 与消息数组 `messages` 为请求必填。
- 发送给模型的内容：系统提示（当前文档完整 JSON、全部 43 项命令参考、安全约束）、最多最近 16 条对话历史、当前用户消息，以及可选选中文本（只读上下文，最多 4000 字符）。
- 隐私：发起请求即表示当前文档内容会经本服务端代理发送到所选账户 AI 提供商；UI 必须明确提示该行为；服务端审计/日志不记录文档内容、消息正文、密钥、密钥片段或服务地址查询参数。密钥仅以加密形式存储且只在服务端发往上游请求时解密。
- 模型回复必须是一个 JSON 对象：`{"message": string, "commands": [{"kind": string, "payload": object}]}`。允许回复被 Markdown 代码围栏包裹或位于单段说明文本中；最多取前 200 条命令。格式无法解析时作为纯文本回复处理，`commands` 为空。
- 兼容扩展 `tfo-ai-agent.v1`（草案，见 `spec/ai-agent-v1-tools.md`）：启用工具时使用原生 tool calling 与有界多步循环，最终回复仍是上述 `{message, commands}` 对象并附加可选 `protocol: "tfo-ai-agent.v1"` 与 `toolCalls`。服务器版下工具循环的模型请求同样经 `POST /api/account/ai/chat` 代理（消息可含 `assistant.toolCalls` 与 `role: "tool"` 及 `tools` 定义），网页搜索/网页访问仍走同源 `/api/ai/tools/*`。未启用工具、Host/local 无代理、用户关闭全部工具或模型不支持工具时回退本文件的单轮协议（请求不含 `tools`/`tool_choice`）。

### 2.1 请求与响应角色

| 方向 | 载体 | 说明 |
| --- | --- | --- |
| Client → Server | HTTPS JSON（Cookie+CSRF） | `POST /api/account/ai/chat` 同源代理；密钥由服务端加密存储并在请求上游时解密 |
| Server → Provider | HTTPS JSON | OpenAI-compatible 或 Ollama 聊天请求；密钥只在服务端内存中用于上游 Authorization，不写入日志 |
| Provider → Server → Client | JSON | 代理归一化 `{content, toolCalls?}`；客户端解析 `{message, commands}` 结构化回复（可能含围栏） |
| Client → View API | `input.command` | 经 allowlist 过滤后逐条通过 `tfo-view.v0` 提交；与用户编辑同一权威事务流 |
| Client → Provider（Host/local 直连） | HTTPS JSON | 无账户服务时由 Host/local 直连用户配置地址；密钥不进入浏览器长期存储 |

## 3. 认证、信任边界与内容署名

- 登录服务器版：提供商配置与 API 密钥由服务端按用户加密保存（`user_ai_providers` 表，`apiKeyEnc` 为 AES-256-GCM 密文）；`GET/POST/PATCH/DELETE /api/account/ai/providers*` 仅返回公共投影 `{id,name,provider,endpoint,model,apiKeySet,isDefault,createdAt,updatedAt}`，绝不返回明文或密文密钥。`/api/account/*` 只允许 Cookie 会话（拒绝 PAT）且非安全方法必须携带 `x-csrf-token`；测试连接与聊天代理按用户限流并写审计（不含密钥/URL 查询/消息内容）。更新密钥语义：省略或 `apiKey:""` 保留原密钥，`apiKey:null` 或 `clearApiKey:true` 清除，非空字符串更新。Host/local 直连模式密钥由 Host Keychain/Keystore 或易变会话内存持有。服务端 API、View API、审计日志与协议文档中不得出现明文密钥或密钥片段。
- 模型输出视为**不可信输入**：客户端必须只保留用户可用的语义文档命令白名单，逐条经 `applyCommand`/服务器权威校验执行；未知类型、配置修改、账号/权限/共享命令一律丢弃。
- 每条 `input.command` 可携带可选 `attribution`：`"user"`（缺省）或 `"ai"`。像普通用户编辑一样，命令必须带 `view_id`、`txn_id`、`seq`、`kind`、`payload`；权限在服务器重新校验。
- 服务端根据已认证会话用户名派生实际作者：
  - `attribution="user"`：沿用现有账号作者行为（事件/快照的 `author` 为账号/编辑者标识）。
  - `attribution="ai"`：`author = aiIdentityUsername(authenticatedUsername)`，即 `${username}_AI`；`rev.committed`、快照与审计元数据记录 `attribution: "ai"`。
- 本地 Host 模式复用同一规则：Host 网关以本地用户名 `local` 发送，AI 署名为 `local_AI`（若引擎请求未提供用户名则回退为 `local-user`，署名为 `local-user_AI`）；Host 网关将 `attribution` 透传给本地引擎。
- 撤销/重做仍按真实账号 `userId` 隔离；用户可撤销自己的 AI 修改。AI 可发出 `undo`/`redo`，同样只作用于当前用户栈。

## 4. 消息/命令目录

允许的 `kind` 完整等于 View API 用户可编辑语义命令集（共 43 项，与 `packages/core/src/types.ts` 的 `DOCUMENT_COMMAND_KINDS` 单一事实来源一致；v0 向后兼容包含 5 条 Writer 页面/节命令、Impress 形状命令与 `doc.find`/`doc.replace`）：

- 文本与通用格式：`text.insert`、`text.delete`、`format.block`
- Writer：`writer.addBlock`、`writer.insertBlock`、`writer.deleteBlock`、`writer.moveBlock`、`writer.insertTable`、`writer.setPageSetup`、`writer.setHeaderFooter`、`writer.insertPageBreak`、`writer.addSectionBreak`、`writer.updateSection`、`writer.deleteSectionBreak`
- Writer 表格：`table.setCell`、`table.addRow`、`table.deleteRow`、`table.addColumn`、`table.deleteColumn`
- Calc：`calc.set`、`calc.format`、`calc.insertRows`、`calc.deleteRows`、`calc.insertCols`、`calc.deleteCols`
- Impress：`slide.update`、`impress.addSlide`、`impress.insertSlide`、`impress.deleteSlide`、`impress.moveSlide`、`impress.duplicateSlide`、`impress.addShape`、`impress.updateShape`、`impress.deleteShape`
- PDF：`pdf.addPage`、`pdf.insertPage`、`pdf.deletePage`、`pdf.movePage`
- 文档与历史：`doc.setTitle`、`doc.find`（只读查找）、`doc.replace`（原子替换；字面替换文本，不展开捕获引用；无匹配/无变化为显式 no-op）、`undo`、`redo`

各命令 payload 字段与校验规则见 `spec/view-api-v0.md` §3（`doc.find`/`doc.replace` 详见 §3.2）与 `spec/schema/view/v0/input-command.schema.json`。`writer.insertBlock` 与 `impress.insertSlide` 需要完整的 `block`/`slide` 对象（含 `id`）；`writer.insertTable`、`impress.addSlide`、`impress.duplicateSlide`、`impress.addShape`、`pdf.addPage` 缺省 `id` 时由 Host 客户端补齐。形状命令必须使用幻灯片中真实存在的 `shapeId`（或由 `addShape` 新建形状），并同步兼容投影 `title`/`body`，不得虚构形状或文本。`writer.setPageSetup` 支持旧字段与新的页面模型字段（纸型预设/自定义宽高、四边边距、gutter、页眉页脚距离、开关、分栏、页码、整页恢复 `page` / `sectionId`），新命令支持 `sectionId`、`afterId`、`id`、`blockId`、`targetId` 等定位参数；AI 系统提示必须包含当前文档 JSON 与完整命令参考，要求模型使用文档中真实存在的 `sectionId`、`afterId`、`id`、`targetId`、块 ID 与偏移量，不得虚构对象或结构。页面/节命令与既有命令一样经过客户端白名单、`applyCommand` 与服务器权威权限校验，只读文档不可由 AI 修改；AI 不能修改 AI 配置/密钥/服务地址/模型/语言/署名开关、账号、权限或共享。

策略禁止的命令（不得通过 allowlist，即使模型返回也丢弃）：修改 AI 配置/密钥/服务地址/模型/署名开关、账号、权限、共享、文件系统/网络、扩展安装、任意脚本或 HTML。

## 5. 生命周期与顺序

1. 用户在“账户设置 → AI”中配置任意多个提供商（名称、类型、服务地址、模型、密钥）并选择默认/当前提供商；服务端加密保存密钥。署名开关、语言与当前选择的提供商仅保存在易变会话状态。Host/local 无账户设置模式在本地配置。旧版浏览器 `localStorage`（`tfo-ai-config`）与 `sessionStorage` 密钥会被清理，UI 提示到账户设置重新配置。
2. 用户发送对话消息；客户端构建系统提示（完整文档 JSON + 命令参考 + 安全规则）+ 最近历史 + 用户消息，经 `POST /api/account/ai/chat`（或 Host/local 直连）调用所选提供商。
3. 收到回复后解析 `message` 与 `commands`；先按白名单规范化/过滤。
4. 在编辑器中按顺序执行命令（含页面/节命令与 `attribution`）：普通命令先本地乐观应用并同步发送 `input.command`（带上用户选择的 `attribution`），权威 rej/冲突时以 `doc.sync` 快照收敛；`undo`/`redo` 通过权威服务器/本地引擎执行并等待 `doc.sync` 结果后再执行后续命令。
5. 会话线程记录用户消息、助手回复、已应用命令数与失败信息。只读文档不可由 AI 修改。

## 6. 错误目录

| 代码 | 含义 | 可重试 |
| --- | --- | --- |
| `E_AI_ENDPOINT_INVALID`（客户端校验） | 服务地址非 HTTPS（或非 loopback Ollama HTTP）、含账号密码/查询参数/片段/空白/控制字符 | 否 |
| `E_AI_KEY_REQUIRED`（客户端校验） | OpenAI-compatible 未配置密钥 | 否 |
| `E_AI_MODEL_REQUIRED`（客户端校验） | 未配置模型名 | 否 |
| `E_AI_HTTP_<status>`（客户端直连） | 上游服务地址返回非 2xx | 429/5xx 是 |
| `E_AI_PROVIDER_NOT_FOUND` | 账户设置中不存在该 AI 提供商（或不属于当前用户） | 否 |
| `E_AI_PROVIDER_NAME_EXISTS` | 同账户已存在同名提供商（忽略大小写） | 否 |
| `E_AI_PROVIDER_NAME_INVALID` / `E_AI_PROVIDER_KIND_INVALID` / `E_AI_PROVIDER_ENDPOINT_INVALID` / `E_AI_PROVIDER_MODEL_INVALID` / `E_AI_PROVIDER_KEY_INVALID` | 字段校验失败（名称 1–80、类型 `openai-compatible|ollama`、HTTPS/loopback、模型 1–200、密钥 1–4096 且无控制字符） | 否 |
| `E_AI_PROVIDER_KEY_REQUIRED` | OpenAI-compatible 提供商未保存密钥 | 否 |
| `E_AI_PROVIDER_KEY_UNAVAILABLE` | 已存密钥无法解密（服务端密钥轮换/损坏），需重新填写 | 否 |
| `E_AI_PROVIDER_LIMIT` | 账户提供商数量达到上限（默认 20） | 否 |
| `E_AI_PROVIDER_UNCONFIGURED` | 当前账户尚未配置任何 AI 提供商 | 否 |
| `E_AI_PROVIDER_AUTH_FAILED` | 上游拒绝密钥（401/403） | 否 |
| `E_AI_PROVIDER_RATE_LIMITED` | 上游或服务端请求限流（429） | 是 |
| `E_AI_REQUEST_INVALID` / `E_AI_REQUEST_TOO_LARGE` | 代理请求体结构非法 / 超过 `TFO_AI_PROXY_MAX_REQUEST_BYTES`（默认 4 MiB，413） | 否 |
| `E_AI_UPSTREAM_FAILED` | 连接上游失败或上游 5xx | 是 |
| `E_AI_UPSTREAM_TIMEOUT` | 上游超时（408/504/超时上限，默认 60s） | 是 |
| `E_AI_UPSTREAM_INVALID_RESPONSE` / `E_AI_UPSTREAM_RESPONSE_TOO_LARGE` | 上游响应畸形 / 超过 `TFO_AI_PROXY_MAX_RESPONSE_BYTES`（默认 2 MiB） | 否 |
| `E_INVALID_MESSAGE` | `attribution` 非 `user`/`ai`，或消息结构非法 | 否 |
| `E_INVALID_PAYLOAD` | 命令 payload 缺字段/类型非法/重复 ID/查找限制或替换长度越界等 | 否 |
| `E_INVALID_PATTERN` | `doc.find`/`doc.replace` 正则语法非法或使用不安全构造（反向引用、嵌套量词、带量词择一组） | 否 |
| `E_TARGET_NOT_FOUND` | 目标块/幻灯片/单元格/文档不存在 | 否 |
| `E_FORBIDDEN` | 只读权限或无权写入 | 否 |
| `E_COMMAND_UNSUPPORTED` | 命令不在语义命令集 | 否 |
| `E_NOTHING_TO_UNDO` / `E_NOTHING_TO_REDO` | 当前用户撤销/重做栈为空 | 否 |
| `E_INVALID_USERNAME` | 真实用户名违反命名规则 | 否 |

## 7. 兼容性策略

- v0 内允许新增可选字段/新命令（必须同时更新 `spec/schema/...`、`spec/view-api-v0.md` 与一致性用例）；未知字段忽略，未知消息类型/命令返回结构化错误而不是崩溃。
- 破坏性字段变更（如 `attribution` 含义、`{message, commands}` 结构、服务地址路径）需新增主版本命名空间（`tfo-ai-agent.v1` / `tfo-ai-provider.v1`）并保留迁移说明。工具扩展 `tfo-ai-agent.v1` 为向后兼容的可选扩展：不传 `tools` 时保持 v0 单轮请求体与响应结构；带工具的最终回复仍复用 v0 reply schema 与 43 命令白名单；Host/local 无服务端代理时的网页工具优雅不可用并回退单轮。账户 AI 提供商 API 与代理均为 v0 新增路由/可选字段；预发行阶段不迁移旧 `localStorage`/`sessionStorage` AI 密钥，仅清理旧键并在 UI 提示到“账户设置 → AI”重新配置。
- 模型输出解析必须向前兼容：未知 command kind 丢弃并记录；无效命令不视为协议崩溃。

## 8. Schema 与一致性证据

- 机器可读 Schema（JSON Schema 2020-12）：
  - `spec/schema/ai/v0/agent-reply.schema.json`
  - `spec/schema/ai/v0/account-provider-proxy.schema.json`（账户提供商公共投影与同源代理请求/响应）
  - `spec/schema/ai/v1/agent-tools.schema.json`（工具扩展 v1）
  - `spec/schema/view/v0/input-command.schema.json`
  - `spec/schema/view/v0/rev-committed.schema.json`
- 一致性用例：`conformance/ai-agent-v0.cases.json`、`conformance/view-api-v0.cases.json`（含 43 命令白名单、页面格式命令、Impress 形状命令、查找/替换与 v1 工具循环/SSRF 用例）
- 自动化证据：`packages/core/test/core.test.ts`、`packages/core/test/ai-tools.test.ts`、`packages/core/test/find-replace.test.ts`、`packages/core/test/page-format.test.ts`、`apps/server/test/server.test.ts`、`apps/server/test/ai-tools.test.ts`、`apps/server/test/account-ai.test.ts`、`apps/host-gateway/test/gateway.test.ts`；CI 执行测试与 `npm run protocols:validate`。
