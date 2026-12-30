# 0038 F2–F8、F10 方案：协同模型、Host 网关/文件抽象、字体、存储锁、WOPI 身份、输入桥接、F-Droid 签名

- 状态：**已全部确认**（F2/F4/F6/F7/F8 0039；F3 服务端 0049；F5 0050；F9/F10 0038；F11 0037；F12 0038）
- 日期：2026-12-30
- 后续更新：M* 已废弃（0039）；F3 服务端/Nextcloud iframe 会话语义已由 0049 修订（iframe 不依赖第三方 Cookie，改为一次性票据→标签页内存 Bearer）；F5 已由 0050 确定最终清单与 APK 取舍。

> 原则：借鉴主流开源/商业方案的设计思想与公开协议，**不复制 AGPL/受限代码**；需要参考 ONLYOFFICE/Nextcloud/Collabora 时只做 clean-room 概念参考并留记录。

## 服务端补充（F3，已由 0049 确认）

最终方案见 [0049](0049-f3-server-auth-session-security.md)：

- 顶级同源模式：同源 HTTPS/WSS + HttpOnly/Secure/SameSite=Lax 会话 Cookie + CSRF 同步器 token + Origin 校验；长期 PAT 不进浏览器。
- 嵌入模式（Nextcloud iframe）：**不依赖第三方 Cookie**；一次性 View 票据放 URL fragment → 换取标签页内存短期 Bearer（约 15–30 分钟，可续期）；嵌入端点只认 Bearer；刷新时由 Nextcloud 页面重新引导；提供“新标签页打开”入口进入顶级模式。
- WebSocket 用一次性 WS 票据 + Origin 校验 + 逐消息鉴权；CSP/`frame-ancestors` 精确匹配已登记 Nextcloud 实例；默认不启用跨源 CORS；HSTS 等安全头。
- 会话存储/轮换/撤销、多实例共享状态、可信代理/TLS 配置、限流/上传导出/审计/ASVS L2 安全测试按 0049 执行。

> 原 0038 中“iframe 票据换同源 Cookie”的建议已被 0049 修订；以下 F2–F12 方案其余内容保持有效。

## F2 多用户协同：每人编辑自己的，同步他人更改

**主流做法参考**：Google Docs/ONLYOFFICE/Collabora 等均为“服务端单一权威文档状态 + 客户端发送输入/命令 → 服务端排序执行并广播 → 各用户有独立光标/选区与独立的撤销栈”。本项目已确定文档级 Kit + 用户级 View + 单一权威事件流，沿用该模式：

- **权威序列**：服务端给每个编辑命令分配 `(user_id, view_id, txn_id, seq)`；单一 Kit 串行执行；所有 View 接收权威广播/失效通知（tile/光标/选区/评论/修订）。
- **每人只撤销自己的操作（per-user undo/redo）**：
  - 服务端为每个 `user_id` 维护独立的 undo/redo 事务栈（只记录该用户的事务）；
  - 用户 undo 时，服务端通过同一串行管道执行该事务的**逆操作**（文本插入/删除、属性修改、表格单元格/对象操作按命令生成局部逆补丁/快照，不做整文档回滚，避免抹掉他人更改）；
  - 若 LOK 多 view 已提供视图级 undo 管理，可直接映射；否则在服务端事件/命令适配层实现上述每用户栈（M1 前用 LOK spike 验证 F2 风险）；
  - 复杂不可逆命令（如某些结构操作）提供命令级回退/局部快照恢复，必要时限制 undo 粒度并记录；
  - redo 同理仅重放该用户自己的 redo 栈。
- **光标/选区/活动视图**：属于各 View 的临时状态，与文档内容分离，按用户/视图广播；不进入 undo 栈；光标位置随他人编辑由服务端/LO 坐标映射调整。
- **评论/修订作者**：由登录独立账号身份确定；每个 View 绑定账号，修订/评论记录作者 ID/显示名；接受/拒绝修订按权限校验并广播。
- **权限**：拥有者/编辑者/只读在服务端 View API 强制执行；只读视图拒绝一切编辑命令。
- **验证**：M1 前 spike：两个用户同时编辑、各自 undo/redo 不影响对方、选区/光标同步、评论/修订作者归属。

## F3 Host 本地 Web UI 加载、本地网关与桥接安全方案

**推荐：统一个人 loopback HTTP/WS 本地网关，Web UI 与 API 同源。**

