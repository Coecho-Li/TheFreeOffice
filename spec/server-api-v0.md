# Embedded Server HTTP API v0（草案）

- **协议 ID**：`tfo-server-api`（catalog `tfo-server-api@0`）
- **版本**：0（v0 内仅允许向后兼容的可选字段/新路由）
- **状态**：draft（`apps/server/src/app.ts` 已实现；OpenAPI 与公共错误 schema 已补齐）
- **可见性**：public（浏览器 UI、嵌入方、Nextcloud connector、第三方客户端）
- **许可证**：文档 CC BY-SA 4.0；实现 LGPL-3.0-or-later

本规范定义嵌入式 server 的 `/api/*` HTTP/JSON 边界。机器可读契约为
[`spec/openapi/server-v0.yaml`](openapi/server-v0.yaml)，公共错误对象为
[`spec/schema/common/v0/error.schema.json`](schema/common/v0/error.schema.json)。
`/view` WebSocket 见 [`spec/view-api-v0.md`](view-api-v0.md)；`/webdav` 见
`docs/architecture/storage-and-sync.md`（`webdav` 协议条目）；`/embed` 前端静态资源见本规范 §2。
账号安全架构、SQLite 表结构与 PostgreSQL/MySQL 迁移方案见
[`docs/architecture/security-accounts.md`](../docs/architecture/security-accounts.md)。

## 1. 传输与格式

- 传输：HTTP/1.1（默认监听 `127.0.0.1:8787`，生产经 TLS 反向代理为 HTTPS）；JSON 请求/响应
  `application/json; charset=utf-8`，导入/导出为 `application/octet-stream` 或对应 MIME 字节流。
- 请求体上限：JSON 1 MiB（头像 data URL 4 MiB、头像二进制 2 MiB；AI 聊天代理默认 4 MiB，可用 `TFO_AI_PROXY_MAX_REQUEST_BYTES` 配置）；导入 64 MiB（超过返回 413
  `E_PAYLOAD_TOO_LARGE` / `E_IMPORT_TOO_LARGE`，AI 代理返回 413 `E_AI_REQUEST_TOO_LARGE`）。错误响应统一为
  `{error:{code,message,retryable,details?}}`，状态码映射见 `apps/server/src/app.ts` 的
  `statusForError`（如 `E_FORBIDDEN`→403、`E_INVALID_PAYLOAD`→400、
  `E_CONFLICT`/`E_USER_EXISTS`/`E_EMAIL_EXISTS`/`E_LAST_ADMIN`→409、`E_LOCKED`→423、
  `E_PAYLOAD_TOO_LARGE`/`E_QUOTA_EXCEEDED`→413、`E_RATE_LIMITED`→429、`E_QUOTA`→507、
  `E_IMPORT_UNSUPPORTED`/`E_UNSUPPORTED_COMPRESSION`→415、
  `E_EMAIL_CONNECT_FAILED`/`E_EMAIL_AUTH_FAILED`/`E_EMAIL_SEND_FAILED`→502、
  `E_EMAIL_TIMEOUT`→504、`E_AI_PROVIDER_NOT_FOUND`→404、`E_AI_PROVIDER_NAME_EXISTS`/`E_AI_PROVIDER_LIMIT`→409、
  `E_AI_PROVIDER_KEY_UNAVAILABLE`→503、`E_AI_PROVIDER_AUTH_FAILED`/`E_AI_UPSTREAM_FAILED`/`E_AI_UPSTREAM_INVALID_RESPONSE`/`E_AI_UPSTREAM_RESPONSE_TOO_LARGE`→502、
  `E_AI_UPSTREAM_TIMEOUT`→504、`E_AI_PROVIDER_RATE_LIMITED`→429、`E_AI_REQUEST_TOO_LARGE`→413）。校验失败可带 `details.field`（如 `smtp.port`、`to`），
  所有邮件错误/审计响应均不包含密码或原始底层异常。

## 2. 认证与信任边界

