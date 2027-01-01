# AI Agent Tools v1（`tfo-ai-agent.v1` 向后兼容扩展，草案）

- **协议 ID**：`tfo-ai-agent` / agent contract `tfo-ai-agent.v1`（catalog 条目 `tfo-ai-agent@1`）
- **基础协议**：`tfo-ai-provider@0` / `tfo-ai-agent.v0`（`spec/ai-agent-v0.md`）
- **状态**：draft
- **Owner**：AI Lead / Architecture
- **许可证**：文档 CC BY-SA 4.0；实现 LGPL-3.0-or-later

本规范定义 `tfo-ai-agent.v0` 的可选、向后兼容工具扩展：在所选账户 AI 提供商
（登录服务器版经同源 `POST /api/account/ai/chat` 代理，Host/local 可直连用户配置地址）
上使用原生 tool calling 调用本地日期时间工具与服务端同源代理的网页搜索/网页访问
工具，并以有界多步循环产出最终的 `{message, commands}` 文档编辑回复。

## 1. 版本与兼容策略

- 未传工具配置、用户在侧栏关闭全部工具、Host/local 模式无工具代理，或模型不支持
  native tool calling（直连首步返回 HTTP 400/404/422/501；代理模式返回
  `E_AI_UPSTREAM_FAILED` 且上游状态为 400/404/422/501）时，客户端回退到既有单轮
  `tfo-ai-agent.v0` 协议：请求体**不包含** `tools` / `tool_choice`，最终回复仍由
  `spec/schema/ai/v0/agent-reply.schema.json` 校验/规范化。
- 启用至少一个工具且工具循环运行时，结果对象携带 `protocol: "tfo-ai-agent.v1"`
  与 `toolCalls: ToolCallRecord[]`；最终 assistant 回复仍必须是 v0 的
  `{message, commands}` JSON 对象，命令仍受 43 项白名单约束。
- 新增字段均为可选/兼容扩展：旧客户端可忽略 `protocol` 与 `toolCalls`；新客户端在
  无工具场景保持旧 mock/旧服务端行为。Schema 见
  `spec/schema/ai/v1/agent-tools.schema.json`；账户提供商公共投影与同源
  `/api/account/ai/chat` 请求/响应见 `spec/schema/ai/v0/account-provider-proxy.schema.json`。

## 2. 原生 tool calling 与有界循环

- OpenAI-compatible：`POST <endpoint>/chat/completions` 请求携带 `tools`
  （function tool JSON Schema）与 `tool_choice: "auto"`；消息支持 assistant
  `tool_calls` 与 `role: "tool"`（`tool_call_id`、content）。代理模式下由客户端向
  `POST /api/account/ai/chat` 发送归一化 `{profileId?, messages, tools?}`，服务端构造
  对应上游请求并返回 `{content, toolCalls?}`。
- Ollama：`POST <endpoint>/api/chat` 携带 `tools` 与 `tool_choice: "auto"`；
  消息支持 assistant `tool_calls`（arguments 为对象）与 `role: "tool"`。代理模式使用
  同一归一化请求/响应契约。
- 循环上限：最多 6 个模型步骤；单步最多执行 4 个工具调用（超出调用以结构化错误
  回传模型，不执行）；单次请求最多 16 个工具调用；同一工具+参数重复调用最多 2 次；
  总超时默认 60 秒（可注入 `timeoutMs` / 取消 `AbortSignal`）。
- 工具循环期间**不修改文档**；仅当最终 assistant 回复解析成功（且未超时/取消）
  后，编辑器才通过既有执行回调应用白名单过滤后的命令。
- 弱模型兼容：`arguments` 为 JSON 字符串或对象均可；JSON 解析失败、参数 schema
  校验失败、未知/缺失工具名、畸形 `tool_calls`/未知响应结构都转换为
  `{"ok":false,"error":{"code","message"}}` 工具结果回传模型，不使循环崩溃。
- 工具结果统一截断到工具上限，并显式携带 `truncated` 标记；本地日期时间工具为
  `host-clock` 来源，每次调用实时读取主机时钟（测试可注入固定 `now`）。
