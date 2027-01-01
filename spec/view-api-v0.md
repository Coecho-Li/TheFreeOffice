# View API v0 规范（草案，供实现与一致性套件使用）

状态：v0 基线（v0 minor 1：Writer 页面格式模型、43 条语义命令（含 Impress 形状命令）、幻灯片真实形状模型与可选 `page_format: 1`、`find_replace: 1` 能力）。许可证：CC BY-SA 4.0（文档），实现为 LGPL-3.0-or-later。

## 1. 传输与连接

- 端点：`GET /view`，HTTP/1.1 Upgrade 到 WebSocket（生产为 `wss://`）。
- 必须协商子协议 `tfo-view.v0`；缺少该子协议返回 `426 Upgrade Required`。
- Origin 必须位于允许集合：同源（按 `Host` 或配置的公共 URL）或已登记连接器 origin。未通过返回 `403`。
- 单条连接多路复用多个 view/文档消息；WebSocket `maxPayload` 为 8 MiB（整条消息，含 20 字节二进制帧头），参考解码器 `max_frame_bytes` 默认 8388608 限制二进制 payload（`packages/core/src/protocol.ts`）。
- 连接后客户端必须首先发送 `hello`。除 `hello` 外，其他消息在认证前均返回 `error`。
- 票据：由已认证 HTTPS 接口签发的一次性高熵票据（TTL 60s），通过 `hello.ticket` 首帧传递，**不放 URL**。一次性消费，绑定账号、文档、权限与 Origin。

### 1.1 Hello

```json
{
  "type": "hello",
  "protocol": { "name": "tfo-view", "major": 0, "minor": 1 },
  "ticket": "<opaque>",
  "capabilities": { "tile_sizes": [256], "compression": ["png"], "a11y": true },
  "last_event_seq": 0,
  "unacked": ["txn-id"],
  "view_id": "view-..."
}
```

服务器回复 `welcome`（失败时 `error` 并以 4401 关闭；Host 本地网关对协议版本不匹配以 4400 关闭，对无效票据以 4401 关闭）：

```json
{
  "type": "welcome",
  "connection_id": "...",
  "protocol": { "name": "tfo-view", "major": 0, "minor": 1 },
  "capabilities": {
    "tile_sizes": [256, 512],
    "compression": ["png"],
    "command_extensions": true,
    "a11y": true,
    "replay": true,
    "max_frame_bytes": 8388608,
    "heartbeat_ms": 15000,
    "page_format": 1,
    "find_replace": 1
  },
  "warnings": []
}
```

- 消息、字段与状态以 `spec/schema/view/v0/*.schema.json` 为准；当前 schema 覆盖 handshake（`hello`、`welcome`）、文档 attach/sync、view 生命周期、`input.command`/`ack`、`error` 通用事件信封、`snapshot` 与 `rev.committed`。
- 二进制帧（服务器→客户端 tile 帧）的规范性线格式见 [`spec/idl/view-frame-v0.md`](idl/view-frame-v0.md)；AsyncAPI 3 通道/消息发现文档见 [`spec/asyncapi/view-v0.yaml`](asyncapi/view-v0.yaml)。AsyncAPI 仅用于发现/文档，规范载荷仍以 `spec/schema/` 与 IDL 为准。

能力协商：`tile_sizes` 与 `compression` 取双方交集，空交集时回退服务端默认并写入 `welcome.warnings`；`max_frame_bytes` 按 `min(服务端上限, max(4096, trunc(客户端值)))` 收敛；客户端将 `command_extensions` 或 `a11y` 显式置为 `false` 时服务端对应能力降级为 `false`；未知能力字段被忽略。`replay: true`、`heartbeat_ms: 15000`、`page_format: 1` 与 `find_replace: 1` 当前由服务端固定宣告；`a11y: true` 目前仅是能力协商标志，**`/view` 的 a11y 消息流尚未实现**（可访问性镜像由 `packages/core/src/a11y.ts` 与编辑器本地构建，不通过网络传输），客户端不得因 `a11y: true` 假定额外消息存在。`page_format: 1` 是可选能力：服务端在 v0 minor 1 的 `welcome.capabilities` 中宣告，表示支持结构化页面设置、页眉页脚槽位、分栏、多节与分页/分节符命令；旧客户端可忽略该字段。客户端省略该能力时服务端仍提供 1；客户端提供非法/非正整数时服务端记录 warning（`page_format not supported; using server defaults`）并回退服务端默认。`find_replace: 1` 是可选能力：服务端宣告表示支持 `doc.find`/`doc.replace` 及其 caseSensitive/wholeWord/regex 选项与结果对象；旧客户端可忽略该字段。客户端省略该能力时服务端仍提供 1；提供非法/非正整数时记录 warning（`find_replace not supported; using server defaults`）并回退服务端默认。协议主版本不匹配返回 `E_PROTOCOL_VERSION`。

版本策略：本规范采用 `tfo-view` v0 向后兼容 minor 升级（`major: 0`，`minor: 0 → 1`），不升 v1。所有改动均为新增可选字段、新增命令 kind、放宽枚举与新增可选 capability；旧 38 条命令（含 Writer 页面/节命令）和旧 `writer.setPageSetup` payload 语义、范围与截断规则保持不变，`doc.find`/`doc.replace` 作为新增命令与可选结果字段向后兼容。服务端接受省略 `protocol.minor` 或携带 `minor: 0` 的旧客户端，并按 v0 minor 1 响应；客户端与服务端主版本必须一致，次要版本按“主版本一致且服务端 minor ≥ 客户端已知 minor”协商，客户端必须忽略未知 capability 字段和未知 payload 键。破坏性替换（删除旧字段、改变旧 payload 语义或错误码含义）才需要 v1。