- **加载方式**：
  - Host 启动时在 `127.0.0.1`（仅回环）随机端口启动本地 HTTP/WS 服务，提供：打包的 Web UI 静态资源 + View API + Host 能力接口（文件/打印/凭据/通知/同步状态等）+ 云协作代理；
  - 桌面 Qt WebEngine 与 Android WebView 均加载 `http://127.0.0.1:<port>/app/?bootstrap=<一次性令牌>`；**不用 `file://`**（Origin 限制/权限过大），不监听 `0.0.0.0`；
  - Android 通过 network security config 仅允许 `127.0.0.1` 明文；Qt WebEngine 同理仅本机回环；
  - 浏览器在线模式由服务端同源提供 UI 与 View API（HTTPS/WSS），不走本地网关。
- **认证/防滥用**：
  - `bootstrap` 一次性 token 在首次加载后换取 HttpOnly + SameSite=Strict + Path 限定的会话 Cookie（或内存短期 token）；
  - 后续所有 HTTP/WS 请求校验：会话 token + 精确 `Origin`/`Referer` + `Host` 头（防 DNS rebinding/跨站）；随机端口仅用于降低碰撞，不作为安全边界；
  - 每个文档会话再下发会话级短期 token；云协作的 Server 长期 token 只存在 Host（OS Keychain/Keystore），**绝不交给 Web UI**（P42）；
  - 重启/退出使旧 token 失效；CSP：`default-src 'self'`、禁止远程资源/内联脚本（按构建需要配置 nonce/hash）、禁止外链导航；发布版禁用 devtools/远程调试；
  - WebSocket 校验 Origin 与 token；Host 退出关闭监听。
- **Host↔Web 桥接**：
  - 不暴露任意 JS 对象桥（不用宽泛 `addJavascriptInterface`/对象注入）；统一为本地网关的**类型化 HTTP/WS 方法**（JSON/二进制，schema 校验）；
  - 方法白名单：文件选择/打开/保存、最近文件、凭据（仅存在/登录流程，不回传密钥）、打印/导出、剪贴板、通知、同步状态等；Host 端逐方法做能力/权限/参数校验与审计；
  - 如需原生文件选择/打印，由 Web UI 调本地网关触发 Host 原生界面，结果以 DocumentRef/事件返回；
  - 拖放、快捷键作为受控事件；Web UI 不直接访问 OS/文件系统。
- **威胁模型/测试**：其他本机进程扫端口/伪造 Origin、恶意网页跨站访问、DNS rebinding、注入/路径穿越、恶意扩展内容导航、云 token 泄漏；写安全测试用例贯穿 M0/M2。

## F4 Android SAF/URI 与独立本地 LOK：Host 文件抽象层

**推荐：Host 统一文件抽象层（FAL）+ Android 默认缓存副本策略（可选 fd 优化）。**

- **FAL 接口**（桌面 Qt / Android Kotlin 各自实现，Web UI 只拿不透明 `DocumentRef`）：
  - `open(DocumentRef)`、`stat()`、`read()`/流、`atomicSave()`、`import()`、`export()`、`close()`、`deleteCache()`、`displayName`、`mime`、`size`、`writePermission`、`lockState`；错误统一（权限/空间/只读/URI 失效）。
  - 桌面：本地路径 + 临时文件 + 原子替换；Windows 文件锁/只读重试；Linux 路径。
  - Android：SAF `ContentResolver` + `ParcelFileDescriptor`。
- **Android 流程（默认缓存副本）**：
  1. 用户在 Host/Web UI 通过 SAF 选择文件（请求持久化 URI 权限 `takePersistableUriPermission`），Host 打开输入流复制到应用私有缓存（大文件流式、检查可用空间、显示进度）；
  2. 本地 LOK 独立进程只打开**私有缓存路径**（避免 content:// 限制）；
  3. 编辑保存：LOK 原子写缓存文件（临时文件+fsync+rename）；Host 通过 `ContentResolver.openOutputStream(uri, "wt")` 回写 SAF 原文件（或若不可写，提示另存/新文件）；写回成功后再更新缓存基线；失败保留缓存/临时文件并提示恢复，绝不破坏原文件；
  4. 关闭文档/正常退出清理缓存；应用被杀后启动做缓存清理/恢复检查；
  5. 可选优化：用 Binder/本地 socket 传 `ParcelFileDescriptor` 给 LOK 进程，LOK 通过 `/proc/self/fd/N` 读写；但 LOK 的 seek/重命名/锁行为需验证，**默认用缓存副本保证兼容**。
