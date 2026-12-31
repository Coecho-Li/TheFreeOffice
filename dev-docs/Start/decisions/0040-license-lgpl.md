# 0040 许可证定稿：自研代码采用 LGPL-3.0-or-later

- 状态：**已确认**
- 日期：2026-12-30

## 决定

用户明确选择 **LGPL**（计划已落地，P1/E11 的许可证待定项收口）：

| 组件 | 许可证 |
|---|---|
| 自研客户端 Host（Linux/Windows Qt、Android Kotlin） | **LGPL-3.0-or-later** |
| 自研 Web UI / 共享前端核心 / 输入代理 / 无障碍镜像 | **LGPL-3.0-or-later** |
| 自研服务端主仓库（WSD/ForKit/Kit 包装、WOPI 模块、认证、存储、AI 适配等） | **LGPL-3.0-or-later** |
| 自研扩展 SDK、头文件、示例代码 | **LGPL-3.0-or-later** |
| Nextcloud 插件（独立仓库，运行于 Nextcloud） | **AGPL-3.0-or-later**（既有硬要求，0025/0008） |
| LibreOffice 上游文件 | 保持 **MPL-2.0 / LGPL-3.0-or-later** 现状；新增 core 文件优先 MPL-2.0，不改上游版权头 |
| 协议规范/设计文档 | **CC BY-SA 4.0**（代码示例随代码许可） |
| 字体 | 仅自由许可（OFL-1.1/Apache-2.0/宽松许可等，见 0050）；文档/测试数据 CC BY-SA 4.0 或 CC0，或用自制合成数据 |
| 图标/素材 | CC BY-SA 4.0 或 LGPL-3.0-or-later；不复制他人图标/品牌素材 |

## 说明与边界

- **LGPL 是本次选定的强自由基线**：允许商业使用与按 LGPL 条款链接，但分发 LGPL 代码或其修改版时必须提供对应源码、许可证/NOTICE，并保持可替换/可重链接能力（Qt 动态链接、LOK 独立进程/动态库边界不变）；不允许附加 non-commercial/Commons Clause 等限制；**不设专有双许可**（不做付费闭源许可）。
- **服务端采用 LGPL 而非 AGPL**：不附加额外网络源码条款；SaaS 运营者仅在分发服务端二进制/修改版时承担 LGPL 义务。该取舍已由用户选择确认，记录下来供后续合规文档表述。
- **AGPL 边界**：客户端与共享前端包不得引入 AGPL 或与 LGPL-3.0+ 不兼容的 GPL 依赖；Nextcloud 插件独立仓库保持 AGPL-3.0-or-later；服务端与客户端通过 View API/WOPI/协议通信，不链接 AGPL 插件代码；CI 检查依赖图。
- **AGPL/GPL 上游与库**：允许在独立进程/独立分发边界使用（如 LO 进程内自带组件、系统组件），但自研链接闭包内的依赖只允许与 LGPL-3.0+ 兼容的宽松/弱 copyleft 许可（MIT/BSD/ISC/Apache-2.0/MPL-2.0/LGPL-3.0+ 等）；禁止非自由字体、图标、编解码器、文档模板、专有 SDK、跟踪/广告/DRM。
- **系统依赖披露**：Android 系统 WebView、Windows 讲述人、Android TalkBack、浏览器等是 OS/用户环境组件，不随项目打包；其中可能含专有组件，属于运行环境依赖，在合规文档中如实披露，不等于项目源码非自由。
- **贡献流程**：公开仓库前放置根 LICENSE、分目录许可说明、CONTRIBUTING、SECURITY、CODE_OF_CONDUCT、issue/PR 模板；采用 **DCO 1.1 + Signed-off-by**，inbound=outbound（贡献按 LGPL-3.0+ 提交），**不使用 CLA、不做版权转让**。
- **自由发行义务**：每个 release 提供对应源码/tag、构建脚本、工具链/依赖锁定、SBOM（SPDX/CycloneDX）、NOTICE/THIRD_PARTY、可复现构建说明；MPL 修改文件公开；Qt 动态库可替换/重链接说明；Android APK 提供重建/重链接说明；不阻止用户修改/重装/重签名。
- **F-Droid/公开仓库前置（E11 剩余技术项）**：LICENSE/CONTRIBUTING/DCO、可复现构建配方、源码 tarball、`fdroiddata` 元数据、无 anti-features（无 GMS/Firebase/跟踪/广告）、开源依赖与原生 `.so` 从源码构建；官方 F-Droid 由 F-Droid 重建并签名，既有发布源由维护者离线签名（F10）。
- **不声称零法律风险**：专利、商标、第三方素材、LO/Qt/Nextcloud 许可组合等继续通过依赖白名单、SBOM、clean-room 记录和发布前核查管理。

## 影响

- 替换 0001 的 Apache-2.0/MIT 建议与 0007/0008 中“宽松许可证待分析”的表述（历史内容保留，加注 0040）。
- P1 状态更新为已确认；E11 决策部分关闭，公开仓库/F-Droid 前置转为发布前待细化技术清单。
- 协议规范、文档、扩展 SDK 等许可证按上表统一。
