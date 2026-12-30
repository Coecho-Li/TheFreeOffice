# dev-docs/Start 文档索引

本目录保存 TheFreeOffice 项目启动阶段的**规划、讨论、决策与否决记录**。

当前阶段：**仅规划，未启动实现**。本目录不含业务代码、构建脚本或可运行工程。

## 文档规则

- `main.md`：**唯一维护实施计划的文件**，包含当前基线、任务状态、里程碑、开放决策和风险。
- `discussions/`：按主题保存讨论过程和背景，保留不同意见；原 `dev-docs/Start.md` 已移入 `discussions/00-initial-summary.md`，原文不改。
- `decisions/`：重要决策或建议的简短记录（ADR 风格），状态分为：
  - **已确认**：用户明确确认；
  - **推荐待确认**：助手建议，等待用户确认；
  - **待定**：尚未形成结论；
  - **已否决**：不再采用，原因与重审条件写入 `rejected/`。
- `rejected/rejected-options.md`：所有已否定/暂缓方案及原因。**否定项不删除**，以后可以重审，但必须记录为什么当初否定、什么条件下重新考虑。

## 索引

- [main.md](main.md)：实施计划
- 讨论记录：
  - [discussions/00-initial-summary.md](discussions/00-initial-summary.md)：最初的路径总结（原文保留）
  - [discussions/01-license-and-legal.md](discussions/01-license-and-legal.md)：许可证、法律与合规
  - [discussions/02-engine-build.md](discussions/02-engine-build.md)：LOK 引擎构建与上游同步
  - [discussions/03-collaboration-server.md](discussions/03-collaboration-server.md)：类 DocumentServer 与协作模型
  - [discussions/04-clients-ui.md](discussions/04-clients-ui.md)：桌面/手机两套浏览器兼容 UI
  - [discussions/05-ai.md](discussions/05-ai.md)：AI 集成
  - [discussions/06-nextcloud-wopi.md](discussions/06-nextcloud-wopi.md)：Nextcloud 与 WOPI
  - [discussions/07-release-and-compliance.md](discussions/07-release-and-compliance.md)：发布、合规与风险控制
- 否定记录：
  - [rejected/rejected-options.md](rejected/rejected-options.md)

## 阅读提示

`00-initial-summary.md` 是早期总结，其中部分判断后来已被修正（例如构建参数、CRDT 是否进入主线、自研代码许可证）。**以 `main.md` 和 `decisions/` 中的当前状态为准**，原总结用于保留讨论轨迹。