## 2. 控制消息（JSON 文本帧）

客户端二进制帧在 v0 不支持，返回 `E_UNEXPECTED_BINARY`。

| 类型 | 方向 | 说明 |
| --- | --- | --- |
| `doc.attach` | C→S | `{doc_id, request_id?}`；回复 `doc.attached` 含 `rev`、`permission`、`readonly`、`snapshot`；Host 本地网关额外返回 `local:true` 与相对 `path?` |
| `doc.sync` | C→S / S→C | 请求 `{type:"doc.sync", doc_id?, view_id?, request_id?}`；回复同类型消息含 `snapshot`、`rev`（server 还含 `seq`，Host 当前省略 `seq`） |
| `view.create` | C→S | 创建用户 view；回复 `view.created`（`view_id`、`user_id`、`permission`） |
| `view.close` | C→S | 释放 view（`view_id?`，省略时使用连接当前 view）；回复 `view.closed`（`view_id`）。当前 Host 本地网关未实现该消息（返回 `E_UNKNOWN_MESSAGE`） |
| `input.command` | C→S | 语义输入事务，见 §3；嵌入式服务器按连接限流 120 次/秒（超限返回 rejected `E_RATE_LIMITED`，`retryable: true`、`retry_after_ms: 1000`）；Host 当前无限流 |
| `tile.get` | C→S | 请求区域 tile；服务器先发二进制 PNG 帧（IDL 见 §4），再发 `tile.data`（当前为合成 64×64 PNG；server 的帧 `seq` 为文档事件序号，Host 为当前 `rev`） |
| `cursor.update` | C→S | 广播 presence；服务器对其他连接发 `cursor.updated`（嵌入式服务器限流 40 次/秒，超限静默丢弃；Host 当前无限流） |
| `save.request` | C→S | 原子保存并推进持久化 ETag；回复 `save.status`（失败时 `error`，Host 可能返回 `E_SAVE`） |
| `ping` / `pong` | C↔S | 应用层心跳；服务器同时每 15s 发 WebSocket ping |
| `rev.committed` | S→all | 权威提交事件（含 `rev`、`parent_rev`、`hash`、`ts`、`author`、`attribution`、`view_id`、`changed_ranges`；schema 见 `rev-committed.schema.json`） |
| `tiles.invalidated` | S→all | `{rev, seq, rect}` |
| `save.status` | S→C/all | `{status:"saved", rev, etag}`（可带 `request_id`） |
| `cursor.updated` | S→others | `{view_id, user_id, cursor:{view_id,user_id,anchor,head}}` |
| `session.closed` | S→all | 会话撤销/权限回收/文档删除（`reason` 如 `E_FORBIDDEN`、`E_DOC_DELETED`、`E_SESSION_REVOKED`）；当前 Host 本地网关不发送 |
| `permission.changed` | S→all | 权限降级（`doc_id`、`permission`）；编辑器立即变只读；当前 Host 本地网关不发送 |
| `resync_required` | S→C | 重放缓冲不足（`rev`、`seq`），客户端应 `doc.sync` |
| `replay.complete` | S→C | 重连后重放结束（`seq`）；当前 Host 本地网关重放缺失事件但不发送该消息 |
| `error` | S→C | `{request_id?, error: {code, message, retryable?, retry_after_ms?}}`；`TfoError` 派生错误包含 `retryable`，部分内联错误当前省略该字段（客户端按 `false` 处理）；schema 见 `error.schema.json` |

未知消息类型必须被忽略或返回 `E_UNKNOWN_MESSAGE`，不得断开连接（协议错误除外）；当前 server 与 Host 网关均返回结构化 `error`。客户端本地解码/解析失败不通过线协议 `error` 消息传递：畸形 JSON 文本帧产生本地 `E_INVALID_JSON` 事件，二进制帧解码失败产生本地 `E_FRAME_INVALID` 事件（见 §4）。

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

命令种类（v0.1，共 43 项；“AI 用户可编辑语义命令集”完整等于本列表）：

