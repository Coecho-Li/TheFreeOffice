# 讨论：Nextcloud 与 WOPI

> 本文件为历史讨论记录，部分“待确认/待定”可能已被后续决策覆盖；当前状态以 [main.md](../main.md)、[decisions/](../decisions/) 和 [open-issues.md](../open-issues.md) 为准。

## 已确认方向

- **必须实现 Nextcloud 连接器**（用户明确“记得做 Nextcloud 连接器”）。
- 形态确认：**服务端 WOPI + 独立 Nextcloud 插件**（插件独立仓库，建议 AGPLv3+）。
- 走自研 WOPI / 回调协议对接 Nextcloud。
- 不依赖 ONLYOFFICE 官方 Nextcloud 连接器。
- 编辑结束后通过回调通知 Nextcloud 保存。
- 服务端认证：**独立用户体系 + 独立文档服务器**；Nextcloud 连接器在登录时**自动注册并关联独立用户账户**，避免维护过多认证体系（P27/0021）。
- 服务端自身也提供直接访问能力（独立文件存储/访问入口、直连协作），不依赖 Nextcloud；具体入口/协议搁置；Nextcloud 连接器是重要集成方式之一。

## 补充边界（用户确认）

- 服务端连接 Nextcloud 等属于**服务端集成模块/协议连接器**，不是 Web 前端；HTTP/WOPI 是协议，不代表服务端是统一 Web 应用。
- 客户端是完整 Office 程序（除协作处理），**客户端不处理并行协作**。
- 云分两类：云存储（WebDAV，不受限制，客户端可连任意 WebDAV，不绑定 Nextcloud/自研 Server）；云协作（Server，必须连接协作平台才能编辑）。
- 客户端 WebDAV 云存储属于原生 Host/同步组件，与 Web 编辑/浏览界面分离；Nextcloud WOPI/回调是服务端云协作/集成能力。
- 需要区分：客户端 WebDAV 文件同步/缓存 ↔ 服务端文件存储/转换 ↔ Nextcloud WOPI/回调 三条边界。
- 客户端本地/离线编辑后与 WebDAV 云端/Nextcloud 文件冲突时默认询问用户并提供多个处理选项；默认取消/搁置直到用户解决；ETag+修改时间仅用于检测；后台同步冲突暂停该文件并通知（P14/0022）。

## 需要覆盖的 WOPI 能力

- `CheckFileInfo`、`GetFile`、`PutFile`；
- 文件锁 `Lock` / `Unlock` / `RefreshLock`；
- 访问令牌校验、ProofKey/TLS 等安全机制；
- 保存回调和会话结束后回写；
- 与 Nextcloud 的 token、权限、版本和锁语义对齐。

## Nextcloud 侧接入

- 现有 richdocuments 主要面向 Collabora，可能无法直接作为通用 WOPI 客户端使用。
- 可选路线：
  1. 先评估是否可复用现有 WOPI 客户端/配置；如可行，只提供服务端 WOPI 能力；
  2. 如必须自建 Nextcloud 插件，独立仓库、AGPLv3+，不复制 richdocuments 等 AGPL 代码；
  3. 只提供接入文档，让用户自行适配。
- 自研服务端保持独立进程和 Apache-2.0（建议），通过 HTTP/WOPI 边界与 Nextcloud 分离。

## 专利与许可证

- WOPI 规范可公开实现；微软对部分 Open Specifications 有 OSP 专利承诺，但需核实 MS-WOPI 的覆盖情况；第三方专利风险仍在，不能保证零风险。
- 不复制 ONLYOFFICE 官方连接器、Nextcloud/richdocuments 代码和素材。

## 待确认

- 目标 Nextcloud 版本：**当前稳定版 + 上一稳定大版本**（已确认）。
- Nextcloud 连接器的拆分：服务端 WOPI 模块 + 独立 Nextcloud 插件，或组合方式。
- Nextcloud 插件许可证和仓库归属（建议独立仓库 AGPLv3+）。
- 保存回写、锁、版本冲突和断线恢复的详细语义。
- 服务端直接访问（P21）与 Nextcloud 集成路径的账号/存储衔接。

## 否定项

- 不依赖 ONLYOFFICE 官方 Nextcloud 连接器。
- 不复制 Nextcloud / richdocuments 代码。
- 不把 Nextcloud 插件代码混入自研服务端主仓库的 Apache-2.0 部分。
