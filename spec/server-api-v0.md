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
- 请求体上限：JSON 1 MiB（头像 data URL 4 MiB、头像二进制 2 MiB）；导入 64 MiB（超过返回 413
  `E_PAYLOAD_TOO_LARGE` / `E_IMPORT_TOO_LARGE`）。错误响应统一为
  `{error:{code,message,retryable}}`，状态码映射见 `apps/server/src/app.ts` 的
  `statusForError`（如 `E_FORBIDDEN`→403、`E_INVALID_PAYLOAD`→400、
  `E_CONFLICT`/`E_USER_EXISTS`/`E_EMAIL_EXISTS`/`E_LAST_ADMIN`→409、`E_LOCKED`→423、
  `E_PAYLOAD_TOO_LARGE`/`E_QUOTA_EXCEEDED`→413、`E_RATE_LIMITED`→429、`E_QUOTA`→507、
  `E_IMPORT_UNSUPPORTED`/`E_UNSUPPORTED_COMPRESSION`→415、`E_EMAIL_SEND_FAILED`→502）。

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
    带过期时间与尝试次数上限；一次性消费。邮件通过 `TFO_SMTP_URL` 自研 SMTP 客户端或
    `TFO_EMAIL_OUTBOX_DIR` JSONL outbox 发送。
  - TOTP 使用 RFC 6238 SHA-1 / 6 位 / 30 秒（±1 步）；secret 使用服务端密钥 AES-256-GCM 加密
    存储；恢复码仅保存 HMAC 哈希，单次使用。启用 TOTP 后密码/邮箱验证码登录返回
    `{totpRequired:true,challengeId,expiresAt}`，需再调用 `/api/auth/login/totp`。
  - Passkey/WebAuthn：支持 `fmt=none` attestation 以及 ES256（COSE EC2 P-256）和 RS256
    （COSE RSA）断言验签；challenge 一次性且只存哈希；登录更新 signCount 并拒绝回滚；依赖方
    ID 来自 `TFO_PUBLIC_URL` 主机名，Origin 必须匹配本部署自身。
  - 头像仅接受 PNG/JPEG/WebP（≤2 MiB），文件存放在 `dataDir/avatars/`，元数据在 SQLite。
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
- **管理（admin Cookie + CSRF）**：
  - `GET|PATCH|PUT /api/admin/settings`（注册开关、默认配额、登录方式开关；请求体可为设置对象或
    `{settings:{...}}`）。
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
`E_EMAIL_NOT_CONFIGURED`、`E_EMAIL_SEND_FAILED`、`E_EMAIL_INVALID`、`E_EMAIL_CODE_INVALID`、
`E_TOTP_REQUIRED`、`E_TOTP_CODE_INVALID`、`E_RECOVERY_CODE_INVALID`、`E_PASSKEY_FAILED`、
`E_PASSKEY_EXISTS`、`E_AVATAR_INVALID`、`E_LAST_ADMIN`、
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
  验证码登录、TOTP+恢复码、Passkey ES256/RS256、头像、配额、admin/审计）；CI 运行
  `node scripts/validate-protocols.mjs` 校验目录/JSON Schema/OpenAPI 基础结构。
