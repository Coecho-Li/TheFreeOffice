# 0048 F13 两套 UI 共享内核、前端技术栈与 Web 运行时矩阵

> **更新（2027-01-01）**：双壳层 `apps/ui-desktop`/`apps/ui-mobile` 与 `/m/` 双入口已合并为单一自适应 UI（`apps/ui-desktop`，自动检测桌面/手机）；下文涉及两套壳层/双入口/双构建的表述为历史记录，共享内核分层、技术栈与运行时矩阵仍适用。

- 状态：**已确认**
- 日期：2026-12-30

## 1. 共享内核分层（不做微前端）

```text
core / view-api / capabilities / i18n / a11y-model
platform/{host-desktop,host-android,browser}
input-proxy / doc-surface / a11y-mirror
design-tokens / ui-primitives / feature-*
apps/ui-desktop / apps/ui-mobile
```

- 桌面和手机共用一套前端 workspace 与 Vite 构建配置，生成两个入口；**不做微前端**（离线版本一致性、焦点/无障碍、CSP 不适合运行时拼装）。
- `core`：纯 TypeScript，无 DOM/框架依赖；文档/会话状态、命令注册表、View API 客户端、权限/能力判定、i18n、无障碍语义树、文件/同步状态展示模型；WebDAV 同步/凭据/FAL 留在 Host 程序层，core 只消费 `DocumentRef` 与状态。
- `platform`：桌面/Android/浏览器实现同一 `PlatformPort`（文件、打印、剪贴板、通知、凭据、键盘高度、引擎版本）；原生客户端按 0038 通过本地网关类型化白名单 HTTP/WS 调用 Host，不注入 JS 对象；浏览器适配器声明能力子集。
- `doc-surface` 共享平铺画布/视口/缩放/选区渲染；`input-proxy` 与 `a11y-mirror` 为共享 Web DOM 控制器，不放进 Host；工具栏/面板/侧栏/移动操作区由两套壳组合。
- `feature-*` 只放命令、控制器、选择器，不含 JSX；两个 `apps/*` 各自实现视图；共享原语可有尺寸/密度变体，不接受布局属性或 `isMobile` 参数。
- Vite 多入口：服务端产物含两套界面；桌面/Android 各只打包对应界面；设计 tokens 单一来源（0045）。

## 2. 技术选型

- **React + TypeScript**（MIT，约 40–50KB gzip）+ **React Aria**（Apache-2.0）满足 WCAG 原语（菜单/对话框/Grid/焦点管理）；备选 Preact/Solid/Svelte 仅在用户重新选择时考虑，不默认采用。
- 状态：core 纯 TypeScript 事件模型；连接/同步/只读状态用显式状态机（XState，MIT）；两套界面用 `useSyncExternalStore` 订阅，不复制文档状态；tile/光标/选区事件直接进画布，避免逐键触发 React 重渲染。
- 样式：CSS Modules + CSS 自定义属性；tokens 单一来源生成 CSS 变量与 TS 类型；**不使用运行时 CSS-in-JS**，动态几何值用内联自定义属性。
- i18n：FormatJS/ICU（MIT），构建期编译消息；构建/测试：Vite/Rollup/esbuild（MIT）、Vitest、Playwright、axe-core（仅测试）。
- **依赖政策**：区分随客户端分发依赖与仅开发期依赖；客户端依赖允许 MIT/ISC/Apache-2.0/BSD/MPL-2.0/LGPL-3.0+（与 0040 兼容），**禁止 AGPL/不兼容 GPL 进入客户端/共享包**；锁定版本、生成 SBOM、禁止未批准生命周期脚本和 CDN 资源；不引入专有 UI 套件/图标字体/遥测/视觉 SaaS；Chrome/Edge 仅测试目标，不进产物。

## 3. 代码组织与一致性

