# 0043 E4 统一 View API v0：协议、冻结与一致性套件

- 状态：**已确认**（协议方向与 v0 范围；冻结评审按本决策执行）
- 日期：2026-12-30

## 1. v0 协议基线

- **单一契约**：浏览器、客户端 Web UI、Host 本地网关、服务端都只实现一份 View API；WSD 与本地 LOK 之间的 IPC 为 Host 内部实现，不进入公开协议。
- **传输与编码**：
  - 握手、快照下载、大对象导出走同源 HTTPS；
  - 实时通道：单条 WSS（子协议 `tfo-view.v0`）多路复用控制/输入/tile 失效/光标/状态事件；
  - 控制消息与事件用 JSON（未知字段必须忽略）；tile/大对象用二进制帧，固定小端头 `magic/ver/type/flags/seq/len` + payload；
  - v0 二进制负载仅 PNG（zlib）；zstd 等后续经能力协商；禁用专有/高风险编解码。
- **会话生命周期**：
  - `hello/welcome` 协商协议主次版本、能力（tile 尺寸、压缩、命令扩展、最大帧）、心跳；未知能力降级不致命；
  - 认证采用票据：Web UI 永不持有长期凭据。本地由 Host 发一次性 bootstrap/短期会话票据；云协作由 Host 持服务端凭据，或浏览器经登录/CSRF 换同源 Cookie，再换**文档级一次性 View 票据**（绑定账号、文档、权限、过期、Origin）；票据单次、短 TTL、可续期；
  - `doc.attach` 返回 `doc_id/rev/权限/只读标志`；`view.create/close` 创建用户级 View；多 View 共享同一 Kit 权威状态；权限由服务端/Host 强制。
- **消息域**：
  - 输入：`input.command {view_id, txn_id, seq, kind, payload}` 为语义化命令（文本插入/删除、格式、undo/redo、扩展命名空间），不逐条枚举全部 UNO 命令；服务端串行执行并 `ack {txn_id, status, rev, seq}` 或拒绝原因；`(view_id, txn_id)` 幂等去重；不做客户端推测式文档状态/OT/CRDT；
  - 每用户 undo/redo 由服务端按用户栈执行逆操作（F2 接口点）；
  - 渲染：`tile.get {sheet, zoom, rect, layer}` 返回带 `rev` 的 tile；变更推 `tiles.invalidated {rev, rect}`；缓存键含文档、`rev/tile hash`、缩放、层；打印/导出走 HTTPS 快照或 PDF；
  - 光标/选区：View 临时状态，限频广播、不落盘、不进 undo；坐标用文档模型坐标+视图映射；修订/评论作者绑定账号；
  - 剪贴板/IME（F8）：IME 组合文本留在隐藏输入框，`compositionend` 后单条文本命令进事务；剪贴板由 Host 桥接或浏览器权限处理，协议只传粘贴内容（MIME、大小上限）并做安全清理；
  - 保存/锁/版本：`save.request`、`save.status`、`lock.state`；存储/WOPI 回写/CAS 冲突由 F6 的 Storage Provider/Lock Manager 实现；`rev` 单调递增，事务提交生成新 `rev`（0036）；
  - 事件/状态：`state`（connected/readonly/reconnecting）、`rev.committed`（轻量元数据）、`permission.changed`、`session.closed`；WebSocket 只推轻量状态，不推整篇文档；
  - 错误/限流：`{code, message, retryable, retry_after_ms, request_id}`；WebSocket 关闭码；对输入/连接/帧大小限流，超限明确报错。
- **重连与顺序**：连接级事件序号单调递增；重连携带 `view_id`、`last_event_seq`、未确认 `txn_id`；服务端重放缺失事件，无法重放返回 `resync_required` + 最新 `rev` + 新序号；未确认输入按 `txn_id` 去重；断线后 Host 网关/客户端立即只读锁定并展示快照，重连先对齐 `rev` 与权限再恢复编辑。

## 2. 本地与远端共用

