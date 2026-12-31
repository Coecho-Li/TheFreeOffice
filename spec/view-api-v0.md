# View API v0 规范（草案，供实现与一致性套件使用）

状态：v0 基线。许可证：CC BY-SA 4.0（文档），实现为 LGPL-3.0-or-later。

## 1. 传输与连接

- 端点：`GET /view`，HTTP/1.1 Upgrade 到 WebSocket（生产为 `wss://`）。
- 必须协商子协议 `tfo-view.v0`；缺少该子协议返回 `426 Upgrade Required`。
- Origin 必须位于允许集合：同源（按 `Host` 或配置的公共 URL）或已登记连接器 origin。未通过返回 `403`。
- 单条连接多路复用多个 view/文档消息；服务器接收的最大帧 8 MiB（`max_frame_bytes`）。
- 连接后客户端必须首先发送 `hello`。除 `hello` 外，其他消息在认证前均返回 `error`。
- 票据：由已认证 HTTPS 接口签发的一次性高熵票据（TTL 60s），通过 `hello.ticket` 首帧传递，**不放 URL**。一次性消费，绑定账号、文档、权限与 Origin。

### 1.1 Hello

```json
{
  "type": "hello",
  "protocol": { "name": "tfo-view", "major": 0 },
  "ticket": "<opaque>",
  "capabilities": { "tile_sizes": [256], "compression": ["png"], "a11y": true },
  "last_event_seq": 0,
  "unacked": ["txn-id"],
  "view_id": "view-..."
}
```

服务器回复 `welcome`（失败时 `error` 并以 4401 关闭）：

```json
{
  "type": "welcome",
  "connection_id": "...",
  "protocol": { "name": "tfo-view", "major": 0, "minor": 0 },
  "capabilities": {
    "tile_sizes": [256, 512],
    "compression": ["png"],
    "command_extensions": true,
    "a11y": true,
    "replay": true,
    "max_frame_bytes": 8388608,
    "heartbeat_ms": 15000
  },
  "warnings": []
}
```

- 消息、字段与状态以 `spec/schema/view/v0/*.schema.json` 为准；当前 schema 覆盖 handshake（`hello`、`welcome`）、文档 attach/sync、view 生命周期、`input.command`/`ack`、`error` 通用事件信封、`snapshot` 与 `rev.committed`。

能力协商：双方支持的集合取交集；服务端默认能力（`a11y: true`、`compression: ["png"]`、`replay: true`、`max_frame_bytes: 8388608`、`heartbeat_ms: 15000`）在 v0 目标中不可降级；当前实现接受客户端将 `command_extensions`/`a11y` 置为 `false` 并忽略未知能力字段。协议主版本不匹配返回 `E_PROTOCOL_VERSION`。

## 2. 控制消息（JSON 文本帧）

客户端二进制帧在 v0 不支持，返回 `E_UNEXPECTED_BINARY`。