- **大文件/性能**：边下边存/流式复制、空间不足提前拒绝、缓存上限/LRU；云协作缓存（0036）也走 FAL 私有缓存目录。
- **测试**：Android SAF 不同 provider（本地存储/云盘 provider）、只读文档、写回失败、文件被删、大文件、旋转/杀进程恢复；桌面同名锁/只读/无权限。

## F5 字体/语言资源：主流方案（已由 0050 确认最终清单）

> 最终决定见 [0050](0050-f5-fonts-language-resources.md)：APK/默认基线内置 SC Sans+Serif，TC/JP/KR 为可选语言包；Emoji v1 仅单色；缺字体默认横幅提示并保留原字体名；新文档默认 Carlito/Caladea。以下为历史建议。

**推荐：主流“可再分发字体基线 + 度量兼容替换 + 字体清单/回退”方案。**

- **统一基线字体**（服务端容器与三端客户端尽量同版本打包，均为可再分发许可）：
  - 拉丁/西文：**Liberation** 系列（SIL OFL，度量兼容 Arial/Times New Roman/Courier New）或 **Noto Sans/Serif**（OFL）；
  - 度量兼容 Office 字体：**Carlito**（Calibri 兼容）、**Caladea**（Cambria 兼容）、**Calibri/Cambria 替代**（均 OFL，来自 Crosextra/Google 开源字体，需核对当前许可与文件名）；
  - 中日韩：**Noto Sans CJK SC / Noto Serif CJK SC**（OFL，字体体积大，可按需裁剪/仅打包所需字重）；
  - 符号/表情/数学：**OpenSymbol**（LO 自带，OFL? 需核对）、**Noto Emoji**、数学字体（如 Latin Modern Math? 核对许可）。
  - 打包前按许可清单审计，附 NOTICE/许可证；不打包 Windows/macOS 专有字体。
- **回退链与替换**：
  - 配置统一的 `fontconfig`/LO 字体替换表：Arial→Liberation Sans、Times New Roman→Liberation Serif、Courier New→Liberation Mono、Calibri→Carlito、Cambria→Caladea、微软雅黑/宋体→Noto Sans/Serif CJK；
  - 文档引用了缺失字体时，UI 明确提示“字体缺失/已用 X 替换”，允许用户选择/安装本地字体；不静默假装原字体；
  - 不同平台尽量使用同一字体版本/哈希；CI 加字体清单/渲染回归（分页/行距/中文/日文/韩文/emoji/PDF）。
- **导出**：PDF 导出按字体嵌入许可嵌入子集；文档可选嵌入字体（视格式/许可）；字体子集化用于 APK/包体控制。
- **词典/断词/同义词**：随包只带可再分发词典（Hunspell 词典按各自许可审计），其余语言可选下载（用户主动，不破坏离线基本可用）。
- **服务端容器**：镜像安装同一基线字体 + 缺字体检测；M0 验收包含中文字体/缺字/替换提示用例。

## F6 服务端统一存储/文件模型、锁与版本

**推荐：定义统一 Storage Provider 接口 + Lock Manager + 版本/保存协调层。**

- **存储提供者（SPI）**统一操作：
  `stat/openRead/openWrite(atomic)/delete/move/list/quota`、`getVersion/etag`、`getPermissions`、`lock/unlock/refreshLock`、`saveCallback(可选)`；
  - `LocalStorageProvider`：独立文档服务器本地存储/挂载卷；
  - `BuiltInWebDavProvider`：在 LocalStorage 之上暴露 WebDAV（直接访问入口，支持客户端任意 WebDAV 存取/管理）；
  - `NextcloudWopiProvider`：通过 WOPI CheckFileInfo/GetFile/PutFile/Lock/Unlock/RefreshLock 访问 Nextcloud 文件，**源文件始终在 Nextcloud**，服务端只做临时缓存/编辑副本；保存经 PutFile 回调回写；
  - 后续对象存储等可新增 provider，不改上层。
- **统一文档标识**：`DocumentRef = {provider_id, file_id/path, version_token(etag/mtime/size)}`；上层（会话、View、WOPI、WebDAV）只认 DocumentRef；不会把 Nextcloud 路径/独立存储路径混用。
- **统一 Lock Manager**：
  - 锁类型：编辑会话锁（同一文档一个权威 Kit 会话，多 View 共享）、WOPI Lock/RefreshLock/Unlock、WebDAV LOCK token、文件保存锁；
  - 记录 `lock_id/owner/scope/expiry/lease`；TTL 续租；崩溃/超时回收；
  - 冲突返回明确状态（例如 409/423），不静默覆盖；
  - WOPI 锁映射：在服务端发起/续期/释放时同步调用 provider 的 WOPI 锁接口；内置 WebDAV 暴露标准 WebDAV LOCK/UNLOCK 给同步客户端；
  - 权限/配额/共享在 provider 与 View API 双重校验。