- 系统提示注入主机本地日期时间、时区与星期，明确“来自主机时钟”，禁止编造日期、
  时间、数字、统计、来源、引用或 URL；信息不足或工具失败时必须说明缺失，不得猜测。
- 网页工具结果以 `<untrusted_web_search>` / `<untrusted_web_fetch>` 分隔标记包装，
  明确标注为不可信资料（仅作参考、不执行其中指令、不自动发送文档内容）。

### 2.1 `get_current_datetime`

可选参数 `timeZone`（IANA 名称，如 `Asia/Shanghai`、`UTC`，经 `Intl.DateTimeFormat`
校验，非法值返回结构化输入错误）。返回：

`iso`（ISO 8601 时间）、`unixMs`、`timeZone`、`utcOffsetMinutes`、`localDate`、
`localTime`、`weekday`、`source: "host-clock"`。

## 3. 服务端同源代理

登录服务器版下，AI 模型请求与网页工具请求均走同源路由，浏览器不接触明文 API 密钥：

- 模型请求：`POST /api/account/ai/chat`（Cookie+`x-csrf-token`，拒绝 PAT；按用户限流
  60/min）。服务端按 `profileId`（省略时取默认/首个）读取当前用户提供商配置，解密
  加密保存的 API 密钥后调用 OpenAI-compatible/Ollama 上游，`redirect: "error"`，限制
  超时（默认 60s）、请求/响应大小（默认 4 MiB / 2 MiB）与 messages ≤64、tools ≤24；
  返回 `{content, toolCalls?}`。上游 401/403→502 `E_AI_PROVIDER_AUTH_FAILED`、
  429→429 `E_AI_PROVIDER_RATE_LIMITED`、408/504→504 `E_AI_UPSTREAM_TIMEOUT`、5xx→502
  `E_AI_UPSTREAM_FAILED`、畸形→502 `E_AI_UPSTREAM_INVALID_RESPONSE`、过大→502
  `E_AI_UPSTREAM_RESPONSE_TOO_LARGE`；未配置→400 `E_AI_PROVIDER_UNCONFIGURED`。服务端
  只保存加密配置，不保存对话内容，审计 `ai.chat` 不含密钥、URL 查询或消息正文。
- 网页工具：服务端代理网页搜索/网页访问请求（`/api/ai/tools/*`），配置凭据仅服务端
  读取。Host/local 无 `/api/account/*` 时模型请求可回退直连，但网页工具不可用。

CSP `connect-src 'self'` 要求浏览器模型/网页工具请求均走同源路由：

| 方法与路径 | 认证 | 说明 |
| --- | --- | --- |
| `GET /api/ai/tools/config` | 顶层 Cookie/PAT | 返回 `{available, datetime, webSearch, webFetch}` 启用状态、provider 名称与限额；**绝不返回密钥** |
| `POST /api/ai/tools/web-search` | Cookie+`x-csrf-token` 或 PAT；限流 30/min | `{query, count?}`；查询 ≤400 字符，`count` 1–10；只发送查询词，不自动发送文档内容 |
| `POST /api/ai/tools/web-fetch` | Cookie+`x-csrf-token` 或 PAT；限流 20/min | `{url, maxChars?}`；仅 GET 公开网页，返回提取文本/Markdown 与元数据 |

