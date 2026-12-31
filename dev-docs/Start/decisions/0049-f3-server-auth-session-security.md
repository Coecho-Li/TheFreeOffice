# 0049 F3 服务端认证与安全模型：顶级 Cookie / iframe 内存 Bearer 双会话

- 状态：**已确认**（修订 0038 服务端补充）
- 日期：2026-12-30

## 1. 关键修正：iframe 不依赖第三方 Cookie

Nextcloud 页面是顶级站点，嵌入的 Server 页面是跨站 iframe：

- `SameSite=Lax/Strict` Cookie 不随 iframe 请求发送；
- `SameSite=None; Secure` 受 Chrome 第三方 Cookie 策略/Firefox 分区存储影响，不可靠；
- Storage Access API 需用户手势/授权，仅可作可选增强，不作为依赖。

**双会话模式**：

1. **顶级同源模式**（直接访问、独立账号登录、新标签页打开）：
   - 登录/认证后下发 **HttpOnly + Secure + SameSite=Lax** 会话 Cookie（Path 限定）；
   - 状态变更请求用 **CSRF 同步器 token**（绑定会话、服务端校验）+ Origin/Referer 白名单 + SameSite；
   - 长期 PAT 不进入浏览器；PAT 仅用于 API/WebDAV/客户端。
2. **嵌入模式**（Nextcloud iframe）：
   - Nextcloud 插件（服务端间签名认证）向 Server 申请**一次性 View 票据**：高熵随机、短 TTL（约 60s）、单次消费、绑定独立账号 ID、`file_id`、权限、连接器实例 UUID、WOPI token 引用与过期；
   - iframe 打开 `https://server/embed/...`，票据放 **URL fragment**（不进服务器访问日志/Referer），页面 JS 立即读取后清除 fragment 并调用交换接口；
   - 交换得到**标签页内存中的短期 Bearer**（约 15–30 分钟，可续期），仅存 JS 内存，不放 localStorage/Cookie；HTTP 用 `Authorization` 头，不把 token 放查询参数；
   - 刷新或过期时由 Nextcloud 页面重新引导签发新票据；直接刷新 iframe 显示“请从 Nextcloud 重新打开”；
   - **嵌入端点只接受 Bearer，不接受 Cookie**；顶级端点只接受 Cookie/CSRF，两者不混用，避免跨站环境凭据携带造成 CSRF；
   - 嵌入能力绑定单文档与受限权限，不提升账号权限、不授予管理操作；iframe 内不提供账号设置/PAT 管理等敏感页面；
   - **提供“在新标签页打开”**作为降级/完整功能入口（进入顶级 Cookie 模式，打印更稳定）；iframe 刷新行为用户已确认接受；
   - `frame-ancestors` 由连接器注册表按请求生成，精确匹配已登记 Nextcloud 实例的 origin（scheme+host+port，不用通配符）；未登记实例一律 `'none'`；默认不启用跨源 CORS。

## 2. 端到端安全模型