- `text.insert` / `text.delete`：Writer block、PDF page 文本。
- `format.block`：Writer 样式局部更新，支持 `blockType`、`level`、`bold`、`italic`、`underline`、`strike`、`align`、`fontSize`、`fontFamily`、`color`、`highlight`、`superscript`、`subscript`、`indent`、`lineSpacing`、`spaceBefore`、`spaceAfter`、`listStyle`；未提供字段保持原值。
- `writer.addBlock`：`{id?, afterId?, blockType, text?, level?, listStyle?}`，在指定块后插入（`listStyle` 为 `bullet|number`）；`id` 由客户端生成时必须全局唯一，重复返回 `E_INVALID_PAYLOAD`。
- `writer.insertBlock`：`{index?, block: {id, type, text, level?, ...formatting}}`，在零基索引位置插入完整块；重复 `id` 返回 `E_INVALID_PAYLOAD`（通常作为 `writer.deleteBlock` 的逆操作使用）。
- `writer.deleteBlock`：`{targetId}`；允许删除后为空但至少保留结构一致；删除 `pageBreak` 正常入撤销栈，删除 `sectionBreak` 返回 `E_INVALID_PAYLOAD` 并提示使用 `writer.deleteSectionBreak`。
- `writer.moveBlock`：`{targetId, direction: "up" | "down"}`；移动块并返回反向移动的逆操作。
- `writer.insertTable`：`{id, afterId?, index?, rows: string[][], headerRow?}`；创建表格块（含表头首行标记），重复 `id` 返回 `E_INVALID_PAYLOAD`。
- `writer.setPageSetup`：向后兼容扩展。旧 payload `{size?, orientation?, margin?, header?, footer?}` 仍被接受：`size` 放宽为 `a3|a4|a5|b5|16k|32k|letter|custom`（旧 `a4`/`letter` 行为不变），`orientation` 为 `portrait|landscape`，`margin` 仍钳制在 5..40 mm 并作用于四边，`header`/`footer` 仍截断 200 字符并写入 `headers.default`/`footers.default` 纯文本 slot（按 `\n` 分段，字面文本不解析域 token）。新可选字段：`widthMm?`、`heightMm?`（10..1000 mm，量化 0.001 mm，正文区宽高 ≥10 mm）、`margins?: {top?, right?, bottom?, left?}`（各 0..100 mm，提供哪边改哪边）、`gutter?`（0..50 mm）、`gutterPosition?`（`left|right|top`）、`headerDistance?`/`footerDistance?`（0..100 mm，默认 12.7）、`differentFirstPage?`、`oddEven?`、`columns?: {count: 1..12, equalWidth, gapMm: 0..50, separator, relativeWidths?} | null`（`null` 重置单栏）、`pageNumbering?: {format?: PageNumberFormat, start?: number | null} | null`（`null` 重置 decimal 连续；`start` 1..99999 整数）、`sectionId?`（缺省 `sec-0`，可指向 `writer.sections` 中节）、`page?: WriterPageSetup`（整页替换/恢复形式，仅可与 `sectionId` 同用）。冲突/校验：同一 payload 同时出现 `margin` 与 `margins`、`page` 与其他页面字段、`size` 预设与显式 `widthMm`/`heightMm` 不一致（>0.5 mm）、`orientation` 与显式宽高方向矛盾均返回 `E_INVALID_PAYLOAD`；非 Writer 文档或 `sectionId` 不存在返回 `E_TARGET_NOT_FOUND`；未知 payload 键忽略。成功后目标节页面写为规范化完整对象（新字段与旧投影 `margin`/`header`/`footer` 同步）；`changed.targetId` 在未显式传 `sectionId` 且目标为 `sec-0` 时为 `"page"`，否则为 `sectionId`；逆操作为 `writer.setPageSetup`，`inversePayload: {sectionId?, page: <命令前该节完整规范化页面对象>}`，完整还原嵌套字段、页眉页脚与旧字段。
- `writer.setHeaderFooter`：`{sectionId?, kind: "header"|"footer", variant: "default"|"first"|"even", slot: {enabled?: boolean, paragraphs?: HeaderFooterParagraph[]} | null}`；`slot: null` 等价清空并禁用。run 为 `{text?}` 或 `{field?: "PAGE"|"NUMPAGES"|"DATE"|"TIME"}` 二选一（text ≤1000 字符，每槽最多 20 段、每段最多 50 run、槽总文本 ≤2000 字符）。非 Writer/节不存在返回 `E_TARGET_NOT_FOUND`；非法结构或超限返回 `E_INVALID_PAYLOAD`；更新 default 槽时同步 legacy `header`/`footer` 投影（截断 200 字符，域投影为字面 `{PAGE}` 等 token；非 default 槽不影响投影）。`changed.targetId` 为 `"page"`（未显式传 `sectionId` 时）或 `sectionId`；逆操作为同命令并携带命令前该槽完整 `slot`。
- `writer.insertPageBreak`：`{id?, afterId?, index?}`；`afterId` 优先，否则 `index`（钳制 0..块数），否则追加；插入 `WriterBlock{type:"pageBreak"}`（空内容，不计入 `plainText()`）。`changed.targetId` 为 block id；逆操作为 `writer.deleteBlock {targetId}`。重复/超长 `id` 返回 `E_INVALID_PAYLOAD`；`afterId` 不存在或指向 break 节点、非 Writer 文档返回 `E_TARGET_NOT_FOUND`。
- `writer.addSectionBreak`：`{id?, blockId?, sectionId?, afterId?, index?, startType?, page?}`；插入 `sectionBreak` 块并在对应顺序位置加入 `writer.sections`（仅第 2..N 节；第 1 节恒为 `writer.page`），`page` 缺省复制前一节页面，`startType` 缺省 `"nextPage"`（枚举 `continuous|nextPage|nextColumn|evenPage|oddPage`），`blockId?` 作为 break 块 id 以支持逆操作保真。`changed.targetId` 为新增节 id；逆操作为 `writer.deleteSectionBreak {targetId: breakId}`。重复块/节 id、超过 50 节、无效枚举/数值返回 `E_INVALID_PAYLOAD`；位置目标不存在返回 `E_TARGET_NOT_FOUND`。
- `writer.updateSection`：`{sectionId, startType?, page?, section?: {startType, page}}`；`section` 为完整替换/恢复形式，与 `startType`/`page` 互斥；`sectionId: "sec-0"` 时只允许更新 `page`，不得提供 `startType`。`changed.targetId` 为 `sectionId`；逆操作为 `writer.updateSection {sectionId, section: 命令前完整节对象}`（`sec-0` 使用 `writer.setPageSetup {page}` 形式完整恢复）。节不存在返回 `E_TARGET_NOT_FOUND`；非法值或对首节提供 `startType` 返回 `E_INVALID_PAYLOAD`。
- `writer.deleteSectionBreak`：`{targetId}`，`targetId` 必须是 `sectionBreak` 块 id；删除 break 块及其 `sectionId` 对应节（后一节内容并入前一节，前一节页面不变），仅剩一个 break 也可删以恢复单节。`changed.targetId` 为 `targetId`；逆操作为 `writer.addSectionBreak`，携带 `blockId: targetId`、完整 `sectionId/startType/page` 与删除前 break 索引 `index`。目标不存在或不是 `sectionBreak` 返回 `E_TARGET_NOT_FOUND`/`E_INVALID_PAYLOAD`。
- `table.setCell`：`{targetId, row, col, value}`；更新表格单元格文本并返回旧值逆操作。
- `table.addRow` / `table.deleteRow`：`{targetId, index?, cells?}` / `{targetId, row}`；增删表格行并保留被删行数据用于撤销。
- `table.addColumn` / `table.deleteColumn`：`{targetId, index?, cells?}` / `{targetId, col}`；增删表格列并保留被删列数据用于撤销。
- `calc.set`：`{row, col, value}`，空值清空单元格；`=` 开头为公式。
- `calc.format`：`{row, col, bold?, italic?, underline?, align?, color?, background?, fontSize?, numberFormat?}`；单元格样式与数字格式（`general|number|currency|percent|date|text`）。
- `calc.insertRows` / `calc.deleteRows`：`{index, count?, cells?, styles?}` / `{index, count?}`；插入/删除行并同步平移单元格与样式（公式文本按字面保存，适配器接入真实 LOK 后由引擎重算引用）。
- `calc.insertCols` / `calc.deleteCols`：`{index, count?, cells?, styles?}` / `{index, count?}`；插入/删除列并同步平移单元格与样式（公式文本按字面保存，适配器接入真实 LOK 后由引擎重算引用）。
- `slide.update`：`{slideId, title?, body?, notes?, layout?, background?, shapes?}`；版式 `title|title-content|section|blank`，背景为颜色字符串。`shapes` 为完整真实形状数组（见下）；对旧版仅含 `title`/`body` 的幻灯片保持旧行为，对形状幻灯片更新 `title`/`body` 时更新对应占位符形状（必要时物化旧幻灯片）。逆操作携带命令前完整幻灯片（含旧版 `shapes: null` 标记）。
- `impress.addSlide`：`{id?, afterId?, title?, body?, notes?, layout?, background?, shapes?}`，在指定页后插入；重复 `id` 返回 `E_INVALID_PAYLOAD`。
- `impress.insertSlide`：`{index?, slide: {id, title, body, notes?, layout?, background?, shapes?}}`，在零基索引位置插入完整幻灯片；重复 `id` 返回 `E_INVALID_PAYLOAD`（通常作为 `impress.deleteSlide` 的逆操作使用）。
- `impress.deleteSlide`：`{slideId}`。
- `impress.moveSlide`：`{slideId, direction: "up" | "down"}`；移动幻灯片并返回反向移动的逆操作。
- `impress.duplicateSlide`：`{slideId, id?}`；复制指定幻灯片（保留文本、形状、版式与背景），重复 `id` 返回 `E_INVALID_PAYLOAD`。
- `impress.addShape`：`{slideId, shape: SlideShape, index?}`（也接受扁平字段 + `id?`）；在幻灯片形状树（数组顺序即 z-order）指定索引插入真实形状，必要时先把旧版 `title`/`body` 物化为占位符形状；`SlideShape` 字段：`id`（稳定 id，≤128）、`kind`（`text-box|shape|image|unknown`）、`name?`、`placeholder?`（`title|subtitle|body|other`）、归一化坐标 `x`/`y`/`width`/`height`（0..1，宽高 ≥0.005）、`rotation?`（-360..360）、`geometry?`、`fill?`/`stroke?`（`#rrggbb` 或 `"none"`）、`strokeWidth?`（0..100 pt）、`text?`、`fontSize?`（4..400 pt）、`bold?`/`italic?`/`underline?`、`align?`、`color?`、`verticalAlign?`（`top|middle|bottom`）、`image?`（`{mime?, dataBase64?, name?, href?}`，≤16 MiB）、`rawXml?`（≤65536，未建模对象保真）。重复 id、非法字段或超过 2000 个形状返回 `E_INVALID_PAYLOAD`；幻灯片不存在返回 `E_TARGET_NOT_FOUND`；逆操作为 `impress.deleteShape {slideId, shapeId}`。
- `impress.updateShape`：`{slideId, shapeId, patch?: {...}, ...字段}`；按补丁更新形状（未提供字段保持，`null` 清除可选字段）并同步旧版 `title`/`body` 兼容投影；形状不存在返回 `E_TARGET_NOT_FOUND`；逆操作为 `impress.updateShape` 且 payload 携带命令前完整形状补丁。
- `impress.deleteShape`：`{slideId, shapeId}`；从 z-order 删除形状并同步兼容投影；形状不存在返回 `E_TARGET_NOT_FOUND`；逆操作为 `impress.addShape` 且 payload 携带原索引与完整形状。
- `pdf.addPage`：`{id?, afterId?, text?}`；追加/在指定页后插入 PDF 页面文本层。
- `pdf.insertPage`：`{index, page: {id?, text?}}`；在零基索引位置插入页面（用于撤销删除）。
- `pdf.deletePage`：`{pageId}`；删除页面并保留逆操作数据。
- `pdf.movePage`：`{pageId, direction: "up" | "down"}`；移动页面并返回反向移动的逆操作。
- `doc.setTitle`：`{title}`。
- `doc.find`：只读语义查找，见 §3.2；允许只读 `viewer` 连接，不推进 rev/seq、不产生事件或撤销记录。
- `doc.replace`：语义替换，见 §3.2；按匹配结果替换单个（`matchIndex`/`direction`）或全部（`all:true`），作为单个原子可撤销事务提交，需要写权限。
- `undo` / `redo`：**每用户独立** 撤销/重做栈，不撤销其他用户事务；上述新增结构命令与页面/节命令必须提供可逆 payload，撤销栈与重做栈保持一致。`writer.setPageSetup`、`writer.updateSection`、`writer.addSectionBreak`、`writer.deleteSectionBreak` 的逆 payload 必须携带完整规范化页面/节数据，禁止依赖当前全局状态推断旧值；逆操作再次正向执行幂等。`pageBreak`/`sectionBreak` 节点不参与格式命令：`text.insert`/`text.delete`/`format.block` 以 break 节点为目标返回 `E_TARGET_NOT_FOUND`。