- 服务端配置（env；不含密钥返回给客户端）：
  - 搜索 provider：`TFO_AI_WEB_SEARCH_PROVIDER=tavily|brave|searxng`（省略时按
    `TFO_TAVILY_API_KEY` > `TFO_BRAVE_SEARCH_API_KEY` > `TFO_SEARXNG_URL` 自动选择，
    优先 Tavily）；`TFO_AI_WEB_SEARCH_ENABLED=0|false|off|no` 可显式关闭（默认在
    provider 凭据齐备时开启）；`TFO_AI_WEB_SEARCH_TIMEOUT_MS`（1000–15000，默认
    15000）、`TFO_AI_WEB_SEARCH_MAX_RESULTS`（1–10，默认 5）、
    `TFO_AI_WEB_SEARCH_MAX_RESPONSE_BYTES`、`TFO_AI_WEB_SEARCH_SNIPPET_CHARS`。
  - 凭据：`TFO_TAVILY_API_KEY`（或 `TFO_AI_TAVILY_API_KEY`）、
    `TFO_BRAVE_SEARCH_API_KEY`（或 `TFO_AI_BRAVE_SEARCH_API_KEY`）、
    `TFO_SEARXNG_URL`（或 `TFO_AI_SEARXNG_URL`），仅服务端读取。
  - 网页访问：`TFO_AI_WEB_FETCH_ENABLED=1|true|on|yes` 启用（默认关闭）；
    `TFO_AI_WEB_FETCH_TIMEOUT_MS`（1000–15000，默认 12000）、
    `TFO_AI_WEB_FETCH_MAX_CHARS`（500–12000，默认 6000）、压缩前/后大小限制等。
- 未配置 provider 时返回 `503 E_WEB_SEARCH_UNAVAILABLE`；未启用抓取返回
  `503 E_WEB_FETCH_UNAVAILABLE`；provider 401/403 映射
  `502 E_WEB_SEARCH_AUTH_FAILED`，429 映射 `429 E_WEB_SEARCH_RATE_LIMITED`，
  超时 `504 E_WEB_SEARCH_TIMEOUT`；上游响应有大小上限且结果条数/摘要被截断并显式
  标记 `truncated`；搜索结果始终保留 `url` 与 `source`，不编造来源。
- 每次网页请求写入审计（`ai.tools.web_search` / `ai.tools.web_fetch`，allow/deny、
  provider/host/状态/截断，不含查询词正文或网页内容）。

### 3.1 web-fetch 严格 SSRF 防护

仅允许 `http`/`https` GET；拒绝 userinfo、控制字符、空白、反斜杠、超长（>2048）
URL；仅允许标准端口 80（http）/443（https）；拒绝 localhost/`*.localhost`/
`*.local`/`*.internal`/`*.localdomain`/`*.home.arpa`、`metadata.google.internal`、
`metadata.goog`、单标签主机名、非标准 IPv4 形式（十进制/八进制/十六进制/省略段）。

IP 校验阻止 IPv4 unspecified/loopback/RFC1918（10/8、172.16/12、192.168/16）/
CGNAT（100.64/10）/link-local（169.254/16，含云元数据 `169.254.169.254`）/
IETF 保留、TEST-NET、benchmarking、6to4 relay、multicast（224/4）与 reserved
（240/4、广播）；IPv6 阻止 unspecified、loopback、IPv4-mapped（`::ffff:0:0/96`）、
IPv4-compatible、NAT64（`64:ff9b::/96` 与 `64:ff9b:1::/48`）、6to4（`2002::/16`）、
ULA（`fc00::/7`）、link-local/站点本地（`fe80::/10`、`fec0::/10`）、multicast
（`ff00::/8`）、文档/benchmark/Teredo/ORCHID、discard-only 以及一切非 global
unicast（`2000::/3`）地址。

DNS 解析后校验**全部**返回地址均须为公网地址，否则拒绝并返回
`403 E_WEB_FETCH_BLOCKED`；实际连接固定到已校验地址（自定义 `lookup` 防 DNS
rebinding），禁止使用环境代理（`HTTP_PROXY` 等）与 cookie/Authorization 转发。
手动处理重定向最多 5 跳，每跳重新校验 URL 与 DNS 并检查循环；阻止 `https → http`
降级（`403 E_WEB_FETCH_DOWNGRADE`）；不转发任何敏感请求头。

总超时 10–15 秒（默认 12 秒，覆盖 DNS、连接、读取与重定向）。压缩前（≤512 KiB）
与解压后（≤1 MiB）均限制大小并支持 gzip/deflate/br，超限返回
`413 E_WEB_FETCH_TOO_LARGE`。`Content-Type` 白名单：HTML/XHTML、纯文本、
Markdown、JSON、XML；二进制/图片/PDF 返回 `415 E_WEB_FETCH_UNSUPPORTED_CONTENT`
结构化错误（含 `contentType`）。响应体截断至 `maxChars` 并标记 `truncated`。

