# Searcher 鲜明撞色（`vivid`）2.0 优化实施方案（定稿 · 冲刺 9.5+）

> 状态：**已完成（全 18 帧 2× 实屏、代码 Diff 复审、5 组 E2E 与全量门禁全部通过）**
> 基准文档：[VISUAL_LANGUAGE.md](../design/VISUAL_LANGUAGE.md)、[UI_CHECKLIST.md](../design/UI_CHECKLIST.md)、[VISUAL_UPGRADE_PLAN.md](../design/VISUAL_UPGRADE_PLAN.md)
> 适用分支基线：`0af7b64b`

> [!IMPORTANT]
> **已拍板决策、复审修订与施工实录微调摘要**
> 1. **已拍板（P2.1 辅墨白名单）**：用户已批准将 [VISUAL_LANGUAGE.md](../design/VISUAL_LANGUAGE.md) 中辅墨 `--vivid-secondary` 白名单由 **5 处扩至 6 处**（新增处仅限流式思考态瞬时出现的 `6×6px` 双墨指示块，面积占比 `< 0.01%`）。
> 2. **复审策略调整（P0.2 / P1.1 浅色墨色保纯）**：浅色模式**取消**把静息墨线洗灰为 `#4A4945` 的原方案，改为**浅色严守纯黑墨 `#18181B`**、通过「线宽分级（`1px` 静态结构线 / `1.5px` 控件 / `2px` 主框）+ 静息去冗余阴影」降噪，防止浅色窗内退化成灰边 `standard`；仅深色模式使用三阶亮度墨线（`#7E8294` / `#C4C7D2` / `#F4F4F5`）消除暗室白线眩光。
> 3. **复审增补与预算调整**：补入**深色冷石墨印刷块影**（修复 `#000000` 在 `#181A22` 上对比仅 `1.21:1` 几乎隐形的问题）、**纯画布无图无植物态瑞士印样版心线框**（补齐默认预设右半屏空旷感），以及 Slider 锐角化、普通 `.button--danger` 去粉底发虚、浅/深三线表表头对齐、`.ask-svg-preview__tabs` 与 `library-apps` / `account` / `admin-users-audit` 统一收口；相应地将全仓 `vivid` CSS 净增预算由 `<= +280` 行显式调整为 **`<= +340` 行**，零新 TSX / 零新字体 / 零模糊三项硬约束不变。
> 4. **施工实录微调与代码 Diff 复审修复（均已同步代码与规范）**：
>    - **深色冷石墨块影色值校准**：原计划 `#3B4154`（RGB spread `25`）/ hover `#444B60`（spread `28`）触发既有 [glass-contrast.test.ts](../../web/src/design-system/glass-contrast.test.ts) 中性石墨守卫（`spread <= 20`），已微调为 **`#3D414D` / hover `#474B57`**（`spread = 16`，对比度 `#0E0F13` `1.88/2.20:1`、`#181A22` `1.70/1.99:1`、`#1E212B` `1.58/1.84:1`）。
>    - **2× 实屏与日志期间修复 2 项真实缺陷**：① `ask-workspace.css` 覆写 `.ask-thread__messages-inner .ask-assistant-body :is(h1, h2, h3)` 与 `.ask-empty-hero__title` 为 `--font-vivid-display`（消除打开 Ask 窗口时触发 `noto-serif-sc` 字体下载的根因）；② `documents-workspace.css` 新增 `[data-visual-style="vivid"] [data-slot="button"].documents-tag-chip { border-radius: var(--radius-sm); }`（消除待办 `未完成/全部` 圆胶囊破绽）。
>    - **独立只读子代理自审修复 2 项无障碍细节**：① `ask-answer.css` 将 vivid SVG Tab 规则合入 `@media (forced-colors: none)`，避免覆盖 `forced-colors: active` 系统高亮色；② `ask-workspace.css` 将 `.ask-sidebar__streaming-dot` 的 `position: relative` 限缩至触控/无 hover 端并修正 `prefers-reduced-motion` 下 hover/聚焦时 `opacity: 0` 让位优先级。
>    - **代码 Diff 终审修复 2 处 Bug 并收口双口径 CSS 预算**：① `primitives.css` 为 `[data-slot="alert-dialog-content"] .button--danger` 显式补齐 `:hover` 深红实底与 `:active` `var(--danger)` 背景，防止普通 `.button--danger:hover` 粉底击穿造成白字不可读（已在 `V12f-alertdialog-hover.png` 实屏确认修复）；② `primitives.css` 为 `@media (prefers-reduced-motion: reduce)` 下 vivid 按钮/选择框补齐 `:not(:disabled, [data-disabled])` 提升特异性至 `(0,4,0)`；③ 精简 `vivid.css`、`ask-answer.css`、`ask-workspace.css` 冗余行，使**双口径**（`vivid`-scoped **`+322`**、全仓 21 个改动 CSS 文件原始 `git diff --numstat` **`+334`**）**均严格 `<= +340` 行**。

---

## 一、文档定位、现状基线与核心目标

本方案针对当前四象限视觉风格中的 **鲜明撞色（`vivid` · 孔版双墨）**，在保持其「工程最轻、字体最小、100% 实色零模糊、画廊装帧壁纸」核心优势的前提下，系统性补齐纸温统一、暗室三阶墨线与冷石墨块影、浅色纯黑线宽降噪、排印一致性、纯画布版心与全部漏网接缝，将其综合评分从 **8.9（加权 8.92）** 推进至 **9.5+（预期 9.56 / 10）**。

> [!NOTE]
> 本文档严格区分**静态审计事实**（当前 CSS 体量、Token 缺口、暗影对比度、字体与 WCAG 数学验算）与**预期目标分**（P0 9.24 / P1 9.43 / P2 9.56）。每个阶段实施完成后，须基于第七章 18 帧 2x 实屏清单复评并回填第八章「实测」列，严禁以预期分代替实测结果。

### 1. 现状客观基线（静态审计 + 既有门禁）
- **当前综合评估分**：**8.9 / 10**（精确加权 **8.92**：美学辨识度 9.0 / 长期工作舒适度 8.3 / 壁纸与多场景适配 9.3 / 交互手感 9.1 / 跨端兼容与性能 9.4 / 工程维护 9.0）。
- **现有代码体量**：核心主题文件 [vivid.css](../../web/src/design-system/themes/vivid.css) **360 行**，全仓 `vivid` 相关 CSS 约 **1,786 行 / 30 个文件**，展示字体 `Space Grotesk Variable` 仅 **`21.8 KB`**（单一 Latin variable `.woff2`）。
- **既有强项**：L1/L2/L3 边框体系雏形、纯 CSS 四层「画廊装帧」壁纸（顶栏落净纸天头、Dock 侧厚卡纸、高调暗壁纸柔和压光）、四角错位套准标与试色条、`75ms` 利落位移按压手感，以及高对比度模式下完整保留硬框硬影骨架。

### 2. 目标签名美学
**「孔版双墨 × 瑞士现代主义精密工作台（外硬内净 · 浅纯黑深三阶）」**
- 保留 100% 实色零模糊、版画纸底色、画廊装帧壁纸与机械触感；
- 浅色严守 `#18181B` 纯黑印刷墨与线宽阶梯，深色以三阶石墨银线 + 冷石墨印刷块影恢复立体层次与暗室舒适度；
- 全站几何无衬线 + 黑体排印、窗内次级件静息去影与纯画布瑞士印样版心，让 `vivid` 成为兼具辨识度与全天候可读性的主力级主题。