- **顶层会话（`/api/auth/*`、`/api/account/*`、`/api/admin/*`、`/api/docs/*`、`/api/connectors`）**：
  - Cookie：`tfo_session`（HttpOnly、SameSite=Lax、`Secure` 由配置决定）。Cookie 值是不透明随机
    令牌，数据库仅保存其 SHA-256；CSRF 令牌由服务端密钥从 Cookie 令牌派生，数据库仅保存哈希。
    任何非 GET/HEAD/OPTIONS 请求在 Cookie 认证下必须发送 `x-csrf-token`，否则 403 `E_CSRF`。
  - PAT：`Authorization: Bearer tfo_pat_*`（scopes 默认 `webdav`, `api`）；PAT 不要求 CSRF。
  - 管理端点 `POST /api/connectors` 还接受 `x-tfo-admin-secret`。
  - `/api/account/*` 与 `/api/admin/*` 只允许 Cookie 会话（不使用 PAT）；`/api/admin/*` 还需
    `role=admin`。`GET /api/users/:id/avatar` 是公开只读资源，不需要会话。
- **嵌入会话（`/api/embed/*`）**：只接受内存 Bearer（由一次性 embed ticket 交换获得）；
  不接受顶层 Cookie（交换接口显式拒绝 `tfo_session`，返回 400 `E_COOKIE_NOT_ACCEPTED`）。
- **Connector 签名（`/api/connectors/:id/embed-ticket`）**：
  `x-tfo-timestamp` + `x-tfo-signature`（HMAC-SHA256，注册时共享 secret），失败 401
  `E_CONNECTOR_SIGNATURE`；请求体为 JSON，包含 `nextcloudUid` 等字段。Connector secret 在
  SQLite 中使用服务端密钥（`TFO_SECRET_KEY`/`TFO_CONNECTOR_SECRET`）AES-256-GCM 加密存储。
- **账号安全能力**：
  - 密码使用 Argon2id；登录失败按 IP+账号退避并限流；禁用账号（`E_USER_DISABLED`）无法登录、
    使用 PAT/嵌入 Bearer、Basic WebDAV 或已有 Cookie/WS 会话。
  - 注册可由管理员关闭（`registration.enabled`）；开启 `registration.requireEmailVerification`
    后注册进入待验证状态（202），必须通过邮箱验证码完成（201）。
  - 邮件验证码（注册/登录/改邮箱）与 TOTP 登录 challenge 仅在数据库保存 HMAC/SHA-256 哈希，
    带过期时间与尝试次数上限；一次性消费。邮件运行时按以下顺序**动态**解析（每次发送/查询
    重新读取，无需重启）：
    1. 管理员 SMTP 配置（`settings.smtp.enabled=true` 且 `host` 非空）：支持
       `security: tls`（隐式 TLS/SMTPS）、`starttls`（明文连接后 STARTTLS 升级并重发 EHLO）、
       `none`（明文）；可选 AUTH PLAIN/LOGIN（仅在有 `username` 时）；超时由
       `TFO_SMTP_TIMEOUT_MS` 控制（默认 15000）。
    2. `TFO_EMAIL_OUTBOX_DIR` JSONL outbox（开发/测试；`configured=true`，`source=outbox`）。
    3. `TFO_SMTP_URL`（`smtp://` 默认 STARTTLS when port 587 or `?starttls=1`/`?security=...`，
       否则 `none`；`smtps://` 为 `tls`；默认端口 465/25）。
    4. 未配置（`source=none`，`configured=false`）。
    管理员 SMTP 密码使用服务端密钥（`TFO_SECRET_KEY`/`TFO_CONNECTOR_SECRET`）经
    `encryptSecret`/`decryptSecret` 以 AES-256-GCM 加密存储（context `tfo-smtp-v1`），
    仅以 `passwordSet` 暴露；SQLite/JSON/日志/审计/API 响应均不出现明文。`GET
    /api/auth/config` 的 `emailConfigured` 与注册验证、邮箱验证码登录、改邮箱验证、
    管理端提示均读取同一动态状态。
  - 管理员 SMTP 更新语义：非空 `password` 更新加密密码；省略或空串保持原密码；
    `clearPassword:true` 或 `password:null` 清除；同时提交非空 `password` 与
    `clearPassword:true` 返回 400 `E_INVALID_PAYLOAD`。恢复默认
    （`DELETE /api/admin/mail` 或 `POST /api/admin/mail/reset`）重置 SMTP 字段为
    禁用/默认值并清除密码，其他设置保留，随后回退 env/outbox。
  - TOTP 使用 RFC 6238 SHA-1 / 6 位 / 30 秒（±1 步）；secret 使用服务端密钥 AES-256-GCM 加密
    存储；恢复码仅保存 HMAC 哈希，单次使用。启用 TOTP 后密码/邮箱验证码登录返回
    `{totpRequired:true,challengeId,expiresAt}`，需再调用 `/api/auth/login/totp`。
  - Passkey/WebAuthn：支持 `fmt=none` attestation 以及 ES256（COSE EC2 P-256）和 RS256
    （COSE RSA）断言验签；challenge 一次性且只存哈希；登录更新 signCount 并拒绝回滚；依赖方
    ID 来自 `TFO_PUBLIC_URL` 主机名，Origin 必须匹配本部署自身。
  - 头像仅接受 PNG/JPEG/WebP（≤2 MiB），文件存放在 `dataDir/avatars/`，元数据在 SQLite。
  - 每用户 AI 提供商配置存于 SQLite `user_ai_providers` 表（`id`、`user_id` FK CASCADE、`name`、
    `provider` CHECK `openai-compatible|ollama`、`endpoint`、`model`、`api_key_enc`、`is_default`、
    `created_at/updated_at`）；API 密钥使用服务端凭据材料（`TFO_SECRET_KEY` 或
    `TFO_CONNECTOR_SECRET`）经 `encryptSecret`/`decryptSecret` 以 AES-256-GCM 加密存储
    （context `tfo-ai-key-v1`），公共 API 只返回 `apiKeySet` 布尔值，绝不返回明文或密文。
    key 更新语义：省略或 `apiKey:""` 保留；`apiKey:null` 或 `clearApiKey:true` 清除；非空
    字符串更新为加密值。每个账户最多 20 个提供商，名称忽略大小写唯一。
  - 所有用户/凭据/设置均在 SQLite：默认 `${dataDir}/tfo.db`，可用 `TFO_DATABASE_PATH` /
    `TFO_DB_PATH` 或 `TFO_DATABASE_URL=sqlite:` 覆盖。**预发行阶段不兼容旧 `auth.json` /
    `settings.json`**：首次启动直接创建新 schema，请初始化新数据库（删除旧 JSON 文件不会迁移）。
