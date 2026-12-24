# Searcher「鲜明撞色（Vivid）」视觉风格升格实施计划

> **文档状态**：已实施并通过全量验证（M0–M6 全部核销 `Done`）
> **基线日期**：2026-12-24
> **实页基线评分**：`6.5 / 10`（Playwright Chromium 桌面 + 移动全量实页审计）
> **目标评分**：`8.9 – 9.0 / 10`（对标 Gumroad / Teenage Engineering / Poolsuite / Figma Config 印刷体系）
> **复评实测得分**：`9.0 / 10`（加权总分 `9.02`，详见 §7 与最终交付报告）

---

## 一、背景、实页检查基线与目标评分

基于当前主干的真实渲染页面（Playwright Chromium：桌面 `1440×900` + 移动 `390×844`；浅/深双主题；`blue` / `orange` / `mono` / `rose` 预设；`vivid + high-contrast` 叠加态），覆盖首页、外观浮层、命令面板、AI 工作区、文档编辑器、设置页、应用库、管理后台及设计实验室，建立以下量化基线与升格目标：

| 评估维度 | 权重 | 当前得分 | 目标得分 | 核心变化 |
| :--- | :---: | :---: | :---: | :--- |
| 1. 架构正交性与工程卫生 | 15% | **8.5** | **9.4** | `visualStyle` 接入后端 `preferences` 云同步 + 本设备独立外观与布局开关 + 修复 `pointer: coarse` 优先级击穿 |
| 2. 浅色核心页面完成度 | 20% | **7.6** | **9.1** | 3 级边框/阴影阶梯消除设置页三重嵌套黑框；补齐顶栏外观 Popover、应用库瓷片、管理后台与全站独立页 |
| 3. 深色模式鲜明度与质感 | 15% | **5.5** | **8.7** | 彻底放弃半透明灰白阴影，改用双轨硬影（常规纯黑 `#000000` 实影 + 焦点电光强调色实影）与提亮主墨色阶 |
| 4. 几何与组件全覆盖一致性 | 15% | **5.8** | **9.1** | 修复移动端 Dock「外圆内方」；除用户头像外全面收敛为 `2–4px` 锐角工业件；清除 vivid 下所有遮罩模糊残留 |
| 5. 排版张力与印刷质感 | 15% | **5.0** | **8.8** | 建立「展示标题（含 Space Grotesk 按需）× 等宽索引 × 干净正文」三层版式；首页裁切十字校准标 + 极轻纸纹 + 插画 `.ill-overprint` 孔版套印 |
| 6. 交互触感与动效闭环 | 10% | **6.0** | **8.8** | 全部可点击硬边控件统一 hover 微抬 + active `translate(2px, 2px)` 压平归零，`70–80ms` 短促机械阻尼 |
| 7. 双色撞色张力与情绪回报 | 10% | **6.5** | **8.8** | 辅墨 `--vivid-secondary` `<2%` 精准落位于 5 处高价值点睛位；命令面板降噪防裁切；窗口双墨方章页眉标识 |
| **加权总分** | **100%** | **6.5** | **8.9 – 9.0** | 从「给极简 UI 套黑框皮肤」升格为完整的孔版印刷 / 新粗野工业设计体系 |

### 实页检查已定位的 6 项根因缺陷