所有命令的 payload 由 `spec/schema/view/v0/input-command.schema.json` 约束命令 `kind` 枚举（43 条，与 `DOCUMENT_COMMAND_KINDS` 一致；payload 保持开放 object 以兼容前向扩展）；`doc.find`/`doc.replace` 的 options/limit/matchIndex/正则校验在 `packages/core/src/document.ts` 中执行。页面初始化/引擎适配细节见 `docs/architecture/feature-audit.md`。只读连接（权限 `viewer`）对全部写入命令（含扩展后的 `writer.setPageSetup`、上方 5 条页面/节命令、`impress.addShape`/`updateShape`/`deleteShape` 与 `doc.replace`）一律由服务器权威权限校验拒绝 `E_FORBIDDEN`；唯一允许只读连接的命令是只读查询 `doc.find`。AI 输出的命令经过同一白名单与权限校验，不得修改 AI 配置/密钥/署名开关、账号、权限或共享。

### 3.1 AI 内容署名与 AI Agent

- `input.command` 可带可选 `attribution`：`"user"`（默认）或 `"ai"`；其他值返回 `E_INVALID_MESSAGE`。真实用户名规则为 `^[a-zA-Z0-9.-]{3,64}$`（允许 `-`，禁止 `_`；`_` 保留给系统身份扩展）。
- `attribution:"ai"` 时，服务器以已认证用户名派生非账号伪身份 `${username}_AI` 作为 `author`；`rev.committed` 与快照同时记录 `attribution:"ai"`。普通编辑保持现有账号作者行为与 `attribution:"user"`。完整契约见 `spec/ai-agent-v0.md`。
- “AI 内容署名”是仅由用户在本机控制的前端设置；AI 模型输出只能提出用户可用的语义文档命令（与 §3 命令集一致，含 `doc.find`/`doc.replace`、表格、扩展页面设置与页眉页脚/分栏/页码/分页分节符命令、Calc 行列/格式、Impress 版式/复制移动/形状增删改、PDF 页面操作及 `undo`/`redo`），经客户端白名单过滤后按普通 `input.command` 事务提交，不能修改 AI 配置/密钥/署名开关、账号、权限或共享。