- **会话**：服务端存储不透明会话（建议存哈希），含账号、认证方式、创建/最近使用、空闲/绝对过期、撤销时间；登录成功、权限/密码变更、OIDC 重新认证时轮换会话 ID；登出/撤销即时失效；提供并发会话列表/撤销。
- **令牌分层**：Cookie 会话、嵌入内存 Bearer、WS 短期票据、PAT、WOPI `access_token`、连接器凭证彼此独立；长期 PAT 不进浏览器；WOPI token 仅服务端间/引用绑定。
- **CSRF/CORS**：Cookie 端点用同步器 token + Origin/Referer 白名单 + SameSite，拒绝无 token 状态变更、非 JSON 简单请求、GET 变更；默认不启用 CORS，确需跨源时逐条白名单并校验 Origin。Bearer 端点无环境凭据，不做 CSRF token，但仍校验 Origin。
- **WebSocket**：先用已认证 HTTP 换一次性 WS 票据（绑定会话、文档、origin），通过子协议或首帧传递，不放 URL；校验 Origin（同源+已登记嵌入来源），拒绝缺失 Origin 的浏览器握手；连接后逐消息鉴权；会话撤销即断开。
- **CSP/安全头**：`default-src 'none'` 或 `'self'`，脚本仅 `'self'` + 构建期 hash/nonce，禁止内联/eval/外链；`connect-src 'self' wss://<host>`；`base-uri 'none'`、`form-action 'self'`、`object-src 'none'`；`frame-ancestors` 同上；HSTS、`nosniff`、`Referrer-Policy`、`Permissions-Policy`；静态资源随产物发布、无 CDN。
- **上传/下载/导出**：流式处理、大小/配额/类型限制、随机临时文件名、隔离目录、禁止执行/宏；下载 `Content-Disposition: attachment` + `nosniff`；导出文件名净化、防路径穿越；下载/导出凭证短时且绑定会话。
- **限流/账号**：登录按 IP+账号退避、Argon2id、统一错误防枚举；票据交换/WS 连接/上传/导出限流。
- **反向代理/TLS**：默认不信任转发头，仅对显式配置的可信代理 IP/CIDR 解析 `Forwarded`/`X-Forwarded-*`；强制外部 HTTPS、WS 升级/超时、请求体上限；文档给 Caddy/nginx 示例与公共 URL 配置。
- **多实例**：会话、票据、锁、存储状态共享（与 F6 一致），票据消费原子化，WS 跨实例广播或粘性路由；不把会话放进程内存。
- **密钥/审计**：票据/CSRF 签名密钥用 `kid` 支持轮换，放仓库外密钥文件/secret 挂载（0600），首启生成、可备份；审计记录登录、票据签发/交换、会话撤销、权限变更、打开/保存/导出、管理员操作与关联 ID；**不记录文档内容、密码、完整 token**；IP/UA 保留期可配置。
- **身份统一**：内部账号 + 外部身份表（本地、OIDC `issuer+sub`、Nextcloud 实例 UUID+UID）；任一认证方式只解决“是谁”，映射内部账号后签发各自凭证。本地密码 Argon2id；PAT 服务端哈希存储、可设作用域/过期/撤销/最后使用；OIDC 授权码+PKCE、`state`/`nonce`、严格回调 URI 白名单、校验 `iss/aud/exp`，默认不按声明自动授管理员；Nextcloud 票据是受限委托能力，不是登录态，不能用于账号设置/跨文档访问；连接器停用、WOPI token 失效、权限撤销时联动失效；三种方式共用服务端授权判定（默认拒绝、按文档/操作校验）。

## 3. 安全测试与 CI 门禁

- 以 OWASP ASVS L2/WSTG 为核对清单；CI 工具只用宽松许可：Playwright（Apache-2.0）、OWASP ZAP（Apache-2.0）、Trivy（Apache-2.0）、gitleaks（MIT）、Semgrep（LGPL-2.1，仅 CI 工具不随产品分发）。
- 单元/集成：Cookie 属性、CSRF 拒绝、Origin/Referer 校验、票据单次/过期/绑定错配、会话固定/轮换、撤销即时生效、WS 跨站握手拒绝、代理头伪造、CSP/HSTS 头快照、上传限制/路径穿越。
- 浏览器自动化：第三方 Cookie 被阻止场景下嵌入模式仍可用、iframe 白名单外拒绝嵌入、CSP 违规检测、内存 Bearer 不落存储。
- 动态扫描：ZAP 基线每次合并、完整扫描发布流水线；Trivy 扫镜像/依赖；gitleaks 防密钥入库；Semgrep 规则检查。门禁：高危/中危安全问题、依赖高危漏洞、CSP 回归失败阻断。
- TLS/部署检查：测试部署跑协议/套件检查（CI 专用工具），文档化残余风险，不声称零风险。

## 4. 与 0038 差异

| 项 | 0038 原表述 | 本决策 |
|---|---|---|
| iframe 会话 | 票据换同源 Cookie | 票据换标签页内存 Bearer，不用 Cookie |
| Cookie 范围 | 泛指浏览器 | 仅顶级同源模式（Lax+CSRF） |
| 刷新/降级 | 未明确 | iframe 刷新从 Nextcloud 重新引导；提供新标签页打开 |
| WebSocket | Origin+会话校验 | 一次性 WS 票据+Origin+逐消息鉴权 |
| 第三方 Cookie | 未考虑 | 默认不依赖第三方 Cookie/不依赖 Storage Access API |

## 影响

- F3 服务端关闭；0038 服务端补充由本决策修订；F7 的“票据换同源 Cookie”表述按本决策改为“顶级 Cookie 或嵌入内存 Bearer”。
- 实现与部署文档按双会话模式、CORS/CSP、可信代理、多实例共享状态执行。
- 安全测试列入版本 1 CI/发布门禁。
