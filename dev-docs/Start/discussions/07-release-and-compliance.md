# 讨论：发布、合规与风险控制

> 本文件为历史讨论记录，部分“待确认/待定”可能已被后续决策覆盖；当前状态以 [main.md](../main.md)、[decisions/](../decisions/) 和 [open-issues.md](../open-issues.md) 为准。

## 当前阶段

本会话只做规划，不启动项目实现、代码编写、构建或发布。

## 发布形态（已确认）

- 服务端：Linux + Docker，先单机自部署；包含 LibreOffice/LOK 引擎；Nextcloud/存储等是服务端集成模块，不是 Web 前端。
- 浏览器客户端：可直接访问服务端提供的 Web 编辑/浏览界面；本地能力受限，无离线引擎；支持 Chrome/Edge、Firefox。
- 客户端是**完整的 Office 程序**（除协作处理），不是精简预览壳；客户端 Web UI 资源全部本地打包、无 CDN/外网/Server 依赖，Server 仅通过可选接口用于同步/协作：
  - Linux 桌面：C++/Qt 6 Host + Qt WebEngine + 本地 LOK，`.deb`（组织自有源）。
  - Windows 桌面：Qt 6 Host + Qt WebEngine + 本地 LOK，GitHub Releases 提供便携 zip/exe 和 MSI 安装包。
  - Android：Kotlin Host + 系统 WebView + 本地 LOK，`.apk`（组织自有源）。
- 离线编辑：Linux/Windows/Android 全部支持断网编辑本地文件；本地 LOK 为独立本地进程。
- 平台推进顺序：Linux 与 Android 并行；Windows 随后（主项目最后一个平台）；macOS/iOS 属于未来计划。
- 云能力两类：云存储（WebDAV，不受限制，任意端点）；云协作（Server，必须连接协作平台才能编辑）。
- 服务端自身提供直接访问（独立文件存储/访问入口、直连协作），不依赖 Nextcloud。
- **Nextcloud 连接器必须实现**（WOPI/回调）；Nextcloud 侧插件独立仓库建议 AGPLv3+。
- 并行协作：由服务端处理，客户端不处理并行协作。

## 发布合规清单（规划）

- [ ] 形成开发计划后专题分析许可证继承问题，再确定自研代码许可证（当前待定；推荐 Apache-2.0 仅作记录）。
- [ ] 保留 LibreOffice 原版权头、COPYING、NOTICE、修改说明。
- [ ] 服务端分发时提供 MPL/LGPL 对应源码或书面提供方式、允许替换库的说明。
- [ ] 客户端分发（deb/apk/Windows zip/MSI）同样提供 MPL/LGPL 合规材料与可重链接/替换说明。
- [ ] Android native `.so`、Qt 动态库在 Linux/Windows 的重链接合规方案。
- [ ] 依赖白名单与许可证扫描通过。
- [ ] 生成 SBOM 和第三方声明清单。
- [ ] 审计字体、字典、模板、图标等第三方资产。
- [ ] 商标检索与品牌命名检查；标注 “Based on LibreOffice”。
- [ ] 隐私政策、用户协议、AI 数据说明、免责声明。
- [ ] 安全披露渠道与漏洞响应流程。
- [ ] 若未来上架应用商店：隐私标签、数据安全声明、加密出口声明。
- [ ] 若面向公共采购/受监管市场：无障碍合规评估。
- [ ] 商用前完成律师复核。

## 风险态度

“无法律风险”不是可实现承诺；本项目采用“风险可控”原则：

- 通过分层许可和进程边界隔离自研代码与 LO；
- 通过 clean-room 和依赖白名单避开 AGPL 污染；
- 通过禁用高风险编解码器、独立品牌、用户自管 AI 密钥降低专利、商标和隐私风险；
- 通过免责声明、安全流程和发布前审阅管理产品责任。

## 待确认

- 自研代码许可证（Apache-2.0 / MIT / 其他）。
- 离线冲突处理策略（P14）。
- 在线协作模式客户端接入方式（P17）。
- 是否商业化以及商业主体/法域、品牌名和商标检索。
- 是否需要面向公共采购的无障碍合规。
- Windows 打包签名与发布流程。