- **保存/版本**：
  - 云协作会话基于 0036 修订链（会话内 `rev`/快照），保存到源文件时用 `version_token` 做 CAS（若源已变则按冲突/拒绝/重新拉取处理，不能覆盖外部修改）；Nextcloud 走 PutFile 回调；
  - 服务端文件版本（历史版本）可选保留；与 0036 会话修订区分；客户端 WebDAV 同步按 0035/Syncthing 模型；
  - 文档删除/重命名同步锁/会话状态；清理临时缓存；审计日志。
- **测试场景**：同一文件 WOPI 编辑 + Nextcloud Web 修改冲突、WebDAV 客户端 LOCK 与编辑会话冲突、内置 WebDAV 上传覆盖冲突、provider 不可用/权限撤销/配额满。

## F7 WOPI/Nextcloud 身份/会话引导：参考 ONLYOFFICE 概念，clean-room

> **合规**：只学习 ONLYOFFICE 公开文档/协议/交互概念（编辑器配置由 connector 生成、JWT/令牌签名、iframe 嵌入、文件下载/保存回调、用户身份由集成方提供），**不复制其 AGPL 代码、图标、文案或页面素材**；Nextcloud 插件独立 AGPL 仓库；自研服务端保持独立许可；保留 clean-room 记录。

**推荐流程（WOPI + 独立账号关联 + View API 会话票据）**：

1. **连接器注册**：Nextcloud 插件安装时生成/保存**实例 UUID**；管理员在服务端登记连接器（实例 UUID + 共享密钥/凭证），写入连接器表。
2. **打开文档**：Nextcloud 用户在有权限的文件点击“用 TheFreeOffice 打开” → 插件校验 Nextcloud 会话/共享权限 → 服务端（管理 API，服务端间签名认证）自动注册/关联独立账号：
   - 关联键 `实例 UUID + Nextcloud 用户 UID`；已存在则复用，不存在创建独立账号并关联；记录显示名/邮箱（若提供）；冲突/需合并走管理员确认；UUID 克隆/恢复做冲突检测（可配合实例指纹）。
3. **WOPI 会话引导**：
   - 插件作为 WOPI host 侧端点（或通过 Nextcloud WOPI provider）生成短时 `access_token`（绑定 file_id、用户 UID、权限、实例、过期时间），并给出 WOPI `src`；
   - 服务端 WOPI 模块用 access_token 调 CheckFileInfo/GetFile/Lock 等，建立文档会话；
   - 服务端生成**一次性 View 会话票据**（短时、单次使用，绑定独立账号 ID、file_id、权限、WOPI token 引用）；浏览器 iframe 用票据换**标签页内存短期 Bearer**（不依赖第三方 Cookie），顶级同源模式才用 Cookie（0049）；**不把长期 token 给前端**；
   - 客户端 Host 云协作通过本地网关代理（0031/F3）同理，Host 持有服务端登录态/token。
4. **身份/权限/作者**：
   - WOPI 侧不直接代替独立账号体系；服务端将关联账号/显示名用于光标、评论、修订作者、审计；
   - 权限映射：Nextcloud 只读分享 → 只读 View；可编辑 → 编辑；无权限拒绝加载；
   - 会话票据寿命与 WOPI access_token/锁定状态联动：撤销访问/锁失效时结束或降级会话；WOPI 保存回调由服务端触发，保存结果反馈浏览器。
5. **登出/刷新/失效**：刷新 Nextcloud 页面重新走引导；WOPI token 不长期存储；服务端会话到期/登出清除；插件/服务端撤销连接器凭证立即失效。
6. **测试**：Nextcloud 当前稳定版 + 上一稳定大版本；首次打开自动注册、已有关联账号复用、只读共享、权限中途变更、锁冲突、保存失败重试、实例备份恢复 UUID 冲突。

## F8 输入法/剪贴板/触摸键盘 + WCAG 键盘焦点（必须处理）

**推荐：隐藏输入代理 + 平台输入桥接 + DOM 无障碍镜像，统一输入语义。**

