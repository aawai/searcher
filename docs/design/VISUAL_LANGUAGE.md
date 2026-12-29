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
- **防回潮守卫**：业务 CSS 的 `@media (pointer: coarse)` 仅处理交互可见性差异（如取消 hover 隐藏），不散写常规控件高度；`pnpm run check:ui` 会自动拦截 `touch-hit-visual-bloat` 与 `touch-font-on-non-input` 违规。
- **字号策略**：`[data-slot="select-trigger"]` 等 `<button>` 类控件全平台保持 `14px`；仅在 `@supports (-webkit-touch-callout: none)` 内对原生文本输入保留 `16px`（`--font-input-touch-size`）防止 iOS Safari 聚焦自动缩放。

## 三、默认设计参考（非强制）

以下内容记录项目当前的默认视觉语言，供保持风格一致时参考；做创意改造时可直接覆盖或重构：

- **默认材质与画布**：壁纸作为画布，首页搜索框、应用底板与任务栏默认使用半透明毛玻璃（Material / Floating），应用/笔记/AI/设置窗口默认使用实色 Overlay；Token 定义位于 `web/src/design-system/tokens.css`。
- **表面材质分层（4 层 + 2 条特例）**：区分信息优先用留白、字重/墨阶与细线，并遵循「有框不涂底、涂底不画框」；勿将 `--surface-soft` 当作通用内容底色。

  | 层级 / 特例 | Token | 适用对象 |
  | :--- | :--- | :--- |
  | **L0 氛围与壳层** | `--material-*`、`--window-shell-*` | 首页浮层、窗口外框、Vibrancy 侧栏（0% 强调色混入） |
  | **L1 宣纸主面** | `--surface` / 透明底 + `--border-subtle`、`--border-table-header` | 全部表格统一纯三线表（去竖线，`1.5px` 顶/底墨线 + `1px` 表头分隔线）、卡片头尾、指标格、常规预览、空态留白 |
  | **L2 轻浮 / 轻嵌瓷面** | `--surface-user-note*`（标准版纸白细边 + 左竖条锚点；鲜明版中性批注纸与主墨折角、柔光鹅卵石浅釉便签、点阵像素纯黑白硬反色）、`--surface-chip`（纯中性无框轻嵌）、`--surface-code-well`（纯中性轻嵌瓷井） | AI 用户便签（标准版 `#FAFAFB` / `#1D1F28` 配左竖条锚点；鲜明版细边无影纸面、柔光鹅卵石浅釉底配末端短刻记、点阵像素纯黑白硬反色 `--retro-invert-bg`）；次级徽标/Tag 与代码块/行内代码/Markdown 源码/Tool Payload/上传拖拽区在任何风格下均保持 0% 强调色混入 |
  | **L3 物理凹槽** | `--surface-soft` | 仅限交互凹槽控件（Segmented、TabsList、Slider 轨道、Switch 关态、禁用发送键、Hover/Active 反馈） |
  | **特例 1：媒体舞台** | `--surface-stage` | 纯中性无色相预览底（图片灯箱、头像裁剪、AI 图标候选框、壁纸缩略图占位），避免白图隐身或染色偏色 |
  | **特例 2：语义微染** | `--success-soft`、`--warning-soft`、`--danger-soft` | 成功、中断/警告/离线、失败与受保护提示条（高对比下配合实体边框保持可读） |

