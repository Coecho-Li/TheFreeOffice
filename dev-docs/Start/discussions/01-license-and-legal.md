# 讨论：许可证与法律合规

> 本文件为历史讨论记录，部分“待确认/待定”可能已被后续决策覆盖；当前状态以 [main.md](../main.md)、[decisions/](../decisions/) 和 [open-issues.md](../open-issues.md) 为准。

## 目标

用户希望项目自由、使用不受限制，并尽量降低法律风险。

需要区分两件事：

- **自由软件意义上的自由**：用户可运行、修改、再分发；GPL/LGPL 通过 copyleft 保护这种自由，但要求衍生作品继续开放。
- **使用不受限制**：包括闭源商用、SaaS、二次分发都不附加额外条件；这需要宽松许可证（Apache-2.0 / MIT / BSD）。

根据用户表述，项目自研部分应选择**宽松许可证**；但用户表示自研代码具体许可证**暂不定**。同时明确：**“完全零法律风险”无法保证**，专利、商标、第三方依赖、安全责任和数据合规只能管理。

> 本节是工程合规建议，不构成正式法律意见。正式商用前应请律师审阅。

## 最新状态：许可证继承问题待分析

用户明确：需要考虑**许可证继承问题**，等开发计划形成后再决定自研代码许可证。需要分析的继承/组合关系包括：

- LibreOffice 的 MPL-2.0 文件级 copyleft 与原有 LGPLv3+ 文件；
- 服务端 Kit 与客户端本地 LOK 动态链接/分发义务；
- Qt（LGPLv3 动态链接）、Android native `.so`、Windows DLL 打包的可替换/重链接要求；
- Nextcloud 独立插件的 AGPLv3+ 义务；
- 自研代码许可证与上述组件在仓库、进程、打包层面的边界。

下面的 Apache-2.0/MIT 建议保留为讨论记录，不视为定稿。

## 推荐的分层许可方案（待用户确认）

| 部分 | 许可证 | 说明 |
|---|---|---|
| 自研 Web UI、服务端、WOPI 层、AI 适配层、原生 Host（非 LOK 部分） | **Apache-2.0**（推荐）或 MIT | Apache-2.0 有明确专利授权和终止条款；用户暂未定稿 |
| 对 LibreOffice core 的修改 | **保持 MPL-2.0**，原有 LGPLv3+ 文件继续保留 | 不能把 LO 代码改许可证；修改文件按 MPL 要求提供对应源码 |
| 服务端 Kit 与客户端本地 LOK | MPL-2.0 / LGPLv3+ | 动态链接；客户端打包也需履行合规义务 |
| Nextcloud 侧插件（如需要） | **AGPLv3+**，独立仓库 | Nextcloud 本身是 AGPLv3；插件运行在 Nextcloud 框架内 |
| 图标、字体、模板、字典等资产 | 自绘或 OFL / Apache-2.0 / MIT / CC0 | 不复制 LibreOffice、ONLYOFFICE、Collabora、Nextcloud 的图标和品牌素材 |

## 重要变化：客户端是完整 Office 程序并内嵌 LOK

用户后来确认：

- 客户端是完整的 Office 程序，包装完整功能（除协作处理外）；
- Linux、Windows、Android 客户端支持断网编辑本地文件；
- 客户端内嵌/本地运行 LOK；
- 用户**接受并按要求设计客户端内嵌 LO/LOK 的 MPL/LGPL 合规义务**。

因此早先“瘦客户端可降低客户端合规复杂度”的讨论**不再适用**。现在合规范围包括：

- 服务端引擎分发（Docker 镜像/二进制）；
- 客户端 `.deb`、`.apk`、Windows 便携 zip/exe 与 MSI 包；
- 客户端内嵌的 LO 组件、Qt（LGPLv3 动态链接）、字体、字典、模板等第三方资产。

### 客户端合规要求

- 随包提供 MPL/LGPL 许可证文本、COPYING、NOTICE、LO 修改说明；
- 提供 LO 修改源码或有效书面提供方式；保留原版权头；
- 允许用户替换/重链接 LGPL 库（动态链接、重链接说明、必要对象文件/脚本等，按实际链接方式评估）；
- Android APK 的 native `.so` 替换/重链接、Qt 动态库在 Windows/Linux 的打包方式需专项设计；
- 完整 Office 客户端的字体、字典、模板等第三方资产逐一审计许可；
- 不使用 LO/ONLYOFFICE/Collabora/Nextcloud 的图标和品牌素材。

## 许可证边界与架构

