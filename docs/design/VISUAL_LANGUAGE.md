# Searcher Visual Language（底线与默认设计参考）

Searcher 是个人起始页与工作台。本文档分为**基础可用性底线**与**默认设计参考**两层：

- **基础可用性底线**（需遵守）：确保浅/深双主题下基本可读、键盘与 Escape 正常可用、尊重减少动效偏好、破坏性操作使用可访问确认弹窗。
- **默认设计参考**（可自由突破）：现有的体验方向、Token 体系、材质、布局骨架与动效建议仅作为默认参考，允许在创意改造中直接调整或突破（例如调整首页形态、引入卡片、渐变画布、创意动效、非实色窗口等），无需维护登记表，也不强制先走 `/design-lab`。

验收清单见 [UI_CHECKLIST.md](UI_CHECKLIST.md)。

## 一、基础可用性底线

1. **浅/深双主题基础可读性**：普通浅色（`light`）与深色（`dark`）模式下，正文与次要信息文字保持清晰可读（建议满足 WCAG AA 4.5:1），控件与状态可辨识。
2. **键盘与焦点**：核心功能可通过键盘操作与退出；浮层/弹窗/抽屉的 Escape 关闭遵循统一层栈（[escape-layer-stack.tsx](../../web/src/components/ui/escape-layer-stack.tsx)），焦点在关闭后尽量回到合理位置。
3. **减少动效偏好**：尊重 `prefers-reduced-motion: reduce`，在系统开启减少动效时避免大幅位移、缩放或持续循环动画。
4. **破坏性操作确认**：删除等不可逆操作须使用统一的 `AlertDialog`（或提供撤销），禁止使用浏览器原生 `confirm()`。

> 注：高对比主题、`forced-colors: active`、极端壁纸像素取样不再阻断创意探索与迭代；移动端控件密度与分级热区契约见下方小节。

## 二、移动端控件密度与分级热区规则

为防止移动端控件视觉过度肿大或同类控件高度分裂，视觉尺寸与触控热区必须解耦，统一由 [tokens.css](../../web/src/design-system/tokens.css) 与 [primitives.css](../../web/src/components/ui/primitives.css) 托管：

| Token | 桌面（`fine`） | 移动端（`pointer: coarse`） | 职责 |
| :--- | :--- | :--- | :--- |
| `--control-compact-height` | `26px` | `30px` | 小按钮（`button--sm`）、chip、视图切换项 |
| `--control-height` | `32px` | `36px` | 默认按钮、图标按钮、Tabs/Segmented 外框、导航项 |
| `--control-input-height` | `32px` | `36px` | 全部单行 `Input` / `SelectTrigger` / `NativeSelect`（使用 `min-height: ...; height: auto;` 以兼容系统大字号缩放 WCAG 1.4.4） |
| `--row-min-height` | `40px` | `40px` | 设置行、下拉菜单 `.menu-item`、列表项、窗口标题栏 |
| `--touch-hit-size` | `44px` | `44px` | **仅限**赋值给 `--touch-target-size`（`::after` 隐形热区）或白名单大触控容器（Dock、悬浮球、窗格拖拽线、小文件夹背景） |

- **分级热区**：
  - **独立/稀疏控件**（顶栏图标、搜索提交/引擎键、窗口标题栏键、AI 历史/发送/重试键等）：视觉 `30–36px` + 四向 `::after` 隐形热区 `>= 44×44px`（WCAG 2.5.5 AAA）。
  - **横向密排控件组**（Segmented、Tabs、Swatch、编辑器格式工具栏、消息操作栏）：水平视觉 `32–36px`（高于 WCAG 2.5.8 AA `24px`，`inset-inline: 0` 避免抢点）+ 纵向 `::after` 隐形热区 `>= 44px`（滚动容器需留足 `padding-block` 防止裁切）。
  - **不可挂 `::after` 的原生输入与紧贴竖排行**：单行 `<input>` 统一 `min-height: 36px`；竖排 `.menu-item` 统一 `40px`；文档树行 `38px`。
- **防回潮守卫**：业务 CSS 的 `@media (pointer: coarse)` 仅处理交互可见性差异（如取消 hover 隐藏），不散写常规控件高度；`deno task check:ui` 会自动拦截 `touch-hit-visual-bloat` 与 `touch-font-on-non-input` 违规。
- **字号策略**：`[data-slot="select-trigger"]` 等 `<button>` 类控件全平台保持 `14px`；仅在 `@supports (-webkit-touch-callout: none)` 内对原生文本输入保留 `16px`（`--font-input-touch-size`）防止 iOS Safari 聚焦自动缩放。

## 三、默认设计参考（非强制）

以下内容记录项目当前的默认视觉语言，供保持风格一致时参考；做创意改造时可直接覆盖或重构：

- **默认材质与画布**：壁纸作为画布，首页搜索框、应用底板与任务栏默认使用半透明毛玻璃（Material / Floating），应用/笔记/AI/设置窗口默认使用实色 Overlay；Token 定义位于 `web/src/design-system/tokens.css`。
- **表面材质分层（4 层 + 2 条特例）**：区分信息优先用留白、字重/墨阶与细线，并遵循「有框不涂底、涂底不画框」；勿将 `--surface-soft` 当作通用内容底色。

  | 层级 / 特例 | Token | 适用对象 |
  | :--- | :--- | :--- |
  | **L0 氛围与壳层** | `--material-*`、`--window-shell-*` | 首页浮层、窗口外框、Vibrancy 侧栏 |
  | **L1 宣纸主面** | `--surface` / 透明底 + `--border-subtle`、`--border-table-header` | 全部表格统一纯三线表（去竖线，`1.5px` 顶/底墨线 + `1px` 表头分隔线）、卡片头尾、指标格、常规预览、空态留白 |
  | **L2 轻浮 / 轻嵌瓷面** | `--surface-user-note*`（无框轻浮）、`--surface-chip`（无框轻嵌）、`--surface-code-well`（轻嵌瓷井） | 无框雾化：AI 用户便签（浅色 `7.5%` 强调色混白去边框，深色微亮 + 微光刃）与卡片内嵌小序号/次级徽标/Tag（消除框套框）；轻嵌瓷井：代码块、行内代码、Markdown 源码、Tool Payload、上传拖拽区 |
  | **L3 物理凹槽** | `--surface-soft` | 仅限交互凹槽控件（Segmented、TabsList、Slider 轨道、Switch 关态、禁用发送键、Hover/Active 反馈） |
  | **特例 1：媒体舞台** | `--surface-stage` | 纯中性无色相预览底（图片灯箱、头像裁剪、AI 图标候选框、壁纸缩略图占位），避免白图隐身或染色偏色 |
  | **特例 2：语义微染** | `--success-soft`、`--warning-soft`、`--danger-soft` | 成功、中断/警告/离线、失败与受保护提示条（高对比下配合实体边框保持可读） |
- **组件复用建议**：常规交互控件优先复用 `web/src/components/ui/`（ui-sdk primitives）与 `web/src/components/searcher/`（语义组件），避免重复实现基础弹窗、菜单、开关或表单逻辑。
- **响应式断点**：`web/src/design-system/breakpoints.ts` 提供默认的窄/小/中/宽四档断点常量（`640` / `768` / `1024`）及指针能力媒体查询。
- **代码卫生门禁**：`deno task check:ui` 执行防 bug 与移动端密度卫生检查（`undefined-css-token`、`native-destructive-confirm`、`native-form-control`、`touch-hit-visual-bloat`、`touch-font-on-non-input`）。