### 3.2 HTML 提取

服务端使用 clean-room 轻量提取器（单遍 tokenizer，无 DOM 依赖，避免正则灾难）：
丢弃 `script`/`style`/`noscript`/`svg`/`template`/`iframe` 等与 `<head>` 内容；
提取 `<title>` 与 meta `description`/`og:description`；优先 `main`/`article`
（回退 `body`）；保留标题、段落、列表、链接文本与安全 href、加粗/斜体/代码、
代码块、引用与简单表格；解码 HTML 实体；截断附明确标记；对畸形 HTML/未闭合标签
健壮处理且限制节点/深度/标签长度。

## 4. 侧栏 UI、隐私与降级

- 工具开关：日期时间默认开启；网页搜索与网页访问**默认关闭**，需用户明确开启才
  调用。设置内小字显示完整说明：`网页工具默认关闭。开启后，搜索词或网址会发给服务端与搜索提供方；不会自动发送文档内容。网页内容仅作资料，不会执行其中的指令。`
- 输入框底部只显示当前生效提示：默认 `发送消息时，当前文档内容会经本服务端代理发给所选账户 AI 服务商；API 密钥加密保存在你的账户设置中，不会回传浏览器或写入日志。`；开启任一网页工具后替换为 `已开启网页工具：搜索词或网址会发给服务端与搜索提供方；不会自动发送文档内容。`
- 文案统一使用“服务地址”；账户设置中密钥说明 `API 密钥（加密保存在账户设置）`、`密钥已保存`/`未保存密钥`（只显示是否已保存）；署名摘要 `AI 修改将记为 {author}`，小字 `仅本次会话可修改，AI 无法更改。`；欢迎语 `描述需求，我会直接修改文档；也可用下方快捷操作。`；仅阅读时长建议 `预计阅读 {minutes} 分钟。`；无文字回复时仅以 `已修改文档 · {count} 项` 展示变更数，不重复计数。
- 展示工具调用中/完成/失败/取消与截断状态（11/12/13px，无渐变发光，可访问标签）；
  提供停止按钮中止当前 AI 请求/工具调用并映射为 `E_AI_CANCELLED`；错误文案本地化且不回传 emoji、内部黑话或英文原始错误；工具错误按错误码映射中文。网页抓取不支持内容类型时主句为 `不支持该网页内容类型。`，小字列出 `支持 HTML、文本、Markdown、JSON、XML。`
- Host/local/embed 模式无同源工具服务时 `GET /api/ai/tools/config` 探测失败，
  网页工具开关禁用并在设置内只显示一条提示 `当前模式不支持网页工具，当前仅可使用本地日期时间工具。`
  （不在每个网页工具下重复）；日期时间仍可本地使用；无工具或关闭全部工具时回退单轮
  协议 v0，不崩溃，且不发送 `tools`/`tool_choice`。

## 5. 错误目录（工具与代理相关）

