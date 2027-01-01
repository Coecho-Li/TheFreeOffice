# Host Local Loopback API v0（草案）

- **协议 ID**：`tfo-host-api`（catalog `tfo-host-api@0`）
- **版本**：0
- **状态**：draft（参考实现 `apps/host-gateway/src/app.ts` 已存在；OpenAPI 已补齐）
- **可见性**：public（随桌面/Android Host 打包的 Web UI）
- **许可证**：文档 CC BY-SA 4.0；实现 LGPL-3.0-or-later

本规范定义 Host 本地网关的 loopback HTTP 接口（bootstrap、`/host/*`）以及 `/view` WebSocket
的复用关系。机器可读契约见 [`spec/openapi/host-v0.yaml`](openapi/host-v0.yaml)。
`/view` 的消息与二进制帧遵循 [`spec/view-api-v0.md`](view-api-v0.md)（子协议 `tfo-view.v0`），
本规范不重复定义。

## 1. 传输与安全边界

- 传输：HTTP/1.1，仅绑定 `127.0.0.1`/loopback；响应带 CSP、`nosniff`、`no-referrer`、
  `Permissions-Policy` 与 `Cache-Control: no-store`（JSON 响应）。
- 认证：一次性 bootstrap token → `tfo_host` 会话 Cookie（`HttpOnly`、`SameSite=Strict`、
  `Path=/`，有效期 12 小时，进程内存储）。所有 `/host/*` 路由要求有效 Cookie；
  POST 路由还要求 `x-csrf-token`（由 `GET /host/me` 返回的 `csrfToken` 提供），
  缺失/不匹配返回 403 `E_CSRF`，未认证返回 401 `E_HOST_AUTH`。
- Origin：`/view` WebSocket 升级要求 Origin 精确等于 `http://127.0.0.1:<port>` 或
  `http://localhost:<port>`（失败 403）；HTTP `/host/*` 当前依赖 loopback 绑定 +
  `SameSite=Strict` Cookie + CSRF 头，未单独校验 Origin。
- 本地文件访问限制在 `localRoot` 下；路径穿越返回 400 `E_PATH_TRAVERSAL`；
  文件/文档不存在返回 404 `E_DOC_NOT_FOUND`，已有文件冲突返回 409 `E_FILE_EXISTS`。
- Host 网关不直接暴露本地引擎；经 UDS 长度前缀 IPC 调用 `apps/local-engine`
  （见 `spec/engine-ipc-v0.md`）。UI 不直接连接本地引擎。

## 2. 路由目录

完整请求/响应 schema 与错误见 `spec/openapi/host-v0.yaml`：

| 方法与路径 | 认证 | 说明 |
| --- | --- | --- |
| `GET /app?bootstrap=<token>` | bootstrap token（一次性） | 成功设置 `tfo_host` Cookie 并 302 到 `/app/`；失败 401 `E_BOOTSTRAP_INVALID` |
| `GET /host/me` | Cookie | `{mode:"local", user, csrfToken, capabilities}`；`capabilities` 字段为 `local_lok`、`offline`、`webdav_host`、`ai_sidebar`、`a11y_mirror`、`standard_formats`（当前参考网关均为 `true`，其中 `local_lok` 实际连接参考引擎替身） |
| `POST /host/logout` | Cookie + CSRF | 撤销会话并清除 Cookie，返回 `{ok:true}` |
| `GET /host/files` | Cookie | `{files:[{path,name,size,mtimeMs,kind}]}`，按 mtime 降序，递归深度 ≤ 3 |
| `POST /host/files/create` | Cookie + CSRF | 请求 `{name?,title?,kind?}`；按 `kind` 默认扩展名（`writer->.docx`、`calc->.xlsx`、`impress->.pptx`、`pdf->.pdf`；ODF/文本扩展名可选）创建并保存真实标准格式文件，返回 201 打开结果（含 `format`/`mime`）与票据；显式 `.tfo`/未知扩展名返回 415 `E_FORMAT_UNSUPPORTED`，kind/扩展名不匹配返回 400 `E_FORMAT_MISMATCH` |
| `POST /host/files/import?filename=<name>` | Cookie + CSRF | 请求体为原始文件字节（≤ 64 MiB）；导入标准 Office/文本格式后写入本地根目录并打开，返回 201 结果与票据；也接受 `x-tfo-filename`；拒绝 `.tfo`（415 `E_IMPORT_UNSUPPORTED`） |
| `POST /host/files/open` | Cookie + CSRF | 请求 `{path,kind?}`；打开已存在文件，返回 200 结果与票据；已有 `.tfo` 仅可只读打开用于迁移 |
| `POST /host/files/ticket` | Cookie + CSRF | 请求 `{docId}`；为已打开文档签发 60s 一次性 `/view` 票据，返回 `{docId,ticket,expiresAt}` |
| `POST /host/files/save` | Cookie + CSRF | 请求 `{docId}`；调用引擎按文件扩展名原子保存为标准格式，返回 `{status:"saved",rev,etag,path,format,mime}`；保存 `.tfo` 返回 415 `E_FORMAT_UNSUPPORTED` 且不修改原文件 |
| `POST /host/files/delete` | Cookie + CSRF | 请求 `{path}`；删除文件/目录，返回 `{ok:true}` |