- **隐藏输入代理（Input Proxy）**：
  - 在编辑区放置真实可聚焦的隐藏 `<textarea>`（可透明/屏幕外但保持可聚焦，随光标定位），承接 keydown/keyup、`beforeinput`、`compositionstart/update/end`、`input`、paste/copy/cut；
  - 编辑命令经 View API/本地网关进入 LOK；**不直接依赖 `postKeyEvent` 处理 IME**：
    - IME composition 期间本地维护 composition 文本并在光标位置覆盖显示（下划线），不提前写入 LO；
    - `compositionend` 后将最终字符串作为插入命令（UNO/insertString）提交，避免丢字/重复/乱序；Esc 取消；候选窗位置按 composition 光标矩形上报（WebView/系统 IME 支持范围内）；
  - 普通按键/快捷键映射：字符输入走文本提交或 key 事件，快捷键映射为 LOK/UNO 命令；非编辑区焦点不拦截快捷键。
- **剪贴板**：
  - 统一通过 Host 桥接（桌面 QClipboard、Android ClipboardManager）或浏览器 Clipboard API（用户手势/权限）；格式：`text/plain`、`text/html`、`image/png`、富文本按能力；
  - 复制/剪切从 LOK 选区导出对应 MIME；粘贴按 `pasteSpecial`/UNO 命令导入；HTML 做安全清理（脚本/外链移除）；大二进制经本地网关传输；
  - 系统剪贴板与内部剪贴板分离，支持“保留源格式/仅文本”选项。
- **触摸键盘/移动**：
  - 隐藏 textarea 聚焦唤起系统 IME；监听 `visualViewport`/键盘高度变化，保持光标可见、滚动容器适配；候选栏与回车/完成行为按 Android/iOS-like 约定；
  - 支持硬件键盘与软键盘切换；旋转/分屏重排；长按选择/拖动手柄（按平台能力）；剪贴板粘贴授权。
- **WCAG 键盘与焦点**：
  - 隐藏输入元素即键盘焦点承载，同时 Canvas 绘制可见焦点环/光标/选区；菜单、工具栏、对话框、文件列表用语义化 DOM/ARIA，完整 Tab 顺序与快捷键；读屏经 DOM 无障碍镜像（E3 文档内容层）获取内容与操作；
  - 屏幕阅读器不读 Canvas：DOM 镜像提供文本/结构/选区；编辑更新用 `aria-live` 适当播报；高对比/缩放/减少动效；支持纯键盘完成打开/编辑/保存/菜单。
- **测试矩阵**：中文拼音（候选窗/组合/上屏）、日文假名汉字、韩文、emoji、死键重音、RTL、输入法中途取消；富文本/图片剪贴板、浏览器权限拒绝；Android 软键盘/硬件键盘/旋转；桌面 Qt WebEngine/Android WebView/Chrome/Edge/Firefox；读屏+键盘人工测试。
- M0 中文 IME 验收按本规范实现最小版；M2 随无障碍层扩展。

## F9 Windows 持续验证（用户“也可以”，已确认）

- Windows 从 M0 早期开始持续 CI 编译冒烟（不等待“M0 后期交付”才构建）；Qt Host 平台抽象从一开始保留；文件/打印/安装包样例提前准备；发布验收在后期按 v1 完整矩阵执行。

## F10 F-Droid：已有发布源；CI 只生成未签名包，下载后签名（已确认流程）

- 用户明确：已有 F-Droid 发布源；**CI 只生成未签名 APK**；维护者下载后使用发布密钥**签名**，再上传到已有 F-Droid 源（签名密钥不进入 CI/仓库明文）。
- 流程：
  1. GitHub CI（主要从 `main` 标签/经批准构建）编译 Android 本地 LOK + Web 资源，产出**未签名 APK**（可复现构建参数、多 ABI/校验和、版本信息）；
  2. 下载未签名产物；
  3. 离线/受限环境用发布密钥（apksigner）签名并生成校验/版本；
  4. 上传已签名 APK 与索引到已有 F-Droid 发布源，公网分发 `.apk`；
  5. 保留构建日志/工具链版本/SBOM/许可证材料，便于后续 F-Droid 官方或审计（可选）。
- 细节仍在待细化：可复现构建参数、ABI/包体、签名密钥托管/轮换、CI 产物校验。

## F11 已由 0037 解决

- 两大主分支 `main`（稳定）/ `dev`（最新）；`dev` 实时跟随 LibreOffice 最新稳定版并择机合并到 `main`；稳定 `main` 保持可复现/发布基线。