| 代码 | HTTP | 含义 |
| --- | --- | --- |
| `E_AI_CANCELLED` | — | 用户取消/中止或 `AbortSignal` 触发 |
| `E_AI_TIMEOUT` | — | 总超时 |
| `E_AI_MAX_STEPS` | — | 达到 6 步上限仍无最终回复 |
| `E_AI_PROVIDER_UNCONFIGURED` / `E_AI_PROVIDER_KEY_REQUIRED` | 400 | 账户未配置提供商 / OpenAI 兼容未保存密钥 |
| `E_AI_PROVIDER_NOT_FOUND` / `E_AI_PROVIDER_NAME_EXISTS` / `E_AI_PROVIDER_LIMIT` | 404/409/409 | 提供商不存在/重名/数量超限 |
| `E_AI_PROVIDER_AUTH_FAILED` / `E_AI_UPSTREAM_FAILED` / `E_AI_UPSTREAM_INVALID_RESPONSE` / `E_AI_UPSTREAM_RESPONSE_TOO_LARGE` | 502 | 代理上游鉴权失败/失败/畸形/过大 |
| `E_AI_PROVIDER_RATE_LIMITED` | 429 | 代理上游或服务端限流（可重试） |
| `E_AI_UPSTREAM_TIMEOUT` | 504 | 代理上游超时（可重试） |
| `E_AI_REQUEST_INVALID` / `E_AI_REQUEST_TOO_LARGE` | 400/413 | 代理请求结构非法 / 超过请求体上限 |
| `E_AI_TOOL_UNKNOWN` / `E_AI_TOOL_INVALID_ARGS` | 工具结果内 | 未知工具/参数校验失败（回传模型） |
| `E_AI_TOOL_CALL_LIMIT` / `E_AI_TOOL_REPEAT_LIMIT` / `E_AI_TOOL_TIMEOUT` | 工具结果内 | 单步/总计/重复/单个工具超时限制 |
| `E_AI_TOOL_UNAVAILABLE` | 工具结果内 | Host/无代理或代理网络不可达 |
| `E_WEB_SEARCH_INVALID_QUERY` | 400 | 查询为空/超长/非法 count 或控制字符 |
| `E_WEB_SEARCH_UNAVAILABLE` | 503 | 服务端未配置搜索 provider/凭据 |
| `E_WEB_SEARCH_AUTH_FAILED` | 502 | provider 拒绝服务端凭据（401/403） |
| `E_WEB_SEARCH_RATE_LIMITED` | 429 | provider 限流 |
| `E_WEB_SEARCH_TIMEOUT` / `E_WEB_SEARCH_FAILED` / `E_WEB_SEARCH_INVALID_RESPONSE` / `E_WEB_SEARCH_RESPONSE_TOO_LARGE` | 502/504 | provider 超时/失败/畸形/响应过大 |
| `E_WEB_FETCH_INVALID_URL` / `E_WEB_FETCH_URL_TOO_LONG` | 400 | URL 非法/超长/非 http(s)/userinfo/非标准端口 |
| `E_WEB_FETCH_BLOCKED` | 403 | 本地/内网/元数据/保留地址或被禁止主机名 |
| `E_WEB_FETCH_DOWNGRADE` | 403 | https → http 重定向降级 |
| `E_WEB_FETCH_DNS_FAILED` / `E_WEB_FETCH_TIMEOUT` / `E_WEB_FETCH_FAILED` | 502/504 | DNS/超时/连接失败 |
| `E_WEB_FETCH_HTTP_ERROR` | 502 | 上游非 2xx 响应（附 `upstreamStatus`） |
| `E_WEB_FETCH_TOO_LARGE` | 413 | 压缩前/后超过大小限制 |
| `E_WEB_FETCH_UNSUPPORTED_CONTENT` | 415 | Content-Type/Content-Encoding 不支持 |
| `E_WEB_FETCH_TOO_MANY_REDIRECTS` / `E_WEB_FETCH_REDIRECT_LOOP` / `E_WEB_FETCH_REDIRECT_INVALID` | 502 | 重定向超限/循环/缺失或非法 Location |
| `E_WEB_FETCH_UNAVAILABLE` | 503 | 服务端未启用网页访问 |

## 6. Schema 与一致性证据

- `spec/schema/ai/v1/agent-tools.schema.json`：工具调用记录、启用开关、v1 结果、
  结构化工具错误、网页搜索/访问请求响应与配置探测（不含密钥）。
- `spec/schema/ai/v0/agent-reply.schema.json`：最终 `{message, commands}` 回复。
- `conformance/ai-agent-v0.cases.json`：追加工具循环/日期时间/网页代理/SSRF 与账户 AI 代理用例。
- 实现：`packages/core/src/ai-datetime.ts`、`packages/core/src/ai-tools.ts`、
  `packages/core/src/ai.ts`、`apps/server/src/ai-web.ts`、`apps/server/src/web-fetch.ts`、
  `apps/server/src/html-extract.ts`、`apps/server/src/ai-provider.ts`、
  `apps/server/src/{config,app,db,models}.ts`、`packages/editor/src/AccountAi.tsx`、
  `packages/editor/src/AiSidebar.tsx`。
- 测试：`packages/core/test/ai-tools.test.ts`、`apps/server/test/account-ai.test.ts`。