- Web UI 只持有一个 View API 客户端库，只认 endpoint 基址（`http://127.0.0.1:<port>` 或 `https://server`）与能力表，不感知本地/云端分支。
- Host 网关实现两个后端适配器：本地适配器转本地 LOK IPC；远端适配器代理服务端 View API 并注入认证。两者对 Web UI 暴露相同语义（`rev`、`txn` 确认、tile、View、重连、错误），差异只由能力表声明。
- 本地 LOK IPC 私有：Linux/桌面 UDS 或命名管道，Windows 命名管道，Android Binder/AIDL 或本地 socket；可复用帧格式但不属于冻结公开协议；WebView 始终只连 loopback 网关（F3）。
- 服务端内部 WSD 直接实现同一 View API 服务契约；浏览器同源 HTTPS/WSS，客户端经 Host 代理。

## 3. v0 范围与延后

- **v0 必须包含**：版本/能力协商、认证票据与权限、文档附加、View 生命周期、输入命令与确认/幂等、每用户 undo/redo、tile 请求/失效与 `rev`、光标/选区、状态事件与 `rev.committed`、重连/重放/重同步、只读锁定、错误码/限流、保存状态轻量接口、命令扩展命名空间、机器可读 schema 与测试套件。
- **明确延后（v0.x/后续）**：OT/CRDT（0033 仅预留扩展点）、细粒度协同冲突算法、音视频/专有编解码、复杂富剪贴板全部格式、历史版本浏览 API、评论线程实时细粒度事件、多标签/多窗口优化、浏览器离线缓存细节、AI 相关协议、全部 UNO 命令显式枚举。新增字段/命令走能力协商，不破坏 v0。

## 4. 一致性测试与冻结（仅 GitHub CI）

- 交付物：`spec/`（文档 + JSON Schema + 二进制帧 IDL）、`conformance/`（语言中立场景用例、期望事件轨迹、回放脚本）。
- 参考测试服务端/回放：确定性 mock View 服务（固定 tile/rev、可控故障注入）+ 预录 NDJSON/二进制会话轨迹回放；每个实现必须跑通同一套轨迹。
- 契约测试覆盖：服务端、Host 本地网关、Host 远端代理、Web UI 客户端库；本地与远端模式在相同输入下产生等价语义事件（忽略能力差异）。
- 场景：双 View 同时编辑与各自 undo/redo、断线只读锁定、重连补发/去重、事件缺口 resync、权限中途撤销、票据过期/单次、限流、慢客户端背压、IME 提交顺序、多标签。
- Fuzz：帧解析器与 JSON schema 模糊测试、非法 UTF-8/大 tile 解压炸弹、状态机非法迁移；属性测试校验序号单调与幂等。
- 冻结与演进：v0 包络与生命周期冻结后只允许向后兼容扩充；破坏性变更升主版本并给弃用期/共存协商；每次变更同步更新 schema、用例与版本标签；CI 以协议版本标签锁定，未通过一致性套件不得合并。
- **冻结时机**：单文档 Writer 本地闭环 + 服务端多 View spike 跑通后、两套 UI/多端并行开发前冻结 v0 包络；命令与 tile 扩展留能力位继续演进。由协议维护者（架构负责人）主持冻结评审并记录 ADR；破坏性变更须用户/项目负责人确认。

## 5. 许可与自由保障

- 协议规范文本 **CC BY-SA 4.0**（与 0040 一致）；schema、IDL、参考客户端与一致性测试随项目代码 **LGPL-3.0-or-later**（0040）。
- 只用自由、公开、无专有依赖的规范（HTTPS/WSS、JSON、PNG/zlib、TLS）；不强制专有编解码、字体或格式；文档格式经 LO 处理，协议不内嵌专有格式语义。
- 规范公开可被第三方独立实现；不复制 ONLYOFFICE/Collabora 代码，仅 clean-room 参考公开概念并留记录；不声称零法律风险。

## 影响

- P34/P18 的“协议待定”收口为 v0 基线；Host 网关、服务端、客户端、Nextcloud/WOPI 都按本契约实现。
- 与 F2（每用户 undo）、F3（票据/会话）、F7（WOPI 票据）、F8（IME/剪贴板）、0036（rev/快照）对齐；E4 关闭。
