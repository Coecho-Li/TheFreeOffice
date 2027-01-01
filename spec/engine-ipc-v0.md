# Local Engine IPC v0（草案，现状与目标）

- **协议 ID**：`tfo-engine-ipc`（catalog `tfo-engine-ipc@0`）
- **版本**：0（当前实现为长度前缀 JSON 帧；目标 JSON-RPC 2.0 为后续计划，尚未实现）
- **状态**：draft（`apps/local-engine` 与 `apps/host-gateway/src/engine-client.ts` 已有参考实现）
- **可见性**：internal（公共 Web UI 不直接使用；经 Host loopback `/view` 转发）
- **许可证**：文档 CC BY-SA 4.0；实现 LGPL-3.0-or-later

本规范如实描述 `apps/local-engine` 当前私有 IPC 线格式与方法，并明确与目标架构
（`docs/architecture/host-engine-ipc.md`）的差距。JSON-RPC 2.0 控制协议与二进制 tile
帧是 **planned** 目标，不属于已实现的 v0 行为。

## 1. 传输与分帧（现状）

- 传输：Unix domain socket（默认 `/tmp/tfo-local-engine.sock`，可由 `TFO_ENGINE_SOCKET` 覆盖）。
  Windows named pipe / Android Binder 为后续目标。
- 分帧：每个帧为 **4 字节大端无符号长度前缀** + UTF-8 JSON 对象正文。
  不是 newline-delimited JSON，也不是 JSON-RPC 2.0。
- 最大正文：16 MiB（`JsonFrameParser` 默认值）；超过返回帧级错误 `E_FRAME_TOO_LARGE`
  并关闭连接。单连接串行请求/响应，无通知、无取消、无并发多路复用。
- 帧级解析失败返回 `{id: null, ok: false, error: {code: "E_FRAME", message: ...}}`
  后销毁连接；响应按请求 `id` 匹配（Host `EngineClient` 使用递增整数）。

## 2. 消息信封（现状）

请求（`spec/schema/engine/v0/request.schema.json`）：

```json
{ "id": 1, "method": "ping", "params": {} }
```

响应（`spec/schema/engine/v0/response.schema.json`）：

```json
{ "id": 1, "ok": true, "result": { "pong": true } }
```

```json
{ "id": 1, "ok": false, "error": { "code": "E_DOC_NOT_FOUND", "message": "Local document not opened" } }
```

当前错误对象只有 `code` 与 `message`；`retryable`、`details`、`data.tfo_code` 为后续目标。

## 3. 认证与信任边界

- 当前：依赖 UDS 路径/文件系统权限；**没有** per-launch connection token、OS peer uid 校验或握手。
- `open`/`save`/`attach`/`snapshot`/`command`/`close` 直接传递本地文件绝对路径与文档 id；
  不提供 opaque capability handle。Host 网关限制 Web 侧文件路径不得逃逸 `localRoot`，
  但引擎 IPC 本身不校验路径。
- 公共 Web UI 不直接连接本地引擎；必须经 `apps/host-gateway` 的 `/host/*` 与 `/view`。

## 4. 方法目录（现状）

方法由 `apps/local-engine/src/engine.ts` 的字符串 `switch` 分派：

| 方法 | 参数 | 结果（摘要） |
| --- | --- | --- |
| `ping` | `{}` | `{pong:true, engine:"tfo-local-engine", lok_adapter:"mock-2026"}` |
| `open` | `{path, docId?, title?, kind?}` | `{docId, rev, snapshot, path, kind, title}`；读取已有 legacy `.tfo`（只读兼容）、标准格式/文本或纯文本回退；非 envelope 的 `.tfo` 返回 `E_FORMAT_UNSUPPORTED` |
| `attach` | `{docId}` | `{docId, rev, snapshot, path, kind, title}` |
| `snapshot` | `{docId}` | `{rev, snapshot, seq, dirty}` |
| `command` | `{docId, view_id, txn_id, seq, kind, payload, attribution?, username?}` | `{ack, event, duplicate}` |
| `save` | `{docId}` | `{status:"saved", rev, etag, path, format, mime}`；按扩展名序列化标准/文本/PDF 格式并临时文件 + rename 原子替换；`.tfo`/未知或缺失扩展名返回 `E_FORMAT_UNSUPPORTED`，绝不写 JSON 封装/改动原文件 |
| `close` | `{docId}` | `{closed:true}`；若 dirty 先按上述标准格式规则写回文件（legacy `.tfo` 失败且不改动原文件） |

未知方法返回 `E_ENGINE_METHOD`。

## 5. 目标（planned，未实现）

- 保留长度前缀分帧，升级为标准 **JSON-RPC 2.0**：`jsonrpc:"2.0"`、`id/method/params/result/error`，
  `error.data` 携带 `{tfo_code, retryable, retry_after_ms?, details?}`；通知无 `id`；
  取消通过 `$/cancelRequest` 或显式 `cancel`。
- 请求/通知区分、连接握手与能力协商、per-launch token / peer 校验、多连接/并发请求、
  超时与重连、opaque DocumentRef/capability handle（禁止裸路径跨边界）、二进制 tile 帧。
- 目标迁移属于协议修订，届时新增对应 schema/规范条目并更新 catalog 状态；在此之前
  `tfo-engine-ipc@0` 保持现状描述，不静默改变线格式语义。

## 6. 错误码（现状）

`E_FRAME`、`E_FRAME_TOO_LARGE`、`E_ENGINE_METHOD`、`E_ENGINE`，以及由 `@tfo/core`
`validateInputCommand`/`DocSession`/格式导入与持久化抛出的 `E_INVALID_PAYLOAD`、
`E_DOC_NOT_FOUND`、`E_FORMAT_MISMATCH`、`E_FORMAT_UNSUPPORTED`、`E_IMPORT_*` 等。

## 7. 兼容策略

- 当前帧格式 v0 仅内部使用；新增请求字段/方法必须是可选的，未知请求字段忽略。
- 任何不兼容变更（包括切换到 JSON-RPC 2.0 信封）必须通过新的协议修订/schema 与 catalog
  更新显式声明，不伪装为向后兼容的 v0 变更。

## 8. Schema 与一致性

- `spec/schema/engine/v0/request.schema.json`
- `spec/schema/engine/v0/response.schema.json`
- 现有可执行证据：`apps/host-gateway/test/gateway.test.ts` 通过 Host 网关与
  `LocalEngine`/`EngineClient` 覆盖 open/attach/snapshot/command/save/close 主路径，
  含标准格式原子保存、legacy `.tfo` 只读打开与保存拒绝；独立 IPC 帧/错误一致性套件仍为 planned。
