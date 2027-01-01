# 账号、安全与持久化架构

状态：U-016 后端能力实现记录（分支 `start`）。相关规范：
[`spec/server-api-v0.md`](../../spec/server-api-v0.md)、
[`spec/openapi/server-v0.yaml`](../../spec/openapi/server-v0.yaml)、
[`server-security.md`](server-security.md)。

## 1. 范围与边界

`apps/server` 提供独立的本地账号体系与安全能力：

- 注册/登录开关：管理员可关闭注册（`registration.enabled`）、要求注册邮箱验证
  （`registration.requireEmailVerification`），并分别开关密码、OIDC、Passkey、TOTP、
  邮件验证码登录方式（`methods.*`）。
- 密码：Argon2id（`@node-rs/argon2`，memoryCost 19456 / timeCost 2 / parallelism 1 /
  outputLen 32），最小长度 8；登录失败按 IP+账号退避并限流。
- 邮箱验证码：注册验证、待验证重发、邮件验证码登录、账号改邮箱验证；6 位数字、10 分钟
  有效、最多 5 次尝试，数据库仅存 HMAC-SHA256（密钥由服务端 secret material 派生），
  一次性消费。未知邮箱/禁用账号的登录验证码请求返回统一成功响应，避免账号枚举。
- TOTP + 恢复码：RFC 6238 SHA-1 / 6 位 / 30 秒（±1 步）；TOTP secret 使用服务端
  secret material 派生的 AES-256-GCM 密钥加密存库（`v1:iv:tag:ciphertext`），明文只在
  setup 响应中出现一次；恢复码 10 个、`XXXXX-XXXXX` 格式、仅存 HMAC-SHA256，单次使用；
  启用 TOTP 后密码/邮箱码登录返回一次性 `challengeId`（服务端仅存 SHA-256），需再提交
  TOTP 或恢复码完成登录；禁用/重生成恢复码需要 TOTP 码、恢复码或当前密码确认。
- Passkey / WebAuthn：自研最小 CBOR/COB 解析与验签（Node `crypto`）；支持 `fmt=none`
  attestation 与 ES256（COSE EC2 P-256）/ RS256（COSE RSA）断言；challenge 一次性且服务端
  仅存 SHA-256；登录校验 `rpIdHash`、Origin、`type`、`challenge`、用户句柄、签名与
  `signCount`（拒绝回滚），依赖方 ID 取自 `TFO_PUBLIC_URL` 主机名，Origin 仅接受本部署
  自身（不接受 connector origins）。`publicKeyCose` 与 credential id 哈希入库，响应不返回
  公钥或哈希细节。
- 头像：`POST/DELETE /api/account/avatar`（Cookie + CSRF），支持 JSON `dataUrl`（≤4 MiB
  请求体）或二进制体（≤2 MiB），按魔数校验 PNG/JPEG/WebP；文件存
  `${TFO_DATA_DIR}/avatars/{userId}.{ext}`，元数据存 SQLite；公开读取
  `GET|HEAD /api/users/:id/avatar`（别名 `/api/avatars/:id`）。
- 用户设置与配额：`/api/account*` 返回资料、安全摘要与用量；每用户有效配额 =
  `users.quota_bytes`（admin 覆盖，可为 0）或 `settings.defaultQuotaBytes`
  （默认 `TFO_QUOTA_BYTES` 256 MiB）。文档标准格式版本文件 + WebDAV 文件合计计量，
  两者互相扣除对方已用；超限分别抛出 `E_QUOTA_EXCEEDED`（413，WebDAV 写入/COPY 同样
  返回 413）。头像不计入文档配额。
- 管理能力：admin Cookie + CSRF 调用 `/api/admin/*`；支持设置读写、用户搜索/分页/创建/
  详情/修改/删除、角色与禁用管理、配额覆盖、密码重置（不传 `newPassword` 时生成临时
  密码仅返回一次）。禁止删除自己，保护最后一个活跃管理员（`E_LAST_ADMIN`）；禁用用户、
  修改角色或重置密码会撤销/轮换会话并关闭该用户的 WS 连接。`/api/admin/audit` 支持按
  action/actor/outcome/limit 过滤。管理员邮件/SMTP 管理：`GET/PATCH/PUT/DELETE
  /api/admin/mail`、`POST /api/admin/mail/reset`、`POST /api/admin/mail/test`；SMTP 密码经
  `encryptSecret` 加密存储且只写/不返回，运行时动态优先于 env/outbox；测试接口按 IP 限流
  10 次/分钟并审计（不含凭据）。
- 禁用账号（`users.disabled=1`）：Cookie 请求撤销会话并返回 403 `E_USER_DISABLED`；
  密码/邮箱码/恢复码/TOTP/Passkey/OIDC 登录、PAT、嵌入 ticket/bearer、WebDAV Basic 均拒绝。