| 类型 | 方向 | 说明 |
| --- | --- | --- |
| `doc.attach` | C→S | `{doc_id, request_id?}`；回复 `doc.attached` 含 `rev`、`permission`、`readonly`、`snapshot`；Host 本地网关额外返回 `local:true` 与相对 `path?` |
| `doc.sync` | C→S / S→C | 请求 `{type:"doc.sync", request_id?}`；回复同类型消息含 `snapshot`、`rev`（server 还含 `seq`，Host 当前省略 `seq`） |
| `view.create` | C→S | 创建用户 view；回复 `view.created`（`view_id`、`user_id`、`permission`） |
| `view.close` | C→S | 释放 view（`view_id?`，省略时使用连接当前 view）；回复 `view.closed`（`view_id`） |
| `input.command` | C→S | 语义输入事务，见 §3 |
| `tile.get` | C→S | 请求区域 tile；服务器先发二进制 PNG 帧，再发 `tile.data`（当前为合成 64×64 PNG） |
| `cursor.update` | C→S | 广播 presence；服务器对其他连接发 `cursor.updated` |
| `save.request` | C→S | 原子保存并推进持久化 ETag；回复 `save.status` |
| `ping` / `pong` | C↔S | 应用层心跳；服务器同时每 15s 发 WebSocket ping |
| `rev.committed` | S→all | 权威提交事件（含 `rev`、`parent_rev`、`hash`、`ts`、`author`、`attribution`、`view_id`、`changed_ranges`；schema 见 `rev-committed.schema.json`） |
| `tiles.invalidated` | S→all | `{rev, seq, rect}` |
| `save.status` | S→C/all | `{status:"saved", rev, etag}`（可带 `request_id`） |
| `cursor.updated` | S→others | `{view_id, user_id, cursor:{view_id,user_id,anchor,head}}` |
| `session.closed` | S→all | 会话撤销/权限回收/文档删除（`reason` 如 `E_FORBIDDEN`、`E_DOC_DELETED`、`E_SESSION_REVOKED`） |
| `permission.changed` | S→all | 权限降级（`doc_id`、`permission`）；编辑器立即变只读 |
| `resync_required` | S→C | 重放缓冲不足（`rev`、`seq`），客户端应 `doc.sync` |
| `replay.complete` | S→C | 重连后重放结束（`seq`） |
| `error` | S→C | `{request_id?, error: {code, message, retryable?, retry_after_ms?}}`；`TfoError` 派生错误包含 `retryable`，部分内联错误当前省略该字段（客户端按 `false` 处理）；schema 见 `error.schema.json` |

未知消息类型必须被忽略或返回 `E_UNKNOWN_MESSAGE`，不得断开连接（协议错误除外）。

## 3. 语义输入与事务确认

客户端只发送语义命令，不发送像素或原始按键流：

```json
{
  "type": "input.command",
  "view_id": "view-1",
  "txn_id": "t-...",
  "seq": 12,
  "kind": "text.insert",
  "payload": { "targetId": "b-1", "offset": 2, "text": "hi" }
}
```

命令种类（v0，共 33 项；“AI 用户可编辑语义命令集”完整等于本列表）：