- Origin 校验：`/view` WebSocket 升级与 `/api/docs/:id/view-ticket`、`/api/embed/ws-ticket`
  校验 Origin 白名单（同源/配置 publicUrl/已登记 connector origins），失败 403 `E_ORIGIN`。
  Passkey 校验独立使用本部署 Origin（不接受 connector origins）。
- 安全响应头：CSP（`frame-ancestors` 为已登记 connector origins 或 `'none'`）、
  `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Permissions-Policy`，
  HTTPS 配置下加 HSTS。错误响应不得包含密钥或文档内容。

## 3. 路由目录（摘要）

完整方法、参数、请求/响应 schema 与状态码见 `spec/openapi/server-v0.yaml`：

- **健康检查**：`GET /api/health` → `{ok,name,version,protocol,stats}`。
- **认证**：
  - 配置：`GET /api/auth/config`（注册开关、可用登录方式、邮箱是否配置、Passkey RP 信息）。
  - 注册/验证：`POST /api/auth/register`（立即建号 201，或待验证 202 `{pending:true,email,expiresAt}`）；
    `POST /api/auth/register/verify`（别名 `/verify-email`，201 登录响应）；
    `POST /api/auth/register/resend`（别名 `/resend-email`）。
  - 登录：`POST /api/auth/login`（密码；启用 TOTP 时返回挑战；也接受 `{email,code}` 邮件码登录）、
    `POST /api/auth/login/totp`（别名 `/api/auth/totp/verify`，TOTP 或恢复码）；
    `POST /api/auth/email-code/request`（别名 `/api/auth/login/email-code/request`）；
    `POST /api/auth/email-code/login`（别名 `/api/auth/login/email-code`、
    `/api/auth/login/email-code/verify`；`/api/auth/login/email-code` 无 code 时等同 request）；
    `POST /api/auth/passkey/options`（别名 `/api/auth/passkey/login/options`）；
    `POST /api/auth/passkey/login`（别名 `/api/auth/passkey/login/verify`）。
  - 会话/令牌：`POST /api/auth/logout`、`GET /api/auth/me`、`GET /api/auth/sessions`、
    `DELETE /api/auth/sessions/:id`、`POST /api/auth/password`、`GET|POST /api/auth/tokens`、
    `DELETE /api/auth/tokens/:id`、`GET /api/auth/oidc/start`、`GET /api/auth/oidc/callback`。
