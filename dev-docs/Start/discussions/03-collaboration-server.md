# 讨论：类 DocumentServer 与协作模型

## 已确认方向

- 自研基于 LibreOffice/LOK 的文档协作服务端，定位类似 ONLYOFFICE DocumentServer。
- 架构参考 Collabora Online 的 WSD / ForKit / Kit 进程模型：
  - 每个文档对应隔离的 Kit 进程；
  - ForKit 负责孵化/预热；
  - WSD/服务端负责路由、会话、tile 分发。
- 不直接复制 Collabora Online 代码，只借鉴架构思想。
- 服务端负责：文档会话生命周期、WebSocket/tile 广播、文件存取与转换、保存回调、多用户接入。
- 明确认识：LOK 只提供单文档渲染与编辑能力，不是完整 OT/CRDT 协作层。

## 关键修正：单 Kit 多 view，而不是每用户一个 Kit

LOK 原生支持单文档多视图：

- `createView()` / `setView()` / `getViewsCount()`；
- 一个文档只加载一次，多个用户作为不同 view 接入同一个 `lok::Document`；
- 这正是 Collabora 采用的模型：**每文档一个 Kit 进程，多用户多 view**。

因此在线实时协作可以简化为：

- 所有用户输入串行进入同一个文档实例；
- 服务端广播 tile、光标、选区、命令结果；
- 冲突由“单一权威文档 + 统一事件顺序”自然消解；
- 不需要把 CRDT 翻译成 LOK 操作。

## 对 CRDT 路线的修正

原计划倾向 CRDT，并考虑 ycpp、y-cpp 等 Yjs 兼容 C++ 库。讨论后认为将 CRDT 放入在线协作主线风险极高：

- LibreOffice 文档模型不是 CRDT-aware；
- UNO command 不可交换、不可做变换；
- LOK 没有稳定的完整操作日志接口，难以把 LO 编辑事件回译成 CRDT 操作；
- Writer、Calc、Impress 的模型差异很大，文本 CRDT 覆盖不了表格、形状、样式、字段；
- 把 CRDT 增量翻译成 UNO 操作需要完整的操作变换和状态协调，属于高风险研究。

### 建议

- **在线实时协作采用单 Kit 多 view 模型**；
- CRDT 只作为“离线编辑/多服务端合并”的远期研究项，单独做 spike；
- 如果未来坚持 CRDT，先验证 Writer 段落文本的最小双向同步，并评估 Rust `y-crdt`/yrs 或 ycpp/y-cpp 的成熟度，不直接进主线。

## 客户端离线后的协作边界（后续确认）

用户确认客户端是完整 Office 程序（除协作处理外），Linux/Windows/Android 都支持断网编辑本地文件：

- 客户端本地 LOK 负责离线/本地单用户完整编辑，不做协作处理。
- 协作处理（多用户会话、同步、广播、保存协调）仍在服务端。
- 客户端包装本地 Web UI 与本地 LOK，不依赖 Server 提供 UI/渲染；通过可选接口连接 Server 进行同步/协作（P17 已确认）。
- 客户端与 Server 的具体同步/协作协议、冲突模型和协作会话接入方式待定（P18）。
- 离线编辑后联网若云端/Nextcloud 文件也被修改，冲突策略待定（P14，用户选择“等等”）。
- CRDT 仅在 P14 选择自动内容合并等情况下再评估。

## 服务端职责与安全

- 会话生命周期、文档加载/卸载、视图创建/销毁；
- WebSocket 连接、tile 请求队列与广播；
- tile 缓存、视口/缩放适配、断线重连恢复；
- 文件存取、格式转换、保存回调、WOPI 锁/令牌校验；
- 资源限制：每文档 Kit 内存/CPU 上限、预热池、冷启动优化；
- 进程隔离与沙箱：非 root、seccomp/namespace、禁网、宏禁用、字体白名单；
- 崩溃恢复与自动保存策略。

## 否定项

- 不做每用户一个 Kit；每文档一个 Kit、多用户多 view。
- 不把 CRDT 作为在线协作主线。
- 不直接复制 Collabora Online 代码。
- 不在没有操作日志和模型语义支撑时承诺 CRDT 编辑同步。
- 不在服务端保存全局 AI 密钥（与 AI 方案一致）。

## 待确认

- P3（单 Kit 多 view 为在线主线）与 P4（CRDT 状态）是否接受。
- P14 离线冲突处理策略。
- P18 客户端通过 Server 接口进行同步/协作的协议与冲突模型。
- 多 view 下的 tile 缓存和广播粒度。
- 保存策略：自动保存、退出保存、WOPI 回写和冲突锁。
- 资源限制与沙箱方案。
- 崩溃恢复和磁盘/对象存储方案。
