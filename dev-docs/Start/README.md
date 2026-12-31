# dev-docs/Start 文档索引

本目录保存 TheFreeOffice 项目启动阶段的**规划、讨论、决策与否决记录**。

当前阶段：**仅规划，未启动实现**。本目录不含业务代码、构建脚本或可运行工程。

## 当前先看

- 实施计划：[main.md](main.md)
- **用户零碎需求与实现清单（持续维护）：[implementation-checklist.md](implementation-checklist.md)**
- **当前冲突与待细化清单（唯一汇总）：[open-issues.md](open-issues.md)**（2026-12-30 更新：**当前未决冲突 0 项**；全部 E/F 已关闭）
- 关键决策：[decisions/](decisions/)（最新 0050；0001–0050）
- 已否定/暂缓方案：[rejected/rejected-options.md](rejected/rejected-options.md)

## 文档规则

- `main.md`：**唯一维护实施计划的文件**，包含当前基线、任务状态、决策、工作包、风险和下一步。
- `open-issues.md`：**当前未解决冲突和待细化事项的唯一汇总**；解决后同步更新 main/decisions 并将该项移至已关闭。状态优先级：`main.md` + `decisions/` + `open-issues.md` > 讨论记录。
- `discussions/`：按主题保存讨论过程和背景，保留不同意见；原 `dev-docs/Start.md` 已移入 `discussions/00-initial-summary.md`，原文不改。
- `decisions/`：重要决策或建议的简短记录（ADR 风格），状态分为：
  - **已确认**：用户明确确认；
  - **推荐待确认**：助手建议，等待用户确认；
  - **待定**：尚未形成结论；
  - **已否决**：不再采用，原因与重审条件写入 `rejected/`；
  - **已被取代/修订**：保留历史记录，注明取代它的新决策。
- `rejected/rejected-options.md`：所有已否定/暂缓方案及原因。**否定项不删除**，以后可以重审，但必须记录为什么当初否定、什么条件下重新考虑。

## 索引

- [main.md](main.md)：实施计划
- [open-issues.md](open-issues.md)：冲突与待细化清单
- 讨论记录：
  - [discussions/00-initial-summary.md](discussions/00-initial-summary.md)：最初的路径总结（原文保留）
  - [discussions/01-license-and-legal.md](discussions/01-license-and-legal.md)：许可证、法律与合规
  - [discussions/02-engine-build.md](discussions/02-engine-build.md)：LOK 引擎构建与上游同步
  - [discussions/03-collaboration-server.md](discussions/03-collaboration-server.md)：类 DocumentServer 与协作模型
  - [discussions/04-clients-ui.md](discussions/04-clients-ui.md)：桌面/手机两套浏览器兼容 UI
  - [discussions/05-ai.md](discussions/05-ai.md)：AI 集成
  - [discussions/06-nextcloud-wopi.md](discussions/06-nextcloud-wopi.md)：Nextcloud 与 WOPI
  - [discussions/07-release-and-compliance.md](discussions/07-release-and-compliance.md)：发布、合规与风险控制
  - [discussions/08-simulated-development-conflict-review.md](discussions/08-simulated-development-conflict-review.md)：模拟开发冲突审查（第一轮，C1–C12）
  - [discussions/09-second-development-conflict-simulation.md](discussions/09-second-development-conflict-simulation.md)：第二次模拟开发流程冲突审查（D1–D11）
  - [discussions/10-third-development-simulation.md](discussions/10-third-development-simulation.md)：第三次模拟开发流程冲突审查（E1–E12；E13 后续补充，已全部关闭）
  - [discussions/11-fourth-development-simulation.md](discussions/11-fourth-development-simulation.md)：第四次模拟开发流程冲突审查（F1–F13，已全部关闭）
- 否定记录：
  - [rejected/rejected-options.md](rejected/rejected-options.md)

## 阅读提示

