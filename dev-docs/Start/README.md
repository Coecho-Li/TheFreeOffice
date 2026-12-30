# dev-docs/Start 文档索引

本目录保存 TheFreeOffice 项目启动阶段的**规划、讨论、决策与否决记录**。

当前阶段：**仅规划，未启动实现**。本目录不含业务代码、构建脚本或可运行工程。

## 当前先看

- 实施计划：[main.md](main.md)
- **当前冲突与待细化清单（唯一汇总）：[open-issues.md](open-issues.md)**
- 关键决策：[decisions/](decisions/)（最新 0038）
- 已否定/暂缓方案：[rejected/rejected-options.md](rejected/rejected-options.md)

## 文档规则

- `main.md`：**唯一维护实施计划的文件**，包含当前基线、任务状态、里程碑、开放决策和风险。
- `open-issues.md`：**当前未解决冲突和待细化事项的唯一汇总**；解决后同步更新 main/decisions 并将该项移至已关闭。状态优先级：`main.md` + `decisions/` + `open-issues.md` > 讨论记录。
- `discussions/`：按主题保存讨论过程和背景，保留不同意见；原 `dev-docs/Start.md` 已移入 `discussions/00-initial-summary.md`，原文不改。
- `decisions/`：重要决策或建议的简短记录（ADR 风格），状态分为：
  - **已确认**：用户明确确认；
  - **推荐待确认**：助手建议，等待用户确认；
  - **待定**：尚未形成结论；
  - **已否决**：不再采用，原因与重审条件写入 `rejected/`。
- `rejected/rejected-options.md`：所有已否定/暂缓方案及原因。**否定项不删除**，以后可以重审，但必须记录为什么当初否定、什么条件下重新考虑。

## 索引

- [main.md](main.md)：实施计划
- [open-issues.md](open-issues.md)：当前冲突与待细化清单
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
  - [discussions/10-third-development-simulation.md](discussions/10-third-development-simulation.md)：第三次模拟开发流程冲突审查（E1–E12）
  - [discussions/11-fourth-development-simulation.md](discussions/11-fourth-development-simulation.md)：第四次模拟开发流程冲突审查（F1–F13）
- 否定记录：
  - [rejected/rejected-options.md](rejected/rejected-options.md)

## 阅读提示

- `discussions/` 保留讨论过程与历史意见，其中“待确认/待定”可能已被后续决策覆盖；**当前状态以 `main.md`、`decisions/`、`open-issues.md` 为准**。
- `00-initial-summary.md` 是早期总结，其中构建参数、CRDT、许可证等判断已多次修正，原文保留不改。
- 决策状态：`已确认` 生效；`已被 XXXX 修订/取代` 表示历史方案已被更新；`推荐待确认`/`待定` 表示尚未定稿。
- 决策记录：`decisions/` 共 0001–0038；关键节点：
  - 0022–0026：View API / WebDAV 默认、IPC 方案、UI 核心一致/Windows 顺序、直接访问/完整功能/认证/仓库、第一阶段澄清（统一新 View API/云缓存/关联键）；
  - 0027–0032：完整功能矩阵、F-Droid/发布范围/仓库汇总/扩展权限、Build/Auth/Accessibility/CRDT 建议、PDF 纳入、无障碍/扩展/同步确认、UI 美观硬性要求；
  - 0033：CRDT 预留接口，下一大版本在至少 5 人提交相关 issue 或 PR 后完整支持；
  - 0034：版本划分与发布门槛（仅版本 1/未来版本，M* 全属版本 1，全部完成前不发布）；
  - 0035：E5–E10 冲突重整（UI 调研流程、CI 成本 0、WebDAV 采用 Syncthing/rclone 方向、E10 关闭）；
  - 0036：云协作缓存/更改前状态/WebSocket 模型（已确认）；
  - 0037：两大主分支 `main`（稳定）/`dev`（最新）与 LO 基线策略；
  - 0038：F2–F8 方案（待确认）及 F9/F10 流程、F11 关闭、F12 社团模式。