- `text.insert` / `text.delete`：Writer block、PDF page 文本。
- `format.block`：Writer 样式局部更新，支持 `blockType`、`level`、`bold`、`italic`、`underline`、`strike`、`align`、`fontSize`、`fontFamily`、`color`、`highlight`、`superscript`、`subscript`、`indent`、`lineSpacing`、`spaceBefore`、`spaceAfter`、`listStyle`；未提供字段保持原值。
- `writer.addBlock`：`{id?, afterId?, blockType, text?, level?, listStyle?}`，在指定块后插入（`listStyle` 为 `bullet|number`）；`id` 由客户端生成时必须全局唯一，重复返回 `E_INVALID_PAYLOAD`。
- `writer.insertBlock`：`{index?, block: {id, type, text, level?, ...formatting}}`，在零基索引位置插入完整块；重复 `id` 返回 `E_INVALID_PAYLOAD`（通常作为 `writer.deleteBlock` 的逆操作使用）。
- `writer.deleteBlock`：`{targetId}`；允许删除后为空但至少保留结构一致。
- `writer.moveBlock`：`{targetId, direction: "up" | "down"}`；移动块并返回反向移动的逆操作。
- `writer.insertTable`：`{id, afterId?, index?, rows: string[][], headerRow?}`；创建表格块（含表头首行标记），重复 `id` 返回 `E_INVALID_PAYLOAD`。
- `writer.setPageSetup`：`{size?, orientation?, margin?, header?, footer?}`；页面尺寸 `a4|letter`、方向 `portrait|landscape`、边距（mm，5..40）、页眉页脚。
- `table.setCell`：`{targetId, row, col, value}`；更新表格单元格文本并返回旧值逆操作。
- `table.addRow` / `table.deleteRow`：`{targetId, index?, cells?}` / `{targetId, row}`；增删表格行并保留被删行数据用于撤销。
- `table.addColumn` / `table.deleteColumn`：`{targetId, index?, cells?}` / `{targetId, col}`；增删表格列并保留被删列数据用于撤销。
- `calc.set`：`{row, col, value}`，空值清空单元格；`=` 开头为公式。
- `calc.format`：`{row, col, bold?, italic?, underline?, align?, color?, background?, fontSize?, numberFormat?}`；单元格样式与数字格式（`general|number|currency|percent|date|text`）。
- `calc.insertRows` / `calc.deleteRows`：`{index, count?, cells?, styles?}` / `{index, count?}`；插入/删除行并同步平移单元格与样式（公式文本按字面保存，适配器接入真实 LOK 后由引擎重算引用）。
- `calc.insertCols` / `calc.deleteCols`：`{index, count?, cells?, styles?}` / `{index, count?}`；插入/删除列并同步平移单元格与样式（公式文本按字面保存，适配器接入真实 LOK 后由引擎重算引用）。
- `slide.update`：`{slideId, title?, body?, notes?, layout?, background?}`；版式 `title|title-content|section|blank`，背景为颜色字符串。
- `impress.addSlide`：`{id?, afterId?, title?, body?, notes?, layout?, background?}`，在指定页后插入；重复 `id` 返回 `E_INVALID_PAYLOAD`。
- `impress.insertSlide`：`{index?, slide: {id, title, body, notes?, layout?, background?}}`，在零基索引位置插入完整幻灯片；重复 `id` 返回 `E_INVALID_PAYLOAD`（通常作为 `impress.deleteSlide` 的逆操作使用）。
- `impress.deleteSlide`：`{slideId}`。
- `impress.moveSlide`：`{slideId, direction: "up" | "down"}`；移动幻灯片并返回反向移动的逆操作。
- `impress.duplicateSlide`：`{slideId, id?}`；复制指定幻灯片（保留文本、版式与背景），重复 `id` 返回 `E_INVALID_PAYLOAD`。
- `pdf.addPage`：`{id?, afterId?, text?}`；追加/在指定页后插入 PDF 页面文本层。
- `pdf.insertPage`：`{index, page: {id?, text?}}`；在零基索引位置插入页面（用于撤销删除）。
- `pdf.deletePage`：`{pageId}`；删除页面并保留逆操作数据。
- `pdf.movePage`：`{pageId, direction: "up" | "down"}`；移动页面并返回反向移动的逆操作。
- `doc.setTitle`：`{title}`。
- `undo` / `redo`：**每用户独立** 撤销/重做栈，不撤销其他用户事务；上述新增结构命令必须提供可逆 payload，撤销栈与重做栈保持一致。

所有命令的 payload 由 `spec/schema/view/v0/input-command.schema.json` 约束命令 `kind` 枚举；页面初始化/引擎适配细节见 `docs/architecture/feature-audit.md`。

### 3.1 AI 内容署名与 AI Agent

- `input.command` 可带可选 `attribution`：`"user"`（默认）或 `"ai"`；其他值返回 `E_INVALID_MESSAGE`。真实用户名规则为 `^[a-zA-Z0-9.-]{3,64}$`（允许 `-`，禁止 `_`；`_` 保留给系统身份扩展）。
- `attribution:"ai"` 时，服务器以已认证用户名派生非账号伪身份 `${username}_AI` 作为 `author`；`rev.committed` 与快照同时记录 `attribution:"ai"`。普通编辑保持现有账号作者行为与 `attribution:"user"`。完整契约见 `spec/ai-agent-v0.md`。
- “AI 内容署名”是仅由用户在本机控制的前端设置；AI 模型输出只能提出用户可用的语义文档命令（与 §3 命令集一致，含表格、页面设置、Calc 行列/格式、Impress 版式/复制移动、PDF 页面操作及 `undo`/`redo`），经客户端白名单过滤后按普通 `input.command` 事务提交，不能修改 AI 配置、账号、权限或共享。

确认规则：

