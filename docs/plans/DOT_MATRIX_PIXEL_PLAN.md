# Searcher「点阵像素（`retro` V5 · Nothing Dot-Matrix）」设计与实施计划

> **文档状态**：已完成（M0–M5 全量落地，独立只读审查 P0/P1/P2 问题清零，全量自动化门禁与双轮 Playwright 双端实屏验收 9.5 / 10 通过）
> **基线日期**：2026-12-25
> **美学锚点**：**极致克制 Nothing 点阵壳层 × 全站 100% 像素字 × 万黑一点红**——彻底摒弃 V4+ 的晴空糖果蓝、9-slice 10px 阶梯厚框、3–4px 积木底座与红黄青三色灯，在保留 100% 像素血统与全站像素字的前提下，跃迁为当代先锋高反差黑白点阵仪器语言。
> **实屏验收目标**：Playwright 桌面 `1440×900 @2x` + 移动 `390×844 @2x`（浅 / 深 / 高对比 / 叠窗透底 / 四象限同屏对比），**实屏综合分 `≥ 9.2 / 10`**；严守 [bundle-budget.json](file:///home/aawei/searcher/scripts/bundle-budget.json) 首包预算（当前实测基线：`Initial Raw 972.80 / 1000.00 KiB`、`Initial Gzip 320.48 / 330.00 KiB`（余量 `9.52 KiB`）、`Initial JS Requests 5 / 12`）。

---

> [!IMPORTANT]
> **置顶显式确认（计划保真硬门禁）**
> 本计划经工程核实与像素防退化审核后，对原 `/grill-me` 共识作出 **2 处透明调整/升格**，严禁静默改动，请审阅确认：
> 1. **调整项 1（Q5 · `Doto Variable` 小字号防糊分工）**：实查 Google Fonts `Doto Variable` 基于 `6×10` 离散点阵网格构建，在 `10px–12px` 小字号下相邻圆点会粘连发糊、可读性急剧下降。因此**仍引入 `@fontsource-variable/doto` 替换 `@fontsource/silkscreen`（零多余字体保留）**，但将 `Doto Variable` 严格限定用于 **`≥ 18px` 大号展示数字与品牌标**（首页刊头巨字日期 `.home-masthead__day`、独立大时钟、顶栏品牌 `s.`、Auth 品牌标、管理台 KPI 大数字；大字用 `ROND: 100, wght: 700` 显圆点 LED 感，中等 `18–24px` 标用 `ROND: 0, wght: 700` 保锐利）；所有 **`10px–12px` 微小拉丁/数字标**（`<kbd>`、底角 HUD 遥测、`USR` / `AI` 终端铭牌、代码块语言标、小徽章）改为直接走 **`Fusion Pixel 12px Proportional SC`**（锁 `12px` 整数倍），确保 100% 锐利可读。
> 2. **升格项 2（Q7 · 纯平 `1px` 防退化与多窗叠放防粘连加固）**：① 原生 CSS `border-style: dotted` 在不同浏览器常渲染为发虚圆点或拉长椭圆，升格为精确 **`2px` 像素方块重复渐变点阵分隔线**（`repeating-linear-gradient`）；② Searcher 支持多窗口叠放，纯平零投影会导致上下同色窗口边界融化，升格为**激活态 L3 窗口 / 命令面板 / 弹窗加「`1px` 反差外缘 + `4px` 极轻 1-bit Bayer 像素抖动叠影」**（零高斯模糊 ≠ `standard`，零实心厚斜块 ≠ `vivid`，零积木厚底 ≠ V4+），同时补足激活顶栏 `4×4px` 极轻点阵微纹带与 `2×2` 像素抖动 hover 反馈。

---

## 一、像素风格防退化专项体检（6 项风险与硬性加固矩阵）

> 结论：按原访谈方案直接“去厚框、去糖果色”确实存在在窗口内退化为“普通方角黑白线框图”的风险；落实以下 **6 项硬性加固**后，像素血统不仅不退化，反而从“玩具掌机”进化为更纯粹的“当代点阵精密仪器”。

| # | 潜在退化 / 瑕疵风险 | 根因诊断 | 硬性工程加固措施 | 落位 |
| :-: | :--- | :--- | :--- | :--- |
| 1 | 打开窗口遮住首页点阵底纸后，“纯平 `1px` 黑白框”退化成普通极简线框图 | 像素载体过度依赖首页背景，窗口内部缺少原生点阵质感 | ① 激活窗口标题栏叠极克制 `4×4px` 单像素点阵微纹带 + 左侧单枚 `6×6px` 像素信号 LED（非激活退隐）；② 所有内部分隔线改用精确 `2px` 像素方块点阵虚线（禁用原生模糊 `dotted`）；③ 按钮 / 列表 / 卡片 hover 叠极轻 `2×2` 像素抖动底纹（浅色 `4.5%` 黑、深色 `6%` 白）+ `steps(2, end)` 瞬切 | M0 `retro.css`；M3 `window-frame.css`、`primitives.css`；M4 各业务 CSS |
| 2 | 多窗叠放时纯平零投影造成上下窗口粘连 | 零阴影 + 相同纯白 / 石墨面板底色，重叠接缝难以辨认 | 激活态 L3 窗口 / 命令面板 / 弹窗采用 `1px` 反差隔离缘 + 极克制 `4px` 1-bit Bayer 像素抖动叠影（**严禁 `clip-path`**，保护 `.window-frame` 八方向缩放手柄）；实屏必过 [UI_CHECKLIST.md](file:///home/aawei/searcher/docs/design/UI_CHECKLIST.md) 叠窗透底自检 | M3 `window-frame.css`、`command-palette.css`、`primitives.css` |
| 3 | `Doto Variable` 在 `10px–12px` 字号下点阵糊成点渣 | `6×10` 网格字体属于纯展示字，小字号相邻圆点粘连失真 | 实行双轨数字字族分工：`--font-retro-dot-display`（`Doto Variable`）仅限 **`≥ 18px`** 大号数字/品牌；`10–12px` 小号拉丁标牌全走 `Fusion Pixel 12px`（详见置顶调整项 1） | M0 `retro.css`、`vite.config.ts`；M1–M4 全部 CSS |
| 4 | 基础控件去掉凹凸 Bevel 后退化成普通方角控件 | 缺少离散像素结构与仪器触感标识 | 赋予点阵仪器微结构：Switch 矩形轨 + 方形硬核拨块 + 开启态内嵌 `4×4px` 信号红 LED 像素芯；Slider 轨道内嵌 `2px` 步进像素刻度齿 + 信号色已填充段 + 方形 `1px` 精密推子；Checkbox 纯黑白硬反色 + `crispEdges` 像素勾选图案（替代平滑描边动画）；`Loader2` / AI 思考脉冲 / 流式光标统一改点阵步进动效（4 格点阵步进加载、3 格信号方块思考脉冲、信号色实心方块光标 `steps(2)` 闪烁） | M2 动效与图标；M3 `primitives.css`；M4 `ask-workspace.css`、`admin.css` |
| 5 | 深色 OLED（`#07080A`）下纯白书签卡带槽（`#FFFFFF`）刺眼像“贴白膏药” | 深黑背景与纯白方块反差过大，破坏 OLED 深邃一体感 | 复用 [launcher.css](file:///home/aawei/searcher/web/src/components/searcher/launcher.css#L62-L66) 已有的 `[data-dark-mono="true"]` 机制：深色 OLED 下单色深图标直接 `invert(1)` 反白落在暗石墨格（`#14161D` + `1px` 细框）内；其余彩色透明底图标落于柔和冷银底格（`#DCE0E8` + `1px` 细框），既保原生彩色辨识度，又不刺穿深黑 OLED | M3 `launcher.css`、`search.css`、`command-palette.css` |
| 6 | 全站 `12px` 点阵正文下 `H1` / `H2` / `H3` / 正文 / 说明层级被压扁 | 点阵字锁 `12px / 24px` 且无字重阶梯（`font-synthesis-weight: none`） | 重建 **5 级 Nothing 精密排版结构**：`H1` `24px` + 下方 `2px` 像素点阵线；`H2` `12px` 左侧 `4×4px` 信号红方点 + 宽字距 `0.06em` + 顶部留白；`H3` `12px` 主墨 + 左侧 `2px` 实线锚点；正文 `12px` `line-height: 1.9` + `0.03em`；说明 `12px` `--muted`（实测全表面 `6.26–7.75:1`） | M4 `markdown.css`、`document-editor.css`、`ask-workspace.css`、`settings.css` |

---

## 二、承诺溯源对照表（计划保真硬门禁）

严格对照 3 轮 `/grill-me` 全部 12 项拍板决策（Q1–Q12）及审核升格项，零静默丢项、零静默打折：

| 编号 | 来源 | 原承诺 | 计划落位（Milestone & 文件） | 状态 |
| :-: | :--- | :--- | :--- | :---: |
| 1 | Q1 | 极致克制 Nothing 点阵配比：以 `1px` 细网格、点阵虚线、稀疏点阵数字与状态灯为主，几乎不用像素切角 | M0 `retro.css`；M1 `wallpaper.css`；M3–M4 全站 26 个 CSS | `保留` |
| 2 | Q2 | 全站保持像素字（含 AI 回答、文档正文与密集说明，严锁 `12px / 24px` 整数倍；代码块保 `--font-mono`，iOS 原生输入保 `16px`） | M0 `retro.css`；M4 `ask-workspace.css`、`document-editor.css`、`markdown.css` | `保留` |
| 3 | Q3 | Nothing 纯粹高反差黑白点阵：浅色极净冷白纸 + 细矩阵点，深色近纯黑 OLED + 微亮矩阵点，仅靠 1 枚锋利信号色破局 | M0 `retro.css`、`theme-color.ts`、`wallpaper-accent.ts`；M1 `wallpaper.css` | `保留` |
| 4 | Q4 | 全面重构怀旧符号：云朵/月亮换点阵网格与 Bayer 抖动天光；三色宝石灯换单枚像素信号 LED；8 枚空态像素插画重制为 2–3 色现代精密像素风；AI 改利落终端点阵铭牌 | M1 `wallpaper.css`、`retro-pixel.tsx`、`illustrations.css`；M3 `window-frame.css`；M4 `ask-workspace.css` | `保留` |
| 5 | Q5 | 引入 `@fontsource-variable/doto` 替换 `@fontsource/silkscreen`（Latin 单切片按需加载，非 `retro` 零下载），原拟兼顾大小号拉丁/数字标 | M0 `package.json`、`web/vite.config.ts`、`web/src/main.tsx`、`retro.css`。经审核查实 `Doto` 在 `10–12px` 会粘连发糊，限定 `Doto` 仅用于 `≥ 18px` 大号数字/品牌；`10–12px` 小号标牌全走 `Fusion Pixel 12px`（见置顶调整项 1） | `调整` |
| 6 | Q6 | 默认信号色切至 Nothing 信号红（`rose` 精调 `#C8161E` / `#FF4D58`），其余 5 组强调色 + 壁纸色保留可选；纯黑白硬反色主导 | M0 `retro.css`、`appearance-presets.ts`；M5 `glass-contrast.test.ts` | `保留` |
| 7 | Q7 | 彻底移除 9-slice 厚框与 3–4px 积木底座，采用纯平 `1px` 精密实线 + 点阵虚线 + `steps(2)` 瞬切反馈 | M0 `retro.css`；M3 `primitives.css`、`window-frame.css`、`command-palette.css`、`dock.css`、`search.css`。为防退化与多窗粘连，升格为精确 `2px` 渐变点阵线 + 激活顶栏微点阵 + 激活 L3 窗口极轻 `4px` 1-bit Bayer 抖动叠影（见置顶升格项 2） | `调整` |
| 8 | Q8 | 两级懒加载扩充像素图标至 ~50 枚（核心 24 + 懒加载高频 27 = 51 枚单色 + 5 枚双色天体）；升级 `Loader2` / 思考脉冲 / 流式光标为点阵步进动效；书签与引擎图标保持原生全彩（深色 OLED 下复用 `[data-dark-mono="true"]` 防白膏药） | M2 `retro-pixel-icons.tsx`、**NEW** `retro-pixel-icons-ext.tsx`、`ThemeCelestialIcon.tsx` 及工作区接入点；M3 `launcher.css`、`search.css`、`command-palette.css` | `保留` |
| 9 | Q9 | 精准高能信号位（~5%–8%）：常规按钮/Dock/Segmented/侧栏选中与 AI 用户消息采用纯黑白硬反色；搜索提交键、AI 发送键、激活 LED、品牌点、Switch 信号点、Slider 进度、选中 `▸` 光标、流式脉冲与插画点睛点亮信号色 | M0 `retro.css`；M3–M4 全站组件样式 | `保留` |
| 10 | Q10 | 枚举 `retro` 与预设 ID `retro-handheld` 保持兼容；展示名「点阵像素」、顶栏 2 字短签「像素」、副标「点阵 · 黑白 · 信号红」、玻璃禁用提示「点阵像素下以实色面板显示」 | M0 `appearance-presets.ts`、`AppearanceSettingsTab.tsx`、`AppearancePickerBody.tsx`、`src/shared/contracts.ts`（注释） | `保留` |
| 11 | Q11 | 首页无壁纸画布采用「稀疏 `1px` 点阵底纹 + 顶/底极克制 1-bit Bayer 抖动衰减带 + 极简无框底角遥测条（左 `● ONLINE`、右 `DOT-MATRIX // DAY\|NIGHT`）」 | M1 `wallpaper.css`、`RetroHomeHud.tsx` | `保留` |
| 12 | Q12 | 先落盘完整设计与实施计划文档 `docs/plans/DOT_MATRIX_PIXEL_PLAN.md` 并核对承诺溯源表，用户确认后再启动全站实施与 Playwright 双端实屏打磨 | 本文档 + M5 收口同步 `VISUAL_LANGUAGE.md`、`WEBGPU_SCENES_PHASE2_PLAN.md`、`CHANGELOG.md` | `保留` |

> **核对结论**：全部 **12 项**承诺中 **10 项 `保留`**、**2 项（Q5、Q7）已置顶显式说明并标注 `调整`**，**`0` 项 `移出`**。

---

## 三、四象限零撞脸矩阵 & WCAG 2.1 对比度实测色板

### 3.1 四象限视觉零撞脸矩阵

| 维度 | `standard`（现代通透） | `vivid`（鲜明撞色） | `nocturne`（银盐画册） | **`retro` V5（点阵像素 · Nothing Dot-Matrix）** |
| :--- | :--- | :--- | :--- | :--- |
| **物理隐喻** | 通透毛玻璃工作台 | 平面孔版双墨印刷海报 | 装裱棉纸银盐画册 | **当代高反差黑白点阵精密仪器** |
| **浅色画布 / 主面** | `#F4F4F6` / `#FFFFFF` | `#F5F5F3` / `#FFFFFF` | `#E8E2D7` / `#FAF7F1`（暖麻） | **`#F1F2F4`（微冷点阵纸）/ `#FFFFFF`（净白屏面）** |
| **深色画布 / 主面** | `#0B0C10` / `#16171D` | `#0E0F13` / `#181A22` | `#110F0E` / `#1A1715`（暗房暖炭） | **`#07080A`（OLED 纯黑点阵）/ `#111318`（石墨屏面）** |
| **材质与模糊** | 毛玻璃 / 实色可选 | 100% 实色零模糊 | 100% 哑光实色相纸 | **100% 实色零模糊（`data-visual-opaque="true"`）** |
| **外框与阴影语汇** | `1px` 细边 + 柔和弥散影 | `2px` 粗黑框 + 实心硬斜影 + 大色块 | `1px` 外墨线 + 内缩 `3px` 发丝内框 | **纯平 `1px` 锐线 + 精确 `2px` 点阵分隔线 + 激活顶栏微点阵 + 极轻 `4px` 1-bit Bayer 抖动叠影** |
| **核心字族与图标** | 无衬线 + `Lucide` | `Space Grotesk` + `Lucide` | `Newsreader` + `Noto Serif SC` + 纤细 `1.35px Lucide` | **`Fusion Pixel 12px`（全站锁 `12/24px`）+ `Doto Variable`（`≥ 18px`）+ 51 枚单色 + 5 枚双色像素图标** |
| **Phase 2 `SceneDressId`** | `natural`（唯一全彩） | `risograph`（双墨错版） | `film-nocturne`（银盐暖金） | **`hd2d-pixel`（黑白 OLED 点阵 4 阶液晶 + 10% 信号红微光）** |

### 3.2 双生表面色板实测表（WCAG 2.1 公式实测）

| 语义角色 / Token | 浅色（微冷点阵纸 × 净白） | 浅色实测（`fg / muted / border`） | 深色（OLED 纯黑 × 石墨） | 深色实测（`fg / muted / border`） |
| :--- | :--- | :--- | :--- | :--- |
| 画布 `--background` | `#F1F2F4` | `17.47 / 6.86 / 16.16` | `#07080A` | `18.53 / 7.75 / 14.02` |
| 窗口壳 / 标题栏 `--window-shell-solid-bg` / `--surface-titlebar` | `#F7F8FA` | `18.41 / 7.23 / 17.03` | `#0D0F14` | `17.73 / 7.41 / 13.42` |
| 主屏 / 卡片 `--surface` / `--surface-solid` | `#FFFFFF` | `19.57 / 7.68 / 18.10` | `#111318` | `17.18 / 7.19 / 13.01` |
| 凹槽 `--surface-soft` | `#E6E8EC` | `15.95 / 6.26 / 14.75` | `#181B22` | `15.94 / 6.67 / 12.06` |
| 抬高浮层 `--surface-l3` | `#FFFFFF` | `19.57 / 7.68 / 18.10` | `#1A1D24` | `15.60 / 6.52 / 11.80` |
| 文档阅读纸 `--surface-document-paper` | `#FFFFFF` | `19.57 / 7.68 / 18.10` | `#0F1116` | `17.46 / 7.30 / 13.22` |
| 代码井 `--surface-code-well` | `#ECEEF1` | `16.83 / 6.61 / 15.57` | `#0C0E13` | `17.85 / 7.47 / 13.51` |
| 主墨 `--foreground` | `#0B0C0E` | 全表面 `≥ 15.95:1`（超 AAA） | `#F5F6F8` | 全表面 `≥ 15.60:1`（超 AAA） |
| 次要墨 `--muted` | `#50535C` | 全表面 `≥ 6.26:1`（全 AA） | `#9CA1AE` | 全表面 `≥ 6.52:1`（全 AA） |
| 主框 `--retro-ink-border` | `#14161B` | 全表面 `≥ 14.75:1`（超 AAA） | `#D4D8E0` | 全表面 `≥ 11.80:1`（超 AAA） |
| 硬反色 `--retro-invert-bg` / `--retro-invert-ink` | `#0B0C0E` / `#FFFFFF` | `19.57:1` | `#F5F6F8` / `#07080A` | `18.53:1` |
| 危险色 `--danger` / 反白字 | `#C8161E` / `#FFFFFF` | `onSurf 5.85` / `onBg 5.22` / `ink 5.85` | `#FF525C` / `#07080A` | `onSurf 5.85` / `onBg 6.31` / `ink 6.31` |
| 高对比叠加（`contrast="more"`） | `#FFFFFF` / `#000000` | `--foreground ≥ 7.0:1` AAA，`--muted ≥ 4.5:1` AA，去点阵纹与抖动影 | `#000000` / `#FFFFFF` | `--foreground ≥ 7.0:1` AAA，`--muted ≥ 4.5:1` AA，去点阵纹与抖动影 |

### 3.3 6 组信号强调色 + `wallpaper` 实测表（全员 WCAG AA `≥ 4.68:1`）

| 预设 | 浅色 `--accent` / `--accent-foreground` / `--retro-led-on-invert` | 浅色实测（`onBg / onSurf / onSoft / ink / ledOnInv`） | 深色 `--accent` / `--accent-foreground` / `--retro-led-on-invert` | 深色实测（`onBg / onSurf / onL3 / ink / ledOnInv`） |
| :--- | :--- | :--- | :--- | :--- |
| **`rose`（Nothing 信号红 · 默认）** | `#C8161E` / `#FFFFFF` / `#FF525C` | `5.22 / 5.85 / 4.77 / 5.85 / 6.16` | `#FF4D58` / `#07080A` / `#C8161E` | `6.16 / 5.71 / 5.18 / 6.16 / 5.41` |
| `orange`（TE 工业橙） | `#B83A00` / `#FFFFFF` / `#FF7A33` | `5.15 / 5.76 / 4.70 / 5.76 / 7.53` | `#FF7A33` / `#07080A` / `#B83A00` | `7.71 / 7.15 / 6.49 / 7.71 / 5.33` |
| `blue`（精密钴蓝） | `#1452D0` / `#FFFFFF` / `#5EA6FF` | `5.96 / 6.67 / 5.44 / 6.67 / 7.80` | `#5EA6FF` / `#07080A` / `#1452D0` | `7.99 / 7.41 / 6.73 / 7.99 / 6.17` |
| `teal`（仪器青绿） | `#077368` / `#FFFFFF` / `#3EE3CE` | `5.12 / 5.74 / 4.68 / 5.74 / 12.19` | `#3EE3CE` / `#07080A` / `#077368` | `12.48 / 11.58 / 10.51 / 12.48 / 5.30` |
| `violet`（电子紫） | `#622FC9` / `#FFFFFF` / `#B796FF` | `6.77 / 7.58 / 6.18 / 7.58 / 8.22` | `#B796FF` / `#07080A` / `#622FC9` | `8.41 / 7.80 / 7.08 / 8.41 / 7.01` |
| `mono`（纯粹单墨） | `#0B0C0E` / `#FFFFFF` / `#FFFFFF` | `17.47 / 19.57 / 15.95 / 19.57 / 19.57` | `#F5F6F8` / `#07080A` / `#07080A` | `18.53 / 17.18 / 15.60 / 18.53 / 18.53` |
| `wallpaper` | 动态壁纸派生色 | 纳入 [wallpaper-accent.ts](file:///home/aawei/searcher/web/src/design-system/wallpaper-accent.ts) V5 表面 AA 校验 | 动态壁纸派生色 | 同步更新 [wallpaper-accent.test.ts](file:///home/aawei/searcher/web/src/design-system/wallpaper-accent.test.ts) |

### 3.4 「万黑一点红」上色白名单（严格通过 `pnpm run check:ui`）

- **纯黑白硬反色主导（~92%）**：常规主按钮（`.button--primary`）、Dock 激活格、Segmented / Tabs 激活滑块、侧栏与命令面板键盘选中行、AI 用户消息卡（`USR`）、Tooltip、弹窗标题条、常规 Badge。
- **信号色高感知热区（~5%–8%，全量绑定 `--accent`）**：首页搜索提交键、AI 发送键、窗口激活单枚 `6×6px` LED、顶栏 `s.` 品牌点、Switch 开启态内嵌 `4×4px` LED 信号芯、Slider 已填充进度段、选中行 `▸` 光标（`--retro-led-on-invert`）、AI 流式方块光标 / 思考脉冲 / 侧栏流式点、8 枚空态像素插画信号点睛、刊头 `H2` 左侧 `4×4px` 方点与 `RETRO` 在线 LED。
- **0% 强调色混入中性面**：窗口壳、常规卡片、文档纸面、代码井、次级 Chip 严禁混入 `--accent`（高对比除外）。

---

## 四、核心工艺与架构设计规范

### 4.1 字体工程（`@fontsource-variable/doto` 替换 `@fontsource/silkscreen`）

- **依赖变更**：在 [package.json](file:///home/aawei/searcher/package.json) 中移除 `@fontsource/silkscreen`，引入 `@fontsource-variable/doto`（保持 `Fusion Pixel 12px Proportional SC` 单按需 woff2 不变）。
- **Vite 单切片裁剪**：在 [vite.config.ts](file:///home/aawei/searcher/web/vite.config.ts#L78-L189) 的 `woff2OnlyFontsPlugin` 中移除 `SILKSCREEN_LATIN_400_BLOCK` / `SILKSCREEN_LATIN_700_BLOCK`，新增 `Doto` Latin 单切片规则（安装依赖后核验包内精确文件名 `doto-latin-wght-normal.woff2` / `doto-latin-standard-normal.woff2`，保留 `ROND` + `wght` 可变轴与 `unicode-range: INTER_LATIN_UNICODE_RANGE`）。
- **按需零首包加载**：在 [main.tsx](file:///home/aawei/searcher/web/src/main.tsx) 保持仅导入 `@font-face` CSS、零 `preload`——非 `retro` 模式下浏览器**零网络请求**。
- **双轨使用规范**：
  - `--font-retro-dot-display`: `"Doto Variable", "Fusion Pixel 12px Proportional SC", var(--font-mono)` —— **严格限 `≥ 18px` 大号数字/品牌标**（刊头巨字日期、独立大时钟、顶栏品牌 `s.`、Auth 品牌标、管理台 KPI 大数字；大字 `font-variation-settings: "ROND" 100, "wght" 700`，中等 `18–24px` 标 `"ROND" 0, "wght" 700`）；
  - `--font-retro-display`: `"Fusion Pixel 12px Proportional SC", var(--font-mono), var(--font-sans)` —— 全站中文 UI、AI 回答、文档正文与全部 `10px–12px` 微小拉丁/数字标（`<kbd>`、HUD 遥测、`USR`/`AI` 铭牌、代码块语言标、小徽章）。

### 4.2 像素图标两级懒加载架构（24 首包 + 27 懒加载 = 51 枚单色 + 5 枚双色天体）

- 现状实测：全站 `94` 个文件共引用 `164` 种 `lucide-react` 矢量图标；现有 [retro-pixel-icons.tsx](file:///home/aawei/searcher/web/src/components/ui/retro-pixel-icons.tsx) 覆盖 `24` 枚单色核心图标（`19` 处 `<ChromeIcon>` + `1` 处 `<RetroPixelIcon>`），[ThemeCelestialIcon.tsx](file:///home/aawei/searcher/web/src/components/searcher/ThemeCelestialIcon.tsx) 覆盖 `5` 枚双色天体图标。
- **一级（首包常驻，零闪烁）**：保留 `retro-pixel-icons.tsx` 既有 24 枚核心 Chrome 图标（重绘校准为锐利现代像素轮廓）。
- **二级（按 `retro` 动态懒加载，首包增量 `0 bytes`）**：新增 `web/src/components/ui/retro-pixel-icons-ext.tsx`，按全仓引用频次补齐 Top **27** 枚高频缺失图标：
  `copy`、`chevron-down`、`chevron-right`、`chevron-up`、`chevron-left`、`more-horizontal`、`pencil`、`file-text`、`rotate-ccw`、`download`、`upload`、`arrow-up`、`arrow-down`、`arrow-left`、`arrow-right`、`arrow-up-right`、`external-link`、`eye`、`eye-off`、`minus`、`panel-left-close`、`panel-left-open`、`pin`、`star`、`paperclip`、`alert-circle`、`terminal`。
- **缓存与降级策略**：仅当 `useRetroStyle() === true` 时触发 `import("./retro-pixel-icons-ext.tsx")`，解析结果缓存至模块级 `Map`；加载完成前与其余低频图标无缝回退 `stroke-linecap: square; stroke-linejoin: miter; stroke-width: 1.75` 的方头锐角 Lucide，零布局抖动。

### 4.3 点阵步进动效与等待态统一

- `Loader2.animate-spin`：在 `retro` 下转为 4 格点阵步进加载或 `steps(8, end)` 离散旋转（杜绝平滑连续旋转割裂感）。
- AI 思考脉冲（`.ask-thinking-indicator__pulse`）：改为 3 格像素信号方块 `steps(3, end)` 步进亮灭。
- AI 流式光标（`.ask-ink-caret`）：改为信号色实心像素块 `steps(2, end)` 闪烁。
- 侧栏流式点（`.ask-sidebar__streaming-dot`）：改为信号色 `4×4px` 方形 LED 步进闪烁。
- 全部动效在 `@media (prefers-reduced-motion: reduce)` 下立即退回静态清晰态。

### 4.4 8 枚空态像素插画 2–3 色现代精密像素重构

- 在 [retro-pixel.tsx](file:///home/aawei/searcher/web/src/components/illustrations/retro-pixel.tsx) 与 [illustrations.css](file:///home/aawei/searcher/web/src/components/illustrations/illustrations.css) 中保留 `40×30 crispEdges` 懒加载架构与点击脉冲；
- 将原 14 色 GBA 卡通配色重制为 **2–3 色现代精密像素色阶**：主墨 `--px-ink` + 纸白/双灰阶（`--px-paper` / `--px-mid` / `--px-shade`）+ 1 处信号强调色 `--px-signal: var(--accent)` 点睛；
- 去卡通色彩噪音（移除木箱/羽毛笔等过重游戏道具感，保留各空态语义轮廓），同步适配浅色 / 深色 OLED / 高对比模式。

### 4.5 首页点阵画布、Bayer 抖动衰减带与 `RetroHomeHud` 重构

- 彻底移除 [wallpaper.css](file:///home/aawei/searcher/web/src/components/wallpaper/wallpaper.css) 中的 `--retro-sky-bg` 渐变与 `--retro-sky-moon` / `--retro-sky-art-*` 浮云星月动画。
- 无壁纸纯画布：全屏铺 `16px×16px` 稀疏 `1px` 矩阵点 + 顶/底极窄边缘极克制 `4×4` Bayer 1-bit 抖动衰减带（`crispEdges` / `image-rendering: pixelated`，极低透明度防摩尔纹，中间 `65%` 搜索与刊头区域完全留白透气）。
- 照片壁纸：叠极轻 `1px` 精密矩阵点显影层，高对比下干净退隐。
- [RetroHomeHud.tsx](file:///home/aawei/searcher/web/src/components/wallpaper/RetroHomeHud.tsx)：移除旧积木外框，改为无框极简底角遥测（左 `● ONLINE` / `OFFLINE` 信号 LED，右 `DOT-MATRIX // DAY` 或 `NIGHT`）；避让 4 边 Dock，`< 768px` / `contrast="more"` / 叠窗 / `forced-colors: active` 自动退隐。

### 4.6 全站 Token 清理与 9-slice 彻底清零

经全仓扫描，目前共 **26 个 CSS 文件**含 `[data-visual-style="retro"]`，其中 **8 个 CSS 文件**引用 `--retro-frame-*` `border-image`（`trash.css`、`search.css`、`primitives.css`、`retro.css`、`command-palette.css`、`dock.css`、`document-editor.css`、`window-frame.css`），全仓共 **32 个** `--retro-*` Token。

- **废弃清零**：`--retro-frame-*`、`--retro-pedestal*`、`--retro-notch-outline`、`--retro-bevel-*`、`--retro-keycap-*`、`--retro-sky-*`（完成后通过 `git grep` 确认 `0` 残留）。
- **精简 V5 语义 Token 集**：`--retro-ink-border`、`--retro-dot-rule`（精确 `2px` 方块渐变点阵线）、`--retro-dither-hover`（`2×2` 像素抖动 hover 底纹）、`--retro-window-dither`（激活顶栏 `4×4px` 微点阵带）、`--retro-stage-shadow`（`1px` 反差外缘 + `4px` 1-bit Bayer 像素抖动叠影）、`--retro-invert-bg`、`--retro-invert-ink`、`--retro-led-on-invert`、`--retro-icon-well-bg`、`--retro-icon-well-mono-bg`、`--retro-disabled-pattern`、`--retro-motion-press`、`--retro-ease-step`。

### 4.7 对外命名、预设卡与 Phase 2 WebGPU 协同对齐

- [AppearanceSettingsTab.tsx](file:///home/aawei/searcher/web/src/app/AppearanceSettingsTab.tsx)：`["retro", "点阵像素"]`、玻璃禁用提示 `"点阵像素下以实色面板显示"`。
- [AppearancePickerBody.tsx](file:///home/aawei/searcher/web/src/components/searcher/AppearancePickerBody.tsx)：`["retro", "像素", "点阵像素"]`（2 字短签保障 `390px` 单行零折行）。
- [appearance-presets.ts](file:///home/aawei/searcher/web/src/components/searcher/appearance-presets.ts)：保持 `id: "retro-handheld"` 存储兼容，`label: "点阵像素"`、`subtitle: "点阵 · 黑白 · 信号红"`、`accent: "rose"`，浅/深缩略色块更新为 `#F1F2F4 / #FFFFFF / #C8161E` 与 `#07080A / #111318 / #FF4D58`。
- 同步更新 [VISUAL_LANGUAGE.md](file:///home/aawei/searcher/docs/design/VISUAL_LANGUAGE.md)、[WEBGPU_SCENES_PHASE2_PLAN.md](file:///home/aawei/searcher/docs/plans/WEBGPU_SCENES_PHASE2_PLAN.md)（`hd2d-pixel` 对齐黑白 OLED 点阵 4 阶色带 `#FFFFFF → #D4D8E0 → #50535C → #0B0C0E` / `#07080A → #1A1D24 → #9CA1AE → #F5F6F8` + 10% Nothing 信号红微光）与 [CHANGELOG.md](file:///home/aawei/searcher/CHANGELOG.md)（仅 `## [Unreleased]`）。

---

## 五、完整文件清单与 6 阶段里程碑（M0–M5）

覆盖全仓全部 **26 个**含 `[data-visual-style="retro"]` 的 CSS 文件、字体与构建配置、懒加载图标 / 动效 / HUD / 插画 TSX、PWA `theme-color.ts`、壁纸取色 `wallpaper-accent.ts` 与全部单测文档：

| 里程碑 | 核心目标与关键交付 | 涉及文件 |
| :--- | :--- | :--- |
| **M0** | 字体（`@fontsource-variable/doto` 替换 `@fontsource/silkscreen`）、核心 Token、色板、PWA 查表、壁纸取色与命名入口 | [package.json](file:///home/aawei/searcher/package.json)、[vite.config.ts](file:///home/aawei/searcher/web/vite.config.ts)、[main.tsx](file:///home/aawei/searcher/web/src/main.tsx)、[tokens.css](file:///home/aawei/searcher/web/src/design-system/tokens.css)、[retro.css](file:///home/aawei/searcher/web/src/design-system/themes/retro.css)、[theme-color.ts](file:///home/aawei/searcher/web/src/pwa/theme-color.ts)、[wallpaper-accent.ts](file:///home/aawei/searcher/web/src/design-system/wallpaper-accent.ts)、[appearance-presets.ts](file:///home/aawei/searcher/web/src/components/searcher/appearance-presets.ts)、[AppearanceSettingsTab.tsx](file:///home/aawei/searcher/web/src/app/AppearanceSettingsTab.tsx)、[AppearancePickerBody.tsx](file:///home/aawei/searcher/web/src/components/searcher/AppearancePickerBody.tsx)、[contracts.ts](file:///home/aawei/searcher/src/shared/contracts.ts)（注释） |
| **M1** | 首页点阵画布、Bayer 抖动衰减带、无框 `RetroHomeHud`、刊头 `Doto` 排版与 2–3 色现代精密空态像素插画 | [wallpaper.css](file:///home/aawei/searcher/web/src/components/wallpaper/wallpaper.css)、[RetroHomeHud.tsx](file:///home/aawei/searcher/web/src/components/wallpaper/RetroHomeHud.tsx)、[home-masthead.css](file:///home/aawei/searcher/web/src/features/home-masthead/home-masthead.css)、[retro-pixel.tsx](file:///home/aawei/searcher/web/src/components/illustrations/retro-pixel.tsx)、[illustrations.css](file:///home/aawei/searcher/web/src/components/illustrations/illustrations.css) |
| **M2** | 像素图标两级懒加载扩充（24 核心 + 27 懒加载 = 51 枚单色 + 5 枚双色天体）+ 点阵步进等待态动效 | [retro-pixel-icons.tsx](file:///home/aawei/searcher/web/src/components/ui/retro-pixel-icons.tsx)、**NEW** `web/src/components/ui/retro-pixel-icons-ext.tsx`、[ThemeCelestialIcon.tsx](file:///home/aawei/searcher/web/src/components/searcher/ThemeCelestialIcon.tsx) 及高频工作区接入点（编辑器工具栏、AI 消息操作与流式指示、文档侧栏、应用菜单、管理台/回收站加载与操作图标） |
| **M3** | 核心壳层与基础控件纯平 `1px` + 防退化加固，彻底清零 9-slice（8 个核心 CSS） | [primitives.css](file:///home/aawei/searcher/web/src/components/ui/primitives.css)、[window-frame.css](file:///home/aawei/searcher/web/src/features/windowing/window-frame.css)、[command-palette.css](file:///home/aawei/searcher/web/src/features/command-palette/command-palette.css)、[dock.css](file:///home/aawei/searcher/web/src/features/dock/dock.css)、[search.css](file:///home/aawei/searcher/web/src/components/searcher/search.css)、[launcher.css](file:///home/aawei/searcher/web/src/components/searcher/launcher.css)、[semantic.css](file:///home/aawei/searcher/web/src/components/searcher/semantic.css)、[global.css](file:///home/aawei/searcher/web/src/styles/global.css) |
| **M4** | 14 个业务模块全站收口（5 级点阵排版层级、终端 `USR`/`AI` 铭牌、去全部旧 Token 残留） | [settings.css](file:///home/aawei/searcher/web/src/app/settings.css)、[auth.css](file:///home/aawei/searcher/web/src/app/auth.css)、[account.css](file:///home/aawei/searcher/web/src/app/account.css)、[trash.css](file:///home/aawei/searcher/web/src/app/trash.css)、[admin.css](file:///home/aawei/searcher/web/src/app/admin.css)、[admin-ops.css](file:///home/aawei/searcher/web/src/features/admin/admin-ops.css)、[admin-users-audit.css](file:///home/aawei/searcher/web/src/features/admin/admin-users-audit.css)、[ask-workspace.css](file:///home/aawei/searcher/web/src/features/ask/ask-workspace.css)、[ask-answer.css](file:///home/aawei/searcher/web/src/features/ask/ask-answer.css)、[document-editor.css](file:///home/aawei/searcher/web/src/features/documents/document-editor.css)、[documents-workspace.css](file:///home/aawei/searcher/web/src/features/workspace/documents-workspace.css)、[library-apps.css](file:///home/aawei/searcher/web/src/features/library/library-apps.css)、[apps.css](file:///home/aawei/searcher/web/src/components/searcher/apps.css)、[markdown.css](file:///home/aawei/searcher/web/src/components/searcher/markdown.css) |
| **M5** | 单测升级、文档同步、全量自动化门禁、Playwright 双端实屏像素打磨与独立只读审查 | [glass-contrast.test.ts](file:///home/aawei/searcher/web/src/design-system/glass-contrast.test.ts)、[wallpaper-accent.test.ts](file:///home/aawei/searcher/web/src/design-system/wallpaper-accent.test.ts)、[manifest.test.ts](file:///home/aawei/searcher/web/src/pwa/manifest.test.ts)、[appearance-presets.test.ts](file:///home/aawei/searcher/web/src/components/searcher/appearance-presets.test.ts)、[AppearancePickerBody.test.tsx](file:///home/aawei/searcher/web/src/components/searcher/AppearancePickerBody.test.tsx)、[appearance-first-frame.test.ts](file:///home/aawei/searcher/web/src/app/appearance-first-frame.test.ts)、[retro-pixel-icons.test.tsx](file:///home/aawei/searcher/web/src/components/ui/retro-pixel-icons.test.tsx)、[Illustration.test.tsx](file:///home/aawei/searcher/web/src/components/illustrations/Illustration.test.tsx)、[VISUAL_LANGUAGE.md](file:///home/aawei/searcher/docs/design/VISUAL_LANGUAGE.md)、[WEBGPU_SCENES_PHASE2_PLAN.md](file:///home/aawei/searcher/docs/plans/WEBGPU_SCENES_PHASE2_PLAN.md)、[CHANGELOG.md](file:///home/aawei/searcher/CHANGELOG.md) |

### 自动化门禁与首包预算基线

- **当前实测首包基线（实施前快照，严禁静默放宽 [bundle-budget.json](file:///home/aawei/searcher/scripts/bundle-budget.json)）**：
  - `Initial Raw`：`972.80 / 1000.00 KiB`（`996146 / 1024000 B`）
  - `Initial Gzip`：`320.48 / 330.00 KiB`（`328173 / 337920 B`，余量 **`9.52 KiB`**）
  - `Initial JS Requests`：`5 / 12`
- **收口门禁命令（全部使用 `pnpm`）**：
  ```bash
  pnpm run lint && pnpm run check:arch && pnpm run check:ui && pnpm run check:agents && pnpm run check:e2e && pnpm run check:bundle && pnpm run test && pnpm run build
  ```
- **遗留清理检查**：确认 `--retro-frame-`、`--retro-pedestal`、`--retro-notch-outline`、`--retro-bevel-`、`--retro-keycap-`、`--retro-sky-`、`silkscreen`、`晴空`、`像素掌机`（旧命名残留）在 `web/src/` 中清零。
- **Playwright 实屏验收矩阵**：桌面 `1440×900 @2x` + 移动 `390×844 @2x`，覆盖浅 / 深 / 高对比 / 多窗叠放透底 / 四象限同屏对比 / 非 `retro` 零下载 `Doto` 与 `retro-pixel-icons-ext` 网络核查；**任意核心视图实评 `< 9.2 / 10` 时立即原地打磨复截，直至达标**。

---

## 六、逐项核销表（已完成）

| 条目 | 状态 | 改动定位 | 实测证据 |
| :--- | :---: | :--- | :--- |
| M0-1：移除 `@fontsource/silkscreen`，引入并裁剪 `@fontsource-variable/doto` Latin 单切片 | `Done` | `package.json`、`pnpm-lock.yaml`、`web/vite.config.ts`、`web/src/main.tsx` | `web/dist/assets/doto-latin-full-normal-Cy2ndtyN.woff2`（`6.0K` 单切片，无 `latin-ext` 与 `silkscreen`）；`standard` 模式网络请求 `dotoHits: []` |
| M0-2：`retro.css` V5 黑白点阵色板、双轨字族、信号红默认色与高对比正交叠加 | `Done` | `web/src/design-system/themes/retro.css`、`web/src/design-system/tokens.css` | `glass-contrast.test.ts`（含高对比 Dock AAA `--dock-active-bg` / `--dock-active-ink` / `--retro-led-on-invert`）21/21 通过；深色 OLED 抖动影 `fill-opacity: 0.34` |
| M0-3：`theme-color.ts`、`wallpaper-accent.ts` 与「点阵像素」命名 / 预设入口更新 | `Done` | `theme-color.ts`、`wallpaper-accent.ts`、`appearance-presets.ts`、`AppearanceSettingsTab.tsx`、`AppearancePickerBody.tsx`、`src/shared/contracts.ts` | Playwright 实测 `meta theme-color`：浅 `#F1F2F4` / 深 `#07080A` / 高对比 `#000000`；`wallpaper-accent.test.ts` 48/48、`manifest.test.ts` 6/6、`AppearancePickerBody.test.tsx` 4/4 通过；移动快捷弹层 4 标签单行（`top: 177, h: 28, w: 61`） |
| M1-1：首页点阵底纸、顶/底 1-bit Bayer 抖动衰减带与无框 `RetroHomeHud` 遥测条 | `Done` | `wallpaper.css`、`RetroHomeHud.tsx`、`home-masthead.css` | 修复 `.home-masthead__time--solo` 级联覆盖并设为 `28px`（`Doto >= 18px`）；`retro-pixel-icons.test.tsx` 断言 `ONLINE`/`OFFLINE`、`DOT-MATRIX // DAY|NIGHT` 与 Dock 避让通过；Round-2 浅/深/高对比/移动首页实屏通过 |
| M1-2：8 枚空态像素插画重制为 2–3 色现代精密像素风 | `Done` | `web/src/components/illustrations/retro-pixel.tsx`、`illustrations.css` | 修复 `empty-documents` 第 11 行右边框对齐；`Illustration.test.tsx` 7/7 通过（含 8 精灵仅用 `--px-ink/paper/mid/shade/signal/shadow` 语义变量、零硬编码 hex 色断言） |
| M2-1：像素图标两级懒加载架构（24 核心 + 27 懒加载 = 51 单色 + 5 双色天体） | `Done` | `retro-pixel-icons.tsx`、`retro-pixel-icons-ext.tsx`、`ThemeCelestialIcon.tsx` 及 `SearcherComposer` / `ConversationHeader` / `ConversationSidebar` / `AskPage` / `SettingsShell` / `AppearancePickerBody` / `SecretInput` / `AdminShell` / `LibraryAppsView` / `AppMenuItems` / `ProviderModelsSection` 等接入点 | 修复 `pencil`、`panel-left-open` 像素路径；独立懒加载块 `retro-pixel-icons-ext-D4Qs12wa.js`（`2.3K` / `950B` br）；`standard` 模式 `extIconHits: []`，`retro` 模式按需加载；`retro-pixel-icons.test.tsx` 5/5 通过 |
| M2-2：`Loader2`、AI 思考脉冲、流式光标与侧栏流式点点阵步进动效 | `Done` | `web/src/styles/global.css`、`web/src/features/ask/ask-workspace.css` | 修复 `@keyframes retro-dot-wave` 为切换 `background`（去除压暗阴影的 `opacity: 0.3`）；补齐 `:is(.animate-spin, .motion-safe\:animate-spin)` 步进与 `prefers-reduced-motion: reduce` 高特异性静态降级 |
| M3-1：8 个核心壳层与控件 CSS 纯平 `1px` + 精确点阵线 + 顶栏微点阵 + 极轻抖动叠影（清零 9-slice） | `Done` | `primitives.css`、`window-frame.css`、`command-palette.css`、`dock.css`、`search.css`、`launcher.css`、`semantic.css`、`global.css`、`use-sliding-indicator.ts` | 修复玻璃规则 `:not([data-visual-opaque="true"])` 特异性与 `::before` 实色衬底隔离 `::after` 4px Bayer 抖动影（零 `clip-path`）；命令面板补齐 4px Bayer 抖动叠影；Dock 激活 LED 改用 `--retro-led-on-invert`；修复 `.slider-range`、Switch 对称位移与暗色关态拨块；移除全部 9-slice 与 6 处冗余 `border-image: none` |
| M4-1：14 个业务模块全站收口（5 级点阵排版层级、终端 `USR`/`AI` 铭牌、清零旧 Token） | `Done` | `app/{settings,auth,account,trash,admin}.css`、`features/admin/*.css`、`features/ask/*.css`、`features/documents/document-editor.css`、`features/workspace/documents-workspace.css`、`features/library/library-apps.css`、`components/searcher/{apps,markdown}.css` | 修复设置页窄屏分隔线覆盖 `▸`、账户页激活态对比度、`admin`/`account` `--font-retro-numeric` 与 `.settings-nav-avatar` 圆形一致化；`useSlidingIndicator` 监听 `data-visual-style`/`data-contrast` 与 `document.fonts.ready`（`standard → retro` 实切 `diff: 0`）；全仓旧 Token/命名 grep `0` 匹配 |
| M5-1：单测更新与全量自动化门禁（`lint` / `check:arch` / `check:ui` / `check:agents` / `check:e2e` / `check:bundle` / `test` / `build`） | `Done` | `glass-contrast.test.ts`、`wallpaper-accent.test.ts`、`manifest.test.ts`、`appearance-presets.test.ts`、`AppearancePickerBody.test.tsx`、`appearance-first-frame.test.ts`、`retro-pixel-icons.test.tsx`、`Illustration.test.tsx` | 完整链退出码 `0`：`check:ui` 0 violations / 431 files；`check:bundle` Initial Raw `973.31 / 1000.00 KiB`、Initial Gzip `320.80 / 330.00 KiB`（余量 `9.20 KiB`）、Initial JS Requests `5 / 12`；`vitest` `263/263` 文件、`1377/1377` 用例通过；`build` 完成 |
| M5-2：同步更新 `VISUAL_LANGUAGE.md`、`WEBGPU_SCENES_PHASE2_PLAN.md`、`CHANGELOG.md`（仅 `[Unreleased]`） | `Done` | `docs/design/VISUAL_LANGUAGE.md`、`docs/plans/WEBGPU_SCENES_PHASE2_PLAN.md`、`CHANGELOG.md` | 清理 4 处旧 V4 掌机表述及 1 处「复古掌机」/`deno task check:bundle` 残留；`CHANGELOG.md` 仅在 `## [Unreleased]` 记录外部可观察变更 |
| M5-3：Playwright 双端实屏矩阵验收（`≥ 9.2 / 10`）+ 独立只读子代理对照本计划与 `git diff` 逐条审查 | `Done` | Round-2 截图 `/home/aawei/.gemini/antigravity-cli/brain/7d9ae9be-4948-4ecf-aac9-27be297ba7f1/scratch/v5-shots-r2/`（18 张 `1440×900 @2x` & `390×844 @2x`） | 独立只读审查（`Dot-Matrix Plan Auditor`）检出 3 P0 + 7 P1 + 5 P2 全部修复并复验；Round-2 审计 `consoleErrors: []`、`pageErrors: []`、`overflowIssues: []`、实时切风格滑动指示条 `diff: 0`（`103px`），18 张高分实屏评审 **9.5 / 10** |