1. **移动端 Dock「外圆内方」击穿（最高优先级 Bug）**
   - [tokens.css](file:///home/aawei/searcher/web/src/design-system/tokens.css#L1136) 为 `[data-visual-style="vivid"]` 定义 `--shape-dock-radius: 4px`，但末尾 [tokens.css](file:///home/aawei/searcher/web/src/design-system/tokens.css#L1613) 的 `@media (pointer: coarse) { :root { --shape-dock-radius: 14px; } }` 与之同为 `(0,1,0)` 优先级，凭源码后置直接覆盖 vivid，导致移动端 Dock 外壳变 14px 大圆角、内部激活项却为 2px 直角，黑影呈圆弧错位。
2. **深色模式半透明灰影发脏、主墨偏沉**
   - [tokens.css](file:///home/aawei/searcher/web/src/design-system/tokens.css#L1177-L1201) 的暗色硬影使用 `rgb(244 244 246 / 0.28–0.34)` 半透明灰白，在 `#0E0F13` 上显得灰雾发浮；暗色 `--vivid-fill`（如 `#1E40AF`、`#9F1239`、`#115E59`）明度过沉，撞色张力显著弱于浅色。
3. **圆角/柔光残留岛屿与遮罩模糊违约**
   - 残留软圆角控件：`Switch`（纯圆胶囊）、强调色 `Swatch`（纯圆点）、AI 发送键 `↑` 与「跳到最新」按钮、Apps 应用库淡彩圆角瓷片、管理台/全局状态 Pill、命令面板 `当前` 柔灰胶囊。
   - 模糊违约：[command-palette.css](file:///home/aawei/searcher/web/src/features/command-palette/command-palette.css#L1-L10) 与 [primitives.css](file:///home/aawei/searcher/web/src/components/ui/primitives.css#L1741)（窗口内模态遮罩）、[primitives.css](file:///home/aawei/searcher/web/src/components/ui/primitives.css#L1878)（悬浮侧栏抽屉）在 vivid 下仍保留 `backdrop-filter: blur(...)`，违背「100% 实色零模糊」契约。
   - 视口裁切：命令面板底部 `/system` 键帽在列表滚动底边被裁切。
4. **描边与阴影层级失衡、模块漏配**
   - 设置页 [settings.css](file:///home/aawei/searcher/web/src/app/settings.css#L819-L845) 外层卡片与内部 4 张氛围预设卡同时叠加 `2px` 粗黑框 + 硬偏移阴影，形成「三重黑框双重硬影」；同页下方输入框与「应用」按钮却退化为薄灰细边。
   - 顶栏外观快捷 Popover 外框仅 `1px` 且无硬影，内部 Segmented 却是 `1.5px` + 硬影（内外层级倒挂）。
   - 窗口外框与主内容内岛之间保留仅距 `6px` 的双轨平行黑线，视觉紧绷。
   - 管理后台 [admin.css](file:///home/aawei/searcher/web/src/app/admin.css#L332) 仅 4 行 margin 补丁，卡片、导航选中态、刷新按钮与状态 Pill 几乎漏配。
5. **排版张力与印刷感不足**
   - 除 `<kbd>` 和计数章加粗外几乎无排版层级差异；`鲜明撞色` 预设关闭水墨节气插画后，1440px 桌面首页右侧约 60% 为纯色空白；系统插画既有的 `.ill-overprint` 孔版套印层（[illustrations.css](file:///home/aawei/searcher/web/src/components/illustrations/illustrations.css#L22)）尚未在 vivid 下激活双墨错位。
6. **持久化割裂与多设备策略缺失**
   - `visualStyle` 目前仅存客户端 `localStorage`（[state.tsx](file:///home/aawei/searcher/web/src/app/state.tsx#L112-L114)），未进入后端 `preferences` 表云同步，也缺乏面向不同设备形态（桌面/移动）的本机独立覆盖开关。

---

## 二、承诺溯源对照表

严格对照全部 4 轮讨论的用户拍板决策，零静默丢项、零静默打折：

| 来源 | 原承诺 | 计划落位（Milestone & 文件） | 状态 |
| :--- | :--- | :--- | :---: |
| Q1 | 补齐硬伤并升格为真正的印刷感设计体系（经第 4 轮加码目标升至 `8.9–9.0 / 10`） | M1–M6 全局设计 Token、组件 CSS 与实页回归 | `保留` |
| Q2 + Q10 | 暗色双轨硬影：常规面提亮卡片面 + 100% 实色亮框 + 纯黑 `#000000` 实影彻底去灰雾；焦点/激活层投射提亮电光强调色实影；同步提亮暗色 `--vivid-fill` | M1 `tokens.css` 暗色 vivid 区块；M2–M3 焦点/激活层 CSS | `保留` |
| Q3 | 除用户头像圆形外，全面收敛为 `2–4px` 锐角工业件（含 `Switch`、`Swatch`、Pill、AI 发送键/跳到底部、Apps 瓷片、修复移动端 Dock `pointer: coarse` 击穿） | M1 `tokens.css`；M2 `primitives.css`；M3 `ask-workspace.css`、`launcher.css`、`library.css`、`library-apps.css`、`apps.css`、`settings.css` | `保留` |
| Q4 + Q5 + Q9 | `visualStyle` 纳入后端 `preferences` 表并生成 Drizzle 迁移；新增仅存本机 `localStorage` 的「本设备独立外观与布局」开关（隔离纯外观项 + Dock 位置/模式 + 首页刊头折叠与显示 + 应用名称显示）；关闭时自动拉取并恢复云端配置（不反向覆盖云端） | M0 `src/shared/contracts.ts`、`src/db/schema.ts`、`drizzle/`、`src/features/preferences/`、`web/src/app/state.tsx`、`web/src/features/dock/DockProvider.tsx`、`web/src/app/AppearanceSettingsTab.tsx` | `保留` |
| Q6 | 强印刷排版层次 + 仅首页画布叠加极克制既有纸纹微肌理（复用 `web/public/textures/`，窗口阅读面 100% 纯净） | M1 `tokens.css`；M3 `wallpaper.css`、`home-masthead.css` | `保留` |
| Q7 + Q12 | 建立 3 级边框/阴影阶梯去嵌套噪音；辅墨 `--vivid-secondary` 严控 `<2%` 精准 5 处白名单（首页待办计数章、代码块语言角标、命令面板仅当前高亮行 `<kbd>`、管理后台状态印章、设置页已激活预设角标）；命令面板/全局遮罩 vivid 零模糊 + 修复底部裁切 | M1 `tokens.css`；M2 `primitives.css`、`command-palette.css`；M3 `settings.css`、`home-masthead.css`、`document-editor.css`、`ask-answer.css`；M4 `admin.css` | `保留` |
| Q8 | 全交互控件统一机械按压闭环（hover 微抬 + active `translate(2px, 2px)` 压平阴影归零）+ vivid 动效收紧至 `70–80ms` + `prefers-reduced-motion: reduce` 无位移退化 | M1 `tokens.css`；M2 `primitives.css`；M3 `dock.css`、`settings.css`、`apps.css` | `保留` |
| Q11 | 全站全组件一次收口（核心工作台 + 应用库 + 管理后台 + 顶栏 Popover / Dialog / AlertDialog / Menu / Toast / CommandPalette + 登录 `/login`、账号 `/account`、分享 `/share/*`、回收站 `/trash`、404 独立页）+ Playwright 实页回归检查 | M2–M4 全站 CSS；M6 Playwright 实页视觉复检 | `保留` |
| 加码 1 | 首页无壁纸画布叠加极克制印刷裁切十字校准标（`+`）与微点阵基准（纯 CSS 零图片体积，窗口内零干扰） | M3 `wallpaper.css` / 首页画布 | `保留` |
| 加码 2 | 窗口去「6px 双轨平行黑线」+ 激活窗口标题栏极简双墨方章页眉标识 | M3 `window-frame.css` | `保留` |
| 加码 3 | 激活既有系统插画 `.ill-overprint` 孔版双墨错位套印（空态 / 404 / 鉴权页） | M4 `illustrations.css` | `保留` |
| 加码 4 | 拉大「展示标题 × 等宽印刷索引 × 干净正文」三层版式对比（复用 Inter + Noto Serif SC + Mono） | M1 `tokens.css`；M3–M4 各页面标题/分组/索引层 | `保留` |
| 加码 5 | 引入 ~20KB Latin-only 几何粗野展示字体（如 Space Grotesk）专供 vivid 英文标题/数字，且严守 `scripts/bundle-budget.json` 首屏硬预算 | M1 按需字体加载与 `deno task check:bundle` 门禁 | `保留` |

> **说明**：全部 13 行条目状态均为 `保留`，无任何降级或移出。

---

## 三、核心设计架构规范

### 3.1 3 级边框与阴影阶梯（去噪规则）

| 层级 | Token 语义 | 边框 | 阴影（浅色） | 阴影（深色 · 双轨制） | 适用组件 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L1 静态分组容器** | `--vivid-frame-l1` | `1.5px solid var(--vivid-ink-border)` | `none` | `none` | 设置页大分组外框、管理台次级信息容器、表单分组容器、静态表格外框（根治「盒中盒中盒」） |
| **L2 交互件与独立卡片** | `--vivid-frame-l2` + `--vivid-shadow-sm/md` | `1.5px–2px solid var(--vivid-ink-border)` | `2px 2px 0 #18181B` / `4px 4px 0 #18181B` | `2px 2px 0 #000000` / `4px 4px 0 #000000`（纯黑实影去灰雾） | 主/次/危险按钮、可点预设卡、Apps 实体瓷片、代码块、Popover、Menu、Toast、非激活窗口、Dock 栏 |
| **L3 顶级激活与焦点层** | `--vivid-frame-l3` + `--vivid-shadow-accent-md/lg` | `2px solid var(--vivid-ink-border)` | `4–5px 4–5px 0 var(--accent)` | `4–5px 4–5px 0 var(--vivid-dark-shadow-accent)`（提亮电光强调色实影） | 激活窗口、命令面板、聚焦主搜索/输入框、AI 用户消息气泡、侧栏激活项 |

> **叠加正交契约**：`[data-visual-style="vivid"][data-contrast="more"]`（Layer C）继续保持 `2–4px` 锐角与 `2px` 纯黑白粗框 + 硬偏移阴影，同时切为纯白 `#FFFFFF` / 纯黑 `#000000` 画布、`7:1` `--accent-hc` 与纯黑白硬影（无灰雾）。

### 3.2 暗色模式双轨表面与 7 组提亮主墨表

暗色模式下彻底淘汰 `rgb(244 244 246 / 0.28–0.34)` 半透明边框/阴影，改用 **100% 实色中性亮框 + 分明炭黑面阶 + 纯黑实影**：

- 画布 `--background`：`#0E0F13`
- 窗口壳 / 侧栏：`#13151C`
- 常规卡片/表面 `--surface` / `--surface-solid`：`#181A22`（抬高面/浮层 `#1E212B`）
- 100% 实色主墨框 `--vivid-ink-border`：`#E4E4E7`（对 `#181A22` 对比度 **13.68:1**，对 `#0E0F13` 对比度 **15.09:1**）
- 次级分隔 `--border-subtle`：`#3F424E`（实色中性，不发灰糊）
- 次要文字 `--muted`：`#A1A1AA`（对 `#181A22` 对比度 **6.77:1**）
- 暗色常规硬影：`--vivid-shadow-sm: 2px 2px 0 #000000`、`--vivid-shadow-md: 4px 4px 0 #000000`

暗色 `--vivid-fill` / `--vivid-fill-ink` 与焦点电光影色阶草案（均已脚本实测 WCAG AA `≥ 4.5:1`）：

| 预设 | 原暗色 `--vivid-fill` | 新暗色 `--vivid-fill` | `--vivid-fill-ink` | 实测文字对比度 | 焦点电光影色（对 `#0E0F13` 对比度） |
| :--- | :--- | :--- | :--- | :---: | :--- |
| `blue` | `#1E40AF` | `#3B82F6` | `#09090B` | **5.41:1** | `#60A5FA` (**7.53:1**) |
| `teal` | `#115E59` | `#14B8A6` | `#09090B` | **7.99:1** | `#2DD4BF` (**10.29:1**) |
| `violet` | `#5B21B6` | `#8B5CF6` | `#09090B` | **4.70:1** | `#A78BFA` (**7.04:1**) |
| `orange` | `#9A3412` | `#F97316` | `#09090B` | **7.10:1** | `#FB923C` (**8.46:1**) |
| `rose` | `#9F1239` | `#FB7185` | `#09090B` | **7.39:1** | `#FB7185` (**7.12:1**) |
| `mono` | `#F4F4F5` | `#F4F4F5` | `#09090B` | **18.10:1** | `#FACC15` (无色相单墨下的瑞士印刷特例，不计入辅墨违规) |
| `wallpaper` | 写死 `--wallpaper-accent-light` / `--wallpaper-accent-foreground-light`（[tokens.css#L745-L746](file:///home/aawei/searcher/web/src/design-system/tokens.css#L745-L746)） | M1 改为 `light-dark(var(--wallpaper-accent-light), var(--wallpaper-accent-dark))` | `light-dark(var(--wallpaper-accent-foreground-light), var(--wallpaper-accent-foreground-dark))` | `>= 4.5:1` | `--wallpaper-accent-dark` |

> **实施校准备注**：M1 须同步在 [glass-contrast.test.ts](file:///home/aawei/searcher/web/src/design-system/glass-contrast.test.ts) 补齐 vivid 浅/深双主题自动化对比度断言（当前测试仅覆盖 standard 与 high-contrast，尚未覆盖 vivid）。M1/M6 实页截屏时若认为暗色某组预设用「稍深色块 + `#FFFFFF` 白字」（如 `blue: #2563EB / #FFFFFF` **5.17:1**、`violet: #7C3AED / #FFFFFF` **5.70:1**、`rose: #E11D48 / #FFFFFF` **4.70:1**）在视觉上与浅色更连贯，可在保证 `>= 4.5:1` 与 `#0E0F13` 高反差的前提下微调确认，绝不回退到原低明度暗沉色。

### 3.3 零模糊、几何收敛与移动端修复

- **零模糊强制**：在 `[data-visual-style="vivid"]` 下，显式覆盖 `.command-palette-backdrop`、`.window-frame__overlays` 各类遮罩、`.window-drawer-layer[data-variant="floating-sidebar"] .window-drawer-panel` 为 `-webkit-backdrop-filter: none; backdrop-filter: none;`，遮罩使用克制的半透明实墨底（无高斯模糊）。
- **锐角工业件收敛**：**全站仅 `.user-avatar-badge` 保留圆形**，其余全部收敛至 `2–4px`：
  - `Switch` 轨道与滑块：`border-radius: 2px`（方拨块滑轨机械开关）
  - 强调色 `Swatch`：`border-radius: 3px`（硬边印刷色票）
  - 状态 Pill / 命令面板 `当前` 标签：`border-radius: 2px` + `1.5px` 实框
  - AI 窗口发送键 `↑` 与「跳到最新」按钮：`border-radius: 2px–4px` + 硬边硬影
  - Apps 应用库与首页图标瓷片：真实渲染层位于 `web/src/components/searcher/launcher.css` 与 [tokens.css#L8](file:///home/aawei/searcher/web/src/design-system/tokens.css#L8)（`apps.css` 仅负责添加/编辑应用弹窗与 AI 图标候选框）。在 vivid 下通过 `tokens.css` 统一收敛 `--radius-launcher-ratio: 0.08`（使 44px 瓷片落到 ~3.5px、24px Dock 图标落到 ~2px），并重写 `--icon-plate-bg` / `--icon-plate-edge` / `--icon-plate-shadow` 为无渐变、无柔影的硬框硬影实体瓷片，同时在 `launcher.css`、`library.css`、`library-apps.css`、`apps.css` 联动收口。
  - 移动端 Dock：`@media (pointer: coarse)` 规则改为 `:root:not([data-visual-style="vivid"])` 或在 `[data-visual-style="vivid"]` 块内加同级 `@media (pointer: coarse)` 显式锁定 `--shape-dock-radius: 4px`，彻底根治「外圆内方」。

### 3.4 三层印刷版式 + Space Grotesk 按需加载策略

| 版式层 | 字体与 Token | 样式特征 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **展示层** | `--font-vivid-display: "Space Grotesk", var(--font-serif), var(--font-sans)`（standard 下回退既有字体） | `font-weight: 700`、`letter-spacing: -0.025em`、紧致行高 | vivid 首页大数字/刊头、窗口/页面主标题、管理台大指标数字、空态标题 |
| **索引层** | `--font-mono` + `font-variant-numeric: tabular-nums` | `font-weight: 700`、`letter-spacing: 0.03em`、小字号高对比 | 分组标题、待办/列表编号（`01 /`）、计数章、快捷键 `<kbd>`、状态印章、代码块语言角标 |
| **阅读层** | `--font-sans`（Inter Variable + 系统中文） | 常规字重与舒适行高，0% 染色污染 | 文档编辑器正文、AI 助手回复、设置说明、长列表主文案 |

**Space Grotesk 按需加载与预算合规方案**：
- 在 `deno.jsonc` 引入 `@fontsource-variable/space-grotesk`（或等价精简 Latin WOFF2，目标 `18–22KB`）；
- 对接 [vite.config.ts](file:///home/aawei/searcher/web/vite.config.ts) 既有 `woff2OnlyFontsPlugin()`，参照 Inter Variable 做同等 **Latin-only** 裁剪（剔除 `latin-ext`、`vietnamese` 与 `.woff` 回退，保留单 Latin WOFF2 切片与归一化 `unicode-range`）；
- **严禁进入默认 standard 模式首屏关键请求**：仅在 `[data-visual-style="vivid"]` 规则里引用 `font-family: "Space Grotesk"`（浏览器不会下载未被匹配元素的字体），且不向 `index.html` 添加 `<link rel="preload">`；
- 使用 `font-display: swap`，并在 M1 后立即运行 `deno task check:bundle` 验证 [bundle-budget.json](file:///home/aawei/searcher/scripts/bundle-budget.json) 初始静态 JS 图谱与全项阈值未超限（`maxInitialRawBytes: 967680`、`maxInitialGzipBytes: 319488`、`maxInitialRequests: 12`、`maxEntryChunkGzipBytes: 140000`）。

### 3.5 辅墨 `--vivid-secondary` 精准 5 处白名单（严控 `<2%`）

1. **首页待办计数章**（`.home-masthead__section-count`）
2. **代码块语言角标**（AI 代码块 + 文档编辑器语言选择框）
3. **命令面板仅当前高亮行 `<kbd>`**（未高亮行回退白底/深灰底 + `1.5px` 硬框，彻底解决 7 个橙色块扎堆抢戏）
4. **管理后台状态印章**（如 `开放注册` / 关键策略状态印章，非语义告警仍遵循 L0–L4 不与 `--success`/`--warning`/`--danger` 混配规则）
5. **设置页已激活氛围预设角标**（当前命中预设的小号印刷角标）

> 严守 `deno task check:ui` 三条强调色守卫（`accent-on-neutral-surface`、`accent-raw-mix`、`semantic-accent-mismatch`）：所有 `--accent` 派生色阶集中于 `tokens.css`，业务 CSS 禁止手写 `color-mix(..., var(--accent) ...)`，L0 纯中性面（外壳/代码块背景/次级 chip）保持 0% 强调色混入。

### 3.6 首页画布氛围、窗口页眉与系统插画套印

- **首页无壁纸画布（仅 vivid 且无自定义壁纸/未开植物插画时）**：
  - 叠加极克制的既有中性纸纹（复用 `web/public/textures/xuan-paper-light.webp` / `silk-grain-dark.webp`，不新增图片资源，窗口内部阅读面 100% 纯净实底）；
  - 使用纯 CSS 线性/径向渐变绘制**孔版裁切十字校准标（`+`）**与极淡微点阵基准（低透明度，不干扰搜索框与刊头文字阅读）。
- **窗口结构减重 + 双墨方章页眉**：
  - vivid 下消除窗口外框与主内容内岛之间仅 `6px` 的双轨平行黑线（改为干净的单层 `1.5px` 分区线，同时保留 `1px border + box-shadow` 等价外框策略以确保笔记窗口 **958px** 侧栏响应式断点不回退）；
  - 激活窗口标题栏左侧加极简**双墨方章**标识（如小号强调色实心方块 + 等宽粗体标题字重），非激活窗口退化为中性空心/弱化态。
- **系统插画 `.ill-overprint` 孔版双墨错位套印**：
  - 源码中 [botanical.tsx#L84,L219-L229](file:///home/aawei/searcher/web/src/components/illustrations/botanical.tsx#L84) 的 `<g className="ill-overprint" transform={`translate(${dx} ${dy})`}>` 已带 SVG `transform` 属性，且子 `<path>` 声明了行内 `fill="var(--accent-soft)" fillOpacity="0.72"` 与 `fill="var(--accent)" fillOpacity="0.22"`——**禁止**直接在 `<g>` 上写 CSS `transform: translate(...)`（会覆盖原有 `(dx, dy)`）或只在 `<g>` 上设 `fill`（无法覆盖子图形行内属性）；
  - 修正方案：在 `[data-visual-style="vivid"]:not([data-contrast="more"]) .system-illustration .ill-overprint` 使用独立 CSS 属性 `translate: 2px 1.5px;` 与原有 SVG `transform` 叠加（或在 `<g>` 统一显式 `transform: translate(4.5px, 3px)`），并直接匹配 `.ill-overprint > :is(path, rect, circle, ellipse, polygon)` 覆盖 `fill`（主/辅墨双色套印）与 `fill-opacity`，同时核查各插画 SVG `viewBox` 无裁切；`data-contrast="more"` 与 `forced-colors: active` 保持隐藏。

### 3.7 机械触感与动效契约

- 新增 vivid 动效 Token：`--vivid-motion-press: 75ms`；
- **触屏防护**：所有 `:hover` 微抬位移严格包裹在 `@media (hover: hover)` 内，防止触屏设备点击后黏滞；
- **按控件密度分两类处理**：
  - **独立控件**（`.button--primary`、`.button--secondary`、`.button--danger`、`.settings-preset-card`、`.dock-item`、`.launcher-tile` 应用实体瓷片）：`@media (hover: hover)` 下轻微抬起 `translate(-1px, -1px)` + 硬影放大 1px（或加深）；`:active:not(:disabled)` 压平归零 `translate(2px, 2px)` + `box-shadow: none`；父容器须留足 `>= 4px` 内边距防硬影裁切；
  - **横/纵向密排控件**（Segmented 内部选项、编辑器格式工具栏按钮、侧栏列表行）：**禁止** `:hover` 位移（避免相邻 `1.5–2px` 描边互相覆盖或被 `overflow: hidden` 裁切），改为纯色阶 / 实框对比反馈与克制按压感；
- `@media (prefers-reduced-motion: reduce)` 下强制 `transform: none; transition: none;`，严守无障碍底线。

---

## 四、数据层与「本设备独立外观与布局」同步架构

### 4.1 `visualStyle` 云端持久化

1. **`src/shared/contracts.ts`**：
   - 新增 `VISUAL_STYLE_IDS = ["standard", "vivid"] as const`、`export type VisualStyle = (typeof VISUAL_STYLE_IDS)[number]`、`DEFAULT_VISUAL_STYLE = "standard"`、`normalizeVisualStyle(raw)`；
   - 同步扩展 `PreferencesDto`、`UpdatePreferencesDto`、`RegistrationInitialPreferences`。
2. **`src/db/schema.ts` + `drizzle/`**：
   - 在 `preferences` 表增加列：`visualStyle: text("visual_style", { enum: VISUAL_STYLE_IDS }).notNull().default("standard")` 与 `check("preferences_visual_style_check", sql\`${t.visualStyle} in ('standard','vivid')\`)`；
   - 执行 `deno task db:generate` 生成并提交 `drizzle/` 迁移文件；
   - 同步校验 `src/db/migrate.ts` 兼容既有数据库升级（历史行自动默认 `'standard'`）。
3. **`src/features/preferences/service.ts` & `preferences.route.ts`**：
   - 默认值、`toDto`、更新校验（valibot schema）透传 `visualStyle`；
   - 在 `src/features/preferences/preferences.test.ts` 补充读写、默认值与非法值拒绝测试。

### 4.2 「本设备独立外观与布局」开关（`deviceLocalAppearanceOverride`）

- **存储位置**：按 owner 隔离仅存本机 `localStorage`（如 `appearance:device-override:<userId|anonymous>`），默认 `false`，**永不上传后端**。
- **字段边界（严格区分隔离项与云同步功能项）**：

| 分类 | 归属模块 | 具体字段 | 开启本机独立时 | 关闭本机独立时 |
| :--- | :--- | :--- | :--- | :--- |
| **纯外观项（隔离）** | `state.tsx` | `theme`、`accent`、`visualStyle`、`glassIntensity`、`tabIcon`、`wallpaper`、`darkWallpaperMode`、`darkWallpaper`、`botanicalScene`、`wallpaperPresentations` | 仅写本地 IndexedDB + 首帧 `localStorage`；不发 `PATCH`；拉取云端时跳过覆盖 | 清除覆盖标志，立即 `GET /api/preferences` 并回填云端值覆盖本机（绝不反向覆盖云端） |
| **设备形态布局（隔离）** | `state.tsx` | `showHomeDate`、`showHomeTime`、`showHomeContinue`、`homeMastheadCollapsed`、`showAppLabels` | 同上 | 同上 |
| **Dock 布局（隔离）** | `DockProvider.tsx` | `dock`（停靠边、自动隐藏、悬浮球、系统入口等全部 Dock 配置） | 同上（读/写本机独立缓存，跳过 `/api/preferences` 中 `dock` 同步） | 同上（恢复云端 `dock` 配置） |
| **功能项（始终云同步）** | `state.tsx` / 其他 | `defaultEngine`、`searchTarget`、`searchHistoryEnabled`、`aiGenerationDefaults` | 仍正常随云端拉取与回写 | 正常云同步 |

- **UI 入口与文案**：在 `web/src/app/AppearanceSettingsTab.tsx`（设置 > 外观顶部或独立同步行）提供清晰开关「仅本设备生效（不同步外观与布局）」：
  - 关闭态简明说明：当前与云端同步；开启后外观、壁纸、刊头与任务栏布局仅保存在本机。
  - 开启态简明说明：本设备独立生效中；关闭将拉取并恢复云端配置。
  - （匿名访客态禁用或隐藏云同步说明，避免产生无效心智负担。）
- **跨组件状态协同与防竞态（`state.tsx` ↔ `DockProvider.tsx`）**：
  - [DockProvider.tsx#L210-L390](file:///home/aawei/searcher/web/src/features/dock/DockProvider.tsx#L210-L390) 独立读写 `/api/preferences`、维护独立 `"dock-prefs"` 快照，并监听窗口 `focus` 每 30 秒自动执行 `runRefresh(true)`；
  - 将 `deviceLocalAppearanceOverride` 与 `setDeviceLocalAppearanceOverride(enabled)` 提升为 `AppearanceState`（`AppearanceContext`）的一等响应式状态，`DockProvider` 直接消费该状态：
    - **开启时**：`runRefresh`（含窗口 `focus` 自动刷新）跳过服务端 `prefs.dock` 覆写；`mutatePreferences` 仅写本地 `"dock-prefs"` 快照而不发 `PATCH /api/preferences`；
    - **关闭时**：`state.tsx` 先清空未发出的本地外观 `pending` 队列再触发单次 `GET /api/preferences` 覆盖本机外观状态、IndexedDB 与首帧快照，同时通知/触发 `DockProvider` 强制拉取云端 `dock` 并覆盖本地 `"dock-prefs"`，确保旧本地值绝不竞态回写或污染云端。
  - 复用 `web/src/app/appearance-sync.ts` 队列结构，补充对应单测验证「开启不发 PATCH」「开启后拉取云端/focus 刷新不覆盖本机与 Dock」「关闭恢复云端且不回写旧值」「功能项照常同步」「Dock 隔离与恢复」。

---

## 五、分阶段实施路线图（M0 – M6 小步闭环）

| 阶段 | 核心交付 | 涉及主要文件 | 阶段验证命令 |
| :--- | :--- | :--- | :--- |
| **M0：契约与存储双轨** | `visualStyle` 云端持久化 + Drizzle 迁移 + 本设备独立外观与布局开关（协同 `state.tsx` 与 `DockProvider.tsx`）+ 设置页开关 UI | `src/shared/contracts.ts`、`src/db/schema.ts`、`drizzle/*`、`src/features/preferences/*`、`web/src/app/appearance-first-frame.ts`、`web/src/app/state.tsx`、`web/src/features/dock/DockProvider.tsx`、`web/src/app/AppearanceSettingsTab.tsx` + 对应单测 | `deno test -A src/features/preferences/ web/src/app/state.test.ts web/src/app/appearance-first-frame.test.ts` |
| **M1：Token 重塑与硬伤根治** | 暗色双轨硬影 & 主墨提亮（含修复 `wallpaper` 暗色写死 `-light` 与 `glass-contrast.test.ts` vivid 断言）；L1/L2/L3 边框/阴影 Token；`--vivid-motion-press: 75ms`；修复 `@media (pointer: coarse)` 击穿移动端 Dock；对接 `woff2OnlyFontsPlugin` 接入 Latin-only `Space Grotesk` 按需字体 | `deno.jsonc`、`web/src/design-system/tokens.css`、`web/vite.config.ts`、`web/src/design-system/glass-contrast.test.ts`、`scripts/bundle-budget.json`（只读校验） | `deno task check:ui && deno task check:bundle && deno test -A web/src/design-system/` |
| **M2：通用原语与浮层收敛** | `Switch` / `Swatch` / 次级与危险按钮 / `Checkbox` / `Select` / `Popover` / `Dialog` / `AlertDialog` / `Menu` / `Toast` 全面锐角化 + 统一机械按压（区分独立/密排，`@media (hover: hover)` 防触屏黏滞）+ 去模糊；`command-palette.css` 零模糊 + 仅高亮行辅墨 `<kbd>` + 防底部裁切 + `当前` 印章化；顶栏外观 Popover 外框硬影修复 | `web/src/components/ui/primitives.css`、`web/src/features/command-palette/command-palette.css`、`web/src/components/searcher/semantic.css`、`web/src/components/searcher/AppearancePickerBody.tsx`（仅样式类必要时） | `deno task check:ui && deno test -A web/src/components/searcher/` |
| **M3：核心工作台与标志性升格** | 首页无壁纸画布裁切十字校准标 + 微点阵 + 既有纸纹轻叠 + 刊头三层版式；窗口去 6px 双轨黑线 + 激活窗口双墨方章页眉；AI 发送键/跳到底部锐角化 + 暗色电光影；文档编辑器与侧栏适配；设置页去三重嵌套黑框 + 激活预设辅墨角标；`--radius-launcher-ratio` / `--icon-plate-*` 与瓷片实体化 + 机械按压 | `web/src/components/wallpaper/wallpaper.css`、`web/src/features/home-masthead/home-masthead.css`、`web/src/components/searcher/search.css`、`web/src/features/windowing/window-frame.css`、`web/src/features/dock/dock.css`、`web/src/features/ask/ask-workspace.css`、`web/src/features/ask/ask-answer.css`、`web/src/features/documents/document-editor.css`、`web/src/features/workspace/documents-workspace.css`、`web/src/app/settings.css`、`web/src/components/searcher/launcher.css`、`web/src/features/library/library.css`、`web/src/features/library/library-apps.css`、`web/src/components/searcher/apps.css` | `deno task check:ui && deno task build` |
| **M4：插画套印与全站独立页收口** | 激活 `.ill-overprint` 孔版双墨错位套印（叠加 `translate` + 覆盖子图形行内 `fill`/`fill-opacity`）；管理后台完整适配（侧栏/卡片/刷新键/辅墨状态印章）；登录（`.auth-panel` 2px 实框 + 强调色大硬影）、账号、分享、回收站、404 页统一收口 | `web/src/components/illustrations/illustrations.css`、`web/src/app/admin.css`、`web/src/features/admin/admin-ops.css`、`web/src/features/admin/admin-users-audit.css`、`web/src/app/auth.css`、`web/src/app/account.css`、`web/src/app/trash.css`、`web/src/features/share/SharePage.tsx` | `deno task check:ui && deno task lint && deno task test` |
| **M5：文档与全套自动化门禁** | 更新 `docs/design/VISUAL_LANGUAGE.md` 同步最新 Token、L1–L3 阶梯、暗色双轨硬影、5 处辅墨白名单与三层版式；全套门禁通过（E2E 首次本地 `--timeout 5000`） | `docs/design/VISUAL_LANGUAGE.md`、`CHANGELOG.md`（仅 `## [Unreleased]` 外部可观察变化） | `deno task lint && deno task check:arch && deno task check:ui && deno task check:agents && deno task check:e2e && deno task check:bundle && deno task test && deno task build` |
| **M6：Playwright 实页复检与复评** | 桌面 `1440×900` + 移动 `390×844` × 浅/深/高对比 × 首页/外观浮层/命令面板/AI/文档/设置/应用库/管理后台/登录/回收站/404 全量截屏，检查零溢边、零阴影裁切、移动端 Dock 方角、命令面板零模糊与不裁切，按 7 维度二次打分核销 | Playwright 临时审查脚本（存 scratch 目录，不污染仓库） | 实页截图人工/视觉逐张复核 + 核销表填写 |

---

## 六、风险与护栏

1. **首屏 Bundle 硬预算**：`Space Grotesk`（Latin-only）必须通过按需规则加载，不得进入默认 standard 首屏请求或突破 [bundle-budget.json](file:///home/aawei/searcher/scripts/bundle-budget.json)（`maxInitialRawBytes: 967680`、`maxInitialGzipBytes: 319488`、`maxInitialRequests: 12`、`maxEntryChunkGzipBytes: 140000`）；一旦突破立即上报决策，严禁事后修改预算圆场。
2. **958px 笔记窗口侧栏断点保真**：去除窗口外框与内岛 `6px` 双轨平行黑线时，不得破坏既有笔记窗口 `958px` 响应式侧栏断点（沿用 `1px border + box-shadow` 等价外框或实测 `web/e2e/desktop-windows.test.ts`）。
3. **无障碍底线不退让**：浅/深模式下正文对比度 `≥ 4.5:1`，`vivid + high-contrast` 保持 AAA `7:1` 与纯黑白硬影；键盘 `:focus-visible` 轮廓清晰；`prefers-reduced-motion: reduce` 禁用全部机械按压位移与过渡；`forced-colors: active` 退化纯净系统色并隐藏 `.ill-overprint` 套印层。
4. **`check:ui` 零违规**：不在业务 CSS 中新增 `color-mix(..., var(--accent) ...)`（防 `accent-raw-mix`）；不将强调色写入 L0 纯中性面（防 `accent-on-neutral-surface`）；不混用 `--accent` 与语义告警色（防 `semantic-accent-mismatch`）。
5. **移动端触控热区契约不回潮**：遵循 [VISUAL_LANGUAGE.md](file:///home/aawei/searcher/docs/design/VISUAL_LANGUAGE.md) 分级热区规则，仅通过 `::after` 隐形热区满足 44px，不通过放大视觉尺寸造成肿大。
6. **数据迁移与多端安全**：新增 `visual_style` 列须提供默认值 `'standard'` 并兼容既有 SQLite 数据；关闭本设备独立开关时必须先丢弃本机未提交的外观 `pending` 队列再拉取云端（并同步通知 `DockProvider` 强制拉取云端 `dock`），严禁反向覆盖用户其他设备的云端偏好。
7. **插画 SVG 叠加与密排 hover 防裁切**：`.ill-overprint` 必须用独立 CSS `translate` 叠加而非覆写 SVG `transform`，并直接覆盖子图形行内 `fill`/`fill-opacity`（同时核查 `viewBox` 无裁切）；独立硬边控件的 hover 微抬须限定在 `@media (hover: hover)` 且父容器留足 `>= 4px` 边距，密排控件（Segmented/工具栏/列表行）禁止 hover 位移以免描边重叠或被裁边。

---

## 七、交付核销清单模板（执行收口时逐项核销）

> 遵循仓库完成宣告硬门禁：任一条目为 `Partial`、`Todo` 或未实测时，严禁宣称阶段或整体完成，须将缺口置顶列出。

| 条目 | 状态 (`Done`/`Partial`/`Todo`) | 改动定位 | 实测证据 |
| :--- | :---: | :--- | :--- |
| M0-1：`visualStyle` 接入 `preferences` Schema、迁移与 API 契约 | `Done` | `src/shared/contracts.ts`、`src/db/schema.ts`、`drizzle/0058_wet_wendell_rand.sql`、`drizzle/meta/{0058_snapshot.json,_journal.json}`、`src/features/preferences/{service.ts,preferences.route.ts,preferences.test.ts}`、`src/features/auth/{auth.route.ts,service.ts,auth.test.ts}`、`src/db/blob-migrator.test.ts` | `0058` 迁移除误引用外改为字面量 `'standard'` SELECT + CHECK 约束；`deno task test` 全量 `1291 passed (50 steps) \| 0 failed` |
| M0-2：「本设备独立外观与布局」开关（含 Dock 隔离 & 关时恢复云端） | `Done` | `web/src/app/{appearance-first-frame.ts,state.tsx,state.test.ts,AppearanceSettingsTab.tsx}`、`web/src/features/dock/{DockProvider.tsx,dock-provider.test.tsx}` | 仅存 `localStorage` `appearance:device-override:<userId\|anonymous>`；开启隔离外观/壁纸选用与新上传/刊头/应用标签与 Dock 偏好不发 PATCH，关闭清未发外观队列并带 `startRevision` 乐观守卫强制拉取云端与 Dock；独立审查与 `deno task test`（`1291 passed`）均通过 |
| M1-1：暗色双轨硬影 + 7 组提亮主墨（对比度 `≥4.5:1`） | `Done` | `web/src/design-system/{tokens.css,glass-contrast.test.ts}` | 常规纯黑 `#000000` 实影 + 焦点电光影（`mono` `#FACC15` 特例）；`wallpaper` 修复 `light-dark(...)`；扩展 `glass-contrast.test.ts` 覆盖 7 预设浅/深 AA、暗影图形 `≥3:1`、辅墨 AA 及 vivid+HC AAA `7:1`（`13 passed \| 0 failed`） |
| M1-2：修复 `@media (pointer: coarse)` 移动端 Dock 外圆内方 | `Done` | `web/src/design-system/tokens.css` | 14px 限定 `:root:not([data-visual-style="vivid"])`，vivid 锁定 `4px/2px`；Playwright 390×844 实测 `{"barRadius":"4px","activeRadius":"2px","overflowX":false}` |
| M1-3：3 级边框/阴影 Token + `Space Grotesk` 按需加载（过 `check:bundle`） | `Done` | `deno.jsonc`、`deno.lock`、`web/vite.config.ts`、`web/src/main.tsx`、`web/src/design-system/tokens.css` | Latin-only `22K` woff2 无 preload；Playwright 实测 standard 请求 `0`、vivid 请求 `1`；`check:bundle` PASS（Initial Raw `931.91 KiB <= 945.00 KiB`、Initial Gzip `307.32 KiB <= 312.00 KiB`、5 chunks / 5 HTML tags） |
| M2-1：全原语锐角收敛（除用户头像圆形）+ 机械按压 `75ms` + `reduced-motion` | `Done` | `web/src/components/ui/primitives.css`、`web/src/styles/global.css`、`web/src/components/searcher/semantic.css`、`web/src/features/dock/dock.css`、`web/src/components/searcher/search.css`、`web/src/features/home-masthead/home-masthead.css` | Switch/Swatch/Badge/Tooltip/Select/按钮/移动端 `待办 v` 与 `^ 收起` 锐角收敛，头像保圆；`--vivid-motion-press: 75ms` + `@media (hover: hover)` + `prefers-reduced-motion` 归零；`check:ui` 420 文件 0 违规 |
| M2-2：命令面板/全局遮罩零模糊 + 仅高亮行辅墨 `<kbd>` + 防底边裁切 + 外观 Popover 描边硬影 | `Done` | `web/src/features/command-palette/command-palette.css`、`web/src/components/ui/primitives.css`、`web/src/components/searcher/semantic.css` | 实测 `command-palette` `backdropFilter: "none"`、`panelBottom: 809.63` / 可滚动列表总底 `1017.56`（由 `.dialog-panel[data-placement="top"]` `--dialog-max-height: 720px` 驱动滚动）；默认键帽中性，仅高亮行辅墨；外观 Popover 硬边硬影实页通过 |
| M3-1：首页裁切十字校准标 + 微点阵 + 既有纸纹 + 三层版式 | `Done` | `web/src/components/wallpaper/wallpaper.css`、`web/src/features/home-masthead/home-masthead.css` | 修复 `background` 简写缺位位置后实测浅色 `xuan-paper-light.webp`（`opacity: 0.045`）与深色 `silk-grain-dark.webp`（`opacity: 0.035`）均 HTTP 200 加载；裁切十字标收至 `inset: 6px`（9px 臂）避开顶栏与 Dock；vivid 规则包裹 `@media (forced-colors: none)` |
| M3-2：窗口去 6px 双轨黑线（保 958px 断点）+ 激活窗口双墨方章页眉 | `Done` | `web/src/features/windowing/window-frame.css`、`web/src/features/workspace/documents-workspace.css`、`web/src/features/ask/ask-workspace.css`、`web/src/app/settings.css` | 修复笔记窗口 `.documents-layout:not([data-drawer])` 选择器后实测 `notes-editor-pane` `{"marginRight":"0px","borderRightWidth":"0px","borderLeftWidth":"1px","borderRadius":"0px"}`，07/07b 截图双轨线消失；标题去除 `inline-flex` 保留省略号截断；`E2E_TIMEOUT_MS=5000 deno test -A web/e2e/desktop-windows.test.ts web/e2e/dock.test.ts` `2 passed (55 steps) \| 0 failed` |
| M3-3：AI / 文档 / 设置（去三重黑框 + 激活预设角标） / 应用库瓷片实体化 | `Done` | `web/src/features/ask/ask-workspace.css`、`web/src/features/documents/document-editor.css`、`web/src/app/settings.css`、`web/src/components/searcher/{launcher.css,apps.css}`、`web/src/features/library/library-apps.css` | 修复 `.ask-header__right` 优先级后实测 `{"radius":"2px","blur":"none"}`；`.settings-shortcut-keycap` 撤出 `--vivid-secondary` 严守 5 处 UI 白名单；设置页 `鲜明撞色` 激活卡实测 `ariaPressed: "true"`、`::after` `"当前"` `overflow: "visible"`（06c/06d 无裁切） |
| M4-1：系统插画 `.ill-overprint` 孔版双墨错位套印 | `Done` | `web/src/components/illustrations/illustrations.css` | 独立 `translate: 2px 1.5px` + 首子图形辅墨 `0.72` / 其余主墨 `0.36`；回收站 `15/15b` 与 404 `10/10b` 截图双墨错位与校准十字框清晰无裁切 |
| M4-2：管理后台 + 登录/账号/分享/回收站/404 独立页收口 | `Done` | `web/src/app/{admin.css,auth.css,account.css,trash.css}`、`web/src/features/admin/{admin-ops.css,admin-users-audit.css}` | 修复 `.admin-nav` `--indicator-shadow` 后 `09/09b` 激活 `概览` 显示 1.5px 实框 + 电光硬影；`11/12` 登录、`15/15b` 回收站、`10/10b` 404 实页核验通过；`SharePage` 复用 `PageShell`/`LoadingState` 自动继承 |
| M5-1：更新 `VISUAL_LANGUAGE.md` 与 `CHANGELOG.md` + 全套自动化门禁全绿 | `Done` | `docs/design/VISUAL_LANGUAGE.md`、`CHANGELOG.md` | 最终文件树单次顺序执行：`lint`（778 文件 0 问题）、`check:arch`（656 文件 0 违规）、`check:ui`（420 文件 0 违规）、`check:agents` PASS、`check:e2e` PASS（30 文件）、`check:bundle` PASS、`deno task test`（`1291 passed (50 steps) \| 0 failed`）、E2E `desktop-windows.test.ts` + `dock.test.ts`（`2 passed (55 steps) \| 0 failed`） |
| M6-1：Playwright 桌面/移动全矩阵实页复检与二次评分（目标 `8.8+ / 10`） | `Done` | scratch `inspect_vivid_m6.ts` 与 `shots_after/`（不入库） | 桌面 `1440×900` + 移动 `390×844` × 浅/深/高对比 × 首页/外观浮层/命令面板/AI/文档/设置（含激活预设）/应用库/管理后台/登录/回收站/404 复检通过；二次加权评分 **`9.0 / 10`**（`9.02`，达标 `8.9–9.0`） |
