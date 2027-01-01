# AI Provider and Document Agent Protocol v0（草案）

- **协议 ID**：`tfo-ai-provider` / agent contract `tfo-ai-agent.v0`（catalog 条目 `tfo-ai-provider@0`）
- **版本**：0（主版本 0；v0 内仅允许向后兼容的新增可选字段）
- **状态**：draft
- **Owner**：AI Lead / Architecture
- **许可证**：文档 CC BY-SA 4.0；实现 LGPL-3.0-or-later

本协议定义 TheFreeOffice 对话式 AI 文档 Agent 与用户自配模型服务地址之间的边界，以及模型输出如何受控地进入 View API 的单一权威编辑流。AI 能直接修改**整篇文档**，命令集覆盖用户可用的全部语义文档命令；AI 不能修改用户侧配置（服务地址、密钥、模型、语言、AI 内容署名开关）、账号、权限或共享设置。

## 1. 身份、版本与命名规则

- 真实账号用户名规则：`^[a-zA-Z0-9.-]{3,64}$`。允许 ASCII 字母、数字、`.`、`-`；**禁止 `_`**。
- 下划线 `_` 保留给系统身份扩展。AI 内容署名使用非真实账号的伪身份：`${username}_AI`（例如 `alice` → `alice_AI`）。`username_AI` 不能登录、不能拥有文档、不能被分享，也不作为普通账号写入用户表。
- 新账号注册、OIDC 自动创建与 Nextcloud 自动创建均必须满足真实用户名规则（不合法字符规范化为 `-`）。已有遗留账号仍可登录；若其用户名不符合规则，AI 署名返回结构化错误而非创建新账号。
- AI 内容署名模式（`AiAttribution`）只允许 `"user"`（默认，以当前登录用户身份署名）或 `"ai"`（伪身份 `${username}_AI`）。该开关只保存在用户本地（侧栏设置/本地存储）；模型输出、AI 命令和远端协作者都不能修改它。

## 2. 传输、请求与限制

- 无全局 AI 密钥，服务端不代理 AI 请求、不保存密钥与对话。客户端直接访问用户配置服务地址：
  - `openai-compatible`：HTTPS REST Chat Completions，`POST <endpoint>/v1/chat/completions`（endpoint 已以 `/v1` 结尾时为 `<endpoint>/chat/completions`）；`Authorization: Bearer <user key>`。
  - `ollama`：本地 Ollama `POST <endpoint>/api/chat`（允许 loopback HTTP，如 `http://localhost:11434`）。
- 服务地址必须为 HTTPS；仅 `127.0.0.1`、`localhost`、`::1` 的 loopback HTTP 允许用于本地 Ollama。`file:`、远程明文 HTTP 等一律拒绝。
- v0 使用非流式（`stream: false`）；`model` 与消息数组 `messages` 为请求必填。
- 发送给模型的内容：系统提示（当前文档完整 JSON、全部 40 项命令参考、安全约束）、最多最近 16 条对话历史、当前用户消息，以及可选选中文本（只读上下文，最多 4000 字符）。
- 隐私：发起请求即表示当前文档内容会发送到用户配置的提供商；UI 必须明确提示该行为；服务端不记录文档内容或密钥。
- 模型回复必须是一个 JSON 对象：`{"message": string, "commands": [{"kind": string, "payload": object}]}`。允许回复被 Markdown 代码围栏包裹或位于单段说明文本中；最多取前 200 条命令。格式无法解析时作为纯文本回复处理，`commands` 为空。
- 兼容扩展 `tfo-ai-agent.v1`（草案，见 `spec/ai-agent-v1-tools.md`）：启用工具时使用原生 tool calling 与有界多步循环，最终回复仍是上述 `{message, commands}` 对象并附加可选 `protocol: "tfo-ai-agent.v1"` 与 `toolCalls`。服务端仅代理同源网页搜索/网页访问工具请求（`/api/ai/tools/*`），不代理或保存用户 AI 模型请求、密钥与对话。未启用工具、Host/local 无代理、用户关闭全部工具或模型不支持工具时回退本文件的单轮协议（请求不含 `tools`/`tool_choice`）。

