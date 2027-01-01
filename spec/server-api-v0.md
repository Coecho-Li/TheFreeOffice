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

## 1. 传输与格式

- 传输：HTTP/1.1（默认监听 `127.0.0.1:8787`，生产经 TLS 反向代理为 HTTPS）；JSON 请求/响应
  `application/json; charset=utf-8`，导入/导出为 `application/octet-stream` 或对应 MIME 字节流。
- 请求体上限：JSON 1 MiB；导入 64 MiB（超过返回 413 `E_PAYLOAD_TOO_LARGE` /
  `E_IMPORT_TOO_LARGE`）。错误响应统一为 `{error:{code,message,retryable}}`，状态码映射见
  `apps/server/src/app.ts` 的 `statusForError`（如 `E_FORBIDDEN`→403、`E_INVALID_PAYLOAD`→400、
  `E_CONFLICT`/`E_USER_EXISTS`→409、`E_LOCKED`→423、`E_PAYLOAD_TOO_LARGE`→413、
  `E_RATE_LIMITED`→429、`E_QUOTA`→507、`E_IMPORT_UNSUPPORTED`/`E_UNSUPPORTED_COMPRESSION`→415）。

## 2. 认证与信任边界

- **顶层会话（`/api/auth/*`、`/api/docs/*`、`/api/connectors`）**：
  - Cookie：`tfo_session`（HttpOnly、SameSite=Lax、`Secure` 由配置决定）。任何非
    GET/HEAD/OPTIONS 请求在 Cookie 认证下必须发送 `x-csrf-token`，否则 403 `E_CSRF`。
  - PAT：`Authorization: Bearer tfo_pat_*`（scopes 默认 `webdav`, `api`）；PAT 不要求 CSRF。
  - 管理端点 `POST /api/connectors` 还接受 `x-tfo-admin-secret`。
- **嵌入会话（`/api/embed/*`）**：只接受内存 Bearer（由一次性 embed ticket 交换获得）；
  不接受顶层 Cookie（交换接口显式拒绝 `tfo_session`，返回 400 `E_COOKIE_NOT_ACCEPTED`）。
- **Connector 签名（`/api/connectors/:id/embed-ticket`）**：
  `x-tfo-timestamp` + `x-tfo-signature`（HMAC-SHA256，注册时共享 secret），失败 401
  `E_CONNECTOR_SIGNATURE`；请求体为 JSON，包含 `nextcloudUid` 等字段。
- Origin 校验：`/view` WebSocket 升级与 `/api/docs/:id/view-ticket`、`/api/embed/ws-ticket`
  校验 Origin 白名单（同源/配置 publicUrl/已登记 connector origins），失败 403 `E_ORIGIN`。
- 安全响应头：CSP（`frame-ancestors` 为已登记 connector origins 或 `'none'`）、
  `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Permissions-Policy`，
  HTTPS 配置下加 HSTS。错误响应不得包含密钥或文档内容。

## 3. 路由目录（摘要）

完整方法、参数、请求/响应 schema 与状态码见 `spec/openapi/server-v0.yaml`：

- **健康检查**：`GET /api/health` → `{ok,name,version,protocol,stats}`。
- **认证/账号**：`POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/logout`、
  `GET /api/auth/me`、`GET /api/auth/sessions`、`DELETE /api/auth/sessions/:id`、
  `POST /api/auth/password`、`GET|POST /api/auth/tokens`、`DELETE /api/auth/tokens/:id`、
  `GET /api/auth/oidc/start`、`GET /api/auth/oidc/callback`。
- **文档**：`GET|POST /api/docs`、`POST /api/docs/import`、`GET|DELETE /api/docs/:id`、
  `GET /api/docs/:id/snapshot`、`GET /api/docs/:id/history`、
  `GET /api/docs/:id/history/:rev`、`POST /api/docs/:id/share`、
  `POST /api/docs/:id/view-ticket`、`POST /api/docs/:id/save`、
  `GET /api/docs/:id/export`。导入导出的格式细节见 `spec/office-formats-v0.md`。
  服务端 `DocumentStore` 以标准格式版本文件为权威正文
  （`dataDir/docs/{id}/rev-{rev}.{docx|xlsx|pptx|pdf}`），`meta.json` 仅保存内部元数据；
  API 响应中的 `snapshot.data` 仍由内存快照提供。旧 `docs/{id}.json` 在启动
  `ready()` 时迁移并归档，详见 `docs/architecture/storage-and-sync.md`。
- **嵌入**：`POST /api/embed/exchange`、`POST /api/embed/refresh`、`GET /api/embed/me`、
  `GET /api/embed/doc`、`POST /api/embed/ws-ticket`、`POST /api/embed/renew-bearer`
  （当前总是返回 401 `E_REOPEN_REQUIRED`，需从 Nextcloud 重新打开）。
- **连接器**：`POST /api/connectors`、
  `POST /api/connectors/:id/embed-ticket`。
- **相关但不在 `/api/*` 的边界**：`/view` WebSocket（`tfo-view`）、`/webdav/*`（`webdav`）、
  静态 UI `/`、`/m/`、`/embed`。

## 4. 错误目录（主要）

公共错误 schema 要求 `code`（`^E_[A-Z0-9_]+$`）、`message`、`retryable`，可选
`retry_after_ms`、`details`、`request_id`。主要错误码：`E_UNAUTHORIZED`、`E_AUTH`、
`E_CSRF`、`E_FORBIDDEN`、`E_COOKIE_REQUIRED`、`E_INVALID_CREDENTIALS`、`E_LOGIN_BACKOFF`、
`E_RATE_LIMITED`、`E_INVALID_USERNAME`、`E_WEAK_PASSWORD`、`E_USER_EXISTS`、
`E_USER_NOT_FOUND`、`E_INVALID_JSON`、`E_INVALID_PAYLOAD`、`E_INVALID_MESSAGE`、
`E_DOC_NOT_FOUND`、`E_NOT_FOUND`、`E_CONFLICT`、`E_LOCKED`、`E_QUOTA`、
`E_PAYLOAD_TOO_LARGE`、`E_ORIGIN`、`E_TICKET_INVALID`、`E_BEARER_REQUIRED`、
`E_BEARER_INVALID`、`E_COOKIE_NOT_ACCEPTED`、`E_REOPEN_REQUIRED`、`E_CONNECTOR_SIGNATURE`、
`E_OIDC_DISABLED`、`E_OIDC_DISCOVERY`、`E_OIDC_STATE`、`E_OIDC_TOKEN`、
`E_IMPORT_*` / `E_INVALID_ARCHIVE` / `E_INVALID_XML` / `E_FORMAT_MISMATCH`、
`E_UNSUPPORTED_COMPRESSION`、`E_INTERNAL`。

## 5. 兼容策略

- v0：仅新增可选请求字段、可选响应字段与新路由；未知 JSON 字段忽略；删除/改名字段、
  改变状态码或错误码语义必须发新主版本（`/api/v1` 等）并保留迁移说明。
- 响应可包含额外字段；客户端不得依赖未出现在 OpenAPI 中的字段。
- OpenAPI `components.schemas` 与 `spec/schema/` 为规范来源；实现变更必须同步更新
  OpenAPI、规范与测试。

## 6. Schema 与一致性

- OpenAPI 3.1：`spec/openapi/server-v0.yaml`
- 错误 schema：`spec/schema/common/v0/error.schema.json`
- 一致性证据：`apps/server/test/server.test.ts`（认证、文档、导入导出、embed、connector、
  WebDAV、View WS）；CI 运行 `node scripts/validate-protocols.mjs` 校验目录/JSON Schema/OpenAPI 基础结构。
