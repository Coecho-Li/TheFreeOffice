# Impress / PPTX / ODP 真实形状模型（根因与设计）

状态：实现记录（2027-01-01）。许可证：文档 CC BY-SA 4.0；实现 LGPL-3.0-or-later。

## 根因

此前 Impress 只把每张幻灯片理解成 `title` / `body` 两个字符串：

- PPTX/ODP 导入只读取 `p:sp` 或 `draw:frame` 中的文字，丢弃其他形状、图片、
  组合、`graphicFrame`、位置尺寸和样式；导出时又把字符串重新包成固定占位符。
- 因此导入的 PPTX/ODP 中文本框、形状、图片在编辑器里不可见、不可选、不可编辑，
  用户“删除文本框”实际无对象可删；再次导出还会破坏原文件结构。
- 旧版标题/正文编辑直接写字符串，无法表达真实文本框和 z-order，也无法在
  查找替换、无障碍镜像与 AI 命令中定位具体形状。

## 模型

`Slide` 增加可选真实形状树 `shapes?: SlideShape[]`（数组顺序即 z-order），
字段定义见 `packages/core/src/types.ts`：

- 稳定 `id`、`kind`（`text-box | shape | image | unknown`）、可选 `name` /
  `placeholder`（`title | subtitle | body | other`）。
- 归一化坐标 `x/y/width/height`（幻灯片宽高 0..1 分数），可选旋转/几何/
  填充/描边/线宽/文字样式/对齐/垂直对齐。
- 图片保留 `mime`、原始 `name`/`href` 与 base64 字节；未建模对象保留有界
  `rawXml`（≤65536 字符），保证往返保真而不执行其中内容。
- 旧版 `title`/`body` 保留为兼容投影：没有 `shapes` 的旧幻灯片行为不变；
  一旦执行形状命令或形状化编辑，就先把旧文本物化为占位符形状，之后
  `syncSlideProjection()` 从占位符同步标题与正文。
- 限制：形状最多 2000 个、坐标钳制 0..1、文本 ≤100000、图片 ≤16 MiB、
  `rawXml` ≤65536，重复/非法字段返回 `E_INVALID_PAYLOAD`。

实现位于 `packages/core/src/impress.ts`（规范化、补丁、旧版物化、投影同步）
与 `packages/core/src/document.ts`（命令与查找替换）。

## 语义命令

`DOCUMENT_COMMAND_KINDS` 从 40 项增至 43 项：

- `impress.addShape {slideId, shape, index?}` → 逆操作 `impress.deleteShape`。
- `impress.updateShape {slideId, shapeId, patch?, ...字段}` → 逆操作携带命令前
  完整形状补丁。
- `impress.deleteShape {slideId, shapeId}` → 逆操作 `impress.addShape` 携带
  原索引与完整形状。
- `slide.update` / `impress.addSlide` / `impress.insertSlide` 接受 `shapes`；
  `slide.update.title/body` 在旧版幻灯片保持旧行为，在形状幻灯片更新对应
  占位符形状。
- 所有命令经过统一 `applyCommand`、每用户撤销/重做栈、只读拒绝
  `E_FORBIDDEN` 与 AI 白名单；不存在 UI 侧“假删除”。

## 格式往返

- **PPTX**（`packages/core/src/ooxml.ts`）：按 `p:sldSz` 实际尺寸归一化 EMU；
  递归解析 `p:spTree` 的 `sp`/`pic`/`graphicFrame`/`grpSp`/`cxnSp`，组合按
  `off/ext/chOff/chExt` 展平变换；读取占位符、几何、填充/描边、旋转、文字与
  段落/run 样式；图片经 slide rels 从 `ppt/media/*` 读入 base64；未建模对象
  用 `serializeXml` 保存 `rawXml`。导出按真实 z-order 写回，保留
  `cNvPr@id` 数值（`shape-<n>` → `<n>`）使 id 往返稳定，图片写入 rels/media/
  content types，未知对象直接输出 `rawXml`；无 `shapes` 的旧幻灯片保留旧
  title/body 导出。
- **ODP**（`packages/core/src/odf.ts`）：解析 `draw:page` 下的 frame/shape/group/
  image/placeholder，SVG 长度按 28cm × 15.75cm 页尺寸归一化，样式来自
  `office:automatic-styles` 与 `styles.xml`，保留 `draw:id` 为形状 id、图片
  从 `Pictures/*` 读入 base64、未知对象保存 `rawXml`；导出按真实形状写
  `draw:frame` / `draw:rect` / `draw:ellipse` 与图片文件，兼容旧 `title`/`body`
  往返断言。

## 编辑器

- `DocumentSurface.tsx` 的 `ImpressSurface`：存在 `shapes` 时绝对定位渲染真实
  形状（文本框可编辑、图片 data URL、形状填充/描边/旋转/对齐），点击选中、
  显示选中框与删除按钮；旧版无 `shapes` 幻灯片继续渲染 `.slide-title-input`/
  `.slide-body-input` 兼容界面。
- `EditorWorkspace.tsx`：独立 `selectedShapeId` 状态，所有编辑/插入/删除经
  `impress.updateShape` / `impress.addShape` / `impress.deleteShape`；支持
  Delete/Backspace（仅当焦点不在 input/textarea/contentEditable）、Ribbon
  桌面/移动按钮、命令面板、右键菜单、左侧触控按钮与只读禁用；查找激活匹配
  自动选中所属形状并高亮；演示模式渲染真实形状；AI `addShape` 缺省 id 由
  客户端补齐。
- 查找/替换：形状幻灯片只暴露真实形状字段 `field: "shape"` + `shapeId`
  （避免与 `title`/`body` 投影重复），替换后同步投影；旧版幻灯片保持
  `title`/`body`/`notes` 顺序。
- 无障碍：`a11y.ts` 为形状文本生成 `${slideId}:shape:${shapeId}` 子节点，
  `A11yMirror.tsx` 渲染并支持选中形状。
- 兼容：保留 `.slide-card`、`[data-slide-id]`、`.slide-title-input`、
  `.slide-body-input`、`.slide-notes-input` 等既有选择器；新增 UI 文案仅补
  `zh-CN` 与 `en` 精确键（其他语言回退英文）。

## 已知边界

- 图表、动画/切换、主题样式继承与完整 DrawingML/ODF 样式保真尚未建模；
  未建模对象通过有界 `rawXml` 往返保留，编辑后重新导出仍会写回原片段。
- ODP 组合内复杂裁剪/3D/自定义路径仅按矩形边界与基础几何处理。
- 本地未运行构建/测试/typecheck；仅执行 `git diff --check` 与
  `node scripts/validate-protocols.mjs`，完整验证以 CI 为准。
