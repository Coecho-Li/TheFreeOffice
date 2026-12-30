# 0024 两套 UI 核心一致、Windows 在 M0 后期、IPC 方案确认

- 状态：**已确认**
- 日期：2026-12-30

## 决定

### 两套 UI
- 桌面 UI 与手机 UI 是两套 UI，但**核心一样、权限和能力相同**，只是 UI 不同。
- 不是一套自适应 UI，也不是能力缩水的移动版。
- 旧文档“共享协议/tile/输入内核”统一改为“核心一致、权限和能力相同，仅两套 UI”。

### Windows 里程碑
- **Windows 在 M0 后期交付**；Linux 与 Android 并行先推进。
- Windows 仍是主项目最后一个平台；macOS/iOS 属未来计划。

### 本地 IPC 拓扑
- 采用推荐方案：**Web UI ↔ Host 本地 View API 网关 ↔ 独立本地 LOK 进程/服务**。
- Web UI 不直连 LOK；Host 负责权限/文件/打印/桥接/认证；桌面用 UDS/命名管道，Android 用 Binder/AIDL 或本地 socket。
- 详见 0023。

## 待确认/剩余

- 服务端直接访问协议（C4，阻断）。
- 完整 Office 功能矩阵与 Android 对齐/精简模块（C8）。
- View API 协议细节（认证、tile/事件/输入、断线只读）。