确认规则：

- 成功：服务器向发起连接发 `ack`：`{type:"ack", txn_id, status:"ok", rev, seq}`，并向所有已 attach 连接（含发起者）广播 `rev.committed` 与 `tiles.invalidated`。
- 拒绝：`ack` 带 `status:"rejected"` 与 `error`（如 `E_FORBIDDEN`、`E_VIEW_NOT_FOUND`、`E_TARGET_NOT_FOUND`、`E_RATE_LIMITED`、`E_NOTHING_TO_UNDO`）。拒绝不推进 rev/seq。
- 幂等：`(view_id, txn_id)` 重复提交返回原 ack，标记 `duplicate: true`，不重复应用。
- 权限：命令到达时服务器重新读取权威文档权限并与票据权限取最小值；只读连接写入返回 `E_FORBIDDEN`。
- 顺序：单文档单一权威事件流；`seq` 单调递增。客户端以 `rev` 判断状态新旧。

### 3.2 语义查找与替换（`doc.find` / `doc.replace`）

两个命令均要求能力 `find_replace: 1`（服务端在 v0 minor 1 宣告；旧客户端省略视为 1）。结果作为 `ack.result` 的可选新增字段返回，旧客户端可忽略。

**共同选项与限制**

- `query: string` 必填，长度 ≤ 4096（超限 `E_INVALID_PAYLOAD`）；空字符串匹配 0 项（`doc.find` 返回空结果，`doc.replace` 为显式 no-op）。
- `caseSensitive?: boolean`（默认 `false`）、`wholeWord?: boolean`（默认 `false`）、`useRegex?: boolean`（默认 `false`）；类型错误返回 `E_INVALID_PAYLOAD`。
- `limit?: integer` 1..5000（默认 1000），表示 `result.matches` 返回的最大条目数；`match_count` 始终报告截断前的全部匹配数；`truncated = match_count > matches.length`（`doc.replace` 为 `replaced > matches.length`）。
- `matchIndex?: integer` 非负安全整数；对 `doc.find` 表示活动匹配索引，对 `doc.replace`（`all:false`）表示待替换匹配；两者都按 `match_count` 取模回绕。省略时按 `direction` 解析：`next`（默认）选第一个匹配（索引 0），`previous` 选最后一个匹配（索引 `match_count - 1`）。
- `direction?: "next" | "previous"`（默认 `"next"`）。`match_count === 0` 时 `active_index` 为 0，不报错。
- 字面模式（`useRegex:false`）对 `query` 做正则转义，按字面文本查找；正则模式固定使用安全标志 `gu`（区分大小写）或 `giu`（不区分大小写，Unicode 码点），不接受客户端提供标志。
- 正则安全检查：语法非法、反向引用（`\1`、`\k<name>`）、嵌套量词（如 `(a+)+`）与带量词的择一分支组（如 `(a|aa)+`）统一返回 `E_INVALID_PATTERN`，不执行也不改变文档。模式长度 ≤ 1024。零长度匹配被跳过，并按 Unicode 码点向前推进扫描（不会死循环；如 `^|$` 不产生零长度匹配）。
- `wholeWord:true` 使用 Unicode 词字符边界：匹配前后一个码点若属于 `[\p{L}\p{N}_]` 则不算整词边界；CJK 字母属于词字符，因此 `中` 在 `中文` 中不算整词匹配。
- 非法数值/类型/超限 `limit` 或 `matchIndex` 返回 `E_INVALID_PAYLOAD`。结果同时携带规范化后的 `options: {caseSensitive, wholeWord, useRegex}` 与 `capabilities: {regex:true, wholeWord:true, caseSensitive:true}`。

