# 讨论：LOK 引擎构建与上游同步

> 本文件为历史讨论记录，部分“待确认/待定”可能已被后续决策覆盖；当前状态以 [main.md](../main.md)、[decisions/](../decisions/) 和 [open-issues.md](../open-issues.md) 为准。

## 已确认方向

- 不编译 LibreOffice 完整桌面前端。
- 使用 LibreOfficeKit（LOK）模式构建无头引擎；保留 svp 无头离屏渲染后端。
- 通过 `LibreOfficeKit.hxx` 链接调用 LOK。
- 文档模型、排版、格式转换交给 LibreOffice/LOK。
- 不追求“零 VCL 编译”，保留无头渲染所需底层。

## 对构建参数的修正

原始总结中写到使用 `--disable-gui` / `--enable-headless`。讨论后认为不应把它们作为标准 Linux 构建假设：

- Linux 上标准做法是**运行期 headless**：`soffice --headless`，配合 `SAL_USE_VCLPLUGIN=svp`。
- `--enable-headless` 不是常规 Linux 构建选项。
- 上游 configure 帮助对 `--disable-gui` 明确警告：它不等同于 `--headless`，不保证 LibreOffice Online/LOK 功能正常，“Don't use unless you are certain”。
- Debian 等发行版有 nogui 变体，但曾出现 convert-to 缺少 libcui 等功能问题，使用前需要验证。

### 建议

1. 最小闭环先使用发行版或官方打包的 LOK 头文件和库验证，避免一开始陷入 LibreOffice 编译。
2. 自行编译时使用标准 LOK 构建并精简不需要的模块，不要默认依赖 `--disable-gui`。
3. 保留 svp 后端方向。

## 客户端本地 LOK（后续确认）

用户确认客户端是完整 Office 程序并需要断网编辑本地文件：

- 客户端也需要构建/打包 LOK：Linux（Qt6 Host）、Windows（Qt6 Host，GitHub Releases zip/exe + MSI）、Android（Kotlin Host + WebView）。
- 客户端本地 LOK 支撑完整编辑功能（除协作处理外），离线保存本地文件；服务端 LOK 继续负责在线协作。
- 这不只是服务端无头构建，而是 Windows/Linux/Android 本地引擎构建矩阵；包体、内存、依赖和构建时间显著增加。
- 客户端本地 LOK 是独立本地进程、嵌入 Host 还是 Android 服务，仍待确认。
- 客户端内嵌 LO 的 MPL/LGPL 合规纳入发布流程（源码、许可证、Notice、可替换库说明、动态链接）。
- 完整 Office 客户端可能引入更多字体、字典、模板等资源，需纳入构建与许可证审计。

## 版本与 ABI

- LOK ABI 不保证跨版本稳定，需要固定 LibreOffice release tag 并做回归测试。
- 通过 `LibreOfficeKit.hxx`/UNO 稳定接口降低跟随新版本的成本，但不能假设完全免维护。

## 上游同步策略

- 主体差异留在自己的分支，尽量将自研代码放在独立仓库。
- LibreOffice core 只保留极小的必要补丁/hook，避免大型 fork 难以 rebase。
- 通用小修复尽量拆成小 PR 回馈上游。
- 大改 UI 不指望整体 PR 被接受。
- 以上游 release tag 为基线，通过独立 feature 分支定期同步/rebase。
- 修改过的 LO 文件保留原版权头和许可证，并记录修改说明。

## 许可证边界

- 服务端只有 Kit 进程、客户端只有本地 LOK 组件/进程链接 LO/LOK，动态链接，不静态链接进自研程序。
- Kit 是唯一包含 LibreOffice 代码的进程，便于许可证和合规管理。
- 分发引擎二进制/容器时提供 MPL/LGPL 要求的许可证、Notice、源码和替换库说明。

## 待确认

- 首个基线版本选择哪个 LibreOffice release。
- M0 使用系统发行版 LOK 还是自编 LOK；客户端三平台 LOK 的构建方案。
- 精简模块范围（Writer/Calc/Impress/Draw；完整 Office 客户端需要哪些模块）。
- 目标平台服务端 Linux 发行版与架构。
- 客户端本地 LOK 运行形态与构建工具链（Linux/Windows/Android）。

## 否定项

- 不编译完整桌面前端。
- 不把 `--enable-headless`/`--disable-gui` 当作标准 Linux 构建前提。
- 不追求零 VCL 编译。
- 不把 LO 静态链接进自研主程序。
- 不把整个 LibreOffice fork 当作主要开发仓库。
- 不把客户端当作纯服务端 tile 查看器（离线要求否决纯瘦客户端）。