### 3. 硬性非目标与预算红线（Out of Scope & Hard Budgets）
1. **零新增 JS 运行时分支与 React 组件**：除同步 [wallpaper-accent.ts](../../web/src/design-system/wallpaper-accent.ts) 中 `STYLE_PROFILES.vivid.surfaces` 的表面常量（确保壁纸派生色 AA 校验与实屏表面一致）外，不改动业务 TSX/TS 逻辑。
2. **零新增 Web 字体包**：继续复用既有 `Space Grotesk Variable`（`21.8 KB`）与 `Inter Variable` / 系统黑体栈。
3. **100% 实色零模糊守恒**：继续保持 `data-visual-opaque="true"` 与全站 `backdrop-filter: none`。
4. **不修改既有主画布背景色与 6 组强调色**：保持浅色 `--background: #F5F5F3` / 深色 `--background: #0E0F13` 不变（保障 [theme-color.ts](../../web/src/pwa/theme-color.ts) 与 [manifest.test.ts](../../web/src/pwa/manifest.test.ts) 零破坏），不改变既有 6 组 `--accent` / `--vivid-fill` 色值。
5. **CSS 增量预算**：全仓 `vivid` 相关 CSS 净增控制在 **`<= +340` 行**（总计 **`<= 2,130` 行**，由初版 `<= +280` 行经二次复审显式调整）。如施工中突破预算须立即上报决策，严禁事后改文档预期圆场。
6. **不修改数据库 Schema、API 路由契约、既有键盘/Escape 层栈与无障碍语义**（`aria-label` / `sr-only` / 移动端分级热区）。

---

## 二、承诺溯源对照表（计划保真硬门禁）

本表完整溯源初版全部 14 项承诺及二次复审新增的 6 项硬修正（共 **20 项**），所有调整均置顶明示，零静默丢项：

| 序号 | 承诺 / 复审项 | 计划落位 | 状态 | 备注 |
| :---: | :--- | :--- | :---: | :--- |
| 1 | 浅色暖纸子表面 Token 温阶校准（消除暖纸夹冷灰） | P0.1 | `保留` | — |
| 2 | 孔版双墨 `--syntax-*` 色板 + AA 单测 + `wallpaper-accent.ts` 同步 | P0.1 | `保留` | — |
| 3 | 边框阶梯体系（原“浅/深均用三阶亮度墨线”） | P0.2 | `调整` | 浅色改为纯黑 `#18181B` 线宽分级（`1px/1.5px/2px`）避免洗灰；深色保留三阶亮度墨线（`#7E8294`/`#C4C7D2`/`#F4F4F5`） |
| 4 | 统一中英展示排印（去宋体混排、覆盖 Markdown/ProseMirror `h1-h3`）+ 修正 `admin.css` `--font-retro-numeric` | P0.3 | `保留` | — |
| 5 | 纯 CSS 全局定制 `svg.lucide` 几何方头折角笔触 | P0.3 | `保留` | — |
| 6 | 修复有图壁纸开窗后居中搜索框 `.hero` 幽灵残影 | P0.4 | `保留` | — |
| 7 | 补齐首页内联 AI 回答卡（`inline-ai.css`）`vivid` 适配 | P0.4 | `保留` | — |
| 8 | 贯彻「外硬内净」窗内次级静息件减噪、hover 浮影 | P1.1 | `保留` | — |
| 9 | 补齐长尾浮层与分页纸面（`note-mention-picker.css`、`editor-ai-assist.css`、`conflict-dialog.css`、`document-pagination.css`） | P1.2 | `保留` | — |
| 10 | 纯 CSS 双墨交替 AI 思考与侧栏流式指示器 | P2.1 | `保留` | **已拍板**：`VISUAL_LANGUAGE.md` 辅墨白名单由 5 处扩至 6 处 |
| 11 | 移动端图片模式保留 `6px` 四角微缩套准标（仅隐藏试色条） | P2.2 | `保留` | — |
| 12 | 空态插画铜版线条加墨与套准十字增强（`illustrations.css`） | P2.2 | `保留` | — |
| 13 | 浅/深/高对比/壁纸/桌面/移动 2x 实屏回归验收与文档收口 | P2.3 | `保留` | — |
| 14 | 硬约束（原“零新 TSX/字体/模糊，CSS 净增 `<= +280` 行”） | 第一章第 3 节 | `调整` | 零新 TSX/字体/模糊不变；因纳入复审 6 项增补，CSS 净增预算显式调至 `<= +340` 行 |
| 15 | **复审新增**：深色非强调色硬影升级冷石墨块影（`#3B4154` / hover `#444B60`） | P0.2 | `保留` | 修复 `#000000` 在 `#181A22` 上 `1.21:1` 几乎隐形 |
| 16 | **复审新增**：浅/深三线表 `--border-table-header` 对称校准 | P0.1 | `保留` | 修复浅色仍为 `rgb(0 0 0 / 0.18)` 软灰 |
| 17 | **复审新增**：同步 `vivid.css` L194 `[data-ink-polarity="dark"]` 与 `window-frame.css` 双 `1px` 几何防线 | P0.2 / 第五章 | `保留` | 防缩窄 `960px` 窗内宽及 E2E 回归 |
| 18 | **复审新增**：统一 `library-apps.css` / `account.css` / `admin-users-audit.css` 静息框与阴影 | P1.1 | `保留` | 消除同屏两套框 |
| 19 | **复审新增**：Slider 锐角化、普通 `.button--danger` 去粉底发虚、`.ask-svg-preview__tabs` 锐角适配 | P1.2 | `保留` | 修复违背 `2–4px` 几何规范的圆胶囊破绽 |
| 20 | **复审新增**：纯画布无图无植物态瑞士印样版心线框与右缘标尺刻度 | P2.2 | `保留` | 补齐默认预设右半屏空旷感 |

---

## 三、已识别的 11 项核心缺陷与接缝总览（V1–V11）

