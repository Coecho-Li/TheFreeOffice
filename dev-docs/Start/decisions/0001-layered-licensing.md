# 0001 分层许可证：自研代码使用宽松许可证

- 状态：**已被 0040 取代（自研代码采用 LGPL-3.0-or-later；以下 Apache-2.0/MIT 建议为历史讨论）**
- 日期：2026-12-30

## 最新状态

后续更新（0040）：计划落地后用户明确选择 **LGPL**，自研代码统一采用 **LGPL-3.0-or-later**；Nextcloud 独立插件仓库保持 AGPL-3.0-or-later；LO 上游文件保持 MPL-2.0/LGPL-3.0-or-later；规范/文档 CC BY-SA 4.0。以下早期建议仅保留为历史记录。

此前用户明确：需要考虑**许可证继承问题**（LO MPL/LGPL、Qt LGPL、Nextcloud 插件 AGPL 等与自研代码组合/分发的关系），等开发计划形成后再定自研代码许可证。下面的 Apache-2.0/MIT 建议保留为讨论记录。

## 背景

用户希望项目自由、使用不受限制、法律风险低。LibreOffice 上游为 MPL-2.0 / LGPLv3+ 混合许可，原始总结曾考虑自研部分采用 LGPLv3+/MPL 2.0 或双许可。

## 建议

- 自研前端、协作服务端、WOPI 层、AI 适配层采用 **Apache-2.0**（或 MIT）。
- 对 LibreOffice 文件的修改保持 MPL-2.0，原 LGPLv3+ 文件保持 LGPLv3+。
- Nextcloud 插件如存在，独立仓库，采用 AGPLv3+。
- 在 README/关于页明确分层许可，不声称整个项目为单一许可证。
- 不给自研部分添加 non-commercial、Commons Clause 等额外限制。

## 理由

- Apache-2.0/MIT 允许闭源商用、SaaS 和再分发，符合“使用不受限制”。
- Apache-2.0 有更明确的专利授权与终止条款。
- MPL 是文件级 copyleft；LGPL 要求动态链接/替换库等合规，分层隔离更清晰。
- 避免 AGPL 从 ONLYOFFICE/Nextcloud 传播到核心代码。

## 影响

- Linux 服务端分发容器时要完成 LO 部分的 MPL/LGPL 合规材料。
- 自研代码可保持 Apache-2.0，无需因链接 LOK 而整体 copyleft（仅 Kit 进程包含 LO）。

## 待确认

- 最终选择 Apache-2.0 还是 MIT。
- 是否需要向贡献者要求 DCO/CLA。
- 发布地域与商业主体。
