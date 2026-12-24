# Searcher「复古掌机（`retro` V3 · 精工现代掌机硬件）」设计与实施计划

> **文档状态**：已完成并演进为 **V4（彩色 16-bit 日系轻快掌机）**（M1–M5 全部核销；独立只读审查 P1/P2 清零；响应实屏反馈完成 V4 纯白微点纸 / 有色描边 / 垂直积木底座 / 全彩图标 / 全站统一 `Fusion Pixel 12px` 改造）
> **基线日期**：2026-12-24
> **美学锚点**：**路线 A · 精工现代掌机硬件（Teenage Engineering × GBA SP / Nothing）**——彻底摒弃 V2 的满屏豆沙灰绿 `#D7DEC8`、1px 不可见 9-slice 锯齿、4px 发糊抖动影与老旧 System 7 横纹，杜绝跨时代元素杂烩（Frankenstein Retro），打造纯粹、高密度友好、与 `standard` / `vivid` / `nocturne` 彻底拉差的立体掌机硬件世界。
> **实屏验收目标**：Playwright 桌面 `1440×900 @2x` + 移动 `390×844 @2x`（浅 / 深 / 高对比）逐页截屏实审与多轮像素打磨，**实屏综合分 `≥ 9.2 / 10`**；严守 [bundle-budget.json](file:///home/aawei/searcher/scripts/bundle-budget.json) 首包预算（`maxInitialRawBytes: 967680` / `945.00 KiB`、`maxInitialGzipBytes: 319488` / `312.00 KiB`、`maxInitialRequests: 12` 零放宽，新增 22 枚 `16×16 crispEdges` 像素 Chrome 图标目标 `< 1 KiB` gzip）。

---

## 一、实屏根因复盘与四象限零撞脸矩阵

### 1.1 `retro` V2 实屏审核暴露的 7 项核心根因（实测 `6.8 / 10`）

经 Playwright 对 `http://localhost:5173`（桌面 `1440×900 @2x` + 移动 `390×844 @2x`，浅/深双模式）完成实页截图核验，`retro` V2 存在以下结构性缺陷：

1. **满屏豆沙灰绿发闷 + 4 阶亮度贴平**：浅色画布 `#D7DEC8`、壳层 `#CFD8BE`、卡片 `#E2E8D5` 之间仅约 `4%` 明度差，大屏观感接近“护眼豆沙绿插件”，缺少真实掌机“机身壳 × 亮屏面”反差；深色 `#0D120F`–`#17201B` 贴成同一块黑，被迫靠等粗边框区分区域，引发设置页 **4 层同权黑/绿框套娃**。
2. **1px 单位 9-slice 缺角与 4px 抖动影在 Retina 上失效发糊**：`6×6` / `8×8` SVG 按 `1px` 格绘制，2× 屏正常视距下肉眼仅见普通矩形黑线；`4px` 棋盘格底影在窗口/弹窗/命令面板/登录框边缘呈现低清发糊灰边。
3. **首页刊头三代字体打架**：[home-masthead.css](file:///home/aawei/searcher/web/src/features/home-masthead/home-masthead.css) 漏覆写 `.home-masthead__month`，导致像素 `24`（`Silkscreen`）紧挨无衬线 `星期四` 与宋体 `十二月`（`Noto Serif SC`）。
4. **位图字非整数倍撕裂**：`Fusion Pixel 12px Proportional SC` 落在 `13px`（窗口标题“设置”）、`22px`（登录标题“登录”）等非 `12px` 整数倍字号，同一汉字横画出现 `1px / 2px` 混杂抖动。
5. **浅色反射液晶上出现霓虹青串台**：[retro.css](file:///home/aawei/searcher/web/src/design-system/themes/retro.css) 中浅色 `--retro-led-on-invert: #52DEC5` 在哑光灰绿底上爆出刺眼荧光薄荷绿，并与深青绿 `#0D5C54` 角标直接撞色。
6. **现代矢量圆弧图标与像素字“穿像素假发”**：`lucide-react` 图标带有平滑圆弧与抗锯齿曲线，紧挨 `12px` 位图中文字形成明显“现代网页套像素皮”的廉价换肤感。
7. **5 处局部半成品破绽**：窗口标题栏右侧控制按钮未垫实底导致横纹穿透图标；搜索框与输入框的 `90°` 直角 `outline` 悬在阶梯角外露出白缝；Slider `6px` 轨道压没 `4px` 棋盘格纹理；默认 `Badge` 实心青绿、危险按钮粉底红框破坏视觉纪律；按压仅 `translateY(1px)` 缺乏实体键程。

### 1.2 四象限视觉零撞脸矩阵

| 维度 | `standard`（现代通透） | `vivid`（鲜明撞色） | `nocturne`（银盐画册） | **`retro` V3（精工现代掌机硬件）** |
| :--- | :--- | :--- | :--- | :--- |
| **物理隐喻** | 通透毛玻璃工作台 | 平面孔版双墨印刷海报 | 装裱棉纸银盐画册 | **Teenage Engineering × GBA SP 精工随身硬件** |
| **浅色画布 / 主面** | `#F4F4F6` / `#FFFFFF` | `#F5F5F3` / `#FFFFFF` | `#E8E2D7` / `#FAF7F1`（暖麻） | **`#DCDFE6`（冷浅灰机身）/ `#F6F7FA`（亮瓷白屏面）** |
| **深色画布 / 主面** | `#0B0C10` / `#16171D` | `#0E0F13` / `#181A22` | `#110F0E` / `#1A1715`（暗房暖炭） | **`#10162B`（16-bit 靛蓝夜空）/ `#1B2547`（深蓝屏面）** |
| **材质与模糊** | 毛玻璃 / 实色可选 | 100% 实色零模糊 | 100% 哑光实色相纸 | **100% 实色零模糊（`data-visual-opaque="true"`）** |
| **外框与阴影语汇** | `1px` 细边 + 柔和弥散影 | `2px` 粗黑/亮框 + 纯黑/电光偏移影 | `1px` 外墨线 + 内缩 `3px` 发丝内框 | **L3 双阶硬壳座台（`2px` 硬框 + `1px` 内倒角亮线 + `4px 4px 0` 低饱和硬件座台影）；交互件 `2px` 实框 + 立体 Bevel** |
| **交互物理反馈** | 轻柔渐变与微缩放 | `75ms` 平面海报压平 | `250ms` 慢呼吸明度柔焦 | **`80ms steps(2, end)` 反转凹凸斜角 + `2px` 物理键程压入** |
| **核心字族与图标** | 无衬线 + `Lucide` | `Space Grotesk` + `Lucide` | `Newsreader` + `Noto Serif SC` + 纤细 `1.35px Lucide` | **`Fusion Pixel 12px`（锁 `12/24px`）+ `Silkscreen` + 22 枚 `16×16 crispEdges` 像素 Chrome 图标** |
| **Phase 2 `SceneDressId`** | `natural`（唯一全彩） | `risograph`（双墨错版） | `film-nocturne`（银盐暖金） | **`hd2d-pixel`（冷灰白 / 靛蓝夜空 4 阶液晶，同步见 §4.5）** |

> **正交叠加契约不变**：`data-theme`（明暗）× `data-visual-style="retro"` × `data-contrast="more"`（高对比度）三轴继续完全正交；高对比叠加保留 `0px` 锐利像素硬件骨架，强制纯白 `#FFFFFF` / 纯黑 `#000000` 画布、`≥ 7.0:1` AAA 主墨、`≥ 4.5:1` AA 次要墨，并自动退隐 Bevel 装饰、点阵底纹与首页 `RetroHomeHud`。

---

## 二、承诺溯源对照表（计划保真硬门禁）

严格溯源全部 4 轮 `/grill-me` 拍板决策与方案自审的 6 项 P0/P1 升格措施；**任何相对前轮初版的调整均显式标注用户拍板来源**，零静默丢项或静默打折：

| 编号 | 来源 | 原承诺 | 计划落位（Milestone & 文件） | 状态 |
| :-: | :--- | :--- | :--- | :---: |
| 1 | R1-A1 + R2-A1 + R3-A1 + R4-A1 | 浅色彻底去豆沙绿 → SNES / TE 冷浅灰机身 `#DCDFE6` × 亮瓷白屏面 `#F6F7FA` × 深靛炭墨 `#161C30`，锁定唯一纯粹世界「路线 A · 精工现代掌机硬件」 | M1 `themes/retro.css`、`theme-color.ts`、`appearance-presets.ts`；M4 `settings.css` | `保留` |
| 2 | R1-A2 + R3-A1 | 深色回归 **16-bit 靛蓝夜空** `#10162B` × `#161E3A` 壳 × `#1B2547` 屏 × 暖米白墨 `#F3F0E6` | M1 `themes/retro.css`、`theme-color.ts`、`appearance-presets.ts` | `保留` |
| 3 | R4-A1 + R4-Q6（升级原 R2-A2/R3-A1） | 原初版拟采用 `8px` 粗颗粒 1-bit 抖动影 + System 7 横纹标题栏；经 R4-A1 / R4-Q6 用户显式拍板砍掉杂乱抖动影与老旧横纹，升级为纯粹的 **L3「精工双阶硬壳座台」**（`2px` 硬外框 + `1px` 内倒角亮线 + `4px 4px 0` 锐利低饱和硬件实座台影）；交互件统一 `2px` 实框 + 16-bit 立体凹凸 Bevel（`:active` 反转高光 + `2px` 顿挫压平），不压爆 `26px / 32px` 控件，并清理全站 **19 个文件 39 处**旧 `border-image-slice` 散写 | M1 `themes/retro.css`、`tokens.css`；M3 `primitives.css`、`window-frame.css`、`command-palette.css`、`dock.css`、`search.css`、`semantic.css`；M4 全站 14 个业务 CSS | `调整`（R4-A1/Q6 用户显式拍板） |
| 4 | R2-A3 + 自审升格 #5 | **16-bit 彩屏活力键帽**：主 CTA、Dock 激活、AI 用户提问卡（配 `[YOU]` 像素头标与双框凹凸 Bevel）、Segmented/Tabs 滑块、Switch 开启轨道与 Slider 已填充段采用校准后饱和卡带强调色实心填充；危险按钮改 16-bit 朱红实体键帽去粉底；浅色彻底清除刺眼荧光薄荷绿串台；中性面严守 0% 强调色混入 | M1 `themes/retro.css`；M3 `primitives.css`、`dock.css`；M4 `ask-workspace.css`、`settings.css`；M5 `glass-contrast.test.ts` | `保留` |
| 5 | R4-A4（校准原 R1-A4） | 原 R1-A4 拟将全部按钮/表单标签一刀切压为像素字；经 R4-A4 用户显式拍板与层级防倒挂升格，校准为：**大标题 / 导航 / 主按钮 / 徽章 / 刊头**严锁整数倍像素字（`Fusion Pixel 12px` 严格 `12px / 24px` + `Silkscreen` 专属纯拉丁/数字；`< 640px` 移动端与紧凑弹窗标题切为 `12px` 反色像素标题条防折行），**密集表单辅助说明、长正文与用户输入**保利落无衬线/等宽（桌面输入 `13px`，iOS `@supports (-webkit-touch-callout: none)` 维持 `16px`） | M1 `themes/retro.css`；M3 `primitives.css`、`home-masthead.css`、`window-frame.css`、`command-palette.css`；M4 `settings.css`、`auth.css`、`admin.css`、`ask-workspace.css`、`document-editor.css` | `调整`（R4-A4 用户显式拍板） |
| 6 | R4-A4 | 为核心高频 Chrome 图标配专属 **`16×16 crispEdges` 像素 SVG 图标**（原估算约 15–20 枚，按实仓调用点清点精确为 **22 枚**，单模块约 `0.6–0.9 KiB` gzip `< 1 KiB`），彻底消灭“现代矢量圆弧穿像素假发”；其余次级图标保留方头锐角 Lucide 兜底 | M2 新增 `web/src/components/ui/retro-pixel-icons.tsx`，接入 `App.tsx`、`ThemeCelestialIcon.tsx`、`DockOrderList.tsx`、`WorkspaceDock.tsx`、`WindowFrame.tsx`、`SettingsShell.tsx`、`SearcherSearchInput.tsx` | `保留` |
| 7 | R4-A3 + R4-Q5 | 首页保持开放留白为 Phase 2 留舞台，摘取 **3 项高杠杆轻精华**：① 精工掌机主指令槽；② 无框精工像素液晶表盘（彻底去宋体打架）；③ `RetroHomeHud`（视口 `8px` 极细贴边取景内框 + 四角 `8px` L 标 + 底角极小实底真实状态铭牌：左 `useOnline()` 联网 LED `ONLINE/OFFLINE`、右 `16-BIT · DAY/NIGHT`，打开窗口即隐、适配任意照片壁纸、避让 4 边 Dock、移动端 `< 768px` 缩为 `4px` 角标、高对比自动退隐） | M2 新增 `web/src/components/wallpaper/RetroHomeHud.tsx`，接入 `App.tsx`；M3 `wallpaper.css`、`home-masthead.css`、`search.css` | `保留` |
| 8 | R2-A4 + 自审升格 #2 | 外部搜索引擎图标、首页书签瓷片 `.webapp-glyph` 与命令面板引擎图标**常驻高反差单色像素风**（`grayscale(1) contrast(1.35)`），统一嵌入**冷灰亮底屏槽**（浅 `#F6F7FA` / 深 `#D8E0F5` + `2px` 硬框），彻底根治深色模式黑图标隐身 | M3 `search.css`、`launcher.css`、`command-palette.css` | `保留` |
| 9 | R3-A2 | 旗舰预设卡更名为 **「复古掌机」**（顶栏短签保持「掌机」、副标更新为 **「灰白 · 蓝夜 · 彩屏」**、玻璃禁用提示更新为 **「复古掌机下以实色像素面板显示」**），默认强调色维持 `teal`（16-bit 宝石青绿），缩略色块升级为冷灰白机身 / 靛蓝夜空实体掌机微缩预览 | M1 `appearance-presets.ts`、`AppearanceSettingsTab.tsx`、`AppearancePickerBody.tsx`、`src/shared/contracts.ts`（注释）；M4 `settings.css`；M5 相关单测 | `保留` |
| 10 | R1 实屏破绽清零 | 窗口标题栏升级为干净硬件顶栏（左侧方形电源 LED + `12px` 标题，右侧像素控制键零横纹穿透）；焦点环改内嵌贴合零四角白缝；Slider 轨道增高至 `10px` 硬件推槽；所有禁用按钮统一像素禁用纹；破除设置页 4 层黑框套娃 | M3 `window-frame.css`、`search.css`、`primitives.css`；M4 `settings.css`、`admin.css` | `保留` |
| 11 | R4-A2 | 不走单独原型路由，获批后直接全站闭环实施（覆盖全部 **26 个**含 `[data-visual-style="retro"]` 的 CSS 文件 + TSX + 测试），并在 M5 通过 Playwright 双端实屏截屏多轮肉眼调优验收 | 全文 M1–M5 | `保留` |
| 12 | R3-A4 | 同步更新 [VISUAL_LANGUAGE.md](file:///home/aawei/searcher/docs/design/VISUAL_LANGUAGE.md)、[WEBGPU_SCENES_PHASE2_PLAN.md](file:///home/aawei/searcher/docs/plans/WEBGPU_SCENES_PHASE2_PLAN.md)（对齐 `hd2d-pixel` 浅冷灰机身 / 深靛蓝夜空 4 阶色板）与 [CHANGELOG.md](file:///home/aawei/searcher/CHANGELOG.md)（仅 `## [Unreleased]`） | M5 文档同步 | `保留` |

> **核对结论**：全部 **12 项**承诺中 **10 项 `保留`**、**2 项（编号 3、5）经 R4 访谈用户显式拍板 `调整`**，零静默降级或移出。
> **事实修正说明**：经实仓 `git grep` 核验，含 `[data-visual-style="retro"]` 的 CSS 文件精确为 **26 个**（加公共底座 `tokens.css` 共 27 个 CSS 文件）；含 `border-image-slice` 的 CSS 文件精确为 **19 个文件、39 处**；高频核心 Chrome 像素图标清点精确为 **22 枚**（均已在 §4.2 与 §5 中逐一列全）。

---

## 三、色板体系与 WCAG 2.1 对比度实测清单

> 以下全部对比度数值均已通过 `deno eval` 按 WCAG 2.1 相对亮度公式实测通过，M5 由 [glass-contrast.test.ts](file:///home/aawei/searcher/web/src/design-system/glass-contrast.test.ts) 与 [wallpaper-accent.test.ts](file:///home/aawei/searcher/web/src/design-system/wallpaper-accent.test.ts) 自动化锁死。

### 3.1 双生表面、墨阶与硬件座台色板

| 语义角色 / Token | 浅色 · SNES 冷浅灰机身 × 亮瓷白屏面 | 浅色实测（`fg / muted / border`） | 深色 · 16-bit 靛蓝夜空 × 暖米白墨 | 深色实测（`fg / muted / border`） |
| :--- | :--- | :--- | :--- | :--- |
| 机身画布 `--background` | `#DCDFE6` | `12.66 / 6.30 / 11.50` | `#10162B` | `15.72 / 9.86 / 8.52` |
| 窗口壳 / 侧栏 / 标题栏 `--window-shell-solid-bg` / `--surface-titlebar` | `#E6E9F0`（非激活 `#D4D8E2`） | `13.90 / 6.91 / 12.62` | `#161E3A`（非激活 `#11172E`） | `14.38 / 9.02 / 7.80` |
| 主屏 / 卡片 `--surface` / `--surface-solid` | `#F6F7FA` | `15.77 / 7.84 / 14.32` | `#1B2547` | `13.13 / 8.24 / 7.12` |
| 内凹槽 `--surface-soft` | `#CFD4DF` | `11.37 / 5.66 / 10.32` | `#121933` | `15.19 / 9.53 / 8.23` |
| 抬高浮层 `--surface-l3` | `#FAFBFD` | `16.32 / 8.12 / 14.81` | `#222E57` | `11.54 / 7.24 / 6.25` |
| 文档阅读纸 `--surface-document-paper` | `#F8F9FC` | `16.05 / 7.98 / 14.57` | `#17203E` | `14.03 / 8.80 / 7.61` |
| 代码井 `--surface-code-well` | `#E4E7EF` | `13.66 / 6.79 / 12.40` | `#131A34` | `15.03 / 9.43 / 8.15` |
| 主墨 `--foreground` | `#161C30` | 全表面 `≥ 11.37:1`（超 AAA） | `#F3F0E6` | 全表面 `≥ 11.54:1`（超 AAA） |
| 次要墨 `--muted` | `#444D66` | 全表面 `≥ 5.66:1`（全 AA） | `#B4C0E0` | 全表面 `≥ 7.24:1`（超 AAA） |
| 弱墨 `--ink-faint` | `#57617C` | 低优先角标/占位辅助 | `#8E9DC7` | 低优先角标/占位辅助 |
| 像素主框 `--retro-ink-border` | `#1C243D` | 全表面 `≥ 10.32:1`（超 AAA） | `#9FB2E6` | 全表面 `≥ 6.25:1`（全 AA） |
| 单色硬反色 `--retro-invert-bg` / `--retro-invert-ink` | `#161C30` / `#F6F7FA` | `15.77:1` | `#F3F0E6` / `#10162B` | `15.72:1` |
| 立体 Bevel 亮边 `--retro-bevel-hi` / 暗边 `--retro-bevel-lo` | `#FFFFFF` / `rgb(22 28 48 / 0.34)` | 交互键帽凸/凹斜角 | `rgb(186 206 255 / 0.28)` / `rgb(5 8 20 / 0.68)` | 交互键帽凸/凹斜角 |
| L3 硬壳座台影 `--retro-stage-shadow` | `4px 4px 0 rgb(22 28 48 / 0.22)` | 锐利低饱和零模糊 | `4px 4px 0 #060A18` | 锐利低饱和零模糊 |
| 外部图标冷灰亮底槽 `--retro-icon-well-bg` | `#F6F7FA` | 承载常驻单色外部图标 | `#D8E0F5` | 防止深色下黑图标隐身 |
| 16-bit 危险键 `--danger` / 反白字 | `#B91C1C` / `#FAFBFD` | `onSurf 6.04` / `ink 6.25` | `#F87171` / `#0D1224` | `onSurf 5.41` / `ink 6.72` |
| 高对比叠加（`contrast="more"`） | `#FFFFFF` / `#000000` | `--foreground ≥ 7.0:1` AAA，`--muted ≥ 4.5:1` AA | `#000000` / `#FFFFFF` | `--foreground ≥ 7.0:1` AAA，`--muted ≥ 4.5:1` AA |

### 3.2 7 组 16-bit 彩屏卡带强调色（含 `--retro-led-on-invert` 实测值）

| 预设 | 浅色 `--accent` / `--accent-foreground` / `--retro-led-on-invert` | 浅色实测（`onBg / onSurf / onSoft / ink / LED`） | 深色 `--accent` / `--accent-foreground` / `--retro-led-on-invert` | 深色实测（`onBg / onSurf / onL3 / ink / LED`） |
| :--- | :--- | :--- | :--- | :--- |
| `blue`（SNES 钴蓝） | `#1D4ED8` / `#FAFBFD` / `#6BA8FF` | `5.02 / 6.26 / 4.51 / 6.47 / 6.98` | `#6BA8FF` / `#0C1224` / `#1D4ED8` | `7.40 / 6.18 / 5.43 / 7.69 / 5.88` |
| **`teal`（宝石青绿 · 默认）** | `#0A665D` / `#FAFBFD` / `#46DEC8` | `5.12 / 6.38 / 4.60 / 6.60 / 10.09` | `#46DEC8` / `#0C1224` / `#0A665D` | `10.71 / 8.95 / 7.86 / 11.12 / 6.00` |
| `violet`（GBC 原子紫） | `#5B21B6` / `#FAFBFD` / `#B89BFF` | `6.73 / 8.39 / 6.05 / 8.68 / 7.38` | `#B89BFF` / `#0C1224` / `#5B21B6` | `7.83 / 6.54 / 5.74 / 8.13 / 7.88` |
| `orange`（卡带焰橙） | `#A33408` / `#FAFBFD` / `#FFA14E` | `5.16 / 6.42 / 4.63 / 6.65 / 8.42` | `#FFA14E` / `#0C1224` / `#A33408` | `8.93 / 7.46 / 6.55 / 9.28 / 6.03` |
| `rose`（红宝石洋红） | `#B3123A` / `#FAFBFD` / `#FF7DA0` | `5.14 / 6.40 / 4.61 / 6.62 / 6.99` | `#FF7DA0` / `#0C1224` / `#B3123A` | `7.42 / 6.20 / 5.45 / 7.71 / 6.01` |
| `mono`（纯黑白双墨） | `#161C30` / `#F6F7FA` / `#F6F7FA` | `12.66 / 15.77 / 11.37 / 15.77 / 15.77` | `#F3F0E6` / `#10162B` / `#10162B` | `15.72 / 13.13 / 11.54 / 15.72 / 15.72` |
| `wallpaper` | 动态壁纸派生色 | [wallpaper-accent.ts](file:///home/aawei/searcher/web/src/design-system/wallpaper-accent.ts) `SURFACES.light.tintedSurface = [0xdc, 0xdf, 0xe6]` | 同左 | `SURFACES.dark.tintedSurface = [0x22, 0x2e, 0x57]`（须通过 `wallpaper-accent.test.ts` 全量 48 例） |

> **强调色使用铁律（严格通过 `deno task check:ui`）**：
> - **饱和卡带色实心填充 + 16-bit 立体 Bevel**：主 CTA 按钮、Dock 激活格、AI 用户提问卡（含 `[YOU]` 像素头标）、Segmented / Tabs 激活滑块、Switch 开启轨道、Slider 已填充进度段、选中徽章。
> - **高对比单色硬反色**：侧栏与命令面板键盘选中行（`--retro-invert-bg` + 左侧 `▸` `--retro-led-on-invert` 发光光标）、Tooltip、代码块语言标、反色小节标题条。
> - **0% 强调色混入中性面**：窗口外壳、常规卡片底面、代码块井、次级 Chip、文档正文纸面严格保持纯中性。
> - **彻底移除浅色刺眼荧光串台**：浅色模式禁用霓虹薄荷青作为普通边框/底线；`--retro-led-on-invert` 仅允许出现在深墨反色块内部（对比度 `≥ 6.98:1`）。

---

## 四、五大精工硬件设计系统规范

### 4.1 硬件外框与凹凸键帽物理规范（彻底清除 39 处旧 9-slice 散写）

1. **L1 · 窗口内部分组（去 4 层黑框套娃）**：
   - 依靠明确的 **4 阶机身/屏面明度差**（凹槽 `<` 机身 `<` 窗口壳 `<` 主屏瓷白）与 `2px` 垂直硬分隔线区隔侧栏和主面板。
   - 设置页、管理台等内部大分组**取消封闭厚外框**，改用顶/底 `2px dashed var(--retro-ink-border)`（或 `1px solid var(--border-subtle)` 内部行线）配反色小节标签块，将重框留给真正可操作的预设卡、输入槽与键帽。
2. **L2 · 交互控件与实体键帽（不压爆 `26px / 32px` 控件）**：
   - 全部常规交互件放弃 `border-image-width: 4px`，统一使用 **`2px solid var(--retro-ink-border)` + `border-radius: 0`**（严守 `controls >= 26px` 充裕内腔）。
   - **凸起键帽**（`.button--primary` / `.button--subtle` / `.button--danger` / `.dock-item[data-active="true"]` / Segmented 滑块 / Switch 拨块 / `.search-submit`）：叠加 `inset 2px 2px 0 var(--retro-bevel-hi), inset -2px -2px 0 var(--retro-bevel-lo)`；`:active` 瞬间**反转凹凸斜角 + `translateY(2px)` + `80ms steps(2, end)`** 顿挫压入。
   - **内凹卡槽**（`.cn-input` / `.cn-textarea` / `.search-frame` / `.switch` 关态 / `.slider-track` / 代码井）：反向内凹斜角（左上暗、右下亮）。
   - **聚焦 ring 贴合零白缝**：取消悬在阶梯角外的 `90°` `outline`，统一改为内嵌 `box-shadow: inset 0 0 0 2px var(--accent)`（仅 `:focus-visible` 显示），零漏缝。
   - **Slider 粗像素推槽**：轨道高度由 `6px` 升至 **`10px`**（`2px` 硬框 + `6px` 内腔），搭配 `14×18px` 凸起 Bevel 推子。
   - **禁用与危险语义统一**：所有 `.button:disabled` 统一覆盖克制的像素斜纹/网格禁用态；`.button--danger` 改 16-bit 朱红实心键帽配反白字（去粉底红框）。
   - **AI 对话 RPG 对偶**：用户提问卡叠加 `[YOU]` 像素头标 + `2px` 实框 + 内嵌双框凹凸 Bevel，与 AI 回复 `[AI]` 像素框形成经典双框对偶，从结构形态与 `vivid` 平面便利贴彻底拉开代差。
3. **L3 · 顶级大窗「精工双阶硬壳座台」**：
   - `.window-frame`、`.command-palette-panel`、`.dialog-panel`、`[data-slot="alert-dialog-content"]`、`.auth-panel` 取消旧 `8px` 杂乱抖动影与老旧横纹，统一采用：
     - `border: 2px solid var(--retro-ink-border);`
     - `box-shadow: inset 1px 1px 0 var(--retro-bevel-hi), inset -1px -1px 0 var(--retro-bevel-lo), var(--retro-stage-shadow);`（即 `4px 4px 0` 锐利低饱和硬件实座台影，非激活窗口退隐右下座台影）。
   - **干净硬件顶栏**：移除 System 7 横纹背景；左侧放 `6×6px` 硬件电源 LED（激活态亮 `--accent`、非激活空心）+ `12px` 像素窗口标题；右侧窗口控制键使用专属像素图标（§4.2），彻底杜绝横纹穿透图标。
   - **清零 39 处散写**：全站 19 个 CSS 文件共 **39 处**硬编码 `border-image-slice / width / outset` 全部收口或移除，统一由 [retro.css](file:///home/aawei/searcher/web/src/design-system/themes/retro.css) 中的语义变量（`--retro-frame-l2` / `--retro-frame-l3` / `--retro-bevel-raised` / `--retro-bevel-inset`）驱动，零漂移。
   - **零 `clip-path` 铁律继续保留**：确保 `.window-frame` 八方向拖拽缩放手柄与阴影完整无裁切。

### 4.2 22 枚专属 `16×16 crispEdges` 像素 Chrome 图标

按实仓调用点清点，封装单个轻量模块 [retro-pixel-icons.tsx](file:///home/aawei/searcher/web/src/components/ui/retro-pixel-icons.tsx)（目标约 `~1.8 KiB` raw / `~0.6–0.9 KiB` gzip `< 1 KiB`），全部基于整数网格 `viewBox="0 0 16 16" shape-rendering="crispEdges" fill="currentColor"` 绘制：

| 归属模块 | 图标清单（共 22 枚） |
| :--- | :--- |
| 顶栏与外观切换（`App.tsx`、`ThemeCelestialIcon.tsx`） | `sun`、`moon`、`settings`、`sparkles`、`login`、`logout`、`user`、`shield` |
| Dock 系统项（`DockOrderList.tsx`、`WorkspaceDock.tsx`） | `home`、`apps`、`notes`、`trash`（复用 `sparkles`、`settings`） |
| 窗口标题栏控制键（`WindowFrame.tsx`） | `close`、`maximize`、`minimize`、`expand`、`shrink` |
| 设置侧栏导航（`SettingsShell.tsx`） | `sliders`、`palette`、`refresh`、`keyboard`（复用 `user`、`sparkles`） |
| 搜索指令槽（`SearcherSearchInput.tsx`） | `search` |

- **零开销隔离设计**：提供轻量 `RetroChromeIcon` 封装（通过现有 `useAppState()` 派生或轻量 `data-visual-style` 订阅读取 `visualStyle`）：
  - 在 `standard` / `vivid` / `nocturne` 下原样渲染现有 `lucide-react` 组件，视觉与行为 **0 改动**；
  - 仅在 `retro` 下渲染对应 `16×16 crispEdges` 像素 SVG；
  - 其余次级/低频图标（如折叠箭头、编辑器格式栏图标）保留 `stroke-linecap: square; stroke-linejoin: miter` 锐角 Lucide 兜底。
- **首包预算硬核验**：由于 `App.tsx` / `WindowFrame.tsx` 等位于首包链路，M2 与 M5 须实测 `deno task check:bundle`，确保首包严格低于 `319488` bytes（`312.00 KiB`）gzip；如意外突破须立刻上报，严禁放宽 `bundle-budget.json`。

### 4.3 严格整数倍像素排版与响应式层级

| 排版层级 | 字族与字重 | 桌面字号 | 窄屏 `< 640px` / 紧凑弹窗 | 约束说明 |
| :--- | :--- | :--- | :--- | :--- |
| 大标题（`.page-title` / `.auth-title` / `.document-title-input` / `h1`） | `Fusion Pixel 12px Proportional SC`（`400`，`font-synthesis-weight: none`） | **`24px`**（`2×` 整数倍） | **`12px`** 全宽反色像素标题条（防长标题折行） | 严禁 `13 / 15 / 18 / 22px` 非整数倍撕裂 |
| Chrome 导航、主按钮、窗口标题、Tabs / Segmented、预设卡标题 | `Fusion Pixel 12px Proportional SC`（`400`） | **`12px`**（`1×` 整数倍） | **`12px`**（`1×` 整数倍） | 主墨 `--foreground` + 适度字距 `0.04em` 拉开层级 |
| 刊头日期巨字 `24`、品牌 `s.`、时钟、`<kbd>`、计数徽章、代码块语言标、HUD 英文状态代号 | `Silkscreen`（`400`，纯拉丁/数字） | 按整数比例缩放 | 按整数比例缩放 | `tabular-nums`，仅用于纯拉丁与数字 |
| 设置行标题 / 表单标签 | `Fusion Pixel 12px Proportional SC`（`400`） | **`12px`**（`1×`） | **`12px`**（`1×`） | 通过主墨色与留白同辅助说明强分离 |
| 桌面输入框 / Select 文本 | 系统纯净无衬线 | **`13px`** | iOS `@supports (-webkit-touch-callout: none)` 维持 **`16px`**（`--font-input-touch-size`） | 防 iOS 自动缩放与 `check:ui` 门禁 |
| 密集表单辅助说明、长正文（Markdown / AI 回答 / 文档正文） | 系统纯净无衬线 / `--font-mono` | **`11.5px`**（辅助说明）/ 默认正文号 | 同左 | 保证日常高频阅读与长文写作零视觉疲劳 |

### 4.4 首页 3 项高杠杆轻精华 + 外部图标冷灰亮底屏槽

首页保持开放留白为 Phase 2 WebGPU 场景留足舞台，仅落地以下 **3 项轻量精工元素** + **外部图标防隐身机制**：

1. **精工掌机主指令槽**（[search.css](file:///home/aawei/searcher/web/src/components/searcher/search.css)）：搜索框作为首页 C 位采用清晰内凹槽 + 左侧冷灰亮底卡带引擎键 + 右侧 16-bit 立体凸起提交键 + 聚焦态内嵌 `--accent` 顶条与亮环（零四角白缝）。
2. **无框精工像素液晶表盘**（[home-masthead.css](file:///home/aawei/searcher/web/src/features/home-masthead/home-masthead.css)）：不套厚重实底卡片框，彻底覆盖 `.home-masthead__month` 与 `.home-masthead__weekday` 为 `var(--font-retro-display)`（`12px` 整数倍，清除宋体打架），配合 `Silkscreen` 巨字 `24`、`2px` 垂直像素刻度线与 `4×4px` 硬件信号方块。
3. **`RetroHomeHud`**（新增 [RetroHomeHud.tsx](file:///home/aawei/searcher/web/src/components/wallpaper/RetroHomeHud.tsx)）：
   - **严格挂载门控**：仅在 `isHomePage && !desktopOccluded && visualStyle === "retro" && !highContrast` 时渲染，打开任意窗口自动隐藏，对 `standard` / `vivid` / `nocturne` 零 DOM 影响、零开销；`aria-hidden="true"` 且 `pointer-events: none`。
   - **几何构成**：视口 `8px` 极细贴边取景内框 + 四角 `8px` 像素 L 标 + 底部左右极角两枚超克制实底像素状态铭牌：
     - 左侧：消费现有 `useOnline()` 的真实联网 LED（`ONLINE` 亮青/绿 · `OFFLINE` 亮红）；
     - 右侧：真实日夜模式代号（`16-BIT · DAY` / `16-BIT · NIGHT`）。
   - **全场景自适应**：铭牌自带 `background: var(--surface-solid); border: 2px solid var(--retro-ink-border)`，无论底层是纯画布还是极亮/极暗自定义照片壁纸均保持 `≥ 11:1` 可读；通过 Dock `data-edge` 属性自动避让 4 边 Dock；移动端 `< 768px` 自动收窄为 `4px` 细内框与四角 L 标（隐藏文字铭牌绝不遮挡 Dock）；`forced-colors: active` 与 `contrast="more"` 自动退隐。
4. **外部图标冷灰亮底屏槽**（[search.css](file:///home/aawei/searcher/web/src/components/searcher/search.css)、[launcher.css](file:///home/aawei/searcher/web/src/components/searcher/launcher.css)、[command-palette.css](file:///home/aawei/searcher/web/src/features/command-palette/command-palette.css)）：
   - 搜索引擎图标、首页书签瓷片 `.webapp-glyph`、命令面板引擎图标统一嵌入冷灰亮底屏槽（浅 `#F6F7FA` / 深 `#D8E0F5` + `2px` 硬框），并在 `retro` 下常驻 `grayscale(1) contrast(1.35)`（hover / focus 均不还原彩色），既立住极致单色像素味，又彻底避免深靛蓝底上 GitHub / Notion / X / Bing 等深色 Favicon 隐身。
5. **画布底纹升级**（[wallpaper.css](file:///home/aawei/searcher/web/src/components/wallpaper/wallpaper.css)）：
   - 浅色冷浅灰机身 `#DCDFE6` 叠清晰 `2px` 稀疏像素点阵网格（`10px` 间距避免移动端摩尔纹）；深色靛蓝夜空 `#10162B` 叠克制微亮像素星点网格；照片壁纸维持单色/高对比显影融入冷灰或靛蓝底色。

### 4.5 与 Phase 2 WebGPU 计划的协同对齐（M5 同步写入）

实施收口时须同步更新 [WEBGPU_SCENES_PHASE2_PLAN.md](file:///home/aawei/searcher/docs/plans/WEBGPU_SCENES_PHASE2_PLAN.md) 中 `hd2d-pixel`（`retro`）的媒介显影参数：
- **浅色 4 阶色带**（由 V2 鼠尾草绿迁移）：`#F6F7FA → #DCDFE6 → #8B96B2 → #161C30`；
- **深色 4 阶色带**（由 V2 炭橄榄迁移）：`#10162B → #222E57 → #7D92C9 → #F3F0E6`；
- 保留 `10%–15%` 16-bit 卡带 `--accent` 高光微光点缀、强制 `wobble = 0`（死守 `crispEdges`）与弱 GPU 降档禁用 FXAA 策略。

---

## 五、完整文件覆盖清单与 5 阶段里程碑（M1–M5）

覆盖全仓全部 **26 个**含 `[data-visual-style="retro"]` 的 CSS 文件（+ 公共底座 `tokens.css` 共 27 个 CSS）、全部相关 TSX / TS 模块与单测文档，零遗漏：

| 里程碑 | 目标与关键交付 | 涉及文件 |
| :--- | :--- | :--- |
| **M1** | 核心色板、硬件语义变量（替代旧 9-slice 变量）、PWA 状态栏查表、壁纸取色兜底、预设卡更名与文案更新 | [retro.css](file:///home/aawei/searcher/web/src/design-system/themes/retro.css)、[tokens.css](file:///home/aawei/searcher/web/src/design-system/tokens.css)、[theme-color.ts](file:///home/aawei/searcher/web/src/pwa/theme-color.ts)、[wallpaper-accent.ts](file:///home/aawei/searcher/web/src/design-system/wallpaper-accent.ts)、[appearance-presets.ts](file:///home/aawei/searcher/web/src/components/searcher/appearance-presets.ts)、[AppearanceSettingsTab.tsx](file:///home/aawei/searcher/web/src/app/AppearanceSettingsTab.tsx)、[AppearancePickerBody.tsx](file:///home/aawei/searcher/web/src/components/searcher/AppearancePickerBody.tsx)、[contracts.ts](file:///home/aawei/searcher/src/shared/contracts.ts)（注释） |
| **M2** | 新增 **22 枚 `16×16 crispEdges` 像素 Chrome 图标**模块与极轻量 **`RetroHomeHud`** 组件，零影响其余 3 套风格 | **NEW** `web/src/components/ui/retro-pixel-icons.tsx`、**NEW** `web/src/components/wallpaper/RetroHomeHud.tsx`；接入 [App.tsx](file:///home/aawei/searcher/web/src/App.tsx)、[ThemeCelestialIcon.tsx](file:///home/aawei/searcher/web/src/components/searcher/ThemeCelestialIcon.tsx)、[DockOrderList.tsx](file:///home/aawei/searcher/web/src/features/dock/DockOrderList.tsx)、[WorkspaceDock.tsx](file:///home/aawei/searcher/web/src/features/dock/WorkspaceDock.tsx)、[WindowFrame.tsx](file:///home/aawei/searcher/web/src/features/windowing/WindowFrame.tsx)、[SettingsShell.tsx](file:///home/aawei/searcher/web/src/app/SettingsShell.tsx)、[SearcherSearchInput.tsx](file:///home/aawei/searcher/web/src/components/searcher/SearcherSearchInput.tsx) |
| **M3** | 基础控件凹凸 Bevel、L3 双阶硬壳座台、干净窗口顶栏、命令面板、Dock、首页 4 文件与插画配色重构（11 个 CSS） | [primitives.css](file:///home/aawei/searcher/web/src/components/ui/primitives.css)、[window-frame.css](file:///home/aawei/searcher/web/src/features/windowing/window-frame.css)、[command-palette.css](file:///home/aawei/searcher/web/src/features/command-palette/command-palette.css)、[dock.css](file:///home/aawei/searcher/web/src/features/dock/dock.css)、[semantic.css](file:///home/aawei/searcher/web/src/components/searcher/semantic.css)、[global.css](file:///home/aawei/searcher/web/src/styles/global.css)、[wallpaper.css](file:///home/aawei/searcher/web/src/components/wallpaper/wallpaper.css)、[home-masthead.css](file:///home/aawei/searcher/web/src/features/home-masthead/home-masthead.css)、[search.css](file:///home/aawei/searcher/web/src/components/searcher/search.css)、[launcher.css](file:///home/aawei/searcher/web/src/components/searcher/launcher.css)、[illustrations.css](file:///home/aawei/searcher/web/src/components/illustrations/illustrations.css) |
| **M4** | 其余 **14 个业务 CSS** 全量收口，清理全部剩余 `border-image-slice`（累计清零 19 文件 39 处），落地设置页去套娃、AI `[YOU]` / `[AI]` 对偶框、预设冷灰/靛蓝微缩色块与整数倍像素排版 | [settings.css](file:///home/aawei/searcher/web/src/app/settings.css)、[auth.css](file:///home/aawei/searcher/web/src/app/auth.css)、[account.css](file:///home/aawei/searcher/web/src/app/account.css)、[trash.css](file:///home/aawei/searcher/web/src/app/trash.css)、[admin.css](file:///home/aawei/searcher/web/src/app/admin.css)、[admin-ops.css](file:///home/aawei/searcher/web/src/features/admin/admin-ops.css)、[admin-users-audit.css](file:///home/aawei/searcher/web/src/features/admin/admin-users-audit.css)、[ask-workspace.css](file:///home/aawei/searcher/web/src/features/ask/ask-workspace.css)、[ask-answer.css](file:///home/aawei/searcher/web/src/features/ask/ask-answer.css)、[document-editor.css](file:///home/aawei/searcher/web/src/features/documents/document-editor.css)、[documents-workspace.css](file:///home/aawei/searcher/web/src/features/workspace/documents-workspace.css)、[library-apps.css](file:///home/aawei/searcher/web/src/features/library/library-apps.css)、[apps.css](file:///home/aawei/searcher/web/src/components/searcher/apps.css)、[markdown.css](file:///home/aawei/searcher/web/src/components/searcher/markdown.css) |
| **M5** | 自动化单测更新、文档同步、包体守卫与 Playwright 双端实屏多轮打磨验收 | [glass-contrast.test.ts](file:///home/aawei/searcher/web/src/design-system/glass-contrast.test.ts)、[wallpaper-accent.test.ts](file:///home/aawei/searcher/web/src/design-system/wallpaper-accent.test.ts)、[manifest.test.ts](file:///home/aawei/searcher/web/src/pwa/manifest.test.ts)、[appearance-presets.test.ts](file:///home/aawei/searcher/web/src/components/searcher/appearance-presets.test.ts)、[AppearancePickerBody.test.tsx](file:///home/aawei/searcher/web/src/components/searcher/AppearancePickerBody.test.tsx)、[appearance-first-frame.test.ts](file:///home/aawei/searcher/web/src/app/appearance-first-frame.test.ts)、[state.test.ts](file:///home/aawei/searcher/web/src/app/state.test.ts)、[VISUAL_LANGUAGE.md](file:///home/aawei/searcher/docs/design/VISUAL_LANGUAGE.md)、[WEBGPU_SCENES_PHASE2_PLAN.md](file:///home/aawei/searcher/docs/plans/WEBGPU_SCENES_PHASE2_PLAN.md)、[CHANGELOG.md](file:///home/aawei/searcher/CHANGELOG.md) |

---

## 六、验证门禁、Playwright 实屏打磨闭环与风险守卫

### 6.1 自动化门禁与聚焦测试

1. **聚焦单测**：
   ```bash
   deno test -A \
     web/src/design-system/glass-contrast.test.ts \
     web/src/design-system/wallpaper-accent.test.ts \
     web/src/pwa/manifest.test.ts \
     web/src/components/searcher/appearance-presets.test.ts \
     web/src/components/searcher/AppearancePickerBody.test.tsx \
     web/src/app/appearance-first-frame.test.ts \
     web/src/app/state.test.ts
   ```
2. **全量静态门禁、单测与首包预算守卫**：
   ```bash
   deno task check:ui && deno task check:arch && deno task check:agents && deno task lint && deno task test && deno task check:bundle
   ```
   - 特别检查项：
     - `git grep -n "border-image-slice" web/src/` 确认旧 `1px` 9-slice 散写清零；
     - `git grep -n "点阵掌机" web/src/ src/` 确认旧文案清零；
     - `deno task check:bundle` 确认首包维持 `< 319488` bytes（`312.00 KiB`）gzip，且 `Fusion Pixel 12px` 在非 `retro` 模式下零下载。

### 6.2 Playwright 实屏像素打磨闭环（桌面 `1440×900 @2x` + 移动 `390×844 @2x`）

覆盖 **浅色 / 深色 / 高对比叠加** 全量核心界面逐页截屏实审：
- 首页（纯画布 + 自定义照片壁纸 + 搜索框聚焦激活态 + 书签/引擎图标单色亮底槽 + `RetroHomeHud` 与 4 边 Dock 避让）
- 外观弹层（验证紧凑标签单行零折行）
- 命令面板（验证双阶硬壳座台、单色亮底引擎图标与键盘选中光标 `▸`）
- 设置窗口（激活态 + 非激活态，验证无 4 层黑框套娃、干净顶栏与方形电源 LED）
- Design Lab 控件页 + Dialog（验证立体凹凸 Bevel、按下键程、10px 推槽 Slider、朱红危险键、`12px / 24px` 整数倍位图字无撕裂）
- 登录页、AI（`[YOU]` / `[AI]` 对偶框）与文档编辑页（验证长正文无衬线纯净可读）
- **四象限同屏并排对比**（`retro` vs `vivid` vs `nocturne`）：确认一眼分明、零撞脸；**任一核心画面实评 `< 9.2 / 10` 时立即原地打磨复截，直至达标**。

### 6.3 关键风险与完成宣告硬门禁

- **风险 1 · 首包余量偏紧**：新增 `retro-pixel-icons.tsx` 与 `RetroHomeHud.tsx` 须严控体积，若 `deno task check:bundle` 报超限，须立刻上报决策，严禁静默修改 `bundle-budget.json`。
- **风险 2 · `useVisualStyle` 渲染开销与首帧闪烁**：`RetroChromeIcon` 与 `RetroHomeHud` 读取外观须与首帧属性一致，确保 `standard` / `vivid` / `nocturne` 无闪烁、无多余重渲染；`check:ui` 须通过。
- **风险 3 · 完成宣告硬门禁**：收尾须提供逐项核销表（条目、`Done` / `Partial` / `Todo`、改动定位、实测证据），并优先派独立只读子代理对照本计划与 `git diff` 逐条审查；只要存在任意 `Partial`、`Todo` 或未实测项，严禁宣称完成。

---

## 七、M1–M5 实施核销与 V4 演进记录

### 7.1 由 V3 实屏反馈演进至 V4（彩色 16-bit 日系轻快掌机）

在完成 V3 全量实施与独立只读审查 P1/P2 修复后，用户基于实屏观感提出 4 项关键体验校准，已就地完成 V4 升格：
1. **浅色画布彻底去灰**：`#DCDFE6` 冷灰机身 → **纯白 `#FFFFFF` 像素微点纸**（晴空浅蓝顶栏 `#E6F1FE` + 三色 `5×5px` 日系掌机像素灯 + 深海蓝 `#263A66` 有色描边）；深色升级为 **星夜靛蓝 `#141C38`**（`#22305C` 屏面 + `#8EB4F5` 描边 + `#F5F3EC` 暖奶白墨）。
2. **与 `vivid` 鲜明撞色彻底拉开代差**：废除 `4px 4px 0` 右下斜向硬影与死黑框，全站 L3/L2 改用 **真 `2px` 像素阶梯缺角外框 + 正下方垂直 3D 积木底座**（`--retro-stage-shadow` / `--retro-keycap-shadow`，按压垂直下沉压平，高对比/forced-colors 自动回退平面 `2px` 硬边框）。
3. **100% 原生全彩应用与引擎图标**：移除全部 `grayscale(1)` 滤镜（`git grep` 确认 0 残留），书签、搜索引擎、命令面板图标保留原生全彩（`image-rendering: pixelated`）并嵌于亮底卡带槽（浅 `#FFFFFF` / 深 `#EEF4FF`）防深色隐身。
4. **全站统一 `Fusion Pixel 12px Proportional SC`（零新增字体）**：覆盖全站侧栏（AI 会话、笔记目录树、设置、管理台）、书签、命令面板、下拉菜单、桌面输入框，以及 AI 回答正文与笔记正文（严格锁 `12px / 24px` 整数倍，正文 `line-height: 1.9` + `0.03em` 字距；代码块保 `--font-mono`；iOS `@supports (-webkit-touch-callout: none)` 保留 `16px` 防缩放）。

### 7.2 自动化门禁与首包预算实测结果（V4 终态）

| 门禁命令 | 结果 | 关键实测输出 |
| :--- | :---: | :--- |
| 遗留清理 `git grep`（V2/V3 hex、`border-image-slice`、`点阵掌机`、`grayscale(1)`、废弃 token） | `PASS` | `ZERO_MATCHES` |
| `deno task check:ui` | `PASS` | `425` files, `0` violations |
| `deno task check:arch` | `PASS` | `659` files, `0` violations |
| `deno task check:agents` | `PASS` | `AGENTS.md and active doc references match the repository.` |
| `deno task check:e2e` | `PASS` | `E2E manifest covers 34 files.` |
| `deno task lint` | `PASS` | `Checked 785 files` |
| `deno task test` | `PASS` | `ok \| 1305 passed (50 steps) \| 0 failed (30.2s, 6 workers)` |
| `deno task check:bundle` | `PASS` | Raw `938.84 / 945.00 KiB`；Gzip **`309.59 / 312.00 KiB`**；Initial JS `5 / 12`；clean static entry |

### 7.3 全量实屏复核与收口说明
- 已通过隔离内存后端 + `web/dist/` + Playwright `@2x`（桌面 `1440×900` / 移动 `390×844`）完成 35 张实屏截图核验，覆盖浅 / 深 / 高对比 / `forced-colors` 全核心登录态界面：首页（`/`）、应用库（`/?view=apps`）、顶栏外观与头像弹层、命令面板（`Cmd+K`）、设置外观页（`/settings/appearance`）、Design Lab（`/design-lab`）、AI 对话页（`/ask`）、文档编辑器（`/?view=notes`）、管理后台与脏态条（`/admin`、`/admin/settings`）及回收站（`/trash`）。
- 本轮代码审查 P1/P2/P3 与实屏复核新捕获的 1 处 P1 缺陷（`ask-workspace.css:1428` `.ask-jump-latest` 玻璃规则漏加 `:not([data-visual-opaque="true"])`）均已修复并经复截与计算样式实测通过；补充脚本 `errors: []`、`consoleErrors: []`、`overflowIssues: []`；新增 `retro-pixel-icons.test.tsx` 并补齐 `glass-contrast.test.ts` 高对比 `--danger` 断言与 `wallpaper-accent.test.ts` V4 表面夹具。