**搜索范围与 `FindMatch`**

按文档类型枚举可见文本字段：

- Writer：非 `pageBreak`/`sectionBreak` 块的 `text`；表格块逐单元格，`targetId` 为表格块 id，并携带零基 `row`/`col`，`offset` 为单元格文本内的 UTF-16 码元偏移。
- Calc：`sheet.cells` 中非空单元格，`targetId` 为 `row,col` 键，并携带零基 `row`/`col`，`offset` 为原始单元格文本内的偏移（搜索原始值，不搜索求值结果）。
- Impress：旧版无 `shapes` 的幻灯片字段依次为 `title`、`body`、`notes`，`targetId` 为幻灯片 id，`field` 标明字段名（`"title" | "body" | "notes"`）；含 `shapes` 的幻灯片仅暴露真实形状文本字段 `field: "shape"` 与 `shapeId`（避免与兼容投影重复），以及 `notes`。
- PDF：每个页面的 `text`，`targetId` 为页面 id；文本目标缺省 `field` 为 `"text"`。

`FindMatch` 为 `{targetId, field?, shapeId?, row?, col?, offset, length, text}`：`offset`/`length` 为 UTF-16 码元偏移与长度（`length >= 1`），`text` 为匹配到的原文片段。匹配顺序为字段枚举顺序、字段内偏移递增；先按 `limit` 截断。`active_index` 始终索引返回的 `matches`：当解析出的活动索引超过截断后的 `matches.length - 1` 时收敛到最后一个已返回匹配（被截断隐藏的匹配不会出现在 `matches` 中）。客户端在 `truncated:true` 时前后导航应仅在已返回的 `matches` 间循环，或提高 `limit` 重新查询。

**`doc.find`**

- 只读查询：返回 `result = {kind:"find", query, matches, match_count, active_index, truncated, options, capabilities, rev}`，其中 `result.rev` 与 `ack.rev` 均为当前文档 rev；不推进 rev/seq、不广播 `rev.committed`/`tiles.invalidated`、不写入撤销栈。幂等键 `(view_id, txn_id)` 仍缓存并返回 `duplicate:true`。
- 只读 `viewer` 允许调用 `doc.find`；其它只读写入命令仍被拒绝。首个编辑前 rev 可为 0（`ack.rev`/`result.rev` 最小值 0）。
- 重复查找结果不自动合并为一次编辑；`doc.find` 永不产生 `ApplyResult` 变更。

**`doc.replace`**