- **强调色应用标准与四象限正交视觉架构（明暗 × 四套视觉风格 × 高对比度）**：
  - 主题分文件落位在 `web/src/design-system/tokens.css`（基线与跨风格语义 Token：`--font-style-display`、`--style-frame-l1..l3`、`--style-motion-press`）与 `web/src/design-system/themes/{vivid,pebble,retro}.css`（由 `global.css` 按序引入）。
  - 玻璃档位精简为 **2 态**：**通透**（`data-glass="clear"`，默认）与**实色**（`data-glass="off"`）。仅 `standard` 支持用户自由切换通透/实色（独占现代通透毛玻璃气质）；实色零模糊风格（`vivid`、`pebble` 与 `retro`）由 `isOpaqueVisualStyle()` 统一派生 `data-visual-opaque="true"` 写入 `<html>`，自动锁定全站 `backdrop-filter: none` 并禁用设置页通透玻璃开关。
  - 三轴完全正交叠加于 `<html>` 根节点：
    1. **明暗模式**：`data-theme="light" | "dark"`（系统 / 浅色 / 深色）
    2. **视觉风格（四象限）**：默认无属性（`standard` 现代通透）/ `data-visual-style="vivid"`（鲜明撞色 · 孔版双墨）/ `data-visual-style="pebble"`（柔光鹅卵石 · 温润瓷面）/ `data-visual-style="retro"`（点阵像素 · Nothing Dot-Matrix）
    3. **高对比度**：`data-contrast="more"`（独立无障碍开关，叠加在当前所选视觉风格之上，保留各风格几何骨架/字族，强制纯白/纯黑画布、`7:1` `--accent-hc` 与高对比边）
  - **顶层 4 张四象限旗舰预设与入口收口**：设置页收敛为 2×2 四张旗舰氛围预设卡（`xuan-ink` / `vivid-contrast` / `soft-pebble` / `retro-handheld`），缩略色块各自呈现材质骨架特征；顶栏快捷 Popover 使用 2 字紧凑标签（`标准` / `撞色` / `柔石` / `像素` + 完整 `aria-label`）保障 `390px` 单行零折行；`web/src/pwa/theme-color.ts` 提供四风格 × 浅/深查表（零 `getComputedStyle`），`wallpaper-accent.ts` 通过 `resolveStyledWallpaperAccent` 在缓存 `seed` 上按风格实时适配（`standard`/`vivid` 完整保留 `[0.08, 0.20]` 鲜活彩度，`pebble` 温润收敛 `[0.085, 0.165]` + 奶白/丝绒黑前景，`retro` 提升锐度 `[0.10, 0.21]` + 纯白/OLED 纯黑前景），全风格均满足 WCAG AA。
  - **标准版（`standard`）保纯精修色板（`tokens.css`）**：保留冷白毛玻璃所需的清透纯度（拒绝洗灰与棕橙化），微调去除 Tailwind 偏色与过曝：`blue` `#1557d0` / `#5ca3ff`、`teal` `#007572` / `#22d1c8`（`松石青`）、`violet` `#7030c8` / `#b08ef8`（`鸢尾紫`）、`rose` `#b5175d` / `#f772aa`、`orange` `#bd4704` / `#fc8838`、`mono` `#27272a` / `#e4e4e7`；仅对两处气质实质改变的槽位做风格覆写标签（`vivid` `violet` → `电光紫`，`retro` `rose` → `信号红`）。

  | 层级 | Token / 范围 | 允许场景（白名单） | 禁区 |
  | :--- | :--- | :--- | :--- |
  | **L0 纯中性面（0% `--accent`）** | `--surface-code-well`、`--surface-chip`、`--window-shell-*`、`--material-dark-base`、`--wallpaper-shade-base`、`--wallpaper-canvas-ambient` | 窗口外壳、代码块、次级 Chip、暗色材质底、壁纸暗底与环境光 | 任何风格下严禁混入 `--accent`（高对比模式除外） |
  | **L1 强交互实心** | `--accent` + `--accent-foreground`（鲜明撞色用深邃 `--vivid-fill` / `--vivid-fill-ink`） | 主 CTA、Checkbox / Switch / Radio / Slider 激活态、主计数/拖放徽章 | 不用于标准版大面积内容面或整行背景 |
  | **L2 线性与前景信号** | `--accent` / `--ring` | 非文本控件（按钮/链接/开关/Select）键盘 `:focus-visible` 轮廓（`2px solid var(--ring)`）、输入光标 `caret-color: var(--accent)`、正文链接、拖拽线、下划线 Tab、标准版 Dock 激活图标与侧条、AI 用户消息内嵌 `2.5px` 强调色左竖条、命令面板键盘选中左竖条或 `▸` `--retro-led-on-invert` 信号光标、AI 流式呼吸点、工具栏已开启图标 | 标准版文本输入框聚焦统一使用中性深灰边框 `--field-border-focus`（高对比回退 `--ring`） |
  | **L3 微型浅底** | `--accent-soft`、`--accent-border`、`--accent-*` 语义令牌 | 激活态紧凑切换按钮、搜索命中高亮、文字选区 `::selection`、管理台状态小 Pill、外观选择卡边框 | 严禁用于标准版整行导航/列表/消息气泡/代码块/面板背景；严禁与 `--success` / `--warning` / `--danger` 同规则混配 |
  | **L4 品牌与编排点睛** | `--accent` / `--vivid-secondary` / 刊头编排变量 | 顶栏 `S.` 品牌点、顶栏太阳/月亮图标填色、首页刊头全套编排点睛、管理台卡片装饰图标；鲜明撞色辅墨 `--vivid-secondary` 严控 `<2%`，装帧与工作区合计：**品牌与日期句点偏印、画廊套准标与试色条、首页待办计数章、代码块语言角标、搜索与命令面板唯一键盘当前动作、管理后台策略状态印章、设置页已激活氛围预设角标、AI 流式思考与侧栏运行态瞬时 `6×6px` 双墨指示块** | 仅限既有保留白名单，不向其他窗口内容区蔓延 |

  **鲜明撞色（`vivid`）7 组孔版双色油墨与暗色电光影表（`themes/vivid.css` 独立声明高饱和 `--accent*`：`blue` `#1d4ed8`/`#60a5fa`、`teal` `#0f766e`/`#2dd4bf`、`violet` `#6d28d9`/`#a78bfa`、`orange` `#c2410c`/`#fb923c`、`rose` `#b5175d`/`#f772aa`、`mono` `#18181b`/`#f4f4f5`）**：

  | 预设 | `--vivid-fill`（浅 / 暗） | `--vivid-fill-ink`（浅 / 暗） | `--vivid-dark-shadow-accent` | `--vivid-secondary` | `--vivid-secondary-ink` |
  | :--- | :--- | :--- | :--- | :--- | :--- |
  | `blue` | `#1D4ED8` / `#1F56D9` | `#FFFFFF` / `#FFFFFF` | `#60A5FA` | `#F97316` | `#18181B` |
  | `teal` | `#0F766E` / `#2DD4BF` | `#FFFFFF` / `#09090B` | `#2DD4BF` | `#F97316` | `#18181B` |
  | `violet` | `#6D28D9` / `#7535E8` | `#FFFFFF` / `#FFFFFF` | `#A78BFA` | `#EAB308` | `#18181B` |
  | `orange` | `#C2410C` / `#FC9842` | `#FFFFFF` / `#09090B` | `#FB923C` | `#2563EB` | `#FFFFFF` |
  | `rose` | `#B5175D` / `#C8175A` | `#FFFFFF` / `#FFFFFF` | `#F772AA` | `#F59E0B` | `#18181B` |
  | `mono` | `#18181B` / `#F4F4F5` | `#FFFFFF` / `#09090B` | `#FACC15`（单墨瑞士印刷特例） | `#FACC15` | `#18181B` |
  | `wallpaper` | `light-dark(--wallpaper-accent-light, --wallpaper-accent-dark)` | `light-dark(--wallpaper-accent-foreground-light, --wallpaper-accent-foreground-dark)` | `--wallpaper-accent-dark` | `--wallpaper-vivid-secondary`（暖橙黄 `25°–105°` 自动切钴蓝 `#2563EB`，其余 `#F59E0B`） | `--wallpaper-vivid-secondary-ink`（`#FFFFFF` / `#18181B`） |

  **柔光鹅卵石 4.0（`pebble` · 温润现代主义 · `themes/pebble.css`）核心规范**：
  - **明暗面色**：浅色中性画布 `#ECECED` / 设置分组底 `#EFEFF0` / 白瓷面 `#FBFCFC` / 浮层 `#FEFEFE` / 标题栏 `#F3F5F6` / 凹槽 `#E5EAEC` / 代码井 `#E8EDEF` / 石墨字 `#21262A`。深色石墨画布 `#131517` / 卡片 `#24272A` / 浮层 `#2D3034` / 标题栏 `#1D2023` / 凹槽 `#101214` / 代码井 `#131619` / 柔霜白 `#F0F2F3`。`data-visual-opaque="true"` 保持实色、无模糊。纯画布叠左上漫射光和 6%–6.5% 微肌理；照片无框，不叠加画布光场。深色高调照片保留 `brightness(0.46) contrast(1.12)`。开窗时搜索退场，刊头在纯画布上降至 0.18，有图时隐去。
  - **材质与操作**：搜索和 Dock 用圆肩瓷托和短接触影，打开建议后让最上层承接环境影。提交键、分段滑块保留釉光，缺省应用和添加键使用 36% 超椭圆；第三方图标保留原色，暗色白底图标轻压光。按下只移动键面，不移动命中区。悬停 / 按下 / 释放 / 菜单 / 窗口 / 导航分别为 120 / 80 / 160 / 160 / 200 / 100ms；减动效时去位移。
  - **当前位置与焦点**：建议、侧栏用淡底和起始侧短刻记，键盘焦点另用连续 2px 轮廓，不叠加第二个 Dock 标记。未选复选框、单选框保留 1.5px 实边。高对比和强制颜色下不依赖阴影、渐变或刻记。普通桌面窗口保留 26px 外壳和 20px 浮岛，设置组与内层 18 / 14px；失焦只减影，不让整窗透明，最大化去外影。
  - **排印与阅读**：`Noto Serif SC` 400 用于日期和时间，600 用于标题、文档标题和登录字标；日、时、分分别保留数位宽，不另下载字体。AI 提问浅色用 4% 强调色混入标题栏底色，深色用 5% 混入亮一阶的石墨底，正文墨色、末端短刻记；引用在起始侧保留竖线。AI 回答、文档连续编辑与 AI 预览正文用无衬线 0.9375rem、行高 1.7。回答段落上限 40em，不约束表格、代码或分页尺寸。代码井 14px 圆角，语法色对比度 ≥ 5.55:1。
  - **操作与选中分色**：橙色方案的搜索提交和主操作用杏橙键（浅 `#FFAA5A`、深 `#FFA660`）配深墨 `#131517`。浅色 Dock 当前项用 `#B45100` 配白字，保持整块与瓷托的对比。键盘切换时，Dock 沿用托盘的 2px 焦点线，在实色键与线之间留出 2px 瓷色间隔。选中行只混入 7% 橙色，保留刻记和独立焦点。输入时托盘内描 2px 焦点线，浅色用 68% 石墨字色混合悬停色，深色用悬停色；照片上用 3px 实色衬底隔开图像。仅用方向键选中建议时，托盘才让出焦点线；指针悬停或按 Escape 后，焦点线回到输入框。其余强调色和壁纸取色的主键跟随各自的强调面与配字。
  - **六组釉色**（浅 / 深）：`orange` 文字与标记 `#A64800` / `#FFA660`、`teal` `#166B60` / `#63CEBE`、`blue` `#2C589E` / `#8AB7F2`、`violet` `#6843A3` / `#C2AAF4`、`rose` `#A3295D` / `#F697C0`、`mono` `#292C2D` / `#E8EBEB`。成功、警告、危险色浅色为 `#23694F` / `#85550D` / `#AC1716`，深色为 `#7EC9A6` / `#E9C074` / `#FF8D7B`；实心强调面配字 `#FEFEFE` / `#131517`。固定强调色规定色对 WCAG ≥ 4.75:1、APCA 绝对 Lc ≥ 62.1，玫瑰与危险色 OKLab 距离 ≥ 0.0846，不按四舍五入后的值放行。`wallpaper` 使用派生色并另验代码井等实际底色。

  **点阵像素（`retro` · `themes/retro.css`）核心规范**：

  - **V6 局部调整**：点阵主题的正文、衬线、代码、数字和标题角色均优先使用 Searcher Pixel，缺字时按字符回退，不为长文切换字族。无场景、非派生画布在 48×48px 内保留 16px 栅格，原点略强、其余八点较淡；顶底渐隐带在窄屏、强制颜色和高对比下隐藏。搜索引擎以单竖线分隔，普通建议主文与输入文字共用起点；键盘焦点独立于展开态。设置分组方点用中性色，分组文字与行标签对齐。窗口活动灯实心、非活动灯空心，菜单与命令面板叠影轻于窗口。设置、管理、文档与 AI 导航选中指针只步进一次，减少动效时静止。
  - **微冷点阵纸 × 净白屏面 / OLED 纯黑点阵 × 石墨屏面**：浅色画布 `#F1F2F4`（`16×16` 稀疏 `1px` 矩阵点 + 顶/底 1-bit Bayer 抖动衰减带）/ 窗壳与顶栏 `#F7F8FA` / 主屏与阅读纸 `#FFFFFF` / 凹槽 `#E6E8EC` / 轻分隔 `#CFD3DC` / 描边 `#14161B` / 反色 `#0B0C0E`↔`#FFFFFF`；深色 OLED 画布 `#07080A` / 窗壳与顶栏 `#0D0F14` / 主屏 `#111318` / 凹槽 `#181B22` / 浮层 `#1A1D24` / 阅读纸 `#0F1116` / 轻分隔 `#2B2F3A` / 描边 `#D4D8E0` / 反色 `#F5F6F8`↔`#07080A`；`data-visual-opaque="true"` 强制 100% 实色零模糊。
  - **标志性细节（V5.5 工业精修）**：彻底移除 9-slice `border-image`、积木厚底与三色宝石灯，采用 **纯平 `1px` 锐线 + 精确 `2px` 像素方块点阵分隔线 + 激活顶栏 `4×4px` 单像素微点阵带 + 单枚 `6×6px` 信号 LED + 极轻 `4px` 1-bit Bayer 抖动叠影（零模糊、零 `clip-path`）**；**92% 纯黑白硬反色 + 5%–8% 信号色高感知热区**，搜索框/输入框/AI Composer 聚焦回归中性 `--retro-ink-border`（仅 `[aria-invalid="true"]` 亮 `--danger` 红框），深色 OLED 搜索引擎井使用 `--retro-engine-well-bg`（`#181B22`）；AI 用户消息改为纯黑白硬反色卡 + `USR` 与 `6×6px` 方形 LED（`AI` 回复无框直落主屏），AI 思考指示升级为 `3×3` 点阵步进涟漪，弹窗/菜单/命令面板统一 `90ms steps(2, end)` 无模糊瞬切；文档编辑器代码块使用紧凑语言选择器、工业双墨 `--syntax-*`（全 6 强调色 × 浅/深 AA `>= 4.5:1`，注释非斜体、标识符轻底线）、`0px crispEdges` 方形任务勾选框与 `5×5px` 保存锚点；**按需低反差防摩尔纹 4 阶 Bayer 4×4 照片壁纸**（`RetroDitherWallpaper`，`MAX_EDGE <= 640px`、LRU 4 项、零 RAF、CORS 静默回退，并锁住 `polarity === resolvedScheme` 与干净底带防深天照片反转白字）；应用缺省图块采用极简 `24px` 居中字母 + 4 种建筑边缘微记号（`0..3`）；像素图标锁定 `16×16px` 1:1 整数格并扩充为 **24 枚首包核心 + 49 枚按 `retro` 懒加载高频 = 73 枚单色 + 5 枚双色天体**（编辑器多字符排版图标 `H1–H3/B/I/S/Code/Table` 故意保留锐利正交矢量）；**统一像素字族**：全站统一锁定 `Fusion Pixel 12px Proportional SC` 并严格取 `12px` 整数倍（`24px` 品牌标 / `36px` 管理台 KPI / `72/84/108/120px` 刊头日期数字 / `12px` 与 `24px` 正文及 UI）；登录/注册页在 `retro` 下禁用植物场景保持干净点阵纸；高对比度模式 `Switch` / `thumb` 回退纯黑白硬反色。
  - **6 组校准信号强调色（浅 / 深，反白字 `#FFFFFF` / `#07080A`）**：**`rose`（Nothing 信号红 · 默认）`#C8161E` / `#FF4D58`**、`orange` `#B83A00` / `#FF7A33`、`blue` `#1452D0` / `#5EA6FF`、`teal` `#077368` / `#3EE3CE`、`violet` `#622FC9` / `#B796FF`、`mono` `#0B0C0E` / `#F5F6F8`、`wallpaper`（继承壁纸派生色 + AA 兜底）。

  **鲜明撞色 3.0（`vivid` · 孔版双墨 × 瑞士现代主义精密工作台）核心规范**：
  - **暖纸子表面、对称三线表与孔版 `--syntax-*`**：主画布维持浅 `#F5F5F3` / 深 `#0E0F13`；浅色子表面统一校准暖中性纸温（`--surface-titlebar: #FAF9F6`、`--surface-soft`/`--surface-document-desk`/`--surface-stage: #F1F0EB`、`--surface-code-well*`/`--apps-window-canvas: #F2F1EC`、`--surface-chip*: #ECEAE4`、`--surface-document-paper: #FFFFFF`、`--muted: #575652`、`--ink-faint: #787670`），深色标题栏 `#111319`、正文与文档纸面 `#12141B`、批注 `#181A22`、代码井 `#0B0C10`；三线表 `--border-table-header` 浅/深对称（浅 `#18181B` / 深 `var(--vivid-ink-border)`）；内置 10 浅 + 10 深孔版 Risograph `--syntax-*` 色板（全 6 强调色 × 浅/深均通过 `--surface-code-well` AA 校验），高对比度模式重置为中性 HC 表面与 `--border-control`。
  - **浅纯黑线宽分级、深三阶墨线与冷石墨块影**：浅色严守纯黑印刷墨 `#18181B`，仅靠线宽分级（`1px` L1 静态结构线 / `1.5px` 控件 / `2px` L2–L3 主框）降噪不洗灰；深色采用三阶亮度墨线（L1 `--vivid-ink-border-quiet: #7E8294` / L2 `--vivid-ink-border: #C4C7D2` / L3 `--vivid-ink-border-focus: #F4F4F5`）消除暗室白线眩光，非强调色硬影升级为**中性冷石墨块影 `#3D414D`（hover `#474B57`，RGB spread `16`）**，对比 `1.58–2.20:1` 恢复暗色硬偏移质感；焦点/激活顶层窗维持 L3 浅色 `--accent` / 深色 `--vivid-dark-shadow-accent` 电光实影；桌面当前窗保留 `4px` 主墨影、后台窗减至 `2px` 中性影，当前窗框维持双 `1px`（`1px border + 0 0 0 1px box-shadow`）不缩窄 `960px` 窗内宽。
  - **排印统一与方头折角 Lucide**：`--font-vivid-display` 统一为 `"Space Grotesk Variable", var(--font-sans)`（移除 `var(--font-serif)`，并覆写 Markdown / ProseMirror / Ask / 分页 / 内联 AI 标题），杜绝宋体混排；`admin.css` 修正误引的 `--font-retro-numeric` 为 `--font-mono`；全站 `svg.lucide` 采用 `stroke-width: 1.9; stroke-linecap: square; stroke-linejoin: miter;` 几何笔触。
  - **外硬内净降噪与控件几何收口**：主窗口、弹窗、主操作保留清晰边缘和分级硬影。AI 提问统一用中性纸面、前景色正文和固定尺寸的折角，长问不扩展色块，回答与来源之间用留白和细线分层；窗内次级按钮、Select、输入框、应用库搜索框、AI 新建/禁用发送键、代码块与只读审计 chip 静息态去影降噪，仅 hover/focus 抬影显框；Slider 锐角化（`6px` 轨、`0px` 填充、`14×18px` 方块滑块），非弹窗普通 `.button--danger` 改为描边 `--danger` 白/炭实底（去粉底发虚），`.ask-svg-preview__tabs` 与 `.documents-tag-chip` 收为 `2px` 锐角，补齐 `inline-ai`、`note-mention-picker`、`editor-ai-assist`、`conflict-dialog` 与 `document-pagination` 适配，以及 `6×6px` 纯 CSS 双墨交替 AI 思考/流式指示器（遵守 `prefers-reduced-motion`）。
  - **画廊装帧壁纸（Gallery Matte Framing）、纯画布瑞士印样版心与开窗双退场**：纯 CSS 四层卡纸装裱零 JS 像素计算——底纸铺满 `var(--background)`，顶部留白对齐 `--topbar-height` 让 `.topbar` 完整落位净纸天头（`topBarPolarity` 锁定 `resolvedScheme`，`activeChromeEdgeColor = null`），左右下桌面留白联动 `--dock-inset-*`（默认 `24px` `--space-page-inline`，停靠 Dock 侧自动扩为「下厚/侧厚卡纸」`+12px` 使 Dock 完整落位净纸不腰斩画框，移动端底部同步联动 `+10px`），静止 `::before` 绘制 `2px` 实体墨框 + `--vivid-canvas-shadow-md` 硬影；画框内芯 100% 保留原图自然色彩并施加零毁图铜版轻调色（浅色 `contrast(1.08) saturate(1.12)`，深色 `brightness(0.78) contrast(1.10) saturate(1.10)`，深色配高调白底壁纸 `[data-backdrop-polarity="light"]` 柔和压光 `brightness(0.60) contrast(1.05) saturate(1.04)` 并柔化暗角绝不反相），纸纹与叠加植物层同步裁切于内芯；外圈留白区常驻克制透明度的**主/辅双色微错位套准十字标**（`9px` 臂长避让顶栏头像）与右下边缘微型**双滚筒试色条**，**移动端图片模式保留 `6px` 四角微缩套准标（仅隐藏试色条）**；**桌面纯画布无图无植物态新增极克制 `1px` 瑞士印样版心线框与右侧 5 刻度印刷标尺**（有图、植物场景、移动端与高对比度自动隐藏）；设置页 `.wallpaper-stage` 缩略图按比例等比装帧实现所见即所得；有图模式下首页刊头升级为实色**画廊展签卡**（`2px` 墨框 + 硬影 + 顶部 `3px` `--vivid-fill` 锚线），**被窗口遮挡时 `.hero` 与展签卡同步 `opacity: 0` 隐退零幽灵残影**。
  - **刊头、组件与零抖动精修**：清除暗色刊头日期金属渐变回归平涂油墨，日期数字收紧字距，星期与月份保持中文正常字距，刊头代码预览井保持实色底防透网；应用库缺省字母图块改为净白/深墨瓷片 + 4 款主墨/结构墨极简角标；首页搜索框采用 `.search-engine::before` 单根内缩垂直分栏墨线与静止原色图标，建议面板独立定位、细框分组。键盘选择时保留输入框连续轮廓，退出角部加粗，强调目标行与真实动作；当前导航用位置线与轻底，焦点另画；空态插画适度提升 `.ill-registration` / `.ill-calligraphy` / `.ill-hatching` 铜版墨感。
  - **零模糊与锐角工业件**：鲜明撞色与点阵像素下全站遮罩、悬浮抽屉与命令面板统一 `backdrop-filter: none`；仅用户头像保持圆形，`vivid` 收敛为 `2–4px` 锐角、`retro` 收敛为 `0px` 直边。
  - **三层印刷版式**：展示层 `--font-style-display`（`vivid`: `Space Grotesk Variable` 22K；`pebble`: 复用已分片 `Noto Serif SC 400/600`，零额外字体下载；`retro`: `Fusion Pixel 12px Proportional SC` 全站统一 `12px` 整数倍，未激活风格零网络下载）、索引层 `--font-mono` + `tabular-nums`、阅读层 `--font-sans`（0% 染色污染）。
  - **同步策略**：`visualStyle`（`standard` / `vivid` / `pebble` / `retro`）接入后端 `preferences` 表云同步（`drizzle/0059_worried_phalanx.sql`、`drizzle/0060_dizzy_sunfire.sql`），并支持按设备独立启用「仅本设备生效」开关隔离外观、壁纸、刊头与 Dock 布局。

  | 区域 | `standard`（默认） | `vivid`（鲜明撞色） | `pebble`（柔光鹅卵石） | `retro`（点阵像素） | `+ contrast="more"`（正交叠加） |
  | :--- | :--- | :--- | :--- | :--- | :--- |
  | **画布与材质** | 通透玻璃或实色中性 `#F4F4F6` / `#0B0C10` | 100% 实色无点阵版画纸 `#F5F5F3` / `#0E0F13` + 四角主/辅双色高纯度错位套准标与边缘双墨试色条 + **画廊装帧照片壁纸**（净纸天头对齐顶栏 + `2px` 实体硬框硬影 + 零毁图铜版轻调色，深色高调白底温和压光绝不反相，有图刊头升级实色展签卡）+ 植物 `multiply` 共生 | 100% 实色日光白瓷 `#ECECED` / 石墨 `#131517` + 双层自然漫射光场与 `6%` 微肌理 + **全屏无框漫射壁纸**（深色高调白底保反差去泥灰，开窗 `.hero` 隐退）+ `Noto Serif SC 400/600` 排印 + `36%` 超椭圆石托键帽 | 100% 实色点阵纸 `#F1F2F4` / OLED 纯黑 `#07080A` + 1-bit Bayer 抖动衰减带 + 4 阶防摩尔纹照片壁纸 + 无框 `RetroHomeHud` 遥测条 | 纯白 `#FFFFFF` / 纯黑 `#000000`，去模糊去装饰纹理与 HUD，保留各风格几何骨架 |
  | **AI 用户消息气泡** | `#FAFAFB` / `#1D1F28` + `1px` 细边 + `2.5px` 左竖条 | 中性纸面 + `1px` 细边 + 主墨折角 | 浅 4% / 深 5% 浅釉底 + 正文墨色 + 末端短刻记 | 纯黑白硬反色 + `1px` 锐线 + `USR` 与 `6×6px` 方形 LED（`AI` 回复无框直落主屏） | `standard` 柔和气泡，`vivid` 保留折角，`pebble` 实心，`retro` 黑白硬反色 |
  | **Dock 激活态** | 中性轻灰底 + 强调色图标 + 侧边细条 | `--vivid-fill` + 位置标记，无常驻硬影 | 素釉强调色圆石胶囊 + 物理按压行程 | 纯黑白硬反色 + `1px` 锐线 + `4×4px` 信号色 LED 点 | 高对比高亮 + 实体边框 |
  | **侧栏与列表选中态** | 纯中性底 + 粗字与中性图标 | `--accent-soft` + `3px` 位置条，键盘焦点独立 | 淡釉底和短刻记，键盘焦点独立 | 整行纯黑白硬反色 + `▸` `--retro-led-on-invert` 信号光标 | `2px` 高对比外框/强调边 |
  | **Segmented / Tabs / 控件** | 中性白/深灰滑块 + 细影 | `--vivid-fill` 滑块 + `1.5px` 硬框 | 内凹石槽轨道 + 浮凸瓷片滑块 + 模块化药丸工具台 | `1px` 凹槽 + 纯黑白硬反色滑块 + LED 芯 Switch + 分段 LED 进度条 Slider | 纯黑白硬反色（`retro`） / `--accent-hc` + `--accent-foreground`（其它） |
  | **输入框聚焦态** | 中性深灰边框 + 极浅中性微环 + `--accent` 光标 | 搜索与命令输入用连续 `2px` 轮廓与套准角，键盘选中后收角 | 轻凹输入面和 `2px` 焦点线；搜索选中建议后焦点线转到当前行 | 中性 `1px` `--retro-ink-border` 聚焦边（仅 `[aria-invalid="true"]` 亮 `--danger` 红框） | `var(--ring)` 强边框与外环 |
  | **代码块与阅读面** | 纯中性（0% 混色） | 纯中性底 + `2px` 硬框 + 辅墨语言角标 | 中性白瓷/石墨纸面 + `14px` 圆角哑光代码井 + 矿物色 `--syntax-*`（全 6 强调色 AA `>= 4.75:1`，语法色 `>= 5.55:1`） | 纯中性冷井 + 工业双墨 `--syntax-*`（全 6 强调色 AA `>= 4.5:1`）+ 紧凑语言选择框 + `0px` 像素勾选框 | 实色高对比中性 + 实体边框 |
- **组件复用建议**：常规交互控件优先复用 `web/src/components/ui/`（ui-sdk primitives）与 `web/src/components/searcher/`（语义组件），避免重复实现基础弹窗、菜单、开关或表单逻辑。
- **响应式断点**：`web/src/design-system/breakpoints.ts` 提供默认的窄/小/中/宽四档断点常量（`640` / `768` / `1024`）及指针能力媒体查询。
- **代码卫生门禁**：`pnpm run check:ui` 执行防 bug、强调色边界与移动端密度卫生检查（`undefined-css-token`、`native-destructive-confirm`、`native-form-control`、`touch-hit-visual-bloat`、`touch-font-on-non-input`、`accent-on-neutral-surface`、`accent-raw-mix`、`semantic-accent-mismatch`）。