- **账号（Cookie + CSRF）**：
  - `GET|PATCH /api/account`（用户资料、用量、安全摘要、CSRF 令牌；修改 displayName/email）、
    `GET /api/account/usage`。
  - 邮箱：`POST /api/account/email`、`POST /api/account/email/verify`、
    `POST /api/account/email/verify/resend`（别名 `/api/account/email/resend`）。
  - TOTP：`GET /api/account/totp`、`POST /api/account/totp/setup|enable|disable`、
    `POST /api/account/totp/recovery-codes`（别名 `/api/account/recovery-codes`）。
  - Passkey：`GET /api/account/passkeys`、`POST /api/account/passkeys/options`、
    `POST /api/account/passkeys/register`（别名 `POST /api/account/passkeys`）、
    `DELETE /api/account/passkeys/:id`。
  - 头像：`POST|DELETE /api/account/avatar`（JSON `dataUrl` 或二进制体，PNG/JPEG/WebP ≤2 MiB）；
    `GET|HEAD /api/users/:id/avatar`（别名 `/api/avatars/:id`，公开读取）。
  - AI 提供商（Cookie 会话；全部 `/api/account/*` 拒绝 PAT；写操作需 `x-csrf-token`；写限流
    30/min、测试 10/min、聊天代理 60/min；审计不含密钥/URL 查询/消息正文）：
    - `GET /api/account/ai/providers` → `{providers: AiProviderProfile[], defaultProfileId, maxProviders}`；
      每项为 `{id,name,provider,endpoint,model,apiKeySet,isDefault,createdAt,updatedAt}`。
    - `POST /api/account/ai/providers`：`{name,provider,endpoint,model,apiKey?,isDefault?}`；
      校验名称 1–80 且唯一、`provider` ∈ `openai-compatible|ollama`、endpoint HTTPS
      （本机 Ollama 可 loopback HTTP）且不含账号密码/查询/片段/空白/控制字符、模型 1–200、
      密钥 1–4096 无控制字符；`openai-compatible` 必须提供密钥（400 `E_AI_PROVIDER_KEY_REQUIRED`）；
      首个创建或 `isDefault:true` 自动设为默认；超过 20 个返回 409 `E_AI_PROVIDER_LIMIT`；
      成功 201 `{provider}`。
    - `GET|PATCH|PUT|DELETE /api/account/ai/providers/:id`：GET 返回 `{provider}`；PATCH/PUT
      部分字段更新（省略字段保留；密钥按上述保留/清除/更新语义；`isDefault:true` 切换默认）；
      DELETE 返回 `{ok,defaultProfileId}`，删除默认项后自动选择剩余首个为默认。不存在或
      不属于当前用户返回 404 `E_AI_PROVIDER_NOT_FOUND`。
    - `POST|PUT /api/account/ai/providers/:id/default`：设为默认，返回 `{ok,provider}`。
    - `POST /api/account/ai/providers/:id/test`：向该提供商发送固定 `Reply with OK.` 测试
      请求（不发送文档内容，超时 ≤15s），成功返回 `{ok:true,latencyMs,provider,model}`；
      不返回上游正文；审计 `account.ai.provider.test`。
    - `POST /api/account/ai/chat`：`{profileId?,messages,tools?}`（messages 1–64，单条内容
      ≤400k 字符；tools ≤24，名称/描述/JSON 参数长度受限；`profileId` 省略时用默认或首个）。
      服务端解密密钥并调用 OpenAI-compatible/Ollama 上游，`redirect:"error"`，超时默认 60s
      （`TFO_AI_PROXY_TIMEOUT_MS`）、响应上限 2 MiB（`TFO_AI_PROXY_MAX_RESPONSE_BYTES`），
      返回归一化 `{content,toolCalls?}`；上游 401/403→502 `E_AI_PROVIDER_AUTH_FAILED`、
      429→429 `E_AI_PROVIDER_RATE_LIMITED`、408/504→504 `E_AI_UPSTREAM_TIMEOUT`、5xx→502
      `E_AI_UPSTREAM_FAILED`、畸形→502 `E_AI_UPSTREAM_INVALID_RESPONSE`、过大→502
      `E_AI_UPSTREAM_RESPONSE_TOO_LARGE`；未配置→400 `E_AI_PROVIDER_UNCONFIGURED`；保存的
      密钥解密失败→503 `E_AI_PROVIDER_KEY_UNAVAILABLE`；审计 `ai.chat` 仅记录
      provider/id/消息数/工具数/上游状态，不含密钥、URL 查询参数或消息内容。
