# 0044 E9 扩展宿主 MVP：Wasm-in-worker + manifest 权限 broker

- 状态：**已确认**
- 日期：2026-12-30

## 1. 运行时与进程模型

- v1 只做**离线安装、默认禁用、显式授权**的最小扩展宿主；第三方扩展运行在**独立 worker 进程内的 Wasm 沙箱**，宿主 broker 逐次校验权限。
- 运行时：桌面/服务端首选 **Wasmtime**（Apache-2.0 WITH LLVM-exception，与 LGPL-3.0+ 兼容）；保留运行时适配层，Android 嵌入验证不通过时换 **WasmEdge**（Apache-2.0），扩展 Wasm ABI 不变。
- 采用 Wasm32 核心模块 + 版本化 host import ABI；**不开放 WASI 文件/网络/环境变量/进程能力**；worker 外层再加 OS 限制（seccomp/Landlock、AppContainer+Job Object、Android 独立进程、服务端无网络命名空间）。
- 所有资源请求走 broker：文件经 FAL，网络经宿主 HTTP 代理，文档经句柄，UI 只提交声明式视图模型；worker 不直接接触主 Host 或 Server 资源。
- worker 与 supervisor 用 **stdio 长度前缀帧 + JSON-RPC 2.0**（schema 单一来源生成类型；stdout 只承载协议；平台不支持管道时用本地 socket，帧格式不变）；大文本/二进制用宿主侧句柄与分块。
- 服务端按“扩展 × 用户”隔离 worker；无用户数据的全局管理任务可共享实例，防止跨用户内存残留；浏览器端 v1 无本地扩展，只用服务端启用的扩展。
- 第一方内部模块可用原生代码但不在第三方扩展模型内；v1 不做 QuickJS 等仅脚本沙箱，不做原生代码第三方扩展。

## 2. Manifest、权限与强制点

- 包格式 `.tfoext`（zip，禁目录穿越/符号链接），manifest 为规范化 JSON：

```json
{
  "schema": 1,
  "id": "org.example.docstats",
  "version": "1.2.0",
  "api": "^1.0",
  "runtime": "wasm-hostabi-1",
  "entry": {"module": "ext.wasm", "sha256": "..."},
  "license": "MIT",
  "publisher": {"name": "...", "key": "minisign-pubkey"},
  "contributes": [
    {"point": "command", "id": "show-stats"},
    {"point": "sidebar", "id": "stats", "view": "stats.schema.json"}
  ],
  "permissions": [
    {"cap": "doc.read", "scope": "user-invoked"},
    {"cap": "ui.command"},
    {"cap": "ui.sidebar"}
  ]
}
```

- **权限粒度**：`doc.read/write`（仅用户调用时授予文档句柄，写入由宿主事务提交）；`files.read/write`（FAL 根 + 受限 glob，导入导出用暂存副本，不支持任意删除）；`net.outbound`（精确 origin，宿主代理并复检重定向、拦截内网/SSRF，禁止通配域名）；`clipboard.read/write`（仅用户手势）；`ai.provider`（联网与密钥另授权）；`secret.use`（具名密钥，宿主注入请求，扩展读不到明文）；`ui.command/sidebar/settings`；服务端 `http.route`（仅 `/ext/<id>/*`）、`events.subscribe`（默认仅元数据）、`user.read`。**v1 不可授予**：`process.exec`、`native.load`、`net.listen`、原始文件系统、任意 HTML/脚本 UI、`system.admin`。
- **强制点**：安装校验 → 启用授权 → 激活只发放句柄 → 每次 RPC 校验能力/作用域/参数/大小/频率 → 事件路由与 UI 渲染前过滤 → 宿主提交文档变更。越权返回结构化错误（`E_EXT_PERMISSION_DENIED`、`E_EXT_SCOPE_DENIED` 等），绝不静默降级。
- **审计**：写入扩展不可写的本地日志或服务端只追加日志，记录主体、扩展 ID/版本/哈希、能力、资源 ID、允许/拒绝、原因、关联 ID；**不记录文档正文和密钥**；本地用户可见，服务端仅管理员可读；越权可累计触发暂停。
- **完整性/来源**：包内文件对规范化 manifest 计算 SHA-256；签名采用开放格式 Ed25519/minisign 分离签名，可选 OpenPGP 验签；不依赖专有 CA 或商店；用户/管理员导入公钥或首次信任并固定指纹，换发布者密钥重新信任；权限/来源变化重新确认。
- v1 仅本地/管理员离线侧载；**服务端默认拒绝未签名包**，管理员显式放行才可例外并告警。
- 扩展包声明 SPDX 许可证；不得依赖非自由运行时/专有服务；官方参考扩展采用 **LGPL-3.0-or-later**（与项目自研代码一致，0040）；扩展宿主本身不链接 AGPL 代码。