- 服务端只有 **Kit 进程**、客户端只有**本地 LOK 引擎组件/进程**链接 LibreOffice/LOK；动态链接，不静态链接进自研主程序。
- WSD、Web UI、原生 Host（非 LOK 部分）、WOPI、AI 层通过协议/桥接与引擎通信，使用独立许可证（建议 Apache-2.0，待定）。
- 仅把服务端 LO 作为 SaaS 使用时，MPL/LGPL 没有 AGPL 式的网络传染条款；但分发服务端/客户端二进制属于分发，必须合规。
- Nextcloud 插件独立仓库、AGPLv3+，不复制 richdocuments 等 AGPL 代码。

## 需要主动避开的风险

### 代码来源

- ONLYOFFICE 社区版是 **AGPLv3**：不能复制代码、图标、素材和品牌视觉；UI 交互只能做功能清单式 clean-room 参考。
- Collabora Online 是 MPL-2.0：法律上并非完全不能复用，但会增加 Notice 和文件级开源义务；选择不复制代码以降低牵连。
- Nextcloud / richdocuments 是 AGPLv3：不能复制；需要插件时独立编写并按 AGPLv3+ 发布，或只提供 WOPI 接入文档。
- 依赖白名单：核心只用 MIT / BSD / ISC / Apache-2.0 / MPL-2.0 / LGPL（动态链接）；拒绝 GPL、AGPL、SSPL、BUSL、非商业许可。
- LibreOffice 自身携带的第三方库、字典、字体等也要审计。

### 专利与标准

- WOPI 规范可公开实现；微软对部分 Open Specifications 有 OSP 专利承诺，但需核实 MS-WOPI 是否在承诺清单内，且 OSP 不覆盖第三方专利。
- 避免在引擎里打包 H.264/AAC 等有专利风险的媒体编解码器；媒体播放可考虑禁用或依赖系统编解码器。
- 软件专利有地域性，正式商用前按目标市场评估。

### 商标与素材

- 使用独立项目名和品牌；不以 “LibreOffice” 作为产品名，不使用其图标或回形针标志。
- 可以按 TDF 政策注明 “Based on LibreOffice” / “LibreOffice-based”，不暗示官方关联或背书。
- 不把 ONLYOFFICE / Collabora / Nextcloud 商标作为产品名或暗示合作。
- 字体保留 OFL 等许可文件；不打包不可再分发的微软字体。

### AI 与数据

- 密钥只存用户侧或按用户加密存储；服务端不共享全局密钥、不记录文档内容、不用用户数据训练模型。
- 明确提示：调用第三方 API 时文档内容会发送给该提供商；提供本地 Ollama 选项。
- 遵守 AI 提供商服务条款，不绕过转售或共享密钥限制。
- AI 生成内容的知识产权状态在用户协议中说明。

### 分发渠道注意

- 组织自有源只放 `.deb` 和 `.apk`；Windows zip/exe 和 MSI 放 GitHub Releases。
- 应用商店（如未来上架）需额外处理隐私政策、数据安全声明、加密出口声明、无障碍等。
- Canvas tile 界面对读屏软件不友好；若目标市场有公共采购或无障碍法规要求，需提前评估。

## 合规工程流程

- 每个文件加 SPDX 头，使用 REUSE 规范；
- CI 增加许可证扫描、依赖清单和 SBOM，PR 检查是否引入 GPL/AGPL；
- 贡献者采用 DCO（Signed-off-by）并声明原创；如将来需要更换许可证再考虑 CLA；
- UI 参考只保留需求文档、交互流程和设计稿，保留独立设计证据；
- 保留安全披露渠道、免责声明和“按现状提供”条款；
- 发布前审计源代码和二进制依赖的许可证；商用前律师复核。

## 否定与修正

- 不声称“整个项目是纯 LGPL”或“全部自由无限制”。
- 不自研代码采用 LGPLv3+/MPL 2.0 双许可（推荐；待确认）。
- 不承诺“零法律风险”。
- 不复制 ONLYOFFICE（AGPL）或 Nextcloud（AGPL）代码和素材。
- 不做 LO 静态链接进自研主程序。
- 不采用带 non-commercial/Commons Clause 等限制的许可证。
- 不再采用“纯瘦客户端避免客户端 LO 合规”的方案（已被离线要求否决）。

## 待确认

- 自研代码最终选 Apache-2.0 还是 MIT。
- 目标市场/法域，是否涉及无障碍法规、未来是否上架应用商店。
- 是否必须提供 Nextcloud 插件，还是只需提供 WOPI 接入能力。
- 客户端 LO 动态库/APK/Qt 的具体重链接合规实现方案。