| 编号 | 缺陷与接缝描述 | 精确源码定位 | 解决阶段 |
| :--- | :--- | :--- | :---: |
| **V1** | **浅色纸面冷暖割裂**：主画布为暖中性 `#F5F5F3`（非活跃窗壳 `#ECECE9`），但漏覆写 `--surface-soft`、`--surface-titlebar`、`--surface-code-well`、`--surface-document-desk`、`--apps-window-canvas`、`--surface-stage`、`--surface-chip` 与 `--muted`，导致窗口内部沿用 `standard` 冷蓝灰（`#F1F2F5` / `#F6F7F9` / `#FAFAFB` / `#63636A`）。 | [vivid.css](../../web/src/design-system/themes/vivid.css#L2-L21) | P0.1 |
| **V2** | **缺少孔版专属代码高亮**：`pebble` 与 `retro` 均已定义并测试专属 `--syntax-*`，唯独 `vivid` 沿用 `standard` 柔和语法色，且 [glass-contrast.test.ts](../../web/src/design-system/glass-contrast.test.ts) 无 `vivid` 语法色 AA 校验。 | [vivid.css](../../web/src/design-system/themes/vivid.css)、[glass-contrast.test.ts](../../web/src/design-system/glass-contrast.test.ts) | P0.1 |
| **V3** | **深色边框惨白刺眼 + 硬影隐形**：深色全部边框一刀切 `#E4E4E7`，眩光强且缺 L1/L2/L3 区分；同时窗内 `#000000` 硬影落在 `#181A22` 仅 **`1.21:1`**、落在 `#1E212B` 仅 **`1.31:1`**，暗色硬偏移质感几乎消失；`vivid.css` L194 `[data-ink-polarity="dark"]` 亦硬编码 `#E4E4E7`。 | [vivid.css](../../web/src/design-system/themes/vivid.css#L119-L135)、[vivid.css](../../web/src/design-system/themes/vivid.css#L194) | P0.2 |
| **V4** | **中英排印分裂与 Token 串味**：`--font-vivid-display` 含 `var(--font-serif)`，致窗口/文档/登录/Markdown 标题中文走宋体而刊头月份/条目走黑体；[admin.css](../../web/src/app/admin.css#L348) 误引 `var(--font-retro-numeric)`。 | [vivid.css](../../web/src/design-system/themes/vivid.css#L25)、[admin.css](../../web/src/app/admin.css#L348) | P0.3 |
| **V5** | **图标笔触零定制**：`vivid` 沿用默认圆头 Lucide 笔触，与 `2px` 锐角印刷墨框气质脱节。 | [vivid.css](../../web/src/design-system/themes/vivid.css) | P0.3 |
| **V6** | **首页开窗残影与内联 AI 穿帮**：[home-layouts.css](../../web/src/features/home-layouts/home-layouts.css#L18) 仅对 `pebble` 隐退开窗被遮挡 `.hero`，`vivid` 遗漏导致 `2px` 黑框搜索条残留 `0.12` 幽灵灰框；[inline-ai.css](../../web/src/features/inline-ai/inline-ai.css) 完全无 `vivid` 规则。 | [home-layouts.css](../../web/src/features/home-layouts/home-layouts.css#L15-L20)、[inline-ai.css](../../web/src/features/inline-ai/inline-ai.css) | P0.4 |
| **V7** | **窗内高频区黑框疲劳与分散接缝**：[primitives.css](../../web/src/components/ui/primitives.css#L1572)、[ask-workspace.css](../../web/src/features/ask/ask-workspace.css#L2139-L2218) 及 [library-apps.css](../../web/src/features/library/library-apps.css#L85-L95)、[account.css](../../web/src/app/account.css#L39-L45)、[admin-users-audit.css](../../web/src/features/admin/admin-users-audit.css#L204-L209) 静息态次级件/只读 chip 常驻硬框硬影；4 个长尾浮层与分页 CSS 缺适配。 | 见上列文件及 [note-mention-picker.css](../../web/src/features/ask/note-mention-picker.css)、[editor-ai-assist.css](../../web/src/features/documents/editor-ai-assist.css)、[conflict-dialog.css](../../web/src/components/searcher/conflict-dialog.css)、[document-pagination.css](../../web/src/features/documents/document-pagination.css) | P1.1 / P1.2 |
| **V8** | **签名微交互与移动端印样缺口**：AI 思考态仍为普通圆点；[wallpaper.css](../../web/src/components/wallpaper/wallpaper.css#L413-L422) 移动端图片模式一刀切隐藏全部 `::after` 套准标；[illustrations.css](../../web/src/components/illustrations/illustrations.css#L201-L217) 铜版细线对比偏弱。 | [ask-workspace.css](../../web/src/features/ask/ask-workspace.css#L105)、[wallpaper.css](../../web/src/components/wallpaper/wallpaper.css#L413-L422)、[illustrations.css](../../web/src/components/illustrations/illustrations.css#L201-L217) | P2.1 / P2.2 |
| **V9** | **控件几何与语义破绽**：Slider 仍为 `999px` 圆胶囊+圆球软影（违背 `2–4px` 锐角规范）；非弹窗普通 `.button--danger` 极淡粉底塞重黑框发虚；`.ask-svg-preview__tabs` 仍为圆胶囊。 | [primitives.css](../../web/src/components/ui/primitives.css#L484-L504)、[primitives.css](../../web/src/components/ui/primitives.css#L634-L646)、[primitives.css](../../web/src/components/ui/primitives.css#L1590)、[ask-answer.css](../../web/src/features/ask/ask-answer.css#L158-L185) | P1.2 |
| **V10** | **浅/深三线表表头线不对称**：深色显式设了实线表头 `--border-table-header: #E4E4E7`，浅色漏设仍沿用 `rgb(0 0 0 / 0.18)` 软灰。 | [vivid.css](../../web/src/design-system/themes/vivid.css#L127) | P0.1 |
| **V11** | **默认纯画布开箱右半屏空旷**：[appearance-presets.ts](../../web/src/components/searcher/appearance-presets.ts#L67-L88) 中 `vivid-contrast` 默认关闭植物（`botanicalScene: null`）且去除了点阵，`1440×900` 右侧约 35% 屏幕缺乏视觉承托。 | [appearance-presets.ts](../../web/src/components/searcher/appearance-presets.ts#L67-L88)、[wallpaper.css](../../web/src/components/wallpaper/wallpaper.css) | P2.2 |

---

## 四、三阶段详细实施蓝图（P0 → P1 → P2）

### 阶段 P0：根基校准与穿帮修补（预期：`8.92 → 9.24`）

目标：一次性解决纸温割裂、表头不对称、暗室白线刺眼与硬影隐形、语法色缺失、字体分裂、图标零定制与两处显性穿帮（`.hero` 残影与内联 AI 卡片）。

#### P0.1 暖纸子表面统一、表头线对称、孔版 `--syntax-*` 与壁纸派生色对齐（解决 V1 / V2 / V10）
- **涉及文件**：[tokens.css](../../web/src/design-system/tokens.css)、[vivid.css](../../web/src/design-system/themes/vivid.css)、[wallpaper-accent.ts](../../web/src/design-system/wallpaper-accent.ts)、[glass-contrast.test.ts](../../web/src/design-system/glass-contrast.test.ts)
- **实施要点**：
  1. 在 [tokens.css](../../web/src/design-system/tokens.css#L67) `:root` 默认占位处补齐 `--vivid-ink-border-quiet: var(--border);` 与 `--vivid-ink-border-focus: var(--border-control);`，通过 `pnpm run check:ui` 的 `undefined-css-token` 检查。
  2. 在 [vivid.css](../../web/src/design-system/themes/vivid.css) 显式声明浅/深版画纸子表面色梯与对称三线表表头（不改动既有 `--background` `#F5F5F3` / `#0E0F13` 与 6 组 `--accent` / `--vivid-fill`）：

     | Token | 浅色值 | 浅色对比度验算 | 深色值 | 深色对比度验算 |
     | :--- | :--- | :--- | :--- | :--- |
     | `--surface-titlebar` | `#FAF9F6` | `fg #18181B` = **16.83:1**；`muted #575652` = **6.98:1** | `#13151C`（维持） | — |
     | `--surface-code-well-base` / `--surface-code-well` | `#F2F1EC` | `orange #C2410C` = **4.58:1**；`teal #0F766E` = **4.84:1**；`muted #575652` = **6.50:1** | `#111319` | `muted #A1A1AA` = **7.24:1**；全 6 强调色 **6.82–16.89:1** |
     | `--apps-window-canvas` | `#F2F1EC` | 同上 | `#12141B` | — |
     | `--surface-soft` | `#F1F0EB` | `orange` = **4.54:1**；`teal` = **4.80:1**；`rose` = **5.67:1**；`blue` = **5.87:1**；`violet` = **6.23:1**；`wp` = **6.24:1**；`mono` = **15.53:1**；`muted` = **6.44:1** | `#232632`（维持） | `muted #A1A1AA` = **5.87:1** |
     | `--surface-document-desk` / `--surface-stage` | `#F1F0EB` | 同上 | `#0B0C10`（desk）/ `#111319`（stage） | — |
     | `--surface-chip-base` / `--surface-chip` | `#ECEAE4` | `fg #18181B` = **14.73:1**；`muted #575652` = **6.11:1** | `#20232E` | — |
     | `--surface-document-paper` | `#FFFFFF` | — | `#181A22` | — |
     | `--muted` | `#575652` | on `#F5F5F3` = **6.73:1**；on `#FFFFFF` = **7.35:1** | `#A1A1AA` | on `#0E0F13` = **7.47:1**；on `#181A22` = **6.77:1** |
     | `--ink-faint` | `#787670` | 辅助页码与分隔 | 沿用暗色默认 | — |
     | `--border-table-header` | `#18181B` | 与三线表 `1.5px` 顶/底墨线统一对称 | `var(--vivid-ink-border)` | 随暗色 L2 主墨 `#C4C7D2` |

  3. 在 [vivid.css](../../web/src/design-system/themes/vivid.css) 补齐**孔版印刷 `--syntax-*` 色板**（全色值已对 `--surface-code-well` 完成 WCAG AA `>= 4.5:1` 数学验算）：

     | Token | 浅色值（on `#F2F1EC`） | 浅色对比度 | 深色值（on `#111319`） | 深色对比度 |
     | :--- | :--- | :---: | :--- | :---: |
     | `--syntax-keyword` | `var(--accent)` | **4.58–15.67:1**（6 预设全过） | `var(--accent)` | **6.82–16.89:1**（6 预设全过） |
     | `--syntax-title` | `#18181B` | **15.67:1** | `#F4F4F5` | **16.89:1** |
     | `--syntax-string` | `#0E6B50` | **5.74:1** | `#4DE0B2` | **11.16:1** |
     | `--syntax-number` | `#1A4BB8` | **6.77:1** | `#7AB6FF` | **8.81:1** |
     | `--syntax-attr` | `#A23B0A` | **5.86:1** | `#FBB04B` | **10.09:1** |
     | `--syntax-builtin` | `#0D6478` | **5.97:1** | `#5AD9EC` | **11.11:1** |
     | `--syntax-meta` | `#5532A8` | **7.71:1** | `#C0A4FF` | **8.84:1** |
     | `--syntax-comment` | `#5E5D58` | **5.83:1** | `#9B9FA8` | **7.00:1** |
     | `--syntax-addition` | `#0E6B42` | **5.80:1** | `#5BE3AE` | **11.53:1** |
     | `--syntax-deletion` | `#B21D2E` | **5.97:1** | `#FF8095` | **7.76:1** |

  4. 在 `[data-visual-style="vivid"][data-contrast="more"]`（及暗色 HC）中显式将 `--surface-code-well-base`、`--surface-code-well`、`--surface-chip-base`、`--surface-chip`、`--surface-document-desk`、`--apps-window-canvas`、`--surface-stage`、`--surface-document-paper` 重置为纯中性 HC 表面，并将 `--border-table-header` 收束为 `var(--border-control)`，避免暖纸灰底残留到高对比度模式。
  5. 同步更新 [wallpaper-accent.ts](../../web/src/design-system/wallpaper-accent.ts) 中 `STYLE_PROFILES.vivid.surfaces`：
     - `light.surfaceSoft = [0xf1, 0xf0, 0xeb]`
     - `light.extraSurfaces = [[0xf2, 0xf1, 0xec]]`
     - `dark.extraSurfaces = [[0x11, 0x13, 0x19]]`
  6. 在 [glass-contrast.test.ts](../../web/src/design-system/glass-contrast.test.ts) 新增 `vivid` 10 项 `--syntax-*` × 6 静态强调色 × 浅/深 AA 校验用例。

#### P0.2 浅色纯黑墨线宽分级 + 深色三阶墨线与冷石墨印刷块影（解决 V3）
- **涉及文件**：[tokens.css](../../web/src/design-system/tokens.css)、[vivid.css](../../web/src/design-system/themes/vivid.css)、[window-frame.css](../../web/src/features/windowing/window-frame.css)、[primitives.css](../../web/src/components/ui/primitives.css)、[settings.css](../../web/src/app/settings.css)、[admin.css](../../web/src/app/admin.css)、[ask-workspace.css](../../web/src/features/ask/ask-workspace.css)
- **浅纯黑 / 深三阶墨线阶梯表**：

  | 墨线令牌 | 浅色值（严守纯黑墨） | 浅色帧宽与职责 | 深色值（三阶亮度降眩光） | 深色对比度（全表面 `>= 3:1`） |
  | :--- | :--- | :--- | :--- | :--- |
  | `--vivid-ink-border-quiet` | `#18181B` | **`1px`** 静态结构线 / 分组框（靠细线退让，**不洗灰**） | `#7E8294` | on `#0E0F13` **5.02:1**；on `#181A22` **4.55:1**；on `#1E212B` **4.21:1**；on `#232632` **3.95:1** |
  | `--vivid-ink-border` | `#18181B` | **`2px`** 独立卡片、非激活窗框、画廊画框、hover 边界 | `#C4C7D2` | on `#0E0F13` **11.35:1**；on `#181A22` **10.29:1**；on `#232632` **8.92:1**（较 `#E4E4E7` 柔和约 20%） |
  | `--vivid-ink-border-focus` | `#18181B` | **`2px`** 活跃顶层窗口、焦点态、弹窗/命令面板 | `#F4F4F5` | on `#0E0F13` **17.43:1** |

- **帧级绑定与表单态**：
  - 浅色：`--vivid-frame-l1: 1px solid var(--vivid-ink-border-quiet);`、`--vivid-frame-l2: 2px solid var(--vivid-ink-border);`、`--vivid-frame-l3: 2px solid var(--vivid-ink-border-focus);`。
  - 深色：`--vivid-frame-l1: 1.5px solid var(--vivid-ink-border-quiet);`、`--vivid-frame-l2: 2px solid var(--vivid-ink-border);`、`--vivid-frame-l3: 2px solid var(--vivid-ink-border-focus);`。
  - 深色表单边界：`--field-border: var(--vivid-ink-border-quiet);`、`--field-border-hover: var(--vivid-ink-border);`、`--field-border-focus: var(--vivid-ink-border-focus);`（配合 `--shadow-field-focus` 电光实影）。
  - 高对比度模式（`[data-visual-style="vivid"][data-contrast="more"]`）下三阶全部收束为 `var(--border-control)`（浅 `#000000` / 深 `#FFFFFF`）。

- **深色冷石墨印刷块影（替换隐形 `#000000`）**：

  | 阴影令牌 | 深色新值 | 对比度验算（vs 旧 `#000000`） |
  | :--- | :--- | :--- |
  | `--vivid-shadow-sm` | `2px 2px 0 #3B4154` | vs `#0E0F13` **1.89:1**（旧 1.10）/ vs `#181A22` **1.71:1**（旧 1.21）/ vs `#1E212B` **1.58:1**（旧 1.31） |
  | `--vivid-shadow-md` | `4px 4px 0 #3B4154` | 同上 |
  | `--vivid-canvas-shadow-md` | `4px 4px 0 #3B4154` | 与窗内统一冷石墨印刷块影体系 |
  | `--shadow-l2-framed` | `3px 3px 0 #3B4154` | 同上 |
  | `--vivid-shadow-hover-sm` | `3px 3px 0 #444B60` | vs `#0E0F13` **2.21:1** / vs `#181A22` **2.00:1** / vs `#1E212B` **1.85:1** |
  | `--vivid-shadow-hover-md` | `5px 5px 0 #444B60` | 同上 |

- **既有防线同步核查**：
  - 核查 [vivid.css](../../web/src/design-system/themes/vivid.css#L194) 的 `[data-ink-polarity="dark"]` 硬编码 `#E4E4E7`，随暗色主墨评估并确保 [glass-contrast.test.ts](../../web/src/design-system/glass-contrast.test.ts#L1055) 全通过；
  - [window-frame.css](../../web/src/features/windowing/window-frame.css#L397-L403) 必须维持 `border: 1px solid ...` + `box-shadow: 0 0 0 1px ...` 双 `1px` 写法（活跃态用 `--vivid-ink-border-focus`，非活跃态用 `--vivid-ink-border`），严禁改为 `border: 2px` 挤压 `960px` 窗口内宽。

#### P0.3 排印统一 + 几何方头 Lucide 图标笔触（解决 V4 / V5）
- **涉及文件**：[vivid.css](../../web/src/design-system/themes/vivid.css)、[markdown.css](../../web/src/components/searcher/markdown.css)、[document-editor.css](../../web/src/features/documents/document-editor.css)、[document-pagination.css](../../web/src/features/documents/document-pagination.css)、[inline-ai.css](../../web/src/features/inline-ai/inline-ai.css)、[admin.css](../../web/src/app/admin.css)
- **具体改动**：
  1. 在 [vivid.css](../../web/src/design-system/themes/vivid.css#L25) 将 `--font-vivid-display` 由 `"Space Grotesk Variable", var(--font-serif), var(--font-sans)` 改为 `"Space Grotesk Variable", var(--font-sans)`，全站展示层统一为**几何无衬线拉丁 + 粗黑体中文**（纯正瑞士印刷体系）。
  2. 在 `markdown.css`、`document-editor.css`、`document-pagination.css`、`inline-ai.css` 为 `[data-visual-style="vivid"]` 显式覆写 `:is(h1, h2, h3)`：`font-family: var(--font-vivid-display); font-weight: 700; letter-spacing: -0.02em;`，消除基线 `var(--font-serif)` 遗留的宋体混排。
  3. 修正 [admin.css](../../web/src/app/admin.css#L348) 误用的 `font-family: var(--font-retro-numeric)` 为 `font-family: var(--font-mono)`。
  4. 在 [vivid.css](../../web/src/design-system/themes/vivid.css) 的 `@media (forced-colors: none)` 块内新增 5 行纯 CSS（0 TSX 改动）：
     ```css
     [data-visual-style="vivid"]:not([data-contrast="more"]) svg.lucide {
         stroke-width: 1.9;
         stroke-linecap: square;
         stroke-linejoin: miter;
     }
     ```

#### P0.4 补齐首页开窗 `.hero` 隐退与内联 AI 回答卡适配（解决 V6）
- **涉及文件**：[home-layouts.css](../../web/src/features/home-layouts/home-layouts.css)、[inline-ai.css](../../web/src/features/inline-ai/inline-ai.css)
- **具体改动**：
  1. 将 [home-layouts.css](../../web/src/features/home-layouts/home-layouts.css#L18) 的有图壁纸开窗退让规则扩展为同时覆盖 `pebble` 与 `vivid`：
     ```css
     :is([data-visual-style="pebble"], [data-visual-style="vivid"]):not([data-contrast="more"]) .app-shell[data-home="true"][data-wallpaper-image="true"][data-hero-occluded="true"] .hero:not(:focus-within) {
         opacity: 0;
     }
     ```
  2. 在 [inline-ai.css](../../web/src/features/inline-ai/inline-ai.css) 新增 `@media (forced-colors: none)` 下的 `[data-visual-style="vivid"]` 适配块：
     - `.inline-ai-card`：`--inline-ai-top-edge: transparent; background: var(--surface-solid); border: var(--vivid-frame-l2); box-shadow: var(--vivid-canvas-shadow-md); -webkit-backdrop-filter: none; backdrop-filter: none;`
     - `.inline-ai-header` / `.inline-ai-sources` / `.inline-ai-footer`：统一使用 `var(--vivid-frame-l1)` 同级细线（浅 `1px #18181B` / 深 `1.5px #7E8294`）分隔。
     - `.inline-ai-body .ask-assistant-body.markdown :is(h1, h2, h3)`：`font-family: var(--font-vivid-display); font-weight: 700; letter-spacing: -0.02em;`。

---

### 阶段 P1：外硬内净降噪、分散件统一与控件破绽修复（预期：`9.24 → 9.43`）

目标：降低重度工作台长时间阅读的边框压迫感（浅色保纯黑锋利感、深色用三阶亮度），补齐全部漏网长尾浮层、分散组件与违背几何规范的破绽控件。

#### P1.1 窗内高频工作区「外硬内净」减噪与分散件统一（解决 V7 主体）
- **涉及文件**：[primitives.css](../../web/src/components/ui/primitives.css)、[ask-workspace.css](../../web/src/features/ask/ask-workspace.css)、[ask-answer.css](../../web/src/features/ask/ask-answer.css)、[document-editor.css](../../web/src/features/documents/document-editor.css)、[library-apps.css](../../web/src/features/library/library-apps.css)、[account.css](../../web/src/app/account.css)、[admin-users-audit.css](../../web/src/features/admin/admin-users-audit.css)、[admin.css](../../web/src/app/admin.css)
- **分层减噪铁律**：
  - **保留 `2px` 实体硬框 + 常驻硬影（外硬 / 主视觉锚点）**：
    - 首页画布悬浮件（搜索框、Dock、展签卡、画廊壁纸框）；
    - 桌面窗口外框、弹窗、Popover、下拉菜单、命令面板、浮动 Toast/StatusBanner；
    - 主 CTA（`.button--primary`）、弹窗危险确认键（`[data-slot="alert-dialog-content"] .button--danger`）、AI 用户消息气泡；
    - 激活态（Segmented/Tabs 滑块、激活 Dock、激活侧栏项、选中预设卡）。
  - **静息去影、悬停抬影、聚焦显框（内净 / 高频次级件）**：
    1. [primitives.css](../../web/src/components/ui/primitives.css#L1572)：`.button--subtle`、`[data-slot="select-trigger"]`、`[data-slot="native-select"]` **静息态去掉常驻阴影**——浅色保持锐利 `1.5px solid var(--vivid-ink-border)`（保黑墨锋利感），深色使用 `1.5px solid var(--vivid-ink-border-quiet)`（降眩光）；`:hover` 时统一升至 `border-color: var(--vivid-ink-border); transform: translate(-1px, -1px); box-shadow: var(--vivid-shadow-sm);`；`:active` 压平为 `transform: translate(1px, 1px); box-shadow: none;`（遵守 `prefers-reduced-motion: reduce`）。
    2. [ask-workspace.css](../../web/src/features/ask/ask-workspace.css)：`.ask-sidebar__new-btn`、`.ask-header__left` / `.ask-header__right`、`.ask-composer__send-btn:is(:disabled, [data-empty="true"])` 静息态去常驻阴影（浅保 `1.5px #18181B`、深用 `1.5px --vivid-ink-border-quiet`），仅激活 / 可发送 / `:hover` 时亮主墨实框与硬影。
    3. [ask-answer.css](../../web/src/features/ask/ask-answer.css) 与 [document-editor.css](../../web/src/features/documents/document-editor.css)：`.ask-codeblock` 与 `.document-code-block` 外框收束为 `var(--vivid-frame-l1)`（浅 `1px` 纯黑细框 / 深 `1.5px` 石墨银）+ **无重影**（保留头部细线与 `--vivid-secondary` 语言角标印章），消除长对话多代码块连环「砸黑砖」疲劳感。
    4. [primitives.css](../../web/src/components/ui/primitives.css)：静息表单输入 `.cn-input` / `.cn-textarea` 保持静息无影（浅 `1.5px #18181B` / 深 `1.5px --vivid-ink-border-quiet`），仅 `:focus-visible` 切换至 `2px solid var(--vivid-ink-border-focus)` + `var(--shadow-field-focus)`。
    5. **分散组件统一收口（防同屏两套框）**：
       - [library-apps.css](../../web/src/features/library/library-apps.css#L85-L95)：应用库搜索框移除静息 `box-shadow: var(--vivid-shadow-sm)`，与 `primitives.css` 输入框统一（仅聚焦时显 `2px` 墨框 + `--shadow-field-focus`）；
       - [account.css](../../web/src/app/account.css#L39-L45)：`.account-identity-row` / `.account-card-footer` 静态分隔线切换至 `var(--vivid-frame-l1)` 对应线宽与色阶；
       - [admin-users-audit.css](../../web/src/features/admin/admin-users-audit.css#L204-L209)：只读 `.admin-actor-chip` / `.admin-meta-chip` / `.admin-inspector-list` / `.admin-raw-json` 统一收至 `var(--vivid-frame-l1)`。

#### P1.2 长尾浮层、分页纸面与破绽控件修复（解决 V7 长尾 / V9）
- **涉及文件**：[primitives.css](../../web/src/components/ui/primitives.css)、[ask-answer.css](../../web/src/features/ask/ask-answer.css)、[note-mention-picker.css](../../web/src/features/ask/note-mention-picker.css)、[editor-ai-assist.css](../../web/src/features/documents/editor-ai-assist.css)、[conflict-dialog.css](../../web/src/components/searcher/conflict-dialog.css)、[document-pagination.css](../../web/src/features/documents/document-pagination.css)
- **具体改动**：
  1. **Slider 锐角化**（[primitives.css](../../web/src/components/ui/primitives.css#L484-L504)）：
     - `.slider-track`：`height: 6px; border-radius: 2px; border: 1.5px solid var(--vivid-ink-border-quiet); box-shadow: none;`
     - `.slider-range`：`border-radius: 0; background: var(--vivid-fill);`
     - `.slider-thumb`：`width: 14px; height: 18px; border-radius: 2px; border: 1.5px solid var(--vivid-ink-border); background: var(--surface-solid); box-shadow: var(--vivid-shadow-sm);`
  2. **普通 `.button--danger` 去粉底发虚**（[primitives.css](../../web/src/components/ui/primitives.css#L634-L646)、[primitives.css](../../web/src/components/ui/primitives.css#L1590)）：
     - 非弹窗普通危险按钮改为：`background: var(--surface-solid); border: 1.5px solid var(--danger); color: var(--danger); box-shadow: none;`；`:hover` 升至 `background: var(--danger-soft); box-shadow: 2px 2px 0 var(--danger); transform: translate(-1px, -1px);`；`:active` 压平为 `transform: translate(1px, 1px); box-shadow: none;`；
     - 弹窗实心确认键 `[data-slot="alert-dialog-content"] .button--danger` 保持实心 `background: var(--danger); color: var(--surface-solid); border: 2px solid var(--vivid-ink-border); box-shadow: var(--vivid-shadow-sm);`（高对比度模式由 HC 规则接管）。
  3. **SVG 预览切换 Tab**（[ask-answer.css](../../web/src/features/ask/ask-answer.css#L158-L185)）：`.ask-svg-preview__tabs` 与 `.ask-svg-preview__canvas-btn` 切为 `2px` 锐角、实体墨框、`--vivid-fill` / `--vivid-fill-ink` 激活滑块与无模糊实底。
  4. **笔记提及浮层**（`note-mention-picker.css`）：`.ask-composer__note-chip` 改为 `border-radius: 2px; box-shadow: none; border: 1.5px solid var(--vivid-ink-border);`，与 `vivid` 徽章体系一致。
  5. **编辑器 AI 写作浮层**（`editor-ai-assist.css`）：`.editor-ai-assist__panel` 补齐 `border: var(--vivid-frame-l3); box-shadow: var(--vivid-shadow-accent-lg); border-radius: var(--radius);`；内部 `.editor-ai-assist__preview`、`.editor-ai-assist__structured-box`、`.editor-ai-assist__actions` 统一用 `var(--vivid-frame-l1)`。
  6. **冲突解决弹窗**（`conflict-dialog.css`）：桌面端 `.conflict-panel` 改为 `border: var(--vivid-frame-l1); background: var(--surface-solid);`。
  7. **文档分页视图**（`document-pagination.css`）：确保 `vivid` 浅/深下 `.pagination-sheet` 承接暖纸 `--surface-document-paper` + `2px` 墨框与硬影，页码下标用 `--font-mono` `700`，分页模式下 `h1–h3` 统一走 `var(--font-vivid-display)`。

---

### 阶段 P2：孔版签名微交互、纯画布印样与 2x 实屏收口（预期：`9.43 → 9.56`）

目标：补齐 `vivid` 专属的印刷仪式感与默认纯画布构图平衡，完成全场景实屏验收与文档收口。

#### P2.1 纯 CSS 双墨交替 AI 思考与流式指示器（解决 V8 · 已批准扩白名单）
- **涉及文件**：[ask-workspace.css](../../web/src/features/ask/ask-workspace.css)、[VISUAL_LANGUAGE.md](../design/VISUAL_LANGUAGE.md)
- **具体改动**：参照 `pebble` 的纯 CSS 3 珠思考动画（零 TSX 改动），在 `ask-workspace.css` 为 `[data-visual-style="vivid"]:not([data-contrast="more"])` 新增孔版双墨方块指示器：
  - `.ask-thinking-indicator__pulse` 与 `.ask-sidebar__streaming-dot` 主块为 `6×6px` `var(--vivid-fill)`（`border: 1px solid var(--vivid-ink-border)`），`::after` 错位 `6×6px` 次块使用已批准的 `var(--vivid-secondary)`（`border: 1px solid var(--vivid-ink-border)`）；
  - 动画采用双墨交替上下 `2px` 步进印刷节拍；`prefers-reduced-motion: reduce` 下停留在静止错位双色套准态。
- **契约同步**：同步更新 [VISUAL_LANGUAGE.md](../design/VISUAL_LANGUAGE.md) 辅墨 `--vivid-secondary` 白名单说明（**5 处 → 6 处**，第 6 处为仅流式思考态瞬时出现的 `6×6px` 双墨指示块）。

#### P2.2 纯画布瑞士印样版心线框 + 移动端微缩套准标 + 插画墨线精修（解决 V8 / V11）
- **涉及文件**：[wallpaper.css](../../web/src/components/wallpaper/wallpaper.css)、[illustrations.css](../../web/src/components/illustrations/illustrations.css)
- **具体改动**：
  1. **纯画布无图无植物态瑞士印样版心线框**（`wallpaper.css`）：在 `[data-visual-style="vivid"]:not([data-contrast="more"]) .wallpaper-surface[data-wallpaper-mode="canvas"]:not([data-wallpaper-scene]):not(.wallpaper-surface--derived):not(.wallpaper-surface--embedded)::before` 下，用纯 CSS 绘制内缩 `20px` 的极克制 `1px` 印刷版心框（浅色 `rgb(24 24 27 / 0.10)` / 深色 `rgb(228 228 231 / 0.10)`）及右侧页缘极轻印刷标尺刻度，消除 `vivid-contrast` 默认预设右半屏的死白感；有图、开启植物画布、移动端窄屏（`max-width: 767px`）或高对比度模式下自动隐藏。
  2. **移动端微缩套准标**（[wallpaper.css](../../web/src/components/wallpaper/wallpaper.css#L413-L422)）：移动端图片模式不再一刀切 `::after { display: none; }`，改为保留极轻量 `6px` 臂长四角双色错位套准标（仅隐藏右下边缘 2-drum 试色条避免窄屏拥挤）。
  3. **空态插画墨线精修**（[illustrations.css](../../web/src/components/illustrations/illustrations.css#L201-L217)）：保持既有 `2px` 双墨套印偏移与高对比度隐藏规则，适度提升 `.ill-registration` 对比度与铜版细线张力，使空态插画更贴合版画硬朗墨感。

#### P2.3 全场景 2x 实屏回归、独立自审与文档收口
- **涉及文件**：[VISUAL_LANGUAGE.md](../design/VISUAL_LANGUAGE.md)、[CHANGELOG.md](../../CHANGELOG.md)（仅在 `## [Unreleased]` 记录外部可观察最终变化）
- **执行流程**：
  1. 按第七章 18 帧清单完成 `deviceScaleFactor: 2` 实屏截图前后对比；
  2. 按 `AGENTS.md` 要求启用独立只读子代理对照本定稿与 `git diff` 逐条复审；
  3. 逐项回填第八章实测评分表与第九章核销表。

---

## 五、业务硬契约 vs 旧 UI 结构测试区分（防回归红线）

施工过程中严格区分两类测试与防线，**严禁为少改旧 UI 结构测试而妥协新设计**：

### 1. 必须死守的硬契约（不可放松）
- [glass-contrast.test.ts](../../web/src/design-system/glass-contrast.test.ts)：`vivid` 全部 WCAG AA（`>= 4.5:1`）/ 高对比 AAA（`>= 7:1`）/ APCA（`|Lc| >= 60`）断言，以及本方案**新增**的「`vivid` 10 项 `--syntax-*` × 6 静态强调色 × 浅/深 AA 校验」与「深色 `--vivid-ink-border-quiet` 非文本 `>= 3.0:1` 校验」。
- [wallpaper-accent.test.ts](../../web/src/design-system/wallpaper-accent.test.ts)：`vivid` 实时壁纸派生色跨所有表面的 AA 校验。
- [manifest.test.ts](../../web/src/pwa/manifest.test.ts)：`vivid` 主画布背景色 `#F5F5F3` / `#0E0F13` 与 `theme-color.ts` 一致性。
- **窗口双 `1px` 宽度防线**：[window-frame.css](../../web/src/features/windowing/window-frame.css#L397-L403) 活跃与非活跃窗框必须保持 `border: 1px solid ...` + `box-shadow: 0 0 0 1px ...`，禁止改成 `border: 2px` 挤压 `960px` 窗口内宽。
- **浅色纯黑墨原则**：浅色 `vivid` 严禁将结构墨洗灰，层级仅由线宽（`1px` / `1.5px` / `2px`）与阴影节制表达。
- [check-ui.ts](../../scripts/check-ui.ts)：全部 8 条 UI 卫生规则（重点：`undefined-css-token`、`accent-on-neutral-surface`、`touch-hit-visual-bloat`、`touch-font-on-non-input`）。
- 基础可用性底线：`prefers-reduced-motion: reduce`、`forced-colors: active`、`data-contrast="more"` 与移动端分级热区。

### 2. 允许随新设计同步演进的旧 UI 结构测试
- 若存在用正则直接锁定旧边框宽度、旧 `--vivid-ink-border` 赋值位置或旧选择器形态的结构测试（如 `glass-contrast.test.ts` 中局部快照正则），仅在不放松上述硬契约的前提下随新设计同步更新，并在汇报中明文列出修改理由。

---

## 六、验证命令与门禁清单（Node 26 / `pnpm`）

按 **Contract → Red → Green** 顺序推进，先跑聚焦测试，收口时升级为全仓门禁（首次本地 E2E 使用 `--timeout 5000`）：

| 阶段 | 命令 |
| :--- | :--- |
| **聚焦单测** | `pnpm exec vitest run web/src/design-system/glass-contrast.test.ts web/src/design-system/wallpaper-accent.test.ts web/src/pwa/manifest.test.ts` |
| **静态与卫生门禁** | `pnpm run lint && pnpm run typecheck && pnpm run check:arch && pnpm run check:ui && pnpm run check:agents && pnpm run check:e2e && pnpm run check:bundle` |
| **全量单测与构建** | `pnpm run test && pnpm run build` |
| **E2E 回归** | `pnpm run test:wallpaper -- --timeout 5000`、`pnpm run test:home-masthead -- --timeout 5000`、`pnpm run test:workspace -- --timeout 5000`、`pnpm run test:documents -- --timeout 5000` |

---

## 七、2x 实屏验收固定清单（18 帧 `V01–V18`）

使用隔离内存后端服务 + Playwright 在 `deviceScaleFactor: 2` 下机械复现以下 **18 帧固定对照帧**：

| 编号 | 视图 / 状态 | 视口 | 主题与背景 | 核心验收点 |
| :--- | :--- | :--- | :--- | :--- |
| **V01** | 首页纯画布（无植物） | `1440×900` | 浅 / 无壁纸 | 版画纸温统一、**瑞士印样版心线框与右缘标尺刻度**、四角套准标与试色条、黑体刊头 |
| **V02** | 首页纯画布（无植物） | `1440×900` | 深 / 无壁纸 | 三阶墨线低眩光、**冷石墨印刷块影（`#3B4154`）清晰可见**、暗色版心线框克制 |
| **V03** | 首页亮照片壁纸（画廊装帧） | `1440×900` | 浅 / 亮照片 | 顶栏落净纸天头、Dock 侧厚卡纸、实色展签卡无残影、有图时自动隐藏版心线框 |
| **V04** | 首页高调暗照片壁纸 | `1440×900` | 深 / 亮底照片 | `brightness(0.60)` 温和压光不反相、画框锐利、石墨块影协调 |
| **V05** | 首页内联 AI 回答卡 | `1440×900` | 浅 / 深 | 补齐 `2px` 实体硬框与硬影、去顶光玻璃、无衬线标题 |
| **V06** | 开窗遮挡居中搜索框与展签卡 | `1440×900` | 浅 / 照片壁纸 | `.hero` 与展签卡同步 `opacity: 0` 隐退，零幽灵残影 |
| **V07** | AI 对话窗口（多代码块+流式态+SVG 预览） | `1440×900` | 浅 / 无壁纸 | 外硬内净降噪（纯黑细框）、孔版 `--syntax-*` 高亮、双墨思考动画、**SVG 预览 Tab 锐角化** |
| **V08** | AI 对话窗口（含 `@` 笔记提及） | `1440×900` | 深 / 无壁纸 | 深色三阶墨线减刺、**冷石墨块影**、`#111319` 代码井、`2px` 提及 chip |
| **V09** | 笔记编辑器（连续模式） | `1440×900` | 浅 / 无壁纸 | 标题与 Markdown `h1–h3` 统一黑体无宋体混排、暖纸凹槽 |
| **V10** | 笔记编辑器（分页模式） | `1440×900` | 浅 / 深 | 分页纸张暖底 `2px` 硬框硬影、页码 `--font-mono` 700 |
| **V11** | AI 写作浮层 & 冲突解决弹窗 | `1440×900` | 浅 / 深 | 浮层 L3 焦点框与电光影、双栏冲突面板 L1 静息框 |
| **V12** | 设置页（外观 + 高级表单 + 账户三线表） | `1440×900` | 浅 / 深 | 次级按钮/Select 静息无影 hover 抬影、**Slider 锐角方块**、**普通 Danger 按钮去粉底**、**浅/深三线表表头对齐** |
| **V13** | 命令面板 | `1440×900` | 浅 / 深 | 零模糊遮罩、L3 电光影、键盘高亮辅墨 `<kbd>` |
| **V14** | 应用库（含文件夹/缺省图块） | `1440×900` | 浅 / 深 | 暖纸 `#F2F1EC`/`#12141B` 画布、搜索框静息无影、方头折角 Lucide、1.5px 文件夹框 |
| **V15** | 管理后台概览 & 用户审计 | `1440×900` | 浅 / 深 | 修正 `--font-mono` 指标标签、KPI 卡片与 L1 静态容器层次清晰、**审计只读 chip 降噪** |
| **V16** | 移动端首页（含照片壁纸） | `390×844` | 浅 / 照片壁纸 | 保留 `6px` 微缩四角套准标（无拥挤试色条）、底部厚卡纸、无版心线框 |
| **V17** | 移动端 AI 与设置窗口 | `390×844` | 深 / 无壁纸 | 分级热区达标、单行零折行、横滚代码/表格可读 |
| **V18** | 高对比度叠加 `vivid` 边界态 | `1440×900` | 高对比浅 / 高对比深 | 纯白/纯黑画布与 AAA 达标，三阶线收束 `--border-control` 且保留硬影骨架，隐藏版心线框 |

---

## 八、评分追踪表

> 说明：本次按 P0 → P1 → P2 顺序连续落地后统一执行全量 2× 实屏审阅，因此 `P0 实测` / `P1 实测` 标注为 `随终版合并实测`。`P2 实测` 基于已拍齐的全部 **33 张 2× PNG**（覆盖 `V01–V18` 全部清单项，含 `V05/V05b`、`V07b/V07c`、`V09/V09b`、`V10/V10b`、`V11a/V11b`、`V12d–V12f`）与全量门禁结果客观评估。

| 评估维度（满分 10） | 权重 | 现状基线 | P0 预期 | P0 实测 | P1 预期 | P1 实测 | P2 预期 | P2 实测 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. 美学辨识度与材质完成度** | 25% | 9.0 | 9.35 | 随终版合并实测 | 9.45 | 随终版合并实测 | **9.6** | **9.6** |
| **2. 长期阅读与重度工作舒适度** | 25% | 8.3 | 8.9 | 随终版合并实测 | 9.4 | 随终版合并实测 | **9.5** | **9.5** |
| **3. 壁纸与多场景适配能力** | 15% | 9.3 | 9.5 | 随终版合并实测 | 9.5 | 随终版合并实测 | **9.65** | **9.6** |
| **4. 交互手感与动效克制感** | 10% | 9.1 | 9.2 | 随终版合并实测 | 9.35 | 随终版合并实测 | **9.55** | **9.55** |
| **5. 跨端兼容性与性能开销** | 10% | 9.4 | 9.4 | 随终版合并实测 | 9.5 | 随终版合并实测 | **9.5** | **9.5** |
| **6. 工程收敛度与维护成本** | 15% | 9.0 | 9.3 | 随终版合并实测 | 9.4 | 随终版合并实测 | **9.55** | **9.55** |
| **综合加权总分** | **100%** | **8.92** | **9.24** | 随终版合并实测 | **9.43** | 随终版合并实测 | **9.56** | **9.55** |

---

## 九、收口核销表

> 遵循 `AGENTS.md` 完成宣告硬门禁：全部 10 项核销条目均已实测为 `Done`，零 `Partial`、零 `Todo`、零未实测缺口。

| 条目 | 状态（`Done` / `Partial` / `Todo`） | 改动定位 | 实测证据 |
| :--- | :---: | :--- | :--- |
| P0.1 暖纸子表面 + 三线表表头对齐 + 孔版 `--syntax-*` + `wallpaper-accent.ts` 同步 | `Done` | `tokens.css`、`vivid.css`、`wallpaper-accent.ts`、`glass-contrast.test.ts` | 全量 `pnpm run test`（266 文件 / 1,407 用例）PASS；`V01/V02/V07/V08/V09/V10/V10b/V14/V14b` 2× 实屏确认 |
| P0.2 浅色纯黑线宽分级 + 深色三阶墨线 + 冷石墨块影 `#3D414D`/`#474B57` + 双 `1px` 防线 | `Done` | `vivid.css`、`wallpaper.css`、`window-frame.css` | `glass-contrast.test.ts`（`spread=16 <= 20`、暗色阴影与静息墨线 `>= 3.0:1`）PASS；`V02/V04/V08/V10b/V12b/V15b/V17` 2× 实屏确认 |
| P0.3 排印统一 + `admin.css` Token 修正 + Lucide 方头笔触（含 Ask `noto-serif-sc` 泄漏修复） | `Done` | `vivid.css`、`markdown.css`、`document-editor.css`、`document-pagination.css`、`inline-ai.css`、`ask-workspace.css`、`admin.css` | 打开 Ask 期间零新增 `noto-serif-sc` 请求；`V01/V05/V07/V09/V10/V10b/V15/V15b` 2× 实屏确认 |
| P0.4 首页开窗 `.hero` 隐退 + `inline-ai.css` 适配 | `Done` | `home-layouts.css`、`inline-ai.css` | `V05/V05b`（浅/深内联 AI 回答卡）、`V06`（开窗零幽灵残影）2× 实屏确认；`inline-ai-answer.test.ts` E2E PASS |
| P1.1 窗内高频区「外硬内净」减噪 + `library-apps` / `account` / `admin-users-audit` 统一 | `Done` | `primitives.css`、`ask-workspace.css`、`ask-answer.css`、`document-editor.css`、`library-apps.css`、`account.css`、`admin-users-audit.css` | `V07/V08/V12/V12b/V12c/V14/V14b/V15/V15b/V15c` 2× 实屏确认；`check:ui` 0 违规 |
| P1.2 Slider 锐角化 + 普通 Danger 去粉底 + 确认键 hover 修复 + SVG Tab（含 `forced-colors` 修复）+ 4 长尾浮层/分页 + `.documents-tag-chip` | `Done` | `primitives.css`、`ask-answer.css`、`note-mention-picker.css`、`editor-ai-assist.css`、`conflict-dialog.css`、`document-pagination.css`、`documents-workspace.css` | `V07b/V09b/V10/V10b/V11a/V11b/V12d/V12d2/V12e/V12e2/V12f` 2× 实屏确认；`documents` E2E（9/9 文件，19/19 用例）PASS |
| P2.1 纯 CSS 双墨 AI 思考与流式指示器（白名单已批准 5→6，含减少动效 hover 修复） | `Done` | `ask-workspace.css`、`docs/design/VISUAL_LANGUAGE.md` | `V07c` 实时流式双墨 `6×6px` 方块 2× 实屏确认；白名单同步、减少动效 hover 让位修复与单测/门禁 PASS |
| P2.2 纯画布瑞士印样版心线框与标尺 + 移动端 `6px` 微缩套准标 + 插画墨线精修 | `Done` | `wallpaper.css`、`illustrations.css` | `V01/V02/V03/V04/V06/V09b/V15c/V16/V17/V18/V18b` 2× 实屏确认；`wallpaper` E2E（1/1 文件，2/2 用例）PASS |
| P2.3 18 帧 2× 实屏回归 + 独立只读审查 + 代码 Diff 终审 + 文档/CHANGELOG 收口 | `Done` | `VISUAL_LANGUAGE.md`、`CHANGELOG.md`、本计划文档 | 全部 `V01–V18` 2× 实屏审阅完成（无缺陷）；独立审查（1 Blocker + 1 Minor）与 Diff 终审（2 真实 Bug）全部修复并复测通过 |
| 硬预算核验（0 新 TSX/字体/模糊，双口径 CSS 净增 `<= +340` 行） | `Done` | 全仓 `git diff` | 0 新 TSX 分支（仅 `wallpaper-accent.ts` 常量）、0 新字体、0 非 `none` `backdrop-filter`；`vivid`-scoped CSS `HEAD 1,852 → CURR 2,174`（**`+322 <= +340`**）；全 21 个改动 CSS 文件原始 `git diff --numstat` `+386 / -52`（**`+334 <= +340`**） |

### 最终验证命令结果汇总
- **E2E 回归**：
  - `wallpaper`（`--timeout 5000`）：1/1 文件，2/2 用例 PASS
  - `home-masthead`（`--timeout 5000`）：3/3 文件，6/6 用例 PASS
  - `workspace`（`--timeout 5000`）：7/7 文件，11/11 用例 PASS
  - `documents`（`--timeout 5000`）：9/9 文件，19/19 用例 PASS
  - `inline-ai-answer.test.ts`（`SEARCHER_E2E_TIMEOUT=5000`）：1/1 文件，1/1 用例 PASS（23.09s）
- **全量门禁链**（`pnpm run lint && pnpm run typecheck && pnpm run check:arch && pnpm run check:ui && pnpm run check:agents && pnpm run check:e2e && pnpm run test && pnpm run build && pnpm run check:bundle`）：**一次完整执行通过（exit 0）**：
  - `lint`：0 errors（229 既有 warnings）
  - `check:arch`：671 文件，0 violations
  - `check:ui`：433 文件，0 violations
  - `test`：266/266 测试文件，1,407/1,407 用例 PASS（38.36s）
  - `check:bundle`：Initial Raw `978.69 KiB`（`<= 1060.00 KiB`），Initial Gzip `322.75 KiB`（`<= 350.00 KiB`），5 initial JS requests，PASS
- **格式检查**：`pnpm exec oxfmt --check` 对本次改动文件及未改动对照文件（`pebble.css` / `retro.css`）均报告既有全仓格式差异，未做批量重排以避免制造无关 diff。
