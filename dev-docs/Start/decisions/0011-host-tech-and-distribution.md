# 0011 客户端技术路线与分发渠道

- 状态：**已确认**（用户明确）
- 日期：2026-12-30

## 客户端技术

- 桌面（Linux/Windows）：C++/Qt 6 原生 Host + Qt WebEngine。
- Android：Kotlin 原生 Host + 系统 WebView。
- 两套 Web 编辑/浏览 UI 核心一致、权限和能力相同，只是两个 UI；共享协议/tile/输入等核心，保持浏览器兼容。
- 桌面/Android 客户端是完整 Office 程序（除协作处理），内嵌本地 LOK 以支持离线完整编辑（见 0010、0013）。

## 平台范围

- 服务端：Linux + Docker，先单机自部署（最终容器镜像与原生包等形态都要，见 P28）。
- Linux 桌面：`.deb`。
- Windows 桌面：GitHub Releases，提供便携 zip/exe 和 MSI 安装包。
- Android：`.apk`。
- 浏览器：Chrome/Edge、Firefox。
- 未选择 macOS/iOS/Safari（如后续需要另立决策）。

## 分发渠道

- 组织自有软件源：只放 `.deb` 和 `.apk`。
- 其他包（含 Windows zip/exe、MSI）：只放 GitHub Releases。
- 服务端以 Docker 镜像/自部署形式分发。

## 合规注意

- 客户端包含 LO/LOK 与 Qt（LGPLv3 动态链接），需要随包提供许可证、NOTICE、LO 修改源码/源码提供方式、允许替换/重链接 LGPL 库的说明。
- Qt 动态链接；Windows 打包需保留可替换 DLL 能力与相关说明；Android native `.so` 的替换/重链接合规需专项设计。
- 不使用 LO/ONLYOFFICE/Collabora/Nextcloud 的图标和品牌素材。

## 待确认

- Windows 包的具体构建/签名流程。
- 客户端本地 LOK 的运行形态（独立进程/嵌入/服务）。
- 离线冲突处理策略已确认（P14/0022）。
