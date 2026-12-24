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
  | **L0 氛围与壳层** | `--material-*`、`--window-shell-*` | 首页浮层、窗口外框、Vibrancy 侧栏（0% 强调色混入） |
  | **L1 宣纸主面** | `--surface` / 透明底 + `--border-subtle`、`--border-table-header` | 全部表格统一纯三线表（去竖线，`1.5px` 顶/底墨线 + `1px` 表头分隔线）、卡片头尾、指标格、常规预览、空态留白 |
  | **L2 轻浮 / 轻嵌瓷面** | `--surface-user-note*`（标准版纸白细边 + 左竖条锚点；鲜明版深邃 `--vivid-fill` / `--vivid-fill-ink` 实心撞色）、`--surface-chip`（纯中性无框轻嵌）、`--surface-code-well`（纯中性轻嵌瓷井） | AI 用户便签（标准版 `#FAFAFB` / `#1D1F28` + `1px` 细边 + 内嵌 `2.5px` 强调色左竖条，鲜明版深邃 `--vivid-fill` / `--vivid-fill-ink` 实心撞色）；次级徽标/Tag 与代码块/行内代码/Markdown 源码/Tool Payload/上传拖拽区在任何风格下均保持 0% 强调色混入 |
  | **L3 物理凹槽** | `--surface-soft` | 仅限交互凹槽控件（Segmented、TabsList、Slider 轨道、Switch 关态、禁用发送键、Hover/Active 反馈） |
  | **特例 1：媒体舞台** | `--surface-stage` | 纯中性无色相预览底（图片灯箱、头像裁剪、AI 图标候选框、壁纸缩略图占位），避免白图隐身或染色偏色 |
  | **特例 2：语义微染** | `--success-soft`、`--warning-soft`、`--danger-soft` | 成功、中断/警告/离线、失败与受保护提示条（高对比下配合实体边框保持可读） |