## 3. v1 扩展点白名单与参考扩展

- 客户端：命令/菜单、声明式侧栏面板、AI provider（聊天/补全/流式）、导入导出过滤器。
- 服务端：命名空间 HTTP 路由、只读文档/WebDAV/协作事件钩子、声明式管理设置页。
- 宿主调度的异步任务（命令/事件触发、带租约，不允许自轮询常驻）。
- **v1 不做**：市场与在线安装、任意 UI 注入/iframe、替换内置 WebDAV/View API 协议入口、新增存储 Provider、内容写钩子、跨扩展依赖、后台守护进程。
- 参考扩展：`doc-stats`（命令+侧栏，验证 `doc.read`/UI）、`openai-compatible-provider`（网络代理/密钥注入）、`server-webhook`（路由/事件/出站）；另设恶意测试扩展做负向验收。

## 4. 生命周期、资源与授权

- 状态：已安装（禁用）→ 启用 → 运行/挂起 → 失败/隔离。客户端不预装；服务端扩展子系统全局默认关闭，管理员启用并安装后生效；任何扩展安装后默认禁用。
- 启用/升级展示权限/作用域/风险/隐私影响，不用诱导性默认按钮；服务端管理员确认，用户文档访问须用户调用或单独同意。
- 限制建议：内存 128 MiB、命令 CPU 2 秒、导入导出 30 秒、模块 32 MB、并发 2；Wasm fuel/epoch 中断+看门狗；超时强杀；超时/崩溃返回错误，下次调用惰性重启并退避；5 分钟内连续 3 次崩溃挂起；写操作不自动重试。
- 禁用/卸载立即终止 worker、撤销授权，未提交写入不落盘；升级先验签和权限差异，保留上一版本可回滚；卸载删除代码，扩展数据由用户选择保留/删除。

## 5. 安全测试、CI 与许可

- 每个能力都有正/负权限矩阵；恶意扩展用例覆盖未声明读写、路径穿越/符号链接、IDN/重定向/DNS 重绑定、SSRF、无限循环、内存炸弹、崩溃、超大消息、签名篡改、升级提权、审计缺失；对 manifest/zip/RPC 做模糊测试。
- GitHub CI（Linux/Windows/Android 模拟器/服务端集成）断言“拒绝 + 无副作用 + 有审计”；禁止本地编译。
- 许可证门禁：SPDX/SBOM/依赖白名单；客户端不引入 AGPL/不兼容 GPL 运行时；Wasmtime 的 LLVM 例外记录；Nextcloud AGPL 插件继续独立仓库/进程。

## 待细化（执行清单，非冲突）

- Android Wasm 运行时嵌入与包体 spike；扩展 SDK/开发者文档/示例；资源限制常数实测校准；签名信任 UI 与管理员策略细节。

## 影响

- 0031/0028 的扩展原则由本决策落到 MVP 规范；P40/P44 状态更新为已确认方案。
- E9 关闭；扩展宿主/参考扩展/安全测试列入版本 1 工作包。
