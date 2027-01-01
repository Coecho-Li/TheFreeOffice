# Legacy Local Document Envelope `tfo-doc-v1`（已弃用，只读兼容）

- **协议 ID**：`tfo-local-doc-v0`（catalog `tfo-local-doc-v0@1`）
- **版本**：1（历史封装字段 `format:"tfo-doc-v1"`）
- **状态**：deprecated（只读兼容；不再作为正常/默认文件格式写出）
- **可见性**：internal（历史 `.tfo` 工作区文件封装，不是公共交换格式）
- **许可证**：文档 CC BY-SA 4.0；实现 LGPL-3.0-or-later

本规范仅描述 TheFreeOffice 早期原型写出的 `.tfo` JSON 封装，以及当前版本为迁移保留的
**只读兼容**行为。标准文档格式（OOXML/ODF/PDF 及文本导入格式）是主要文件架构；内部
`DocData` 只是引擎的语义工作表示，不得再持久化为 `tfo-doc-v1`。

## 1. 历史格式

早期 `.tfo` 文件或非标准扩展名保存目标曾使用如下 JSON 文本封装：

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

- `format` 固定为 `"tfo-doc-v1"`，作为历史封装版本标识。
- `kind`（`writer|calc|impress|pdf`）与 `title` 镜像 `data.kind`/`data.title`；
  `data` 是 `packages/core/src/types.ts` 的 `DocData`。
- 机器可读 schema：
  [`spec/schema/local-doc/v1/envelope.schema.json`](schema/local-doc/v1/envelope.schema.json)。

## 2. 当前策略（只读兼容）

- **写入**：运行时 `persistDoc` 按目标扩展名选择标准格式（`docx`/`odt`、`xlsx`/`ods`、
  `pptx`/`odp`、`pdf`、`txt`/`md`/`html`/`csv`）并原子写出（临时文件 + `rename`）。
  `.tfo`、缺失扩展名及未知扩展名为目标时明确失败（`E_FORMAT_UNSUPPORTED`），绝不写
  `tfo-doc-v1` JSON 封装，也不会静默覆盖历史文件。
- **读取**：`loadFile` 对已存在的 `.tfo` 文件尝试 `JSON.parse`，仅当
  `parsed.format === "tfo-doc-v1" && parsed.data` 时按历史文档只读加载；否则返回
  `E_FORMAT_UNSUPPORTED`。**当前不校验** `kind`/`title`/`data` 结构，不限制未压缩
  文件大小，也没有 schema 校验或迁移链。
- **打开/保存**：Host `/host/files/open` 可打开已有 `.tfo` 以迁移内容；对该文档调用
  `/host/files/save` 会返回 `415 E_FORMAT_UNSUPPORTED`，原 `.tfo` 文件保持不变。
  用户需另存为标准扩展名（例如 `.docx`/`.odt`）后继续编辑。
- **创建/导入**：Host `/host/files/create` 不再创建 `.tfo`（显式 `.tfo` 名称被拒绝；
  未指定扩展名时按 `kind` 追加标准扩展名）；`/host/files/import` 拒绝 `.tfo`
  （`415 E_IMPORT_UNSUPPORTED`）。本地引擎与公共 HTTP API 也不会新建 `.tfo` 文件。
- **安全**：本地文件访问受 Host 网关 `localRoot` 边界与路径穿越检查约束；`.tfo` 只由
  本地引擎读取，不通过公共 HTTP API 导入/导出。

## 3. 后续目标（planned）

- 加载时执行 JSON Schema 校验与大小限制；对 `data` 中未支持字段保留/警告而非静默丢弃。
- 提供显式“另存为标准格式”迁移界面/API；迁移完成后可将 `.tfo` 读取路径标记为可移除。
- 如未来确需新封装版本，应复用标准格式或新增独立 schema/迁移说明，不再恢复默认 JSON
  持久化；未知版本给出明确错误码（例如 `E_UNSUPPORTED_ENVELOPE`）。

## 4. 一致性

现有证据：`apps/host-gateway/test/gateway.test.ts` 覆盖：
- 创建的 Writer/PDF/ODT 文档写出真实标准格式文件（非 JSON 封装）；
- 显式 `.tfo` 创建被拒绝（`E_FORMAT_UNSUPPORTED`）；
- `.tfo` 导入被拒绝（`E_IMPORT_UNSUPPORTED`）；
- 已有 `.tfo` 可只读打开迁移，但保存被拒绝且原文件字节不变。

独立 envelope schema 校验/迁移用例仍为 planned。