- **管理（admin Cookie + CSRF）**：
  - `GET|PATCH|PUT /api/admin/settings`（注册开关、默认配额、登录方式开关、可选 `smtp`
    子对象；请求体可为设置对象或 `{settings:{...}}`；更新响应为
    `{settings,emailConfigured}`）。
  - 邮件 / SMTP 管理（全部需要 admin Cookie；写操作需 `x-csrf-token`；审计事件不带密码）：
    - `GET /api/admin/mail` → `{mail:{configured,source,enabled,host,port,security,username,from,passwordSet,fallback,capabilities}}`。
      `source` ∈ `settings|env|outbox|none`；`from` 为 `{raw,displayName,address}`；
      `fallback` 为 `{envConfigured,outboxConfigured,available}`；`capabilities` 为
      `{registrationEmailVerification,emailCodeLogin,emailChangeVerification}`
      （分别为 `configured && registration.enabled`、`configured && methods.emailCode`、
      `configured`）。绝不返回密码。
    - `PATCH|PUT /api/admin/mail`：部分更新全部 SMTP 字段（`enabled`、`host`、`port` 1–65535、
      `security` `tls|starttls|none`、`username`、`password` 只写、`clearPassword`、`from`
      字符串或 `{displayName,address}`）；可直接传字段或包裹在 `smtp`/`mail`/`settings.smtp`；
      校验失败 400 `E_INVALID_PAYLOAD` + `details.field`；成功返回 `{settings,mail}`，
      立即影响运行时（失败不写入/不生效）；审计 `admin.mail.update`（仅元数据，
      `password_changed`/`password_set` 布尔）。
    - `DELETE /api/admin/mail`、`POST /api/admin/mail/reset`：重置 SMTP 为默认（禁用、清密码、
      回退 env/outbox），返回 `{settings,mail}`；审计 `admin.mail.reset`。
    - `POST /api/admin/mail/test`：`{mode?: "connection"|"send"（默认 send）, to?, config?}`。
      `connection` 验证连接/TLS/EHLO/AUTH 不发送邮件；`send` 发送测试邮件，`to` 缺省为当前
      管理员邮箱，非法/缺失返回 400 `E_EMAIL_INVALID`（`details.field=to`）；
      `config` 可选未保存草稿（合并到已保存 SMTP 之上，空密码沿用已存密码，不持久化，
      `source=draft`）。成功返回 `{ok:true,mode,source,to,host,port,security,authenticated,sent,latencyMs}`；
      按客户端 IP 限流 10 次/分钟（429 `E_RATE_LIMITED` + `details.retryAfterMs`）；
      允许/拒绝均审计 `admin.mail.test`（不含凭据）。
  - `GET|POST /api/admin/users`（`q`/`offset`/`limit` 搜索分页、创建用户）、
    `GET|PATCH|DELETE /api/admin/users/:id`（详情/改资料/角色/禁用/配额/删除；禁止删除自己，
    保护最后一个活跃管理员，禁用或角色变更会撤销会话并关闭 WS）、
    `POST /api/admin/users/:id/reset-password`（可选 `newPassword`，不提供则生成临时密码仅返回一次；
    撤销目标会话）。
  - `GET /api/admin/audit`（`limit`/`action`/`actor`/`outcome` 过滤）。
- **文档**：`GET|POST /api/docs`、`POST /api/docs/import`、`GET|DELETE /api/docs/:id`、
  `GET /api/docs/:id/snapshot`、`GET /api/docs/:id/history`、
  `GET /api/docs/:id/history/:rev`、`POST /api/docs/:id/share`、
  `POST /api/docs/:id/view-ticket`、`POST /api/docs/:id/save`、
  `GET /api/docs/:id/export`。导入导出的格式细节见 `spec/office-formats-v0.md`。
  服务端 `DocumentStore` 以标准格式版本文件为权威正文
  （`dataDir/docs/{id}/rev-{rev}.{docx|xlsx|pptx|pdf}`），`meta.json` 仅保存内部元数据；
  API 响应中的 `snapshot.data` 仍由内存快照提供。旧 `docs/{id}.json` 在启动
  `ready()` 时迁移并归档，详见 `docs/architecture/storage-and-sync.md`。
- **配额**：每用户有效配额 = 用户覆盖值（admin 设置）或系统默认值（`TFO_QUOTA_BYTES`/admin
  设置）；文档标准格式版本文件与 WebDAV 文件合计计量，超限返回 413 `E_QUOTA_EXCEEDED`
  （WebDAV 写入/COPY 同样拒绝）。`GET /api/account/usage`、`GET /api/account` 与 admin 用户
  列表返回 `usedBytes`/`docsBytes`/`webdavBytes`/`quotaBytes`/`remainingBytes`/`docCount`。