- **强调色应用标准与三轴正交视觉架构（明暗 × 视觉风格 × 高对比度）**：
  - 玻璃档位精简为 **2 态**：**通透**（`data-glass="clear"`，默认）与**实色**（`data-glass="off"`）；控件形状统一收敛为利落圆角（`rounded`），鲜明撞色下强制收敛为 `2–4px` 锐利小直角与 100% 实色孔版印刷材质。
  - 三轴完全正交叠加于 `<html>` 根节点：
    1. **明暗模式**：`data-theme="light" | "dark"`（系统 / 浅色 / 深色）
    2. **视觉风格**：默认无属性（标准）/ `data-visual-style="vivid"`（鲜明撞色 · 硬核新粗野 / 孔版双色印刷）
    3. **高对比度**：`data-contrast="more"`（独立无障碍开关，叠加在当前所选视觉风格之上；`vivid + high-contrast` 保留 `2–4px` 小直角、`2px` 实体粗框与硬偏移阴影，同时切为纯白/纯黑画布、`7:1` `--accent-hc` 与纯黑白硬边/硬影）

  | 层级 | Token / 范围 | 允许场景（白名单） | 禁区 |
  | :--- | :--- | :--- | :--- |
  | **L0 纯中性面（0% `--accent`）** | `--surface-code-well`、`--surface-chip`、`--window-shell-*`、`--material-dark-base`、`--wallpaper-shade-base`、`--wallpaper-canvas-ambient` | 窗口外壳、代码块、次级 Chip、暗色材质底、壁纸暗底与环境光 | 任何风格下严禁混入 `--accent`（高对比模式除外） |
  | **L1 强交互实心** | `--accent` + `--accent-foreground`（鲜明撞色用深邃 `--vivid-fill` / `--vivid-fill-ink`） | 主 CTA、Checkbox / Switch / Radio / Slider 激活态、主计数/拖放徽章 | 不用于标准版大面积内容面或整行背景 |
  | **L2 线性与前景信号** | `--accent` / `--ring` | 非文本控件（按钮/链接/开关/Select）键盘 `:focus-visible` 轮廓（`2px solid var(--ring)`）、输入光标 `caret-color: var(--accent)`、正文链接、拖拽线、下划线 Tab、标准版 Dock 激活图标与侧条、AI 用户消息内嵌 `2.5px` 强调色左竖条、命令面板键盘选中左竖条、AI 流式呼吸点、工具栏已开启图标 | 标准版文本输入框聚焦统一使用中性深灰边框 `--field-border-focus`（高对比回退 `--ring`） |
  | **L3 微型浅底** | `--accent-soft`、`--accent-border`、`--accent-*` 语义令牌 | 激活态紧凑切换按钮、搜索命中高亮、文字选区 `::selection`、管理台状态小 Pill、外观选择卡边框 | 严禁用于标准版整行导航/列表/消息气泡/代码块/面板背景；严禁与 `--success` / `--warning` / `--danger` 同规则混配 |
  | **L4 品牌与编排点睛** | `--accent` / `--vivid-secondary` / 刊头编排变量 | 顶栏 `S.` 品牌点、顶栏太阳/月亮图标填色、首页刊头全套编排点睛、管理台卡片装饰图标；鲜明撞色辅墨 `--vivid-secondary` 严控 `<2%` 精准 5 处白名单：**首页待办计数章、代码块语言角标、命令面板当前高亮行 `<kbd>`、管理后台策略状态印章、设置页已激活氛围预设角标** | 仅限既有保留白名单，不向其他窗口内容区蔓延 |

  **鲜明撞色 7 组孔版双色油墨与暗色电光影表（`tokens.css`）**：

  | 预设 | `--vivid-fill`（浅 / 暗） | `--vivid-fill-ink`（浅 / 暗） | `--vivid-dark-shadow-accent` | `--vivid-secondary` | `--vivid-secondary-ink` |
  | :--- | :--- | :--- | :--- | :--- | :--- |
  | `blue` | `#1D4ED8` / `#3B82F6` | `#FFFFFF` / `#09090B` | `#60A5FA` | `#F97316` | `#18181B` |
  | `teal` | `#0F766E` / `#14B8A6` | `#FFFFFF` / `#09090B` | `#2DD4BF` | `#F97316` | `#18181B` |
  | `violet` | `#6D28D9` / `#8B5CF6` | `#FFFFFF` / `#09090B` | `#A78BFA` | `#EAB308` | `#18181B` |
  | `orange` | `#C2410C` / `#F97316` | `#FFFFFF` / `#09090B` | `#FB923C` | `#2563EB` | `#FFFFFF` |
  | `rose` | `#BE123C` / `#FB7185` | `#FFFFFF` / `#09090B` | `#FB7185` | `#F59E0B` | `#18181B` |
  | `mono` | `#18181B` / `#F4F4F5` | `#FFFFFF` / `#09090B` | `#FACC15`（单墨瑞士印刷特例） | `#FACC15` | `#18181B` |
  | `wallpaper` | `light-dark(--wallpaper-accent-light, --wallpaper-accent-dark)` | `light-dark(--wallpaper-accent-foreground-light, --wallpaper-accent-foreground-dark)` | `--wallpaper-accent-dark` | `#F59E0B` | `#18181B` |

  **鲜明撞色 3 级边框/阴影阶梯、三层版式与机械触感规范**：
  - **边框/阴影阶梯**：**L1 静态分组容器**（`--vivid-frame-l1: 1.5px solid`，无阴影，如设置页大组外框、管理台次级容器）→ **L2 交互件与独立卡片**（`--vivid-frame-l2: 2px solid` + 浅色 `#18181B` / 暗色纯黑 `#000000` 实影，彻底去灰雾）→ **L3 顶级激活与焦点层**（`--vivid-frame-l3: 2px solid` + 浅色 `--accent` / 暗色 `--vivid-dark-shadow-accent` 电光强调色实影）。
  - **零模糊与锐角工业件**：鲜明撞色下全站遮罩、悬浮抽屉与命令面板统一 `backdrop-filter: none`；仅用户头像保持圆形，其余控件（含 `Switch`、`Swatch`、`badge`、AI 发送键/跳到底部、应用瓷片 `--radius-launcher-ratio: 0.08`、移动端 Dock `--shape-dock-radius: 4px`）统一收敛为 `2–4px` 锐角。
  - **三层印刷版式**：展示层 `--font-vivid-display`（按需加载 `Space Grotesk Variable` Latin-only 22K，standard 模式零额外下载）、索引层 `--font-mono` + `tabular-nums`、阅读层 `--font-sans`（0% 染色污染）；无壁纸纯画布首页叠极轻既有纸纹、微点阵与四角裁切十字校准标（`+`），空态/404/鉴权页插画启用 `.ill-overprint` 孔版双墨错位套印。
  - **机械按压与同步策略**：独立可点击硬边控件统一 `@media (hover: hover)` 微抬 `translate(-1px, -1px)` 与 `:active` 压平 `translate(2px, 2px)`（`--vivid-motion-press: 75ms`，密排控件禁止 hover 位移，`prefers-reduced-motion: reduce` 禁用位移）；`visualStyle` 接入后端 `preferences` 表云同步，并支持按设备独立启用「仅本设备生效」开关隔离外观、壁纸、刊头与 Dock 布局。

  | 区域 | 标准风格（默认） | 鲜明撞色（`data-visual-style="vivid"`） | 标准 + 高对比（`data-contrast="more"`） | 鲜明撞色 + 高对比（双属性叠加） |
  | :--- | :--- | :--- | :--- | :--- |
  | **画布与材质** | 通透玻璃或实色中性灰 `#F4F4F6` / `#0B0C10` | 100% 实色孔版印刷：统一干净中性画廊纸 `#F5F5F3` / 炭黑 `#0E0F13`（卡片 `#181A22` / 浮层 `#1E212B` + `#E4E4E7` 实框） | 实色纯白 `#FFFFFF` / 纯黑 `#000000` | 实色纯白 `#FFFFFF` / 纯黑 `#000000` + 保留 `2–4px` 小直角与硬影 |
  | **AI 用户消息气泡** | `#FAFAFB` / `#1D1F28` + `1px` 细边 + 内嵌 `2.5px` 强调色左竖条 | 深邃/提亮 `--vivid-fill` + `2px` 实体硬框 + 硬偏移影（暗色投射电光强调色硬影） | `--surface-soft` + 实体 `--border` | 7:1 `--accent-hc` + `2px` 纯黑白硬框 + 硬偏移影 |
  | **Dock 激活态** | 中性轻灰底 + 强调色图标 + 侧边细条 | `--vivid-fill` 色块 + `1.5px` 硬框 + 硬影 + `translate(2px, 2px)` 按压位移 | `--accent-soft` + `--accent` | `--accent-hc` 色块 + 纯黑白硬框与硬影 |
  | **侧栏与列表选中态** | 纯中性底（`0.08` / `0.11`）+ 粗字与中性图标 | `--accent-soft` + `3px` 实色边条 + `--accent` 粗字图标 + `1.5px` 内框与硬影 | `--accent-soft` + `--foreground` | `--accent-soft` + `--accent-hc` + 纯黑白内框与强调色硬影 |
  | **Segmented / Tabs / 工具栏** | 中性白/深灰滑块 + 细影 | `--vivid-fill` 实心滑块 + `--vivid-fill-ink` 反白 + `1.5px` 硬框 | `--accent-hc` + `--accent-foreground` | `--accent-hc` + `--accent-foreground` + 纯黑白硬框硬影 |
  | **输入框聚焦态** | 中性深灰边框 + 极浅中性微环 + `--accent` 光标 | `2px` 实体墨边 + `3–4px` 强调色硬偏移影 | `var(--ring)` 强边框与外环 | `var(--border-control)` 边框 + `3–4px` `var(--ring)` 硬偏移影 |
  | **代码块与主画布** | 纯中性（0% 混色） | 纯中性底 + `2px` 硬框 + 辅墨 `--vivid-secondary` 语言角标 | 实色高对比中性 | 实色高对比中性 + `2px` 纯黑白硬框与反色语言角标 |
- **组件复用建议**：常规交互控件优先复用 `web/src/components/ui/`（ui-sdk primitives）与 `web/src/components/searcher/`（语义组件），避免重复实现基础弹窗、菜单、开关或表单逻辑。
- **响应式断点**：`web/src/design-system/breakpoints.ts` 提供默认的窄/小/中/宽四档断点常量（`640` / `768` / `1024`）及指针能力媒体查询。
- **代码卫生门禁**：`deno task check:ui` 执行防 bug、强调色边界与移动端密度卫生检查（`undefined-css-token`、`native-destructive-confirm`、`native-form-control`、`touch-hit-visual-bloat`、`touch-font-on-non-input`、`accent-on-neutral-surface`、`accent-raw-mix`、`semantic-accent-mismatch`）。