- 审计：登录成功/失败、邮箱码、TOTP、Passkey、会话撤销、改密、token、账号设置、头像、
  admin 操作、`account.ai.provider.*`（create/update/delete/default/test）与 `ai.chat`
  等写入 `dataDir/audit.jsonl`；AI 审计仅记录 provider/id/字段名/消息与工具数量/上游状态，
  不记录密码、明文 token、验证码、TOTP secret、API 密钥或密钥片段、服务地址查询参数、
  消息正文或文档内容。
- 每用户 AI 提供商配置：`GET/POST /api/account/ai/providers`、
  `GET/PATCH/PUT/DELETE /api/account/ai/providers/:id`、
  `POST/PUT /api/account/ai/providers/:id/default`、
  `POST /api/account/ai/providers/:id/test`、`POST /api/account/ai/chat`。全部仅允许 Cookie
  会话（拒绝 PAT），非安全方法需 `x-csrf-token`。API 密钥经 `encryptSecret`/`decryptSecret`
  以 AES-256-GCM 加密存于 `user_ai_providers.api_key_enc`（context `tfo-ai-key-v1`），
  公共响应只含 `apiKeySet`，不返回明文或密文；更新时省略/空串保留、`null`/`clearApiKey`
  清除、非空更新。同源聊天代理在服务端解密密钥调用 OpenAI-compatible/Ollama 上游，
  `redirect: "error"`，默认超时 60s（`TFO_AI_PROXY_TIMEOUT_MS`）、请求/响应上限 4 MiB /
  2 MiB（`TFO_AI_PROXY_MAX_REQUEST_BYTES` / `TFO_AI_PROXY_MAX_RESPONSE_BYTES`），上游错误
  映射 `E_AI_PROVIDER_*`/`E_AI_UPSTREAM_*`；不保存对话内容。
- 限流：内存 `RateLimiter` 覆盖注册、邮件验证码、登录/TOTP、Passkey、头像、admin 邮件测试、
  AI 提供商写操作（30/min）、连接测试（10/min）、AI 聊天代理（60/min）
  与既有 ticket/上传/导出；跨实例限流不在 v0 范围内。

### 令牌与静态数据

- 会话 Cookie `tfo_session` 值为高熵随机令牌；SQLite `sessions.id` 仅存其 SHA-256。
  CSRF 令牌由服务端 secret material 与 Cookie 令牌通过 HMAC-SHA256 派生（重启后可复现
  同一令牌），`sessions.csrf_hash` 仅存哈希。密码修改/管理员重置后会话轮换/撤销。
- PAT 仅存 SHA-256；connector secret 使用 AES-256-GCM 加密存库；TOTP secret 加密存库；
  邮箱验证码、恢复码、登录 challenge、Passkey challenge 仅存哈希。任何密钥不写入仓库、
  API 响应或日志。
- 临时数据仍在内存：OIDC state/nonce/verifier、embed ticket/bearer、WS ticket、限流器、
  WebDAV 锁、View WS 会话；标准格式文档文件与头像在文件系统；审计在 JSONL 文件。

## 2. SQLite 持久化

v0 使用 `better-sqlite3`（同步 API，Node 内置 `node:sqlite` 不使用）。默认数据库路径为
`${TFO_DATA_DIR}/tfo.db`（默认 `TFO_DATA_DIR=.tfo-data`）。连接时启用
`journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`，启动即执行幂等建表；所有 SQL
使用参数化绑定。业务层通过 `AuthRepository`/`SettingsRepository` 接口访问，
`SqliteAuthRepository` 是 v0 唯一完整实现，便于后续替换为 PostgreSQL/MySQL。

配置：

| 变量 | 说明 |
| --- | --- |
| `TFO_DATA_DIR` | 数据目录（文档、WebDAV、头像、审计、默认数据库） |
| `TFO_DATABASE_PATH` / `TFO_DB_PATH` | SQLite 文件路径（优先于 `TFO_DATABASE_URL`） |
| `TFO_DATABASE_URL` | v0 仅支持 `sqlite:` / `sqlite://` 文件 URL；非 sqlite URL 启动报错 |
| `TFO_SECRET_KEY` | 推荐显式配置的服务端密钥材料；未设置时回退到 `TFO_CONNECTOR_SECRET` |
| `TFO_SMTP_URL` | `smtp://` 或 `smtps://[user:pass@]host[:port]`，纯 Node `net`/`tls` 实现（管理员 SMTP 配置禁用/未配置时作为回退） |
| `TFO_EMAIL_OUTBOX_DIR` | 开发/测试用 JSONL outbox（`outbox.jsonl`）；运行时优先级：管理员 SMTP 配置 > outbox > `TFO_SMTP_URL` > 未配置 |
| `TFO_EMAIL_FROM` | 环境变量/outbox 模式的发件人地址/显示名（管理员 SMTP 使用自身的 `smtp.from`） |
| `TFO_SMTP_TIMEOUT_MS` | SMTP 连接/认证/发送超时毫秒数（默认 15000） |
| `TFO_QUOTA_BYTES` | 默认用户配额（初始 `settings.defaultQuotaBytes`，可被管理员修改） |
| `TFO_PUBLIC_URL` | 外部访问 URL；同时用于 Origin 白名单与 Passkey RP ID |

