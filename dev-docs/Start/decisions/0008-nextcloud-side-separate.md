# 0008 Nextcloud 连接器必须实现，Nextcloud 侧独立且采用 AGPLv3+

- 状态：**已确认必须实现**（连接器）；许可证由 0040 确定：自研服务端 LGPL-3.0-or-later，Nextcloud 插件 AGPL-3.0-or-later
- 日期：2026-12-30

## 背景

项目需要通过 WOPI/回调对接 Nextcloud，不依赖 ONLYOFFICE 官方连接器。用户明确“记得做 Nextcloud 连接器”。

## 决定

- **必须实现 Nextcloud 连接器**，不是可选/仅文档。
- 形态确认：**服务端 WOPI 模块在主服务端仓库 + 独立 Nextcloud 插件仓库**（插件仓库 AGPLv3+）（0025）。
- 服务端认证：**独立用户体系** + 独立文档服务器；Nextcloud 登录通过连接器**自动注册并关联独立用户账户**（P27/0021）。
- 目标 Nextcloud 版本：**当前稳定版 + 上一稳定大版本**（跟随 Nextcloud 官方支持周期）。
- 自研服务端实现 WOPI/回调，保持独立进程；自研代码许可证按 0040 为 LGPL-3.0-or-later。
- 不复制 richdocuments 等 AGPL 代码。
- 不复制 ONLYOFFICE 连接器代码和素材。
- 服务端自身也提供直接访问（P21），Nextcloud 只是其中一种集成方式，不限制 WebDAV 通用云存储。

## 理由

- 用户明确要求必须做 Nextcloud 连接器。
- Nextcloud 本身是 AGPLv3，插件运行在 Nextcloud 框架内，使用 AGPL 最稳妥。
- 独立仓库隔离许可证，避免影响自研服务端主仓库。
- HTTP/WOPI 边界使服务端保持独立。

## 待确认

- 插件具体实现细节/支持矩阵随 Nextcloud 版本更新。
- 连接器仓库许可证：插件仓库 AGPL-3.0-or-later 已定（0025）；服务端仓库自研代码按 0040 为 LGPL-3.0-or-later。
- 账号关联键已确认（0026）：连接器实例 UUID + Nextcloud 用户 UID（唯一即可；一个实例可有多域名，不能用域名作实例 ID）。
