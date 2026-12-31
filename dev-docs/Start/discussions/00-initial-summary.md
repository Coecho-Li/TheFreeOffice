按目前对话，已确定的路径可以归纳为下面这些。它们分为“已定”与“待定/风险”两部分。

一、已确定路径

1. 许可证与发布

· 基于 LibreOffice 修改，保持上游 LGPLv3+ / MPL 2.0 混合许可证现状。
· 不声称“整个项目是纯 LGPL”；保留原版权头、COPYING、NOTICE、修改说明。
· 你自研的前端、协作层、WOPI 层可采用 LGPLv3+ / MPL 2.0 或双许可，与上游兼容。
· 使用自己的项目名和品牌，注明“基于 LibreOffice”，避免商标混淆。
· 不购买 ONLYOFFICE 商业许可，不做洁净室重写。

2. 引擎构建路径

· 不编译 LibreOffice 完整桌面前端。
· 用 LibreOfficeKit（LOK） 模式构建无头引擎：--disable-gui / --enable-headless。
· 保留 svp 无头离屏渲染后端。
· 通过 LibreOfficeKit.hxx 链接调用 LOK。
· 文档模型、排版、格式转换交给 LibreOffice/LOK，“不管”。

3. 前端路径

· 自研 C++ 现代化前端。
· 通过 LOK paintTile() 获取位图并显示。
· 通过 postMouseEvent() / postKeyEvent() 回传交互。
· 通过 postUnoCommand() 执行保存、格式化等命令。
· 通过 LOK 回调处理重绘、光标、选区变化。
· UI 交互逻辑可借鉴 ONLYOFFICE，但不复刻其图标、配色、像素布局和品牌视觉。
· 目标是类似 ONLYOFFICE 的现代体验，但视觉和品牌独立。

4. AI 路径

· 不做全局 AI 密钥，不替用户出钱。
· 用户自配 API 密钥，或连接本地 Ollama / OpenAI 兼容端点。
· AI 功能做成前端/Sidebar 侧的薄集成层，不重写模型逻辑。
· 服务端不保存全局密钥；用户自己装、自己配、自己负责。
· 社区版定位：AI 是用户可选、自管理能力。

5. Nextcloud 集成路径

· 走 WOPI / 回调协议 自研对接。
· 不依赖 ONLYOFFICE 官方 Nextcloud 连接器。
· 编辑结束后通过回调通知 Nextcloud 保存。

6. 类 DocumentServer 路径

· 自研一个基于 LibreOffice/LOK 的文档协作服务端，定位类似 ONLYOFFICE DocumentServer。
· 架构上参考 Collabora Online 的 WSD / ForKit / Kit 进程模型：
  · 每个文档对应隔离的 Kit 进程；
  · ForKit 负责孵化；
  · WSD/服务端负责路由、会话、tile 分发。
· 但不直接复制 Collabora Online 代码；只借鉴架构思想。
· 服务端负责：文档会话生命周期、WebSocket/tile 广播、文件存取与转换、保存回调、多用户接入。
· 明确认识：LOK 只提供单文档渲染与编辑能力，不是完整 OT/CRDT 协作层。

7. 上游同步路径

· 主体差异留在自己的分支。
· 通用小修复尽量拆成小 PR 回馈上游。
· 大改 UI 不指望整体 PR 被接受。
· 通过 LOK/UNO 稳定接口降低跟随 LibreOffice 新版本的成本。
· 同步 core 时用独立 feature 分支 + rebase 上游。

8. 工程推进路径

· 先跑最小闭环：无头 LOK 引擎 + 自研 C++ 客户端 + 单文档 paintTile() 显示 + 鼠标键盘回传 + 保存。
· 确认能编辑、能保存后，再加会话管理和多用户协作。
· 风险逐步暴露，不一开始就卡在协作层。

9. 明确不做的事

· 不编译完整桌面前端。
· 不买 ONLYOFFICE 商业许可。
· 不把 AI 密钥放服务端全局共享。
· 不复刻 ONLYOFFICE 的视觉表达。
· 不直接抽取 Collabora Online 代码作为库。
· 不追求“零 VCL 编译”；保留无头渲染所需的底层。

二、待定/高风险项

协作冲突层

· 目前倾向 CRDT 路线，候选包括 Yjs 兼容的 C++ 库：ycpp、y-cpp 等，许可证多为 MIT。
· 但没有现成的“LOK + CRDT”可链接方案。
· 需要自写适配层：把 CRDT 的文本增量翻译成 LOK/文档模型操作，并把 LibreOffice 编辑事件回译为 CRDT 操作。
· 这是整个计划里技术风险最高的部分。

类 DocumentServer 的协作层实现

· 会话模型、多用户同步、tile 广播、保存回调需要自研。
· 可参考 Collabora 架构，但不能直接链接其协作库。
· 进程隔离、安全模型、资源限制需要自己设计。

一句话基线

基于 LibreOffice 无头 LOK 引擎，保持 LGPLv3+/MPL 2.0 混合许可证，自研 C++ 现代化前端和类 DocumentServer 协作服务，AI 由用户自配密钥，Nextcloud 走 WOPI 集成，不编译完整桌面前端，不碰 ONLYOFFICE 商业许可；协作冲突层倾向 CRDT，但需自写 LibreOffice 适配层。
