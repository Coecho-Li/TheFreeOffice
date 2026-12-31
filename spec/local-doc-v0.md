# Local Document Envelope `tfo-doc-v1`（草案）

- **协议 ID**：`tfo-local-doc-v0`（catalog `tfo-local-doc-v0@1`）
- **版本**：1（封装字段 `format:"tfo-doc-v1"`）
- **状态**：draft（`apps/local-engine/src/engine.ts` 已读写；无迁移/校验框架）
- **可见性**：internal（本地引擎 `.tfo` 文件持久化封装，不是公共交换格式）
- **许可证**：文档 CC BY-SA 4.0；实现 LGPL-3.0-or-later

## 1. 格式

`.tfo` 文件或非标准扩展名保存目标使用 JSON 文本封装：

```json
{
  "format": "tfo-doc-v1",
  "kind": "writer",
  "title": "Untitled",
  "data": {
    "kind": "writer",
    "title": "Untitled",
    "writer": { "blocks": [], "page": {} }
  }
}
```

- `format` 固定为 `"tfo-doc-v1"`，作为封装版本标识。
- `kind`（`writer|calc|impress|pdf`）与 `title` 镜像 `data.kind`/`data.title`；
  `data` 是 `packages/core/src/types.ts` 的 `DocData`。
- 机器可读 schema：[`spec/schema/local-doc/v1/envelope.schema.json`](schema/local-doc/v1/envelope.schema.json)。

## 2. 现状行为与限制

- 写入：`persistDoc` 对非标准格式扩展名（非 OOXML/ODF/txt/md/html/csv）写出上述 JSON（2 空格缩进），
  采用临时文件 + `rename` 原子替换。
- 读取：`loadFile` 尝试 `JSON.parse`，仅检查 `parsed.format === "tfo-doc-v1" && parsed.data`；
  通过则直接使用 `parsed.data`。**当前不校验** `kind`/`title`/`data` 结构，不限制未压缩文件大小，
  也没有 schema 校验或迁移链；无效 JSON 会回退到标准格式/纯文本回退路径。
- 兼容：仅识别精确的 `format:"tfo-doc-v1"`；没有 `tfo-doc-v0` 或其他版本迁移。
  未知顶层字段当前被忽略（解析后不读取）。
- 安全：本地文件读写受 Host 网关 `localRoot` 边界与路径穿越检查约束；`.tfo` 只由本地引擎
  读取，不通过公共 HTTP API 导入/导出。

## 3. 后续目标（planned）

- 加载时执行 JSON Schema 校验与大小限制；对 `data` 中未支持字段保留/警告而非静默丢弃。
- 引入版本迁移（如 `tfo-doc-v2`）时新增独立 schema 与迁移说明，保留旧版本可读性；
  未知主版本给出明确错误码（例如 `E_UNSUPPORTED_ENVELOPE`）。

## 4. 一致性

现有证据：`apps/host-gateway/test/gateway.test.ts`（创建/保存 `.tfo` 文件并断言
`format === "tfo-doc-v1"`）；独立 envelope schema 校验/迁移用例为 planned。
