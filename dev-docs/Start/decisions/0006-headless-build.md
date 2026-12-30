# 0006 无头构建以运行期 headless + svp 为准

- 状态：**构建策略以 P6 为准（GitHub CI 自编 + 下载产物验证）；headless/svp 参数推荐待确认**
- 日期：2026-12-30

## 背景

原始总结写到使用 `--disable-gui` / `--enable-headless` 构建无头引擎。

## 建议

- Linux 上采用标准 LOK 构建，运行期使用 `--headless` 和 `SAL_USE_VCLPLUGIN=svp`。
- 不把 `--enable-headless` / `--disable-gui` 作为标准构建前提。
- 自行编译时精简不需要模块，但保留无头渲染所需底层（不追求零 VCL）。
- 自行编译 LibreOffice core/LOK，所有编译（包括测试）走 GitHub CI；验证用 CI 产物或可下载的预编译/发行版 LOK（用户：“下载下来验证啊,多简单”）。
- 固定 LibreOffice release tag，建立 ABI 回归测试。

## 理由

- 上游 configure 明确警告 `--disable-gui` 不等同于 headless，可能影响 Online/LOK 功能。
- `--enable-headless` 不是常规 Linux 构建选项。
- 先验证再编译可降低前期成本；验证产物可从 CI/发行版直接下载。

## 影响

- 构建文档需要以实际验证过的配置为准，不直接照搬旧参数。
- 需要锁定 LO 版本并维护最小补丁集。

## P5 详解（待用户确认）

### 三个概念不同
- `--enable-headless` / `--disable-gui`：**编译期** configure 选项，决定是否构建 GUI 相关代码/依赖。上游 configure 明确警告 `--disable-gui` 不等同于 headless；`--enable-headless` 也不是常规 Linux 构建选项。
- `--headless`：**运行期** soffice 启动参数，启动无窗口实例。
- `SAL_USE_VCLPLUGIN=svp`：**运行期** 选择无头 VCL 后端（svp = server VCL plugin），用于离屏渲染/LOK 输出。

### 推荐配置
1. **构建**：按标准 LOK 构建（常规 LibreOffice core configure，启用 LibreOfficeKit 所需部分），不依赖 `--disable-gui`/`--enable-headless`；可裁剪不需要的模块（如不影响无头渲染/LOK 的组件），但保留无头渲染所需底层（不追求零 VCL）。
2. **运行**：LOK/LibreOffice 进程以 `--headless` 启动，并设 `SAL_USE_VCLPLUGIN=svp`（或按 LOK/构建实际验证的参数）；服务端 Kit 与客户端本地 LOK 都走这套无头渲染路径，客户端 UI 由 Web 技术呈现，不启动 LO 原生桌面 GUI。
3. **验证**：CI 构建后下载产物实际跑 `--headless` + svp 的 tile 渲染/编辑/保存/格式转换测试，确认所选发行版工具链与依赖下可用。若验证发现必须额外选项，再记录到实际构建配方，不照搬旧参数。

### 为什么推荐
- 上游默认构建路径最稳，减少 LOK/Online 功能缺失风险；
- 运行期 headless+svp 是 LOK/无头服务的常见用法；
- 客户端本来就不需要 LO 桌面 GUI，编译整段 GUI 不会在运行时启动它，包体可通过裁剪模块控制。

### 需要确认的点
- 是否接受“标准构建 + 运行期 headless/svp，不把 `--disable-gui`/`--enable-headless` 当构建前提”；
- 客户端三平台（Linux/Android/Windows）是否都按同一套运行参数验证（Android/Windows 交叉编译或原生构建细节另细化）。