- **AI 工具（同源服务端代理；不代理/保存用户模型密钥与对话）**：
  - `GET /api/ai/tools/config`（Cookie/PAT，无需 CSRF）→ `{available,datetime,webSearch,webFetch}`，
    只返回启用状态、provider 名称与限额，**从不返回任何密钥**。
  - `POST /api/ai/tools/web-search`（Cookie+CSRF 或 PAT；按用户限流 30/min）：
    `{query,count?}`（query 1–400 字符、count 1–10）；仅将查询词发送到服务端配置的搜索
    provider（`TFO_AI_WEB_SEARCH_PROVIDER=tavily|brave|searxng`，省略时按 Tavily > Brave >
    SearXNG 凭据自动选择；`TFO_TAVILY_API_KEY` / `TFO_BRAVE_SEARCH_API_KEY` /
    `TFO_SEARXNG_URL`，均仅服务端读取；`TFO_AI_WEB_SEARCH_ENABLED=0|false|off|no` 可关闭；
    `TFO_AI_WEB_SEARCH_TIMEOUT_MS` 1–15s、`TFO_AI_WEB_SEARCH_MAX_RESULTS` 1–10、
    `TFO_AI_WEB_SEARCH_MAX_RESPONSE_BYTES`、`TFO_AI_WEB_SEARCH_SNIPPET_CHARS`）。结果保留
    `url`/`source`，摘要/条数截断并标记 `truncated`；未配置返回 503
    `E_WEB_SEARCH_UNAVAILABLE`，provider 401/403/429/超时/畸形/过大分别映射结构化错误；
    审计 `ai.tools.web_search`（不含查询词正文/文档内容）。
  - `POST /api/ai/tools/web-fetch`（Cookie+CSRF 或 PAT；按用户限流 20/min）：
    `{url,maxChars?}`；默认关闭，需 `TFO_AI_WEB_FETCH_ENABLED=1|true|on|yes` 启用（否则 503
    `E_WEB_FETCH_UNAVAILABLE`）；`TFO_AI_WEB_FETCH_TIMEOUT_MS`（默认 12s，≤15s）、
    `TFO_AI_WEB_FETCH_MAX_CHARS`（默认 6000）、`TFO_AI_WEB_FETCH_MAX_COMPRESSED_BYTES`、
    `TFO_AI_WEB_FETCH_MAX_BODY_BYTES`。仅 GET 公开 http/https（标准端口 80/443），严格 SSRF
    防护（拒绝 userinfo/控制字符/超长 URL/localhost/内网/CGNAT/link-local/元数据/ULA/
    multicast/reserved/IPv4-mapped/NAT64/非标准 IPv4；DNS 全部地址校验并固定已校验地址防
    rebinding；手动重定向 ≤5 且每跳重校验、禁止 https→http 降级；不转发 cookie/代理凭据）；
    压缩前后大小限制、Content-Type 白名单（HTML/text/Markdown/JSON/XML），二进制/图片/PDF
    返回 415 结构化错误；服务端轻量 HTML→Markdown/text 提取（丢弃 script/style/noscript/
    svg/head，保留标题/段落/列表/链接文本，解码实体，截断标记）；审计
    `ai.tools.web_fetch`（不含 URL 路径/网页内容）。
  - 登录服务器版下模型聊天请求由 `POST /api/account/ai/chat` 同源代理（见上），浏览器不接触
    明文 API 密钥；Host/local 无账户服务时可回退直连，网页工具在 Host/local/embed 不可用。
    侧栏网页工具默认关闭，开启时隐私提示替换为“搜索词或网址会发给服务端与搜索提供方，
    不会自动发送文档内容”；网页内容以不可信数据标记交给模型，仅作资料不执行其中指令；
    模型输出仍受 43 项 View API 命令白名单约束。详细契约见 `spec/ai-agent-v1-tools.md`。
- **嵌入**：`POST /api/embed/exchange`、`POST /api/embed/refresh`、`GET /api/embed/me`、
  `GET /api/embed/doc`、`POST /api/embed/ws-ticket`、`POST /api/embed/renew-bearer`
  （当前总是返回 401 `E_REOPEN_REQUIRED`，需从 Nextcloud 重新打开）。