- 成功：服务器向发起连接发 `ack`：`{type:"ack", txn_id, status:"ok", rev, seq}`，并向所有已 attach 连接（含发起者）广播 `rev.committed` 与 `tiles.invalidated`。
- 拒绝：`ack` 带 `status:"rejected"` 与 `error`（如 `E_FORBIDDEN`、`E_VIEW_NOT_FOUND`、`E_TARGET_NOT_FOUND`、`E_RATE_LIMITED`、`E_NOTHING_TO_UNDO`）。拒绝不推进 rev/seq。
- 幂等：`(view_id, txn_id)` 重复提交返回原 ack，标记 `duplicate: true`，不重复应用。
- 权限：命令到达时服务器重新读取权威文档权限并与票据权限取最小值；只读连接写入返回 `E_FORBIDDEN`。
- 顺序：单文档单一权威事件流；`seq` 单调递增。客户端以 `rev` 判断状态新旧。

## 4. 二进制帧

仅服务器→客户端（v0）。帧头 20 字节，小端：

| 偏移 | 长度 | 字段 |
| --- | --- | --- |
| 0 | 4 | magic `TFO0`（0x304f4654 LE） |
| 4 | 1 | version = 0 |
| 5 | 1 | type = 1（tile PNG；0 保留给 JSON 控制） |
| 6 | 2 | flags（bit0 keyframe） |
| 8 | 8 | seq（u64 LE） |
| 16 | 4 | payload length（u32 LE） |
| 20 | N | payload |

v0 payload 为 PNG tile。“最小 PNG”实现用于合成数据；接入 LOK 后替换为真实渲染 tile，帧格式不变。超过 `max_frame_bytes` 的帧必须拒绝。

## 5. 重连、重放与重同步

- 客户端重连时在 `hello.last_event_seq` 提供已收到的最后事件序号。
- 服务端重放缓冲保留最近 500 个事件（`eventLimit`）。若 `last_event_seq` 覆盖不到缓冲起点，`doc.attach` 后回复 `resync_required`，客户端调用 `doc.sync` 获取完整快照；否则逐一发送缺失的 `rev.committed`，最后发 `replay.complete`。
- 本地 Host 网关复用同一协议模型，`welcome.capabilities.local = true`，快照来自本地引擎。

## 6. 错误码（摘要）

`E_PROTOCOL_VERSION`、`E_TICKET_REQUIRED`、`E_TICKET_INVALID`、`E_ALREADY_HELLO`、`E_NOT_AUTHENTICATED`、`E_UNKNOWN_MESSAGE`、`E_INVALID_MESSAGE`、`E_INVALID_PAYLOAD`、`E_VIEW_NOT_FOUND`、`E_DOC_NOT_FOUND`、`E_TARGET_NOT_FOUND`、`E_COMMAND_UNSUPPORTED`、`E_FORBIDDEN`、`E_RATE_LIMITED`、`E_NOTHING_TO_UNDO`、`E_NOTHING_TO_REDO`、`E_UNEXPECTED_BINARY`、`E_FRAME_INVALID`、`E_INTERNAL`。

## 7. 一致性套件

`conformance/view-api-v0.cases.json` 列出 v0 必测用例；`apps/server/test/server.test.ts`、`apps/host-gateway/test/gateway.test.ts` 与 `packages/core/test/core.test.ts` 为可执行证据。机器可读 Schema 位于 `spec/schema/view/v0/`：`snapshot.schema.json`、`hello.schema.json`、`welcome.schema.json`、`doc-attach.schema.json`、`doc-attached.schema.json`、`doc-sync.schema.json`、`view-create.schema.json`、`view-close.schema.json`、`input-command.schema.json`、`ack.schema.json`、`error.schema.json`、`event.schema.json`、`rev-committed.schema.json`。`scripts/validate-protocols.mjs` 静态校验 schema/JSON/catalog 引用；二进制 IDL、AsyncAPI 与可执行 schema runner 仍为后续项。任何协议字段变化必须同步更新 `packages/core/src/protocol.ts`、`packages/core/src/capabilities.json`、本规范、Schema 与一致性用例。