- payload 在共同选项外增加：`replacement?: string`（默认 `""`，长度 ≤ 100000，超限 `E_INVALID_PAYLOAD`）、`all?: boolean`（默认 `false`）。替换文本严格按字面写入，不展开 `$1`/`$&` 等捕获引用（正则模式同样如此）。
- 选择规则：`all:true` 选择全部匹配；`all:false` 仅选择 `matchIndex` 解析出的单个匹配（`direction:"previous"` 且未给 `matchIndex` 时替换最后一个匹配）。若所选匹配的 `text` 与 `replacement` 完全相同，则该匹配视为无变化并从实际替换集合中过滤（例如大小写不敏感查找时原文已等于目标大小写）。
- 结果 `result = {kind:"replace", query, replacement, replaced, match_count, matches, truncated, options, capabilities, rev}`：`match_count` 为替换前总匹配数；`replaced` 为实际发生变更的匹配数；`matches` 为发生变更的匹配在替换前的位置（按原顺序，最多 `limit` 条）；`truncated` 表示 `replaced > matches.length`；`all:true` 时仍替换全部变更匹配（`matches` 截断只影响结果列表，不影响实际替换数量）。
- 无匹配、空查询、或所选匹配全部与 `replacement` 相同：返回 `status:"ok"` 的显式 no-op 结果（`replaced:0`），不推进 rev/seq、不广播事件、不写撤销栈；这是正常结果而非错误。
- 有实际变更时：所有替换按目标字段分组、字段内从后向前（偏移降序）一次性应用，避免偏移漂移；整个 `doc.replace` 为单个原子事务，rev 仅 +1，广播一条 `rev.committed` 并在 `changed_ranges` 中列出所有替换位置（同一目标/单元格去重）：Writer 文本块/PDF 页面为 `{targetId, offset, length}`（替换前偏移与原匹配长度），Writer 表格单元格为 `{targetId, offset: row, length: col}`（与 `table.setCell` 一致），Calc/Impress 为 `{targetId}`。该事务在每用户撤销栈中仅占一条记录，单次 `undo` 恢复替换前完整文档，`redo` 重新应用。
- 替换只修改文本内容：Calc 单元格替换为空字符串时删除该单元格键（与 `calc.set` 空值语义一致）；Impress `notes` 保持字段存在，形状幻灯片替换 `shape` 字段时同步 `title`/`body` 兼容投影；Writer 表格保持行列结构。不修改文档标题。
- `doc.replace` 需要写权限，只读/`viewer` 返回 `E_FORBIDDEN`；非法正则返回 `E_INVALID_PATTERN`，非法 payload 返回 `E_INVALID_PAYLOAD`；拒绝不推进 rev/seq 且不修改文档。

## 4. 二进制帧

规范性二进制 IDL 见 [`spec/idl/view-frame-v0.md`](idl/view-frame-v0.md)，共享 codec 位于 `packages/core/src/protocol.ts`。摘要：

- 仅服务器→客户端（v0）；客户端二进制帧不支持，server/Host 均回复 `error` `E_UNEXPECTED_BINARY`（连接保持）。
- 帧头固定 20 字节，小端：

| 偏移 | 长度 | 字段 |
| --- | --- | --- |
| 0 | 4 | magic `TFO0`（u32 LE `0x304f4654`，线上字节 `54 46 4f 30`） |
| 4 | 1 | version = 0 |
| 5 | 1 | type = 1（tile PNG；0 保留给 JSON 控制，不作为 v0 二进制帧使用） |
| 6 | 2 | flags（u16 LE；bit0 为 keyframe 预留，当前实现发送 0） |
| 8 | 8 | seq（u64 LE；server tile.get 使用文档事件 seq，Host 使用 rev） |
| 16 | 4 | payload length（u32 LE） |
| 20 | N | payload（type=1 时为 PNG，当前为 64×64 合成 PNG） |

- `tile.get` 的响应顺序固定：先二进制帧，再 JSON `tile.data`（含 `rev`、`seq`、`compression:"png"`、`width`、`height` 及可选 `request_id`）。二进制帧本身不含 `request_id`。
- v0 payload 为 PNG tile。“最小 PNG”实现用于合成数据；接入 LOK 后替换为真实渲染 tile，帧格式不变。`max_frame_bytes` 默认 8388608，参考解码器拒绝 payload 超限或声明长度超过实际字节数的帧（WebSocket 传输层 `maxPayload` 同时限制整条消息 8 MiB）。
- 解码异常码（`decodeFrame` 抛出、客户端映射为本地 `E_FRAME_INVALID` 事件）：`E_FRAME_TOO_SHORT`（<20 字节）、`E_FRAME_MAGIC`、`E_FRAME_VERSION`、`E_FRAME_LENGTH`。未知 `type`/`flags` 位不导致崩溃，v0 仅定义 `type=1`；未来新增 payload type 属于向后兼容扩展，不得复用 `type=1` 承载非 PNG 数据。
- 版本策略：帧头布局/字段含义改变必须提升 `FRAME_VERSION`；新增 `type`/`flags` 位可在 frame v0 内前向兼容。协议级 capability/消息变化遵循 `tfo-view` v0 minor 策略。

## 5. 重连、重放与重同步

- 客户端重连时在 `hello.last_event_seq` 提供已收到的最后事件序号。
- 客户端自动重连：票据在 `hello` 一次性消费，因此每次自动或手动重连前必须通过票据签发接口获取新鲜 ticket（不回退到已消费的旧 ticket）。自动重连采用指数退避 500ms → 1s → 2s → 4s → 8s（上限 8s，含抖动），连续最多 5 次自动尝试；第 5 次失败后立即停止定时器并进入 `disconnected`，不再自动重试，`waitConnected(timeoutMs)` 以 `E_DISCONNECTED` 拒绝（等待超时为 `E_CONNECT_TIMEOUT`）。连接成功后重置自动重试计数，之后再次断开时从第 0 次开始计数。
- 手动重连（参考实现 `ViewApiClient.reconnectNow()`/`manualReconnect()`）：取消待定自动定时器，立即用新鲜 ticket 尝试一次完整握手（`hello` → `doc.attach` → `view.create` → `doc.sync`，随后以 `attached` 事件更新最新快照/权限），次数不限；手动尝试失败后回到 `disconnected` 并等待用户再次触发，不启动自动循环；成功后重置自动重试计数。主动 `disconnect()` 清理定时器、待定请求与未确认命令，不触发重连。
- 仅非主动、非致命的连接关闭触发自动重连；致命关闭码 `4401`/`4403`/`4404` 与 `session.closed` 直接进入 `disconnected`。握手/请求等待上限为 15s（`E_CONNECT_TIMEOUT`/`E_REQUEST_TIMEOUT`），超时拒绝待定请求；断线时 ack 等待者以 `E_DISCONNECTED`（`retryable: true`）拒绝并清除未确认命令，不自动重发。旧 socket 的迟到事件/关闭不得影响新连接的待定请求与状态。
- 服务端重放缓冲保留最近 500 个事件（`eventLimit`）。若 `last_event_seq` 覆盖不到缓冲起点，`doc.attach` 后回复 `resync_required`，客户端调用 `doc.sync` 获取完整快照；否则逐一发送缺失的 `rev.committed`，最后发 `replay.complete`。
- 本地 Host 网关复用同一协议模型：`welcome.capabilities.local = true`，`doc.attached` 额外携带 `local: true` 与相对 `path?`，快照来自本地引擎。当前实现与嵌入式服务器的已实现差异（长期目标仍是同一消息集）：
  - `doc.sync` 响应省略 `seq`；
  - 重放缺失事件时不发送 `replay.complete`；
  - 未实现 `view.close`/`view.closed`（返回 `E_UNKNOWN_MESSAGE`）、`session.closed`、`permission.changed`；
  - 本地文档为 owner 单一用户模式，没有服务端输入/光标限流与多用户权限重校验；
  - `hello` 协议版本不匹配以 4400 关闭，缺少票据统一映射为 `E_TICKET_INVALID`（不区分 `E_TICKET_REQUIRED`）。