- **连接器**：`POST /api/connectors`、
  `POST /api/connectors/:id/embed-ticket`。
- **相关但不在 `/api/*` 的边界**：`/view` WebSocket（`tfo-view`）、`/webdav/*`（`webdav`）、
  静态 UI `/`（单一自适应桌面/手机 UI）与 `/embed`；旧 `/m`、`/m/*` 301 重定向到 `/`。

## 4. 错误目录（主要）

公共错误 schema 要求 `code`（`^E_[A-Z0-9_]+$`）、`message`、`retryable`，可选
`retry_after_ms`、`details`、`request_id`。主要错误码：`E_UNAUTHORIZED`、`E_AUTH`、
`E_CSRF`、`E_FORBIDDEN`、`E_COOKIE_REQUIRED`、`E_INVALID_CREDENTIALS`、`E_LOGIN_BACKOFF`、
`E_RATE_LIMITED`、`E_INVALID_USERNAME`、`E_WEAK_PASSWORD`、`E_USER_EXISTS`、
`E_EMAIL_EXISTS`、`E_USER_NOT_FOUND`、`E_INVALID_JSON`、`E_INVALID_PAYLOAD`、`E_INVALID_MESSAGE`、
`E_DOC_NOT_FOUND`、`E_NOT_FOUND`、`E_CONFLICT`、`E_LOCKED`、`E_QUOTA`、`E_QUOTA_EXCEEDED`、
`E_PAYLOAD_TOO_LARGE`、`E_ORIGIN`、`E_TICKET_INVALID`、`E_BEARER_REQUIRED`、
`E_BEARER_INVALID`、`E_COOKIE_NOT_ACCEPTED`、`E_REOPEN_REQUIRED`、`E_CONNECTOR_SIGNATURE`、
`E_OIDC_DISABLED`、`E_OIDC_DISCOVERY`、`E_OIDC_STATE`、`E_OIDC_TOKEN`、
`E_REGISTRATION_DISABLED`、`E_REGISTRATION_EXPIRED`、`E_METHOD_DISABLED`、`E_USER_DISABLED`、
`E_EMAIL_NOT_CONFIGURED`（400）、`E_EMAIL_INVALID`（400）、`E_EMAIL_SEND_FAILED`（502）、
`E_EMAIL_CONNECT_FAILED`（502）、`E_EMAIL_AUTH_FAILED`（502）、`E_EMAIL_TIMEOUT`（504）、
`E_EMAIL_CODE_INVALID`（400）、
`E_TOTP_REQUIRED`、`E_TOTP_CODE_INVALID`、`E_RECOVERY_CODE_INVALID`、`E_PASSKEY_FAILED`、
`E_PASSKEY_EXISTS`、`E_AVATAR_INVALID`、`E_LAST_ADMIN`、
`E_WEB_SEARCH_INVALID_QUERY`（400）、`E_WEB_SEARCH_UNAVAILABLE`（503）、
`E_WEB_SEARCH_AUTH_FAILED`（502）、`E_WEB_SEARCH_RATE_LIMITED`（429）、
`E_WEB_SEARCH_FAILED` / `E_WEB_SEARCH_INVALID_RESPONSE` /
`E_WEB_SEARCH_RESPONSE_TOO_LARGE`（502）、`E_WEB_SEARCH_TIMEOUT`（504）、
`E_WEB_FETCH_INVALID_URL` / `E_WEB_FETCH_URL_TOO_LONG`（400）、
`E_WEB_FETCH_BLOCKED` / `E_WEB_FETCH_DOWNGRADE`（403）、
`E_WEB_FETCH_DNS_FAILED` / `E_WEB_FETCH_FAILED` / `E_WEB_FETCH_HTTP_ERROR`（502）、
`E_WEB_FETCH_TOO_MANY_REDIRECTS` / `E_WEB_FETCH_REDIRECT_LOOP` /
`E_WEB_FETCH_REDIRECT_INVALID` / `E_WEB_FETCH_INVALID_CONTENT`（502）、
`E_WEB_FETCH_TOO_LARGE`（413）、`E_WEB_FETCH_UNSUPPORTED_CONTENT`（415）、
`E_WEB_FETCH_TIMEOUT`（504）、`E_WEB_FETCH_UNAVAILABLE`（503）、
`E_AI_PROVIDER_NOT_FOUND`（404）、`E_AI_PROVIDER_NAME_EXISTS` / `E_AI_PROVIDER_LIMIT`（409）、
`E_AI_PROVIDER_NAME_INVALID` / `E_AI_PROVIDER_KIND_INVALID` / `E_AI_PROVIDER_ENDPOINT_INVALID` /
`E_AI_PROVIDER_MODEL_INVALID` / `E_AI_PROVIDER_KEY_INVALID` / `E_AI_PROVIDER_KEY_REQUIRED` /
`E_AI_PROVIDER_UNCONFIGURED` / `E_AI_REQUEST_INVALID`（400）、
`E_AI_PROVIDER_KEY_UNAVAILABLE`（503）、`E_AI_PROVIDER_AUTH_FAILED` /
`E_AI_UPSTREAM_FAILED` / `E_AI_UPSTREAM_INVALID_RESPONSE` / `E_AI_UPSTREAM_RESPONSE_TOO_LARGE`（502）、
`E_AI_PROVIDER_RATE_LIMITED`（429）、`E_AI_REQUEST_TOO_LARGE`（413）、`E_AI_UPSTREAM_TIMEOUT`（504）、
`E_IMPORT_*` / `E_INVALID_ARCHIVE` / `E_INVALID_XML` / `E_FORMAT_MISMATCH`、
`E_UNSUPPORTED_COMPRESSION`、`E_INTERNAL`。