其他静态路由（`/app/`、`/`）由 Host 提供单一自适应打包 UI；旧 `/m`、`/m/*` 301
重定向到 `/`；未匹配的 `/host/*` 返回 404 `E_NOT_FOUND`。`/view` WebSocket 升级复用 `tfo-view.v0`；`welcome.capabilities.local = true`，
`doc.attached` 额外包含 `local:true` 与相对路径 `path`。当前 Host View 实现未实现
`view.close`、`permission.changed` 等 server 侧部分事件，能力以实际实现为准。

## 3. 打开/导入结果与票据

`/host/files/create`、`/host/files/import`、`/host/files/open` 成功返回：

```json
{
  "docId": "local-...",
  "path": "relative/name.docx",
  "title": "Document",
  "kind": "writer",
  "format": "docx",
  "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "rev": 0,
  "snapshot": { "rev": 0, "parentRev": null, "hash": "...", "ts": 0, "author": "system", "data": {} },
  "ticket": "<opaque one-time ticket>",
  "expiresAt": 0
}
```

`format`/`mime` 在标准/文本格式文件中返回；只读打开的 legacy `.tfo` 可省略。`ticket`
一次性、绑定文档与 Origin、TTL 60s；仅用于随后 `/view` 的 `hello.ticket`，不得放入 URL。

## 4. 错误目录

Host 错误体当前为 `{error:{code,message}}`（部分路径可含 `retryable`）。主要错误码：
`E_BOOTSTRAP_INVALID`（401）、`E_HOST_AUTH`（401）、`E_CSRF`（403）、`E_PATH_TRAVERSAL`（400）、
`E_INVALID_PAYLOAD`（400）、`E_FILE_EXISTS`（409）、`E_DOC_NOT_FOUND`（404）、
`E_NOT_FOUND`（404）、`E_UI_NOT_BUILT`（404）、`E_IMPORT_FAILED`/`E_INVALID_ARCHIVE`/
`E_INVALID_XML`/`E_FORMAT_MISMATCH`（400）、`E_IMPORT_TOO_LARGE`（413）、
`E_IMPORT_UNSUPPORTED`/`E_UNSUPPORTED_COMPRESSION`/`E_FORMAT_UNSUPPORTED`（415）、
`E_INTERNAL`（500）。
公共 HTTP 错误目标 schema 见 `spec/schema/common/v0/error.schema.json`（Host v0 目前不总是
包含 `retryable`，客户端将其缺省视为 `false`）。

## 5. 兼容策略与一致性

- v0 内新增可选字段/新路由；破坏性变更需新主版本命名空间。
- OpenAPI：`spec/openapi/host-v0.yaml`；OpenAPI 复用通用错误 schema。
- 一致性证据：`apps/host-gateway/test/gateway.test.ts`（bootstrap/Cookie/CSRF、文件列表/创建/
  导入/打开/保存/删除、`/view` WebSocket 主路径）；CI 运行
  `node scripts/validate-protocols.mjs` 校验声明与文件存在性。