### 预发行阶段初始化（不兼容旧 `auth.json`）

**预发行阶段不读取、不迁移旧 `auth.json` / `settings.json`。** 首次启动直接在配置的
SQLite 路径创建新 schema 并写入运行态默认设置；请初始化新数据库（空数据目录或新的
`TFO_DATABASE_PATH`）。这是发布预发行版前允许的破坏性变更，不提供历史兼容分支或迁移
测试/文档。文档标准格式文件（`docs/{id}/rev-*` 与 `meta.json`）与既有 `docs/{id}.json`
迁移逻辑不受影响。

### 表结构概要

| 表 | 内容与关键约束 |
| --- | --- |
| `users` | `id` PK、`username` UNIQUE NOCASE、`display_name`、`role` CHECK(admin/user)、`password_hash`、`oidc_sub`、`email`（部分唯一索引 NOCASE）、`email_verified`、头像元数据（`avatar_mime/file/updated_at`）、`quota_bytes`、`disabled`、TOTP 状态（`totp_enabled`、加密 secret、pending secret/时间、`totp_enabled_at`）、`created_at` |
| `sessions` | `id` = 会话令牌 SHA-256 PK、`user_id` FK CASCADE、`csrf_hash`、`created_at/expires_at`、`ip`、`user_agent` |
| `pats` | `id` PK、`user_id` FK CASCADE、`label`、`hash` UNIQUE、`scopes` JSON、`created_at/expires_at/last_used_at/revoked_at` |
| `connectors` | `instance_uuid` PK、加密 `secret`、`origins` JSON、`created_at` |
| `links` | Nextcloud 账号映射，`(connector_uuid, nextcloud_uid)` PK、`user_id` FK CASCADE |
| `settings` | 单行 `id=1`，`data` JSON（注册开关、默认配额、登录方式开关、SMTP 配置与加密密码字段）、`updated_at` |
| `user_ai_providers` | `id` PK、`user_id` FK CASCADE、`name`、`provider` CHECK(openai-compatible/ollama)、`endpoint`、`model`、`api_key_enc`（AES-256-GCM 密文，可空）、`is_default`、`created_at/updated_at`；每用户名称唯一（忽略大小写）与至多 20 项 |
| `passkeys` | `id` PK、`user_id` FK CASCADE、`credential_id`、`credential_id_hash` UNIQUE、`public_key_cose`、`alg`、`sign_count`、`name`、`transports` JSON、`created_at/last_used_at` |
| `recovery_codes` | `(user_id, hash)` PK、`user_id` FK CASCADE、`created_at`、`used_at` |
| `pending_registrations` | `email` PK NOCASE、`username`、`password_hash`、`display_name`、`created_at/expires_at` |
| `email_codes` | `(purpose, email)` PK NOCASE、`code_hash`、`expires_at`、`attempts`、`created_at/last_sent_at` |
| `login_challenges` | `challenge_hash` PK、`user_id` FK CASCADE、`expires_at`、`attempts`、`created_at` |
| `passkey_challenges` | `challenge_hash` PK、`purpose`、可空 `user_id`、`expires_at`、`created_at` |

删除用户依赖外键 `ON DELETE CASCADE` 清理 sessions、pats、links、passkeys、user_ai_providers、
recovery_codes 与 login_challenges（头像文件由应用层删除）；email_codes、
pending_registrations 与 passkey_challenges 按邮箱或 challenge 存储，不含用户外键，
按过期时间失效。

## 3. 演进到 PostgreSQL / MySQL

`AuthRepository` 与 `SettingsRepository` 已把 SQL 访问集中在 `db.ts`，`AuthStore`/
`SettingsStore` 不依赖 SQLite 细节。v0 之后可选方案：