### 2.1 请求与响应角色

| 方向 | 载体 | 说明 |
| --- | --- | --- |
| Client → Provider | HTTPS JSON | OpenAI-compatible 或 Ollama 聊天请求；密钥仅用户侧 |
| Provider → Client | JSON 文本 | 上述 `{message, commands}` 结构化回复（可能含围栏） |
| Client → View API | `input.command` | 经 allowlist 过滤后逐条通过 `tfo-view.v0` 提交；与用户编辑同一权威事务流 |

## 3. 认证、信任边界与内容署名

- 提供商密钥只存在于用户侧（浏览器 `sessionStorage` / Host Keychain / Keystore）；服务端 API、View API 与协议文档中不得出现密钥。
- 模型输出视为**不可信输入**：客户端必须只保留用户可用的语义文档命令白名单，逐条经 `applyCommand`/服务器权威校验执行；未知类型、配置修改、账号/权限/共享命令一律丢弃。
- 每条 `input.command` 可携带可选 `attribution`：`"user"`（缺省）或 `"ai"`。像普通用户编辑一样，命令必须带 `view_id`、`txn_id`、`seq`、`kind`、`payload`；权限在服务器重新校验。
- 服务端根据已认证会话用户名派生实际作者：
  - `attribution="user"`：沿用现有账号作者行为（事件/快照的 `author` 为账号/编辑者标识）。
  - `attribution="ai"`：`author = aiIdentityUsername(authenticatedUsername)`，即 `${username}_AI`；`rev.committed`、快照与审计元数据记录 `attribution: "ai"`。
- 本地 Host 模式复用同一规则：Host 网关以本地用户名 `local` 发送，AI 署名为 `local_AI`（若引擎请求未提供用户名则回退为 `local-user`，署名为 `local-user_AI`）；Host 网关将 `attribution` 透传给本地引擎。
- 撤销/重做仍按真实账号 `userId` 隔离；用户可撤销自己的 AI 修改。AI 可发出 `undo`/`redo`，同样只作用于当前用户栈。

## 4. 消息/命令目录

允许的 `kind` 完整等于 View API 用户可编辑语义命令集（共 40 项，与 `packages/core/src/types.ts` 的 `DOCUMENT_COMMAND_KINDS` 单一事实来源一致；v0 向后兼容包含 5 条 Writer 页面/节命令与 `doc.find`/`doc.replace`）：

- 文本与通用格式：`text.insert`、`text.delete`、`format.block`
- Writer：`writer.addBlock`、`writer.insertBlock`、`writer.deleteBlock`、`writer.moveBlock`、`writer.insertTable`、`writer.setPageSetup`、`writer.setHeaderFooter`、`writer.insertPageBreak`、`writer.addSectionBreak`、`writer.updateSection`、`writer.deleteSectionBreak`
- Writer 表格：`table.setCell`、`table.addRow`、`table.deleteRow`、`table.addColumn`、`table.deleteColumn`
- Calc：`calc.set`、`calc.format`、`calc.insertRows`、`calc.deleteRows`、`calc.insertCols`、`calc.deleteCols`
- Impress：`slide.update`、`impress.addSlide`、`impress.insertSlide`、`impress.deleteSlide`、`impress.moveSlide`、`impress.duplicateSlide`
- PDF：`pdf.addPage`、`pdf.insertPage`、`pdf.deletePage`、`pdf.movePage`
- 文档与历史：`doc.setTitle`、`doc.find`（只读查找）、`doc.replace`（原子替换；字面替换文本，不展开捕获引用；无匹配/无变化为显式 no-op）、`undo`、`redo`

