# 讨论：许可证与法律合规

## 目标

用户希望项目自由、使用不受限制，并尽量降低法律风险。

需要区分两件事：

- **自由软件意义上的自由**：用户可运行、修改、再分发；GPL/LGPL 通过 copyleft 保护这种自由，但要求衍生作品继续开放。
- **使用不受限制**：包括闭源商用、SaaS、二次分发都不附加额外条件；这需要宽松许可证（Apache-2.0 / MIT / BSD）。

根据用户表述，项目自研部分应选择**宽松许可证**，而不是继续使用 LGPLv3+/MPL 2.0 双许可。

同时明确：**“完全零法律风险”无法保证**。专利、商标、第三方依赖、安全责任和数据合规只能管理，不能完全消除。

> 本节是工程合规建议，不构成正式法律意见。正式商用前应请律师审阅。

## 推荐的分层许可方案

| 部分 | 许可证 | 说明 |
|---|---|---|
| 自研前端（桌面 UI/手机 UI）、协作服务端、WOPI 层、AI 适配层 | **Apache-2.0**（推荐）或 MIT | Apache-2.0 有明确专利授权和终止条款；不要附加 non-commercial、Commons Clause 等限制 |
| 对 LibreOffice core 的修改 | **保持 MPL-2.0**，原有 LGPLv3+ 文件继续保留 | 不能把 LO 代码改许可证；修改文件按 MPL 要求提供对应源码 |
| LibreOffice/LOK 引擎进程 | MPL-2.0 / LGPLv3+ | 只放在独立 Kit 进程，动态链接；不做静态链接进自研程序 |
| Nextcloud 侧插件（如需要） | **AGPLv3+**，独立仓库 | Nextcloud 本身是 AGPLv3；插件运行在 Nextcloud 框架内，使用 AGPL 最稳妥 |
| 图标、字体、模板等资产 | 自绘或 OFL / Apache-2.0 / MIT / CC0 | 不复制 LibreOffice、ONLYOFFICE、Collabora、Nextcloud 的图标和品牌素材 |

README/产品页面应明确分层许可，例如：

> 本项目自研部分采用 Apache-2.0；文档引擎基于 LibreOffice，遵循 MPL-2.0/LGPLv3+。

## 许可证边界与架构

- 只有 **Kit 进程**加载 LibreOfficeKit 并链接 LO 库。
- WSD、前端、WOPI、AI 层与 Kit 通过 Unix Socket / WebSocket / 自定义协议通信，不链接 LO。
- 客户端建议采用瘦客户端：桌面/手机不携带 LO 二进制，降低应用商店合规、LGPL 替换库和 iOS 重链接问题。
- 分发引擎二进制或容器时，附带许可证全文、COPYING/NOTICE、修改说明、LGPL 对应源码或书面提供方式、允许替换 LGPL 库的说明。
- 仅把 LO 作为 SaaS 使用时，MPL/LGPL 没有 AGPL 式的网络传染条款；但分发容器/二进制仍属于分发，应按 MPL/LGPL 合规。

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

### 多端与应用商店

- 瘦客户端方案下，LibreOffice 只在服务端，移动应用商店不需要处理 LO 的 LGPL 静态链接问题。
- 手机应用仍需处理隐私权限、隐私政策、应用商店数据安全声明、加密出口声明等。
- Canvas tile 界面对读屏软件不友好；若目标市场有公共采购或无障碍法规要求，需要提前评估。

## 合规工程流程

- 每个文件加 SPDX 头，使用 REUSE 规范；
- CI 增加许可证扫描、依赖清单和 SBOM，PR 检查是否引入 GPL/AGPL；
- 贡献者采用 DCO（Signed-off-by）并声明原创；如将来需要更换许可证再考虑 CLA；
- UI 参考只保留需求文档、交互流程和设计稿，保留独立设计证据；
- 保留安全披露渠道、免责声明和“按现状提供”条款；
- 发布前审计源代码和二进制依赖的许可证；商用前律师复核。

## 否定与修正

- 不声称“整个项目是纯 LGPL”或“全部自由无限制”。
- 不自研代码采用 LGPLv3+/MPL 2.0 双许可。
- 不承诺“零法律风险”。
- 不复制 ONLYOFFICE（AGPL）或 Nextcloud（AGPL）代码和素材。
- 不做 LO 静态链接进自研主程序。
- 不采用带 non-commercial/Commons Clause 等限制的许可证。

## 待确认

- 自研代码最终选 Apache-2.0 还是 MIT。
- 目标市场/法域，是否涉及公共采购、无障碍法规、应用商店上架。
- 是否必须提供 Nextcloud 插件，还是只需提供 WOPI 接入能力。