1. **方案 A：按数据库方言实现 `AuthRepository`（最小改动）**
   - 新增 `PostgresAuthRepository` / `MysqlAuthRepository`，复用同步接口（Node 驱动如
     `pg` / `mysql2`），在 `createApp` 按 `TFO_DATABASE_URL` 前缀选择适配器。
   - SQLite 与 PG/MySQL 的差异集中在：`INTEGER` 布尔/时间戳、`COLLATE NOCASE` 唯一索引
     （PG 使用 `lower(username)` 唯一表达式索引或 `citext`；MySQL 使用 `utf8mb4_*_ci` 排序
     规则）、UPSERT 语法（PG `ON CONFLICT` 基本一致；MySQL `ON DUPLICATE KEY UPDATE` 或
     先查后写）、外键与事务内原子消费。
   - 需要把同步调用改为异步接口（或在适配层包 Promise），这是主要改造成本。
   - 优点：保留单体架构与全部业务逻辑；缺点：多实例并发时需自己处理会话/challenge 的
     原子消费与连接池，且两套方言需各自维护 SQL 与测试。
2. **方案 B：引入 ORM / 查询构建器（Drizzle / Kysely / Prisma）统一模型**
   - 以 `models.ts` 为领域模型，定义跨方言 schema 与迁移脚本（`migrations/`），repository
     通过统一查询构建器访问；PG 为生产首选，MySQL 兼容作为可选验证矩阵。
   - 优点：迁移可版本化、类型安全、减少手写方言差异；缺点：新增依赖与工具链，需评估
     许可证（LGPL 兼容）与构建体积，且现有同步接口仍需异步化。
3. **方案 C：PostgreSQL 原生 + 对象/文档存储分层（面向多实例生产）**
   - 账号相关表（users/sessions/pats/settings/challenges/passkeys/email_codes）全部进入
     PostgreSQL，使用事务/唯一约束实现 challenge、验证码、恢复码的原子一次性消费；
     限流、WS ticket、OIDC state 可继续留在 Redis 或 PG；`SELECT ... FOR UPDATE SKIP LOCKED`
     或 `UPDATE ... WHERE consumed_at IS NULL RETURNING` 保证多实例安全。
   - 文档正文仍按标准格式文件/对象存储，元数据与配额计量进入 PG；MySQL 可作为次要兼容
     目标（如部署约束要求）。
   - 优点：直接满足多实例、审计与高可用；缺点：运维依赖增加，需要连接池、迁移工具和
     备份/恢复流程。

**推荐**：短期采用 **方案 A** 先完成异步 `AuthRepository` 抽象与 PG 适配（保持 MySQL 为
第二目标），生产多实例部署采用 **方案 C** 的 PostgreSQL 事务语义（challenge/验证码原子
消费、共享限流/票证）；若团队希望统一迁移与类型安全再引入 Kysely/Drizzle（方案 B），但
必须在仓库中固定迁移脚本与许可证审查。无论哪种方案，数据库中都不得出现明文密码、令牌、
验证码、TOTP secret 或恢复码。

## 4. 配置与运维要点

- 生产必须显式设置独立的 `TFO_SECRET_KEY` 并通过 0600 文件/密钥管理注入，避免与
  `TFO_CONNECTOR_SECRET` 复用默认开发值；密钥轮换会使用户需重新登录、TOTP/connector
  密文需重加密或重置（v0 未实现 `kid` 轮换）；管理员 SMTP 密码同样由该密钥加密
  （`encryptSecret`/`decryptSecret`，context `tfo-smtp-v1`），轮换后需在管理页重新保存；
  用户 AI 提供商 API 密钥同样由该密钥加密（context `tfo-ai-key-v1`），轮换后解密失败返回
  503 `E_AI_PROVIDER_KEY_UNAVAILABLE`，需在“账户设置 → AI”重新填写。
- 首次启动管理员为第一个注册用户（`role=admin`）；生产应尽快注册管理员并在
  `/api/admin/settings` 关闭公开注册或开启邮箱验证。
- 邮件发送按安全分类返回错误（不泄露凭据/原始异常）：未配置 400 `E_EMAIL_NOT_CONFIGURED`、
  收件人非法 400 `E_EMAIL_INVALID`、连接失败 502 `E_EMAIL_CONNECT_FAILED`、认证失败 502
  `E_EMAIL_AUTH_FAILED`、发送失败 502 `E_EMAIL_SEND_FAILED`、超时 504 `E_EMAIL_TIMEOUT`；
  失败时清理未完成的验证码/待验证注册。
- SQLite 备份需同时处理 `tfo.db`、`tfo.db-wal`、`tfo.db-shm`（或使用在线备份 API）；
  单实例 WAL 足够支撑开发/小规模部署，多实例请迁移到上述数据库方案。
- 安全边界沿用 `server-security.md`：Cookie+CSRF、PAT、嵌入 Bearer、WS ticket 分层不
  互通；`/api/account/*` 与 `/api/admin/*` 仅 Cookie 会话；Passkey Origin 独立校验。