各命令 payload 字段与校验规则见 `spec/view-api-v0.md` §3（`doc.find`/`doc.replace` 详见 §3.2）与 `spec/schema/view/v0/input-command.schema.json`。`writer.insertBlock` 与 `impress.insertSlide` 需要完整的 `block`/`slide` 对象（含 `id`）；`writer.insertTable`、`impress.addSlide`、`impress.duplicateSlide`、`pdf.addPage` 缺省 `id` 时由 Host 客户端补齐。`writer.setPageSetup` 支持旧字段与新的页面模型字段（纸型预设/自定义宽高、四边边距、gutter、页眉页脚距离、开关、分栏、页码、整页恢复 `page` / `sectionId`），新命令支持 `sectionId`、`afterId`、`id`、`blockId`、`targetId` 等定位参数；AI 系统提示必须包含当前文档 JSON 与完整命令参考，要求模型使用文档中真实存在的 `sectionId`、`afterId`、`id`、`targetId`、块 ID 与偏移量，不得虚构对象或结构。页面/节命令与既有命令一样经过客户端白名单、`applyCommand` 与服务器权威权限校验，只读文档不可由 AI 修改；AI 不能修改 AI 配置/密钥/服务地址/模型/语言/署名开关、账号、权限或共享。

策略禁止的命令（不得通过 allowlist，即使模型返回也丢弃）：修改 AI 配置/密钥/服务地址/模型/署名开关、账号、权限、共享、文件系统/网络、扩展安装、任意脚本或 HTML。

## 5. 生命周期与顺序

1. 用户仅在本机配置服务地址/模型/密钥与署名开关（`tfo-ai-config`）；密钥不入服务端。
2. 用户发送对话消息；客户端构建系统提示（完整文档 JSON + 命令参考 + 安全规则）+ 最近历史 + 用户消息，调用用户配置服务地址。
3. 收到回复后解析 `message` 与 `commands`；先按白名单规范化/过滤。
4. 在编辑器中按顺序执行命令（含页面/节命令与 `attribution`）：普通命令先本地乐观应用并同步发送 `input.command`（带上用户选择的 `attribution`），权威 rej/冲突时以 `doc.sync` 快照收敛；`undo`/`redo` 通过权威服务器/本地引擎执行并等待 `doc.sync` 结果后再执行后续命令。
5. 会话线程记录用户消息、助手回复、已应用命令数与失败信息。只读文档不可由 AI 修改。

## 6. 错误目录

| 代码 | 含义 | 可重试 |
| --- | --- | --- |
| `E_AI_ENDPOINT_INVALID`（客户端校验） | 服务地址非 HTTPS 或非 loopback HTTP | 否 |
| `E_AI_KEY_REQUIRED`（客户端校验） | OpenAI-compatible 未配置密钥 | 否 |
| `E_AI_MODEL_REQUIRED`（客户端校验） | 未配置模型名 | 否 |
| `E_AI_HTTP_<status>`（客户端） | 上游服务地址返回非 2xx | 429/5xx 是 |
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
- 破坏性字段变更（如 `attribution` 含义、`{message, commands}` 结构、服务地址路径）需新增主版本命名空间（`tfo-ai-agent.v1` / `tfo-ai-provider.v1`）并保留迁移说明。工具扩展 `tfo-ai-agent.v1` 为向后兼容的可选扩展：不传 `tools` 时保持 v0 单轮请求体与响应结构；带工具的最终回复仍复用 v0 reply schema 与 40 命令白名单；Host/local 无服务端代理时的网页工具优雅不可用并回退单轮。
- 模型输出解析必须向前兼容：未知 command kind 丢弃并记录；无效命令不视为协议崩溃。

## 8. Schema 与一致性证据

- 机器可读 Schema（JSON Schema 2020-12）：
  - `spec/schema/ai/v0/agent-reply.schema.json`
  - `spec/schema/ai/v1/agent-tools.schema.json`（工具扩展 v1）
  - `spec/schema/view/v0/input-command.schema.json`
  - `spec/schema/view/v0/rev-committed.schema.json`
- 一致性用例：`conformance/ai-agent-v0.cases.json`、`conformance/view-api-v0.cases.json`（含 40 命令白名单、页面格式命令、查找/替换与 v1 工具循环/SSRF 用例）
- 自动化证据：`packages/core/test/core.test.ts`、`packages/core/test/ai-tools.test.ts`、`packages/core/test/find-replace.test.ts`、`packages/core/test/page-format.test.ts`、`apps/server/test/server.test.ts`、`apps/server/test/ai-tools.test.ts`、`apps/host-gateway/test/gateway.test.ts`；CI 执行测试与 `npm run protocols:validate`。