- 按领域分 `feature-writer`、`feature-calc`、`feature-impress`、`feature-pdf`；命令 ID 统一（如 `writer.bold.toggle`、`doc.save`）；工具栏/菜单/快捷键只呈现命令；命令可用性由 core 按“角色权限、文档状态、平台能力、连接状态”计算并返回 `{enabled, reason}`；Host/View API 再权威校验。
- 两套界面不得各自实现权限判断；OS 集成差异（打印/分享/后台同步）走适配器，不通过 UI 分叉实现。
- CI 用同一组能力场景测试两套界面与三个适配器，并与 0027 矩阵比对，只允许明确 OS 差异。
- 路由 ID/参数在 core；各壳维护自己的路由表与布局（如 `/desktop/doc/:id` 与 `/mobile/doc/:id`）；组件分 `ui-desktop/features/...` 与 `ui-mobile/features/...`；桌面菜单栏与手机底部 Sheet 都调用同一命令。
- 与 E12 接口：E12 负责 tokens/视觉回归/性能/美观验收；F13 负责包边界；各壳不硬编码颜色/间距。
- 焦点/输入共用：`input-proxy` 每文档视图只挂载一次，隐藏 textarea 承接键盘/IME/`beforeinput`/粘贴/光标矩形；组合期间不提交，`compositionend` 一次提交；platform 提供键盘高度/键盘类型/剪贴板；旧 WebView 组合事件不可靠时改用 Host 原生输入桥回退；`a11y-mirror` 由 core 语义树生成，与输入代理共享选区/光标；两套界面只决定控件位置，不重写焦点陷阱/归还/roving tabindex/可见焦点环。

## 4. Web 运行时兼容矩阵

`C_qt` = 锁定 Qt 6 LTS 所带 Qt WebEngine 的 Chromium 版本；打包动态链接的固定 Qt WebEngine，不跟随发行版 Qt；Linux 发行版差异只剩字体、驱动、IBus/Fcitx，CI 覆盖 Debian/Ubuntu LTS 的字体与输入法。

| 运行时 | 基线 | CI 验证 |
|---|---|---|
| Qt WebEngine | 冻结时最新 Qt 6 LTS，锁定补丁；`C_qt` 是所有运行时硬性下限 | Xvfb 下测试包启用 CDP 跑 Playwright；`C_qt` 为最老 Chromium |
| Android 系统 WebView | Android 10+，WebView ≥ **max(109, C_qt)**；F-Droid/无 Google 设备启动检查，低于基线阻止进入编辑器并引导更新 | AOSP 模拟器最低 API/当前 API；固定最低 WebView 版本仪器测试+CDP 冒烟 |
| Chrome/Edge | 发布时 current + previous stable；低于支持窗不承诺 | Windows runner 跑 Edge；Chrome for Testing 固定版本 |
| Firefox | current + ESR；ESR 决定非 Chromium 基线 | Playwright Firefox + ESR |
| Safari/iOS | 不支持；检测到显示不支持页面 | — |

- 矩阵随发布重新记录；浏览器支持窗不放宽到“最近 N 个大版本”；Qt/Android 下限在一个发布周期内不随意提高，高危安全问题例外并公告。
- 启动能力探测区分必需/可选：缺必需能力阻止进入编辑并显示本地诊断；缺可选能力降级；构建目标取最低公共基线（ES2022 可作起点），不 polyfill DOM/CSS 行为，关键样式不依赖 `:has`/容器查询/`dvh`/`color-mix`。
- 虚拟键盘：`visualViewport` + Host 注入键盘高度为主，`dvh` 仅增强，CSS 变量回退；保持光标可见，覆盖旋转/分屏；真机验收。
- Canvas：按 tile 切多个 canvas，避免单 canvas 尺寸/显存上限；Canvas2D 必须，OffscreenCanvas/WebGL/WebP 可选，缺失回退 PNG/JPEG；文档文字由 LOK 渲染 tile，不依赖浏览器排版。
- WebSocket：必须支持，统一 `ArrayBuffer`；不用 Blob/WebTransport/WebCodecs；大 tile 不做 base64 降级，失败明确报错并重连。
- 存储：Host FAL/服务端为权威，不依赖 IndexedDB/Service Worker 离线；`localStorage` 只存偏好。
- CI 全部 GitHub Actions；axe/截图回归只作自动门禁，不替代 E3 人工审计。

## 5. 推进顺序（按依赖，不是里程碑）

1. 冻结本 ADR、`C_qt` 与许可白名单，全部运行时跑通最小“空界面+输入+WebSocket+Canvas”探测；
2. 在 View API v0 上落 core 契约、能力描述符与适配器 mock；
3. 与 E12/E3 建 tokens/原语/输入代理/无障碍镜像，验证中文 IME、软键盘、读屏；
4. 做 Writer 垂直切片（打开/编辑/保存）同时落两套界面；
5. 按 Writer → Calc → Impress → PDF 扩展 `feature-*`，每项跑双界面能力一致性测试；
6. 补齐三个适配器、浏览器降级、安全测试与发布合规。

## 影响

- F13 关闭；P30/P33 落到包结构与技术栈；运行时矩阵作为 `runtime-matrix.json` 单一来源，与 E12 联动。
- 客户端依赖白名单按 0040 LGPL 兼容执行；无专有依赖。
