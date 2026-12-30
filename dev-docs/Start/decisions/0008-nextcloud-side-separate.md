# 0008 Nextcloud 侧代码独立且采用 AGPLv3+

- 状态：**推荐待确认**
- 日期：2026-12-30

## 背景

项目需要通过 WOPI/回调对接 Nextcloud，不依赖 ONLYOFFICE 官方连接器。

## 建议

- 自研服务端实现 WOPI/回调，保持独立进程和宽松许可证。
- 如需要 Nextcloud 插件，放在独立仓库，采用 AGPLv3+，不复制 richdocuments 等 AGPL 代码。
- 优先评估是否能复用现有 WOPI 客户端/配置；若不可行再自建插件。
- 不复制 ONLYOFFICE 连接器代码和素材。

## 理由

- Nextcloud 本身是 AGPLv3，插件运行在 Nextcloud 框架内，使用 AGPL 最稳妥。
- 独立仓库隔离许可证，避免影响自研服务端主仓库。
- HTTP/WOPI 边界使服务端保持独立。

## 待确认

- 是否必须提供 Nextcloud 插件，还是只提供服务端 WOPI 接入文档。
- 目标 Nextcloud 版本。