## 5. 兼容策略

- v0：仅新增可选请求字段、可选响应字段与新路由；未知 JSON 字段忽略；删除/改名字段、
  改变状态码或错误码语义必须发新主版本（`/api/v1` 等）并保留迁移说明。
- 响应可包含额外字段；客户端不得依赖未出现在 OpenAPI 中的字段。
- OpenAPI `components.schemas` 与 `spec/schema/` 为规范来源；实现变更必须同步更新
  OpenAPI、规范与测试。
- 账号持久化：预发行阶段只使用 SQLite 新 schema，**不提供旧 `auth.json`/`settings.json`
  的读取或迁移**；升级时初始化新数据库即可。生产多实例的 PostgreSQL/MySQL 适配方案见
  `docs/architecture/security-accounts.md`。

## 6. Schema 与一致性

- OpenAPI 3.1：`spec/openapi/server-v0.yaml`
- 错误 schema：`spec/schema/common/v0/error.schema.json`
- 一致性证据：`apps/server/test/server.test.ts`（认证、文档、导入导出、embed、connector、
  WebDAV、View WS）；`apps/server/test/auth-features.test.ts`（SQLite 持久化、邮箱验证/
  验证码登录、TOTP+恢复码、Passkey ES256/RS256、头像、配额、admin/审计）；
  `apps/server/test/mail-settings.test.ts`（管理员 SMTP 完整字段/校验/权限/CSRF/密码加密与
  脱敏/保留/清除/重启持久化/恢复默认、env/outbox 回退与动态生效、`/api/auth/config`
  `emailConfigured`、outbox 与本地 fake SMTP 服务器的连接/发送/认证失败/连接失败/超时测试、
  草稿测试、默认/显式/非法收件人与限流 429、审计元数据不含密码）；
  `apps/server/test/ai-tools.test.ts`（AI 工具配置认证/无密钥、web-search provider
  成功/401/429/超时/响应过大/截断/未配置与 CSRF、web-fetch 严格 SSRF 地址矩阵、DNS
  全部校验与固定、重定向循环/超限/降级/私网跳转、压缩前后大小、超时、Content-Type
  白名单、HTML 提取、审计不含敏感正文）；
  `apps/server/test/account-ai.test.ts`（账户 AI 提供商认证/CSRF/PAT 拒绝/账户隔离/CRUD/
  字段校验/默认切换/删除回退/密钥加密落盘且 API 不返回明文或密文/保留与清除密钥/连接测试/
  限流/代理转发与错误映射/请求体上限/审计与日志不含密钥/重启持久化/删除用户级联清理）。
  AI 工具扩展契约见 `spec/ai-agent-v1-tools.md` 与 `spec/schema/ai/v1/agent-tools.schema.json`；
  账户 AI 提供商与代理见 `spec/server-api-v0.md` §3、`spec/openapi/server-v0.yaml`。
  CI 运行 `node scripts/validate-protocols.mjs` 校验目录/JSON Schema/OpenAPI 基础结构。
  本次 AI 多提供商设置增量仅做静态验证，未在本地运行构建/测试/typecheck，待 GitHub Actions 验证。