- `discussions/` 保留讨论过程与历史意见，其中“待确认/待定/暂缓”可能已被后续决策覆盖；**当前状态以 `main.md`、`decisions/`、`open-issues.md` 为准**。
- `00-initial-summary.md` 是早期总结，其中构建参数、CRDT、许可证等判断已多次修正，原文保留不改。
- 决策状态：`已确认` 生效；`已被 XXXX 修订/取代` 表示历史方案已被更新；当前全部 E/F 未决冲突已关闭（0040–0050 确认）。
- 决策记录：`decisions/` 共 0001–0050；关键节点：
  - 0022–0026：View API / WebDAV 默认、IPC 方案、UI 核心一致/Windows 顺序、直接访问/完整功能/认证/仓库、第一阶段澄清（统一新 View API/云缓存/关联键）；
  - 0027–0032：完整功能矩阵、F-Droid/发布范围/仓库汇总/扩展权限、Build/Auth/Accessibility/CRDT 建议、PDF 纳入、无障碍/扩展/同步确认、UI 美观硬性要求；
  - 0033：CRDT 预留接口，下一大版本在至少 5 人提交相关 issue 或 PR 后完整支持；
  - 0034：版本划分与发布门槛（仅版本 1/未来版本，全部完成前不发布）；
  - 0035：E5–E10 冲突重整（UI 调研流程、CI 成本 0、WebDAV 采用 Syncthing/rclone 方向、E10 关闭）；
  - 0036：云协作缓存/更改前状态/WebSocket 模型（已确认）；
  - 0037：两大主分支 `main`（稳定）/`dev`（最新）与 LO 基线策略；
  - 0038：F2–F8 方案及 F9/F10 流程、F11 关闭、F12 社团模式（F3 服务端由 0049 修订、F5 由 0050 确认）；
  - 0039：版本 1 统一推进（废弃 M0–M4 里程碑），F2/F4/F6/F7/F8 确认（F8 移动端虚拟键盘适配），F3 客户端确认；后续 E11/F3 服务端/F5 等由 0040–0050 收口；
  - 0040：许可证定稿——自研代码 **LGPL-3.0-or-later**，Nextcloud 独立插件 AGPL-3.0-or-later，LO 上游 MPL-2.0/LGPL-3.0+，文档 CC BY-SA 4.0，DCO 1.1（无 CLA）；保证源代码及产品自由，不声称零风险；
  - 0041：E2 PDF 混合路线 C（LO Draw/LOK + QPDF/PDFium/Tesseract/OpenSSL 手术层）+ 4 周时间盒 spike + 对象级验收边界；
  - 0042：E3 无障碍架构——Canvas + 语义镜像、View API `a11y`、A11y Lead、WCAG 2.1 AA 50 条追踪、ACR/EN 301 549、S0/S1 清零；
  - 0043：E4 View API v0——单一 WSS 多路复用、票据/能力协商、语义输入 txn 确认、tile/rev、重连重放、schema/一致性/回放/fuzz 套件；
  - 0044：E9 扩展宿主 MVP——Wasm-in-worker（Wasmtime/Android WasmEdge）+ 无 WASI + broker/manifest/签名/审计/资源限制；无市场/任意 UI/原生扩展；
  - 0045：E12 设计系统/视觉与无障碍回归/包体内存启动预算/Android WebView 最低版本基线；
  - 0046：E13 UI 第三轮定义为**内部测试构建**（非预发行版/不创建 Release/不公开/无遥测/邀请制/30 天 Artifact/测试签名）；
  - 0047：F1 能力登记表为版本 1 发布门禁 + U/A/P/R 补丁策略 + spike 规则 + clean-room；
  - 0048：F13 两套 UI 共享内核（纯 TS core + platform 适配器 + 两套壳，不做微前端）、React+TS+React Aria/XState/CSS Modules、Web 运行时矩阵；
  - 0049：F3 服务端双会话（顶级 Cookie+CSRF / Nextcloud iframe 一次性票据→标签页内存 Bearer）、WS 票据/Origin/逐消息鉴权、CSP/`frame-ancestors`、ASVS L2 + 安全 CI；
  - 0050：F5 字体/语言资源基线——仅自由许可字体、CJK SC 默认 + TC/JP/KR 可选语言包、统一替换表、缺失字体横幅、PDF fsType 嵌入、字体 manifest/SBOM。