## 6. 错误码（摘要）

`E_PROTOCOL_VERSION`、`E_TICKET_REQUIRED`、`E_TICKET_INVALID`、`E_ALREADY_HELLO`、`E_NOT_AUTHENTICATED`、`E_UNKNOWN_MESSAGE`、`E_INVALID_MESSAGE`、`E_INVALID_PAYLOAD`、`E_INVALID_PATTERN`、`E_VIEW_NOT_FOUND`、`E_DOC_NOT_FOUND`、`E_TARGET_NOT_FOUND`、`E_COMMAND_UNSUPPORTED`、`E_FORBIDDEN`、`E_RATE_LIMITED`、`E_NOTHING_TO_UNDO`、`E_NOTHING_TO_REDO`、`E_UNEXPECTED_BINARY`、`E_FRAME_INVALID`、`E_INTERNAL`。

页面格式、查找/替换与新命令沿用上表错误码：`doc.find`/`doc.replace` 的正则语法非法或使用不安全构造（反向引用、嵌套量词、带量词择一组）返回 `E_INVALID_PATTERN`，选项/限制/替换长度或类型非法返回 `E_INVALID_PAYLOAD`；非法枚举/数值/冲突 payload/超限/结构约束（如正文区不足、删除 `sectionBreak` 使用 `deleteBlock`）返回 `E_INVALID_PAYLOAD`；非 Writer 文档、节/块/锚点不存在或目标为 break 节点返回 `E_TARGET_NOT_FOUND`；只读连接返回 `E_FORBIDDEN`；未知命令 kind 返回 `E_COMMAND_UNSUPPORTED`。数值范围钳制仅沿用旧 `margin` 5..40 mm 约定，新字段不静默截断。

客户端本地错误：畸形 JSON 文本帧为 `E_INVALID_JSON`，服务器二进制帧解码失败为 `E_FRAME_INVALID`（来自 codec 的 `E_FRAME_TOO_SHORT`/`E_FRAME_MAGIC`/`E_FRAME_VERSION`/`E_FRAME_LENGTH` 映射）。断线时本地未决请求为 `E_DISCONNECTED`，握手/请求超时为 `E_CONNECT_TIMEOUT`/`E_REQUEST_TIMEOUT`，`waitConnected` 超时为 `E_CONNECT_TIMEOUT`、只读连接为 `E_FORBIDDEN`。Host `save.request` 失败可能返回 `E_SAVE`。这些客户端本地错误不会作为 `error` 消息在线上传输。

## 7. 一致性套件

`conformance/view-api-v0.cases.json` 列出 v0 必测用例；`apps/server/test/server.test.ts`、`apps/host-gateway/test/gateway.test.ts`、`packages/core/test/core.test.ts` 与 `packages/core/test/find-replace.test.ts` 为可执行证据。机器可读 Schema 位于 `spec/schema/view/v0/`：`snapshot.schema.json`、`hello.schema.json`、`welcome.schema.json`、`doc-attach.schema.json`、`doc-attached.schema.json`、`doc-sync.schema.json`、`view-create.schema.json`、`view-close.schema.json`、`input-command.schema.json`、`ack.schema.json`、`error.schema.json`、`event.schema.json`、`rev-committed.schema.json`。二进制帧 IDL 位于 `spec/idl/view-frame-v0.md`，AsyncAPI 3 发现文档位于 `spec/asyncapi/view-v0.yaml`；`scripts/validate-protocols.mjs` 静态校验 schema/JSON/catalog 引用及 catalog 中可选的 `asyncapi`/`idl` 文件路径。`/view` 的 a11y 消息流尚未实现（仅协商 capability），可执行 schema/AsyncAPI 校验 runner 与共享二进制 golden-vector fixture runner 仍为 planned 后续项。任何协议字段变化必须同步更新 `packages/core/src/protocol.ts`（含 `SERVER_CAPABILITIES`、消息/能力常量）、本规范、Schema 与一致性用例；二进制帧格式变化同步 `spec/idl/view-frame-v0.md`，通道/消息变化同步 `spec/asyncapi/view-v0.yaml`。
