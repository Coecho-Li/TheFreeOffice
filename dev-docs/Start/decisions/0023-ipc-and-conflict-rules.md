# 0023 本地 IPC 推荐方案与最新冲突规则

- 状态：**已确认（IPC 方案用户确认“可以,就这样”）**
- 日期：2026-12-30

## 1. 本地 LOK 独立进程 IPC 推荐方案

### 结论
**已确认：Web UI 不直连 LOK 进程，而是连接 Host 提供的本地 View API 网关；Host 再通过独立 IPC 控制本地 LOK 子进程/服务。**

```text
Web UI（本地打包、WebView）
   │  本地 View API（loopback HTTP/WebSocket，随机端口+会话 token+Origin 校验）
Host 程序层（主界面/文件/权限/打印/桥接/认证）
   │  本地 IPC（桌面：Unix domain socket/命名管道；Android：Binder/AIDL 或本地 socket）
本地 LOK 进程/服务（独立进程，无网络，仅打开被授权文档）
```

### 理由
- **统一协议**：本地模式与云协作都使用同一套 View API（本地走 Host 网关，云端走 Server），两套 Web UI 只对接一种协议。
- **安全边界**：LOK 进程不监听公网、不直接访问文件系统/网络；Host 控制文件打开/保存、权限、临时目录。
- **Android 可行**：系统 WebView 不能直接用 Unix domain socket，但可以连 `127.0.0.1` 的本地 WebSocket；Host 通过 Binder/AIDL 或本地 socket 控制 LOK 服务进程。
- **崩溃隔离**：Host 监控 LOK 进程，崩溃后重启、重载自动保存；Web UI 重连本地 View API。
- **性能**：高频 tile/输入走二进制 WebSocket，避免全部塞进 WebChannel/JS 桥接。
- **本地网关约束**：仅绑定 `127.0.0.1` 临时端口；一次性随机 token；校验 Origin；不对外暴露；Android 注意 WebView 明文 loopback 策略与网络安全配置。

### 备选
- Web↔Host JS bridge↔LOK：实现直接但高频 tile/二进制性能与跨平台桥接差异大，两套协议重复。
- Web↔LOK 本地 socket 直连：绕过 Host 安全边界；Android WebView 无法直接连 UDS；CORS/混合内容复杂。

### 生命周期
- 桌面：Host 启动/重启本地 LOK 子进程，退出时清理；单文档崩溃可重开。
- Android：LOK 以独立进程/服务运行（前台服务+通知或绑定服务），Host 管理绑定/解绑、后台回收、崩溃重连。
- 本地 LOK 进程只接收 Host 授权的文档句柄/路径；不直接暴露给 Web UI。

## 2. 最新规则确认

### C5 构建验证
- 自编 LibreOffice core 走 GitHub CI；验证时**下载 CI 产物或预编译 LOK 下来验证**即可。

### C7 文档格式
- M0 **包含所有文件格式**：ODF + OOXML + 旧格式（.doc/.xls/.ppt 等），PDF 查看/预览（PDF 编辑已纳入范围，0030）。

### C11 WebDAV 冲突默认值
- 提供多种处理方法，**默认值可配置**；
- **初始默认：询问用户**；
- 询问对话框默认按钮：**搁置问题/回到上一级**，让用户选择方案。

### C12 云协作断线
- 断线时**能看（只读），不可编辑**；重连后恢复编辑。
