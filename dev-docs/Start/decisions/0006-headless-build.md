# 0006 无头构建以运行期 headless + svp 为准

- 状态：**推荐待确认**
- 日期：2026-12-30

## 背景

原始总结写到使用 `--disable-gui` / `--enable-headless` 构建无头引擎。

## 建议

- Linux 上采用标准 LOK 构建，运行期使用 `--headless` 和 `SAL_USE_VCLPLUGIN=svp`。
- 不把 `--enable-headless` / `--disable-gui` 作为标准构建前提。
- 自行编译时精简不需要模块，但保留无头渲染所需底层（不追求零 VCL）。
- M0 优先用发行版/现成 LOK 验证，再决定是否自行编译 core。
- 固定 LibreOffice release tag，建立 ABI 回归测试。

## 理由

- 上游 configure 明确警告 `--disable-gui` 不等同于 headless，可能影响 Online/LOK 功能。
- `--enable-headless` 不是常规 Linux 构建选项。
- 先验证再编译可降低前期成本。

## 影响

- 构建文档需要以实际验证过的配置为准，不直接照搬旧参数。
- 需要锁定 LO 版本并维护最小补丁集。
