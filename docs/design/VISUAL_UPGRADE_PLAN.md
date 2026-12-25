# Searcher 视觉品味 9.5+ 三阶段优化计划（可施工终版）

> 状态：M1–M3 全部子项已完成实施、全量单测、29 文件 E2E 与 28+ 帧 2x 实屏验收（尚余用户本地真机 GPU 动效流畅度体感待确认；M1–M3.3 已本地提交，M3.4 收口改动保留于工作区待审阅提交）
> 基准文档：[VISUAL_LANGUAGE.md](VISUAL_LANGUAGE.md)、[UI_CHECKLIST.md](UI_CHECKLIST.md)

## 一、文档定位与实屏基线

本计划基于对 Searcher 最新前端构建产物的 **20 张 2x 实屏截图审查**（`1440×900` 桌面端与 `390×844` 移动端，覆盖核心 6 页与命令面板、回收站、账户、管理后台、移动端 AI 等长尾视图），配合设计系统 Token、CSS、源码几何约束与自动化门禁核查制定。

- **当前基线实测综合分**：**7.9 / 10**（实屏底子出色，尤其水墨植物画布首页、植物志铜版画空态插画、设置页与笔记编辑器；扣分集中在开箱构图平衡、前景/背景层次退让、AI 窗口精致度与长尾微瑕）。
- **目标签名美学**：**「宣纸水墨 × 冷瓷精密工作台」**——保留中性冷灰与精密工具的理性秩序，以二十四节气水墨植物、衬线卷首刊头与克制的光学材质建立统一辨识度。
- **最终目标**：分三阶段从 **7.9 / 10** 推进至 **9.5+（预期 9.60 / 10）**，同时保持基础可用性底线、既有功能契约与工程可维护性。

> [!NOTE]
> 本文档严格区分**实测事实**（当前 7.9 分及 11 项实屏问题）与**预期目标**（M1 8.95 / M2 9.45 / M3 9.60）。每阶段实施完成后，须基于第七章 24 帧固定清单重新实屏打分并回填第八章追踪表。

---

## 二、已拍板决策、取舍与非目标边界

### 1. 已拍板产品决策
1. **服务端与前端开箱默认统一（选项 B）**
   - 服务端与前端无偏好默认值统一改为 `botanicalScene: "auto"`，`DEFAULT_GUEST_ACCENT` 与 `DEFAULT_ACCENT` 统一为 `"wallpaper"`；
   - 保留 `[data-accent="blue"]` 既有亮蓝预设不变，仅将无壁纸回落 `--wallpaper-accent*` 调整为经 AA / 7:1 高对比验证的沉静墨蓝（见 M1.2 精确色值表）；
   - 登录页（`/login`）与注册页（`/register`）在无自定义壁纸时轻透呈现同源水墨植物画布，打通“访客首页 → 登录/注册 → 登录首页”全链路气质；
   - 严格保留 `botanicalScene: null` 表示“用户显式关闭”的既有语义。
2. **全量执行范围**
   - 完整纳入 **里程碑 1（M1）+ 里程碑 2（M2）+ 里程碑 3（M3）**，包括外观设置策展化预设与低频项折叠（M1.7）。

### 2. 已接受的 4 项核心取舍
- **收口平铺自由度**：将“9 色 × 4 档玻璃 × 2 种圆角”从平铺自由组合收拢为强主见策展预设，低频细调折叠收纳，并在 M3 收口与精密桌面窗口冲突的边缘形态。
- **承担更高渲染与状态复杂度**：接受桌面双栏窗口 Vibrancy 微透侧栏的后台画布降频保护策略，以及原点生长/归位动效（Origin Morph / FLIP）的打断竞态处理成本。
- **引入轻量拉丁/数字专用字体**：M2 阶段通过 `npm:@fontsource/inter` 引入 `400`/`500`/`600` 三个静态字重（合计 `72.4 kB` / 3 请求）；M3.2.4 经用户拍板方案 1 迁至 `npm:@fontsource-variable/inter` 单一 `inter-latin-wght-normal.woff2`（`48.4 kB` / 1 请求，降幅 `33.2%`，解锁 `100–900` 连续字重，零 JS 预算占用），配套 `size-adjust` 与 `unicode-range` 防 CLS；中文正文受体积约束继续使用各平台系统黑体栈。
- **分期推进与持续实屏回归**：不追求一次性大改，按 M1 → M2 → M3 分阶段闭环，每阶段均过完整自动化门禁并执行 24 帧实屏截图前后对比验收。

### 3. 非目标边界（Out of Scope）
本计划**明确不做**以下事项：
- **不修改**数据库 Schema（不涉及 `src/db/schema.ts`、`src/db/ai-schema.ts` 与 `drizzle/` 迁移）。
- **不修改**既有 API 路由路径、请求/响应信封与权限隔离契约（404 防泄露等）。
- **不引入**第三方重型动画库（如 Framer Motion / GSAP），动效一律使用 CSS / Web Animations API。
- **不删减**既有 `aria-label`、`sr-only` 无障碍语义与键盘快捷键。

---

## 三、实屏问题总览（共 11 项）

### 核心 6 视图问题（6 项）

| 编号 | 问题描述 | 主要定位 | 解决阶段 |
| :--- | :--- | :--- | :--- |
| **V1** | 默认态（无植物/无壁纸）首页构图左倾、右半屏大片留白；移动端 `390×844` 顶部大日期与 `54dvh` 搜索框之间存在近半屏真空带。 | [tokens.css](../../web/src/design-system/tokens.css)、[state.tsx](../../web/src/app/state.tsx)、[service.ts](../../src/features/preferences/service.ts) | M1.2 / M1.3 |
| **V2** | 任意居中桌面窗口打开时，底层刊头与搜索框保持 100% 不透明，窗口边缘将刊头文字与搜索框拦腰截断，形成持续视觉噪点。 | [DesktopCoordinator.tsx](../../web/src/features/windowing/DesktopCoordinator.tsx)、[window-geometry.ts](../../web/src/features/windowing/window-geometry.ts)、[home-masthead.css](../../web/src/features/home-masthead/home-masthead.css)、[home-layouts.css](../../web/src/features/home-layouts/home-layouts.css) | M1.1 |
| **V3** | 登录/注册页作为第一门面过于平淡：`derived` 模式关闭了植物画布，仅剩孤立白卡片配玫红按钮，与登录后默认蓝及纸感首页割裂。 | [AuthPage.tsx](../../web/src/app/AuthPage.tsx)、[auth.css](../../web/src/app/auth.css)、[WallpaperSurface.tsx](../../web/src/components/wallpaper/WallpaperSurface.tsx)、[contracts.ts](../../src/shared/contracts.ts) | M1.2 |
| **V4** | AI 窗口精致度落后于笔记与设置：代码块完全缺少语法高亮；滚动首行正文被顶缘裁切且右上悬浮按钮压住正文末行；紧凑态输入框突变为粗蓝边全胶囊，与窗内微圆角体系冲突。 | [AssistantMarkdown.tsx](../../web/src/features/ask/AssistantMarkdown.tsx)、[ask-workspace.css](../../web/src/features/ask/ask-workspace.css)、[ask-answer.css](../../web/src/features/ask/ask-answer.css) | M1.4 |
| **V5** | 首页刊头待办行因右侧固定 `max-width: 96px` 来源列挤压，出现“正文与来源左右双省略号”；`待办`、`固定笔记` 分组标题使用高饱和纯蓝，在纸面刊头上偏硬。 | [MastheadSections.tsx](../../web/src/features/home-masthead/MastheadSections.tsx)、[home-masthead.css](../../web/src/features/home-masthead/home-masthead.css) | M1.5 |
| **V6** | 应用窗口未拉取到 favicon 时，降级首字母图标均为低饱和度浅灰底配纯黑字，成排呈现缺乏色彩区分与扫视锚点。 | [iconFallback.ts](../../web/src/components/searcher/iconFallback.ts)、[WebAppIcon.tsx](../../web/src/components/searcher/WebAppIcon.tsx)、[launcher.css](../../web/src/components/searcher/launcher.css) | M1.6 |

### 长尾视图补检问题（5 项）

| 编号 | 问题描述 | 主要定位 | 解决阶段 |
| :--- | :--- | :--- | :--- |
| **V7** | 命令面板底层遮罩未微虚化，首页搜索框左右两端从面板背后探出形成“双搜索框打架”；首行高亮 `2px` 实线蓝框偏重。 | [command-palette.css](../../web/src/features/command-palette/command-palette.css) | M2.4 |
| **V8** | 底部 Dock Tooltip 为纯黑实心小方块，在浅色毛玻璃 Dock 上材质反差过硬。 | [primitives.css](../../web/src/components/ui/primitives.css) | M1.6 |
| **V9** | 管理后台概览 4 张 KPI 卡片中，第 2 张（`工作区内容`）数字基线落到底部，与其余 3 张主数字基线错位。 | [AdminOverview.tsx](../../web/src/app/AdminOverview.tsx)、[admin.css](../../web/src/app/admin.css) | M2.5 |
| **V10** | 管理后台左侧栏选中态带蓝色竖条，与设置侧栏纯填充选中样式未统一。 | [admin.css](../../web/src/app/admin.css)、[settings.css](../../web/src/app/settings.css) | M2.5 |
| **V11** | 移动端（`390×844`）AI 窗口顶部叠加 Topbar + 窗口栏 + 会话栏三层壳，吞掉约 `150px` 首屏高度；横向溢出的代码块与表格右缘生硬裁断、缺少渐隐滚动提示。 | [ask-workspace.css](../../web/src/features/ask/ask-workspace.css)、[window-frame.css](../../web/src/features/windowing/window-frame.css) | M2.5 |

---

## 四、三阶段详细实施蓝图

### 里程碑 1（M1）：秩序与地基收口（预期：`7.9 → 8.95`）

目标：清空全部高频显性瑕疵，立起统一的开箱美学签名。

#### M1.1 几何碰撞驱动的画布退让（解决 V2）
- **涉及文件**：[DesktopCoordinator.tsx](../../web/src/features/windowing/DesktopCoordinator.tsx)、[window-geometry.ts](../../web/src/features/windowing/window-geometry.ts)、[HomeMasthead.tsx](../../web/src/features/home-masthead/HomeMasthead.tsx)、[global.css](../../web/src/styles/global.css)、[home-masthead.css](../../web/src/features/home-masthead/home-masthead.css)、[home-layouts.css](../../web/src/features/home-layouts/home-layouts.css)
- **几何事实约束**：按 [window-geometry.ts](../../web/src/features/windowing/window-geometry.ts) 默认宽 `notes: 960px` 计算，`1440×900` 下居中笔记窗口左缘位于 `x = 240px`，压住刊头右半边，但左侧待办 checkbox 仍暴露且可点击（[home-masthead-tasks.test.ts](../../web/e2e/home-masthead-tasks.test.ts) 正是在笔记打开时直接勾选该 checkbox）。因此**严禁卸载刊头 DOM 或将其自动折叠为日期印章**。
- **唯一实现契约**：
  1. 在窗口管理器中基于当前未最小化、非退场（排除 `ending`）窗口的真实矩形，分别判定与刊头列、首页搜索框的矩形交叠（`rectsOverlap`），向 `.app-shell` 派生 `data-masthead-occluded="true"` 与 `data-hero-occluded="true"`（避免全局 `:has()` 扫描）。
  2. 命中 `data-masthead-occluded="true"` 时：保持 `.home-masthead` DOM 挂载与 `pointer-events` 可用，静默降至 `opacity: 0.18`（过渡 `var(--motion-base) var(--ease-standard)`，不叠加阻断交互的遮罩）；当用户鼠标 `:hover` 或键盘 `:focus-within` 进入 `.home-masthead` 时，立即回升至 `opacity: 1`。
  3. 命中 `data-hero-occluded="true"` 时：将 `.hero` 静默降至 `opacity: 0.12`，关闭/移开窗口或贴靠未压住搜索框时恢复 `opacity: 1`；背景壁纸与水墨植物画布始终保持完整可见。
  4. 窗口贴靠右半屏或拖动避开刊头时，刊头自然保持 `opacity: 1`、100% 清晰可交互。
- **边界约束**：不阻断“点击首页空白失活窗口”的既有交互；`prefers-reduced-motion: reduce` 下仅做快速淡入淡出（`var(--motion-fast) linear`）；`[data-contrast="more"]` 与 `forced-colors: active` 不叠加任何 blur。

#### M1.2 统一开箱默认画布、强调色与登录门面（选项 B，解决 V1/V3）
- **涉及文件**：[contracts.ts](../../src/shared/contracts.ts)、[service.ts](../../src/features/preferences/service.ts)、[preferences.test.ts](../../src/features/preferences/preferences.test.ts)、[tokens.css](../../web/src/design-system/tokens.css)、[state.tsx](../../web/src/app/state.tsx)、[state.test.ts](../../web/src/app/state.test.ts)、[appearance-first-frame.ts](../../web/src/app/appearance-first-frame.ts)、[WallpaperSurface.tsx](../../web/src/components/wallpaper/WallpaperSurface.tsx)、[wallpaper.css](../../web/src/components/wallpaper/wallpaper.css)、[AuthPage.tsx](../../web/src/app/AuthPage.tsx)、[auth.css](../../web/src/app/auth.css)
- **默认值唯一契约**：
  1. 在 `contracts.ts` 新增 `DEFAULT_BOTANICAL_SCENE: BotanicalSpecies = "auto"`；并将 `DEFAULT_GUEST_ACCENT` 与 `DEFAULT_ACCENT` 统一为 `"wallpaper"`。
  2. 同步后端 `service.ts` 的 `defaults.botanicalScene`、前端 `state.tsx`、`appearance-first-frame.ts`（确保首帧内联脚本与 React 水合使用同一 `DEFAULT_GUEST_ACCENT = "wallpaper"` 与 `DEFAULT_BOTANICAL_SCENE = "auto"`，零闪烁跳变）。
  3. 保持 `extractGuestRegistrationPreferences` 迁移兼容性，并同步更新 `preferences.test.ts` 与 `state.test.ts` 中断言旧默认值的基线用例。
- **无壁纸回落墨蓝精确色值表**（保持 `[data-accent="blue"]` 原有亮蓝预设 `#1d4ed8` / `#60a5fa` 不动，**仅更新** `tokens.css` 的 `--wallpaper-accent*` 默认回落 Token）：

  | Token | 精确值 | 关键背景对比度（已数学校验） |
  | :--- | :--- | :--- |
  | `--wallpaper-accent-light` | `#294C7A` | vs `#FFFFFF` = **8.72:1**；vs `#F4F4F6` = **7.94:1**；vs `#ECECEF` = **7.39:1** |
  | `--wallpaper-accent-hover-light` | `#1F3C63` | vs `#FFFFFF` = **11.14:1** |
  | `--wallpaper-accent-active-light` | `#162C4A` | vs `#FFFFFF` = **14.06:1** |
  | `--wallpaper-accent-foreground-light` | `#FFFFFF` | vs `#294C7A` = **8.72:1** |
  | `--wallpaper-accent-masthead-light` | `#1B3557` | vs `#FFFFFF` = **12.40:1** |
  | `--wallpaper-accent-dark` | `#7DA8DC` | vs `#16171D` = **7.24:1**；vs `#0B0C10` = **7.92:1**；vs `#22232B` = **6.33:1** |
  | `--wallpaper-accent-hover-dark` | `#9DC0E8` | vs `#16171D` = **9.48:1** |
  | `--wallpaper-accent-active-dark` | `#BED7F3` | vs `#16171D` = **12.09:1** |
  | `--wallpaper-accent-foreground-dark` | `#090D16` | vs `#7DA8DC` = **7.87:1** |
  | `--wallpaper-accent-masthead-dark` | `#9AC0EC` | vs `#16171D` = **9.47:1** |
  | `--wallpaper-accent-hc` | `light-dark(#163864, #A3C8F5)` | 浅 vs `#FFFFFF` = **11.77:1**；深 vs `#000000` = **12.14:1** |
  | `--wallpaper-accent-hc-hover` | `light-dark(#0F294D, #C2DCFA)` | 浅 vs `#FFFFFF` = **14.54:1**；深 vs `#000000` = **14.91:1** |
  | `--wallpaper-accent-hc-active` | `light-dark(#081C38, #E0EEFD)` | 浅 vs `#FFFFFF` = **17.02:1**；深 vs `#000000` = **17.82:1** |

- **登录/注册门面改造**：
  1. 放开 `AuthPage` 在无自定义壁纸时轻透呈现同源水墨植物画布（低不透明度 `0.45–0.55`，高对比与减弱透明下自动隐藏），保持 `BotanicalSceneCanvas` 懒加载，不影响初始静态 JS 图。
  2. 在 `.auth-panel` 顶部加入克制的衬线字标与极细卷首分隔线，延续首页编辑感。
- **边界约束**：显式保存 `botanicalScene: null` 必须始终被识别为“用户主动关闭”，刷新与重登录不得被新默认值覆盖。

#### M1.3 移动端首页垂直节奏收口（解决 V1）
- **涉及文件**：[tokens.css](../../web/src/design-system/tokens.css)、[home-layouts.css](../../web/src/features/home-layouts/home-layouts.css)、[masthead-layout.ts](../../web/src/features/home-masthead/masthead-layout.ts)、[home-masthead.css](../../web/src/features/home-masthead/home-masthead.css)
- **具体改动**：
  1. 将 `@media (max-width: 767px)` 下的 `--home-hero-inset-zen` 从 `calc(54dvh - ...)` 调整为安全区间 `clamp(210px, 35dvh, 288px)`：在 `390×844` 屏上把日期刊头与搜索框收紧为一个有呼吸感的视觉组，留白转移至搜索框下方承接植物枝桠与 Dock。
  2. 保持聚焦搜索框 / 展开内联回答时的 `--home-hero-inset-engaged` 平滑上移过渡不变。
- **边界约束**：必须守住 `390×844` 与 `375×667` 短屏下 `dayBottom <= scrollBottom + 1`（见 [ui-feedback.test.ts](../../web/e2e/ui-feedback.test.ts)），不裁切 `5rem` 日期数字或光晕。

#### M1.4 AI 工作台精修：共享高亮 / 顶栏退让 / 输入框几何统一（解决 V4）
- **涉及文件**：[AssistantMarkdown.tsx](../../web/src/features/ask/AssistantMarkdown.tsx)、[markdown.css](../../web/src/components/searcher/markdown.css)、[document-editor.css](../../web/src/features/documents/document-editor.css)、[ask-workspace.css](../../web/src/features/ask/ask-workspace.css)、[ask-answer.css](../../web/src/features/ask/ask-answer.css)、[code-highlight-loader.ts](../../web/src/lib/code-highlight/code-highlight-loader.ts)、[code-languages.ts](../../web/src/lib/code-highlight/code-languages.ts)
- **具体改动**：
  1. **共享语法高亮**：将 `document-editor.css` 中限定于 `.document-continuous-editor .ProseMirror` 的 10 条 `.hljs-*` 规则提取至共享 `markdown.css`（作用域覆盖 `.markdown pre code` 与 `.ProseMirror`）。
  2. **无编辑器依赖复用**：将 `code-highlight-loader.ts` 与 `code-languages.ts` 抽离至中性共享目录（规划路径 `web/src/lib/code-highlight/`），由笔记编辑器与 `AssistantMarkdown` 通过动态 `import()` 懒加载复用。
  3. **零 XSS + 流式防抖**：在 `AssistantMarkdown` 的 `CodeBlock` 中用模块级缓存的懒加载 Promise + `useDeferredValue`（或 `120ms` 节流）渲染纯 React 高亮 `<span>` 节点，未就绪或未知语言优雅显示等宽纯色文本，避免流式输出抖动与布局跳动。
  4. **顶栏与滚动渐隐**：区分“桌面窗口态”与“独立全屏 `/ask/:id` 路由态”，分别校准 `.ask-thread__viewport` 顶部 `padding-top` / `scroll-padding-top` 与顶部渐隐羽化高度（`--space-7` → `--space-9`），确保首行正文自然淡出、不与右上角浮动搜索/`…` 按钮重叠。
  5. **输入框几何与焦边统一**：将 `@container ask-composer (min-width: 560px)` 中的 `border-radius: var(--radius-pill)` 改为 `var(--search-radius)`（圆角模式下 `16px`，跟随首页搜索框）；聚焦态改为与首页一致的细强调边（`color-mix(in oklab, var(--ring) 46%, transparent)`）配柔和光晕。
- **边界约束**：严禁使用 `dangerouslySetInnerHTML`；严禁让 `@milkdown/*` 或 `prosemirror-*` 进入共享高亮 chunk 或初始静态图。

#### M1.5 首页刊头待办呼吸感与色感校准（解决 V5）
- **涉及文件**：[MastheadSections.tsx](../../web/src/features/home-masthead/MastheadSections.tsx)、[home-masthead.css](../../web/src/features/home-masthead/home-masthead.css)
- **具体改动**：
  1. **消除左右双省略号**：移除 `.home-masthead__task-source` 右侧固定 `max-width: 96px` 的同行挤压，待办正文占满整行宽度。
  2. **兼容单/多笔记与触屏**：DOM 中始终保留 `.home-masthead__task-source` 节点；当全部待办来自同一篇笔记时应用 `.sr-only`（保留 DOM 文本与无障碍语义）；跨多篇笔记时将来源置于待办次行，使用极淡 `--ink-faint` 呈现，鼠标/键盘/触屏三端一致可读。
  3. **柔化分组标题色感**：`.home-masthead__section-head`（`待办`、`固定笔记`）从强纯蓝 `var(--accent)` 回归沉静 `var(--muted)` + 适度字距，仅前方极细指示点、完成清空脉冲与 `全部笔记 →` 行动链接保留柔和强调色（`color-mix(in oklab, var(--accent) 82%, var(--foreground))`）。
- **边界约束**：须在 `textured` 与 `contrast` 照片壁纸上复核分组标题对比度，必要时提升至 `--masthead-muted` / `--masthead-clear-muted`。

#### M1.6 莫兰迪纸感降级图标与 Dock Tooltip 材质对齐（解决 V6/V8）
- **涉及文件**：[iconFallback.ts](../../web/src/components/searcher/iconFallback.ts)、[iconFallback.test.ts](../../web/src/components/searcher/iconFallback.test.ts)、[WebAppIcon.tsx](../../web/src/components/searcher/WebAppIcon.tsx)、[launcher.css](../../web/src/components/searcher/launcher.css)、[primitives.css](../../web/src/components/ui/primitives.css)
- **具体改动**：
  1. `iconFallback(url)` 按域名 FNV-1a 哈希映射到精选莫兰迪纸感 `oklch` 色相（避开浑浊黄绿区），浅色 `bg = oklch(0.945 0.030 H)` / `fg = oklch(0.36 0.085 H)`，深色 `bg = oklch(0.245 0.032 H)` / `fg = oklch(0.86 0.060 H)`，边缘保持同色相细内描边。
  2. 在 `launcher.css` 的 `.webapp-glyph` 中显式声明本地默认变量（`--icon-fallback-bg: var(--surface-soft); --icon-fallback-fg: var(--foreground);`），由 `WebAppGlyph` 仅通过行内变量传色，`[data-contrast="more"]` 与 `forced-colors: active` 直接覆写 `background` / `color`，零 `!important`。
  3. 同步更新 `iconFallback.test.ts`，以精确 `oklch` → `sRGB` 转换遍历 360° 色相范围，断言浅/深双主题严格满足 WCAG AA `>= 4.5:1`。
  4. 调整 `primitives.css` 中 Tooltip 材质，在浅/深双主题下改用贴合毛玻璃/冷瓷语言的克制浮层，替代浅色画面上的实心纯黑小方块。

#### M1.7 外观设置策展化（原 P2-B）
- **涉及文件**：[SettingsPage.tsx](../../web/src/app/SettingsPage.tsx)、[settings.css](../../web/src/app/settings.css)、[AppearancePickerBody.tsx](../../web/src/components/searcher/AppearancePickerBody.tsx)（仅确认保持紧凑不扩容，不向顶层弹层塞入预设卡）
- **3 套策展预设精确字段映射**：

  | 预设名 | `theme` | `accent` | `botanicalScene` | `glassIntensity` | `shape` | `darkWallpaperMode` |
  | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
  | **宣纸水墨**（默认推荐） | `"light"` | `"wallpaper"` | `"auto"` | `"regular"` | `"rounded"` | 不改动 |
  | **极简冷瓷** | `"light"` | `"mono"` | `null` | `"soft"` | `"rounded"` | 不改动 |
  | **暗夜流光** | `"dark"` | `"wallpaper"` | `"auto"` | `"regular"` | `"rounded"` | `"ambient"` |

- **选中态与壁纸保护契约**：
  1. 选中态（`aria-pressed="true"`）按表格中该预设全部非“不改动”字段与当前 `appearance` 全等匹配计算；用户手动改动任意细项后自动取消高亮。
  2. 点击任意预设**绝不清空**用户已上传或设置的 `wallpaper` / `darkWallpaper` 与构图数据；若当前槽位存在自定义照片壁纸，在预设区旁提供非破坏性的“切回纯画布”轻提示入口。
- **布局边界与 E2E 兼容**：
  1. 3 套预设仅放置在 `SettingsPage` 外观页顶部，顶部快速弹窗 `AppearancePickerBody` 保持紧凑不扩容。
  2. 主题（`[data-theme-option]`）、强调色、植物画布与壁纸入口维持顶层常驻（确保 [navigation.test.ts](../../web/e2e/navigation.test.ts) 与 [wallpaper.test.ts](../../web/e2e/wallpaper.test.ts) 零破损）。
  3. 仅将低频的**控件形状、玻璃效果档位、标签图标**折叠进默认收起的「高级外观」子区（折叠按钮使用稳定语义钩子 `data-appearance-advanced-toggle`），老用户既有偏好 100% 原样保留且可展开微调。

---

### 里程碑 2（M2）：原生空间质感与排印跃迁（预期：`8.95 → 9.45`）

目标：突破“优秀 Web 应用”，向原生桌面级空间感与杂志级排印靠拢。

#### M2.1 桌面双栏窗口 Vibrancy 微透侧栏
- **涉及文件**：[window-frame.css](../../web/src/features/windowing/window-frame.css)、[settings.css](../../web/src/app/settings.css)、[ask-workspace.css](../../web/src/features/ask/ask-workspace.css)、[documents-workspace.css](../../web/src/features/workspace/documents-workspace.css)、[WallpaperSurface.tsx](../../web/src/components/wallpaper/WallpaperSurface.tsx)
- **CSS 透明穿透架构契约**（解决实色外框遮挡子元素毛玻璃问题）：
  1. 在宽屏、非高对比（`:not([data-contrast="more"])`）、非 `data-glass="off"`、非 `prefers-reduced-transparency: reduce` 条件下，双栏窗口（`notes`、`ai`、`settings`）的 `.window-frame` 外框设为 `background: transparent` + `overflow: hidden`（保留 `border`、`border-radius` 与 `box-shadow`）。
  2. 左侧导航栏（含与之对齐的左段窗口标题栏）采用 `background: var(--material-thick)` + `backdrop-filter: var(--material-thick-filter)` 配 `1px` 右侧内分隔线与顶部微光刃，真正透出底层壁纸与水墨色温。
  3. 右侧主编辑/阅读区（含与之对齐的右段窗口标题栏）维持 `var(--surface-l3)` 高纯实色，确保长文与代码阅读零干扰。
  4. 单栏窗口（`apps`、`trash`）、窄屏抽屉模式以及高对比 / `forced-colors: active` / `prefers-reduced-transparency: reduce` 场景自动回退为整框 `var(--surface-l3)` 实色。
- **性能保护**：检测到存在开启 Vibrancy 的可见窗口时，后台水墨植物 Canvas 自动降频或切换静帧快照，保障低功耗与稳定 60fps。

#### M2.2 原点生长与物理归位动效（Origin Morph / FLIP）
- **涉及文件**：[WindowFrame.tsx](../../web/src/features/windowing/WindowFrame.tsx)、[DesktopCoordinator.tsx](../../web/src/features/windowing/DesktopCoordinator.tsx)、[window-frame.css](../../web/src/features/windowing/window-frame.css)
- **触发源与动画契约**：
  1. 在 `WindowManager.open(id, options?)` 上扩展可选参数 `originRect?: Rect`（刊头笔记条目等非 Dock 触发源点击时显式传入包围盒；未传时默认按 `[data-dock-id="${id}"]` 查找对应 Dock 图标包围盒兜底；两者皆无时退回原地微缩放淡入）。
  2. 使用 Web Animations API（`Element.animate`）在 `200–260ms` 内完成从计算出的 `translate(dx, dy) scale(sx, sy)` 到 `none`（恒等变换）的弹性缓出补间，结束后自动清理合成变换，**不改动**窗口自由拖拽、缩放与全屏态的内联 `left/top/width/height` 定位。
  3. **打断竞态处理**：重复触发打开/最小化/关闭时，先调用 `cancel()` 终止前一动画并读取当前计算矩阵作为新起点平滑接续；保证动画完成态可被 E2E 的 `settlePresentation` 稳定捕获。
  4. `prefers-reduced-motion: reduce` 下退回纯淡入淡出。

#### M2.3 定制拉丁/数字排印微雕
- **涉及文件**：[package.json](../../package.json)、[web/vite.config.ts](../../web/vite.config.ts)、[main.tsx](../../web/src/main.tsx)、[tokens.css](../../web/src/design-system/tokens.css)
- **字体管线契约**：
  1. 在 `deno.jsonc` 引入 `npm:@fontsource/inter`，直接复用 `web/vite.config.ts` 中既有的 `woff2OnlyFontsPlugin()`（自动剔除 legacy `.woff`，仅保留 `.woff2` 产物，并维持 `ui-vendor` 排除 CSS 的分包规则）。
  2. 在 `main.tsx` 仅按字重引入 Latin 子集（`400`/`500`/`600` 三个字重，实测产物分别为 `23.66 kB` / `24.27 kB` / `24.45 kB`，合计约 `72.4 kB` `.woff2`，零 JS 预算占用），通过 `unicode-range` 仅接管拉丁字符与数字。
  3. 校准 `size-adjust` 与 `font-display: swap` 避免中英混排基线抖动与 CLS；微调正文行宽、标题字距、按钮字重与表格 `tabular-nums` 视觉灰度。

#### M2.4 “有回声”的连续微交互与命令面板精修（解决 V7）
- **涉及文件**：[primitives.css](../../web/src/components/ui/primitives.css)、[command-palette.css](../../web/src/features/command-palette/command-palette.css)
- **具体改动**：
  1. 为分段控件（`segmented`）与侧栏导航引入平滑滑动激活指示块（sliding active indicator），减少硬切换生硬感。
  2. 命令面板背景遮罩增加轻微 `backdrop-filter: blur(4px)` 压制背后首页搜索框的视觉打架；首行高亮从粗 `2px` 实线蓝框改为柔和中性填充配极细左指示线（保留键盘焦点可辨识度）。

#### M2.5 长尾视图零死角精修（解决 V9/V10/V11）
- **涉及文件**：[AdminOverview.tsx](../../web/src/app/AdminOverview.tsx)、[admin.css](../../web/src/app/admin.css)、[settings.css](../../web/src/app/settings.css)、[ask-workspace.css](../../web/src/features/ask/ask-workspace.css)、[window-frame.css](../../web/src/features/windowing/window-frame.css)
- **具体改动**：
  1. 管理后台概览 4 张 KPI 卡片重构垂直弹性对齐，确保 4 张卡主数字与次级说明的视觉基线完全齐平。
  2. 统一管理后台与设置页侧栏导航激活样式（移除不一致的蓝色竖条，共享同一激活填充语义）。
  3. 移动端（`390×844`）AI 窗口折叠冗余标题栏层，合并窗口栏与会话操作栏，释放约 `48px` 首屏阅读空间。
  4. 为窄屏横向溢出的代码块与表格添加右缘柔和渐隐滚动提示（overflow scroll hint），消除文字/单元格被生硬裁断的观感。

---

### 里程碑 3（M3）：外观折叠收口、遗漏补齐、样式瘦身与全场景封顶（预期：`9.45 → 9.60`）

目标：落地外观折叠收口（方案 A：保留全部能力），补齐前期讨论中遗漏或缩水的体验项，把 2.56 万行 CSS 结构性瘦身至硬验收线以内，让 9.5+ 的高品味成为轻盈、可持续维护的长期资产。本里程碑严格按 `M3.1 → M3.2 → M3.3 → M3.4` 逐子项小步闭环。

#### M3.1 外观折叠收口（方案 A：保留全部能力）
- **涉及文件**：[SettingsPage.tsx](../../web/src/app/SettingsPage.tsx)、[AppearancePickerBody.tsx](../../web/src/components/searcher/AppearancePickerBody.tsx)、[App.tsx](../../web/src/App.tsx)、[semantic.css](../../web/src/components/searcher/semantic.css)、[navigation.test.ts](../../web/e2e/navigation.test.ts)、[desktop-windows.test.ts](../../web/e2e/desktop-windows.test.ts)
- **具体契约**：
  1. **设置 → 外观页折叠收口**：顶层仅保留 **① 氛围预设**（宣纸水墨 / 极简冷瓷 / 暗夜流光，绝不清自定义壁纸）与 **② 壁纸与插画主入口**（上传/链接/预览与内置插画总开关；`custom` 模式下保留 `正在编辑`）；全部 7 项细调（5 档主题细分含高对比、全部 10 枚强调色、深色壁纸 4 档策略、插画枝型、玻璃效果 4 档、控件形状、标签图标）统一收纳进默认折叠的「自定义外观」（复用 `data-appearance-advanced-toggle`），完整保留全部既有能力。
  2. **顶栏快速外观弹层同步精简**：[AppearancePickerBody.tsx](../../web/src/components/searcher/AppearancePickerBody.tsx) 收拢为「氛围预设 + 浅/深/系统速切（高对比提示并支持切出）+ 最近壁纸（如有）+ 更多外观设置」，不再在紧凑弹层平铺 10 色点 / 6 枝型 / 4 档深色壁纸。
  3. **同步更新受影响单测与 E2E**：[navigation.test.ts](../../web/e2e/navigation.test.ts)、[desktop-windows.test.ts](../../web/e2e/desktop-windows.test.ts) 改为先展开 `data-appearance-advanced-toggle` 再操作主题与强调色，并保留全部 10 枚色点 `[5, 5]` 断言。
  4. **范围说明（方案 B → A 调整）**：用户明确改选方案 A，保留全部 9 色强调色、完整 `pill` 形态及「通用」页原状，不在 M3.1 中删减底层能力。

#### M3.2 补齐前期遗漏项与体验修整（全部纳入）
- **涉及文件**：[SharePage.tsx](../../web/src/features/share/SharePage.tsx)、[document-pagination.css](../../web/src/features/documents/document-pagination.css)、[document-print.css](../../web/src/features/documents/document-print.css)、[OmniboxListbox.tsx](../../web/src/features/omnibox/OmniboxListbox.tsx)、[InlineAnswerCard.tsx](../../web/src/features/inline-ai/InlineAnswerCard.tsx)、[WebAppLauncher.tsx](../../web/src/features/app-library/WebAppLauncher.tsx)、[LibraryAppsView.tsx](../../web/src/features/library/LibraryAppsView.tsx)、[MastheadSections.tsx](../../web/src/features/home-masthead/MastheadSections.tsx)、[WorkspaceDock.tsx](../../web/src/features/dock/WorkspaceDock.tsx)、[NotesTree.tsx](../../web/src/features/workspace/NotesTree.tsx)、[window-motion.ts](../../web/src/features/windowing/window-motion.ts)、[WindowFrame.tsx](../../web/src/features/windowing/WindowFrame.tsx)、[package.json](../../package.json)、[web/vite.config.ts](../../web/vite.config.ts)、[main.tsx](../../web/src/main.tsx)
- **具体契约（5 项全部纳入）**：
  1. **分享页与文档分页/打印视图拉齐**：实屏走查 `SharePage`、文档分页模式与打印样式，对齐 Inter Latin 排印、衬线标题、表格 `tabular-nums` 与浅/深双主题对比度。
  2. **搜索建议与内联 AI 面板高度平滑插值**：为 `OmniboxListbox` 列表切换与 `InlineAnswerCard` 流式展开/收起补齐平滑高度过渡，遵守 `prefers-reduced-motion: reduce` 且零布局抖动。
  3. **卡片拖拽磁吸与阻尼反馈**：统一 `@dnd-kit` 拖拽面（应用图标、首页固定笔记、Dock、笔记树）的柔和抬起、磁吸落位与归位阻尼反馈（`prefers-reduced-motion: reduce` 下关闭位移）。
  4. **Inter 字体体积压缩（已确认方案 1）**：迁至单一自托管 `@fontsource-variable/inter` `inter-latin-wght-normal.woff2`（`72.4 kB` / 3 请求 → **`48.4 kB` / 1 请求，降幅 33.2%**，解锁 `100–900` 连续字重）；因上游官方 Latin Variable 产物最小即为 `48,368 B`，经用户拍板方案 1 将本项硬指标由 `<= 40 kB` 调整为 **`<= 50 kB`**。
  5. **窗口关闭归位补齐**：在 `WindowFrame.tsx` / `window-motion.ts` 补齐存在 `originRect` 记录时的关闭物理归位一致性。

#### M3.3 CSS 结构性瘦身（硬验收线）
- **涉及文件**：[tokens.css](../../web/src/design-system/tokens.css)、[ask-workspace.css](../../web/src/features/ask/ask-workspace.css)、[home-masthead.css](../../web/src/features/home-masthead/home-masthead.css)、[document-editor.css](../../web/src/features/documents/document-editor.css)、[admin.css](../../web/src/app/admin.css)
- **具体契约**：
  1. 当前实测 `web/src/**/*.css` 总行数为 **`25,686` 行**（相对初始基线 `24,599` 行净增 `+1,087` 行）；本子项硬验收线为净削至 **`<= 20,900` 行**（相对初始基线 `24,599` 行净减 `>= 15%`，目标区间 `18,450–20,900` 行）。
  2. 合并多轮历史重构遗留的冗长共享选择器列表（如顶部数十行拼合的 `display: flex` 块）与失效的防御覆写，沉淀三大可复用语义原语：**窗口 Vibrancy 材质层**、**滑动激活指示块**、**横向滚动渐隐容器**，避免业务模块重复造轮子。

#### M3.4 封顶全场景回归与收口
- **执行内容**：
  1. 在 `S01–S24` 基础上补齐 **S25–S28**（深色多窗叠放透底检、Origin Morph 关闭再开未点击首帧落地检、分享页与账户页、文档分页视图与移动端设置/笔记窗口），同时复核 `S05` 极端条纹壁纸次行来源对比度与粗指针触控热区。
  2. 收口前使用独立只读子代理对照原计划与 `git diff` 逐条复审，输出逐项核销表，回填第八章 M3 实测分，并在 `CHANGELOG.md` 的 `## [Unreleased]` 记录外部可观察最终变化。

---

## 五、审核锁定的红线与防回归约束

前轮逆向审核锁定了以下 **6 条硬红线**，任意阶段实施均不得违背：

1. **H1｜不破坏“边写笔记边勾待办”契约**：[home-masthead-tasks.test.ts](../../web/e2e/home-masthead-tasks.test.ts) 硬锁“笔记窗口打开时，左侧刊头待办 checkbox 仍可点击且与 ProseMirror 双向同步”。窗口退让必须基于真实几何交叠判定并保留 DOM 挂载与交互能力，严禁全局隐藏或自动卸载刊头。
2. **H2｜始终保留 `.home-masthead__task-source` DOM 节点**：单笔记场景 E2E 断言 `.home-masthead__task-source` 的文本数组完整存在，视觉隐藏只能用 `.sr-only`，禁止条件卸载 DOM。
3. **H3｜降级图标禁止用行内 `background` / `color` 压死高对比覆写**：须在 `launcher.css` 显式声明本地默认 CSS 变量以通过 [check-ui.ts](../../scripts/check-ui.ts) 的 `undefined-css-token` 校验，且高对比模式无需 `!important` 即可接管。
4. **M1｜保留显式关闭植物画布语义**：服务端与前端默认改为 `botanicalScene: "auto"` 后，显式保存的 `null` 在刷新、持久化、注册迁移后必须保持为 `null`。
5. **M2｜守住移动端短屏日期零裁切**：[ui-feedback.test.ts](../../web/e2e/ui-feedback.test.ts) 断言 `390×844` 下 `dayBottom <= scrollBottom + 1`；收紧 `--home-hero-inset-zen` 必须同时在 `390×844` 与 `375×667` 下实测零裁切。
6. **M3｜严守包体隔离与零 XSS 架构规则**：抽离 AI 代码高亮模块时，严禁将 `@milkdown/*`、`prosemirror-*` 或 `highlight.js` 引入初始静态图（遵守 [check-bundle.ts](../../scripts/check-bundle.ts) 与 [bundle-loading.test.ts](../../web/e2e/bundle-loading.test.ts)），且严禁使用 `dangerouslySetInnerHTML`（遵守 [guard.ts](../../scripts/arch-guard/guard.ts)）。

---

## 六、功能验收与工程门禁

每阶段按 **Contract → Red → Green** 顺序推进，先跑聚焦测试，收口时升级为全仓门禁（首次本地 E2E 使用 `--timeout 5000`）：

| 验收维度 | 聚焦与关键验证点 | 命令 |
| :--- | :--- | :--- |
| **窗口退让与原点动效** | 碰撞交叠判定、右半屏并排可交互、最小化/关闭恢复、快速打断无卡死、Escape 层栈与焦点回收 | `deno test -A web/src/features/windowing/`、`deno task test:workspace -- --timeout 5000` |
| **默认值与注册迁移** | 无偏好默认返回 `auto`、`null` 显式关闭保留、游客→注册迁移一致、首帧无闪烁 | `deno test -A src/features/preferences/preferences.test.ts web/src/app/state.test.ts` |
| **AI 高亮与包体隔离** | 20 种常见语言高亮正确、未知语言降级、流式无卡顿、无 `innerHTML`、编辑器框架零泄漏 | 新增 `AssistantMarkdown` 单测 + `deno task test:bundle -- --timeout 5000` |
| **刊头待办与图标 AA** | 勾选/乐观更新/双向同步、DOM 来源完整、360° `oklch` 双主题 `>= 4.5:1`、高对比覆写生效 | `deno test -A web/src/components/searcher/iconFallback.test.ts`、`deno task test:home-masthead -- --timeout 5000` |
| **移动端短屏与壁纸** | 窄屏日期零裁切、照片壁纸极性/纹理自适应、主题切换与减弱动效无脏帧 | `deno task test:wallpaper -- --timeout 5000`、`deno task test:e2e:affected -- --timeout 5000` |
| **全仓静态与构建门禁** | Lint、架构守卫、UI 卫生、文档链接、E2E 文案规范、包体预算、全量单测与生产构建 | `deno task lint`、`deno task check:arch`、`deno task check:ui`、`deno task check:agents`、`deno task check:e2e`、`deno task check:bundle`、`deno task test`、`deno task build` |

---

## 七、视觉效果验收清单（固定 28 帧）

每阶段验收统一使用 **隔离内存后端服务 + Playwright** 在 `deviceScaleFactor: 2` 下机械复现以下 **28 帧固定代表帧**（`S01–S28`，其中 `S25–S28` 为 M3 补齐的高危与遗漏场景帧），确保各阶段前后可逐像素对齐比较：

| 编号 | 视图 / 状态 | 视口 | 主题与背景 | 核心验收点 |
| :--- | :--- | :--- | :--- | :--- |
| **S01** | 首页默认态（游客） | `1440×900` | 浅 / 默认节气水墨 | 左文右画平衡、墨蓝主色克制、无右半屏死白 |
| **S02** | 首页默认态（登录用户，含多篇笔记待办） | `1440×900` | 浅 / 默认节气水墨 | 待办正文全宽零双省略号、来源次行极淡、分组标题柔化 |
| **S03** | 首页默认态（登录用户） | `1440×900` | 深 / 默认节气水墨 | 银白渐变大字、墨蓝暗色对比度、枝叶光感通透 |
| **S04** | 首页素底态（显式关闭植物画布） | `1440×900` | 浅 / 无壁纸 | `botanicalScene: null` 生效、冷瓷搜索框质感纯净 |
| **S05** | 首页亮照片壁纸（含高纹理区域） | `1440×900` | 浅 / 亮照片壁纸 | 自适应文字垫层与柔化分组标题仍清晰可读 |
| **S06** | 首页暗高纹理照片壁纸 | `1440×900` | 深 / 暗照片壁纸 | 前景极性与玻璃反光边协调、无文字沉入背景 |
| **S07** | 首页宽屏态 | `1920×1080` | 浅 / 默认节气水墨 | 刊头宽度、搜索栏比例与右半屏水墨留白优雅 |
| **S08** | 首页移动基准 | `390×844` | 浅 / 默认节气水墨 | 日期与搜索框紧致成组、消除半屏真空、Dock 贴底 |
| **S09** | 首页移动深色 | `390×844` | 深 / 默认节气水墨 | 暗色对比清晰、植物枝桠自然承接下半屏 |
| **S10** | 首页短屏防裁切 | `375×667` | 浅 / 默认节气水墨 | `dayBottom <= scrollBottom + 1`、`5rem` 日期零裁切 |
| **S11** | 登录页 | `1440×900` | 浅 / 轻透水墨画布 | 衬线字标、卷首细线、墨蓝主按钮与首页零跳色 |
| **S12** | 注册页 | `1440×900` | 深 / 轻透水墨画布 | 暗色表单聚焦清晰、与登录后暗色首页气质连贯 |
| **S13** | 笔记窗口居中（交叠刊头） | `1440×900` | 浅 / 默认节气水墨 | 刊头/搜索框静默退让至低透明度；M2 左侧 Vibrancy 微透 |
| **S14** | 笔记窗口右贴靠（不交叠刊头） | `1440×900` | 浅 / 默认节气水墨 | 刊头保持 `opacity: 1`、checkbox 可直接勾选同步 |
| **S15** | 笔记编辑器（含代码块） | `1440×900` | 浅 / 默认节气水墨 | 衬线标题、单行工具栏与共享 `.hljs-*` 柔和着色一致 |
| **S16** | 应用窗口（含多个无 favicon 站点） | `1440×900` | 浅 / 默认节气水墨 | 莫兰迪纸感色相区分清晰、无同质灰砖；Tooltip 柔和 |
| **S17** | 应用窗口（含多个无 favicon 站点） | `1440×900` | 深 / 默认节气水墨 | 深色莫兰迪底色与浅墨字满足 WCAG AA、内描边齐整 |
| **S18** | AI 对话窗口（桌面窗口态，含 TS 代码块与表格） | `1440×900` | 浅 / 默认节气水墨 | 代码高亮、顶栏渐隐不压字、输入框遵循 `--search-radius` |
| **S19** | AI 对话窗口（桌面窗口态） | `1440×900` | 深 / 默认节气水墨 | `--surface-code-well` 高亮清晰、左侧 Vibrancy 柔和 |
| **S20** | AI 独立全屏路由 `/ask/:id` | `1440×900` | 浅 / 无壁纸 | 独立页顶栏留白恰当、未因适配窗口态而产生过大空白 |
| **S21** | AI 移动端（含横向溢出代码块与表格） | `390×844` | 浅 / 默认节气水墨 | M2 折叠冗余顶栏释放 ~48px、横滚右缘有渐隐提示 |
| **S22** | 设置页外观（策展预设 + 折叠高级区） | `1440×900` | 浅 / 默认节气水墨 | 3 套预设清晰居中、高级细调默认折叠、滑动指示器流畅 |
| **S23** | 命令面板 + 回收站 + 管理后台概览/用户 | `1440×900` | 浅 / 默认节气水墨 | 遮罩微虚化压住双搜索框、KPI 数字基线齐平、侧栏激活统一 |
| **S24** | 高对比 & 减弱动效边界态（首页+笔记窗口） | `1440×900` | 高对比浅 / 高对比深 | 零模糊、装饰画布关闭、降级图标零 `!important` 回退锐利轮廓 |
| **S25** | 深色多窗叠放透底检（设置叠在 AI 列表上） | `1440×900` | 深 / 默认节气水墨 | 标题栏与侧栏接缝零透底、零漏模糊（`navTop === titlebarBottom`） |
| **S26** | Origin Morph 关闭重开未点击首帧落地检 | `1440×900` | 深 / 默认节气水墨 | 落地后不做二次点击，滑块宽度与位置精确贴合当前激活项（无缩放残留） |
| **S27** | 分享页 & 账户页 | `1440×900` | 浅 / 深 | Inter 排印、卡片对齐、对比度与跨页气质连贯（可拆 `S27a`/`S27b`） |
| **S28** | 文档分页视图 & 移动端设置/笔记窗口 | `1440×900` / `390×844` | 浅 / 深 | 分页与打印排印统一、移动端非 AI 窗口顶栏与横滚无裁切（可拆 `S28a`/`S28b`） |

> 注：`S23` 可在验收脚本中按 `S23a`（命令面板）、`S23b`（回收站）、`S23c`（管理后台概览）、`S23d`（管理后台用户）展开为 4 张独立快照，保证单帧可读。

---

## 八、三阶段评分追踪表与档位标尺

### 客观评分锚定标尺
- **7 分**：干净可用，但存在明显构图失衡、跨页色相跳变或高频功能区粗糙感（如缺高亮、残字硬切）。
- **8 分**：局部打磨精细、光学材质扎实，但在前景/背景层次、组件一致性或长尾视图仍有肉眼可见瑕疵。
- **9 分**：构图平衡、层次纯粹、跨页连贯、双主题与无障碍扎实，高频与长尾视图均无明显硬伤。
- **9.5+ 分**：在 9 分基础上具备强辨识度签名美学、原生级空间材质（Vibrancy / 原点连续动效）、精细中英混排灰度，且样式工程轻盈可持续。

### 评分追踪表

> 以下「现状（实测）」基于 20 张基线实屏截图客观评分；「M1 / M2 / M3 预期」为阶段目标分。每阶段验收完成后须将真实截图复评分回填至对应「实测」列，不得以预期分代替实测结果。

| 评估维度（满分 10） | 权重 | 现状（实测） | M1 预期 | M1 实测 | M2 预期 | M2 实测 | M3 预期 | M3 实测 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. 构图平衡与留白节奏** | 15% | 7.2 | 9.0 | **9.0** | 9.4 | **9.4** | **9.6** | **9.5** |
| **2. 前景/背景空间层次** | 15% | 6.8 | 9.1 | **9.0** | 9.6 | **9.6** | **9.7** | **9.6** |
| **3. 开箱与跨页连贯性** | 15% | 7.5 | 9.0 | **9.0** | 9.5 | **9.5** | **9.6** | **9.55** |
| **4. 排版与中英混排可读性** | 15% | 8.2 | 9.1 | **9.0** | 9.6 | **9.6** | **9.7** | **9.4** |
| **5. 组件一致性与长尾完整度** | 10% | 8.1 | 8.9 | **8.7** | 9.5 | **9.5** | **9.6** | **9.4** |
| **6. 双主题与光学材质工艺** | 15% | 9.2 | 9.4 | **9.4** | 9.7 | **9.7** | **9.8** | **9.7** |
| **7. 动效手感与无障碍底线** | 10% | 8.8 | 9.0 | **9.0** | 9.5 | **9.5** | **9.6** | **9.2** |
| **8. 样式轻盈度与可维护性** | 5% | 6.5 | 7.0 | **6.9** | 7.8 | **7.6** | **8.8** | **9.4** |
| **综合加权总分** | **100%** | **7.9** | **8.95** | **8.93** | **9.45** | **9.45** | **9.60** | **9.49** |

> M3 实测备注（高清 2x 复审与 6 处瑕疵精修后客观加权 **`9.49 / 10`**；修正此前 `low` 分辨率快速扫图的乐观自评 `9.64`，权重核算：`9.5×0.15 + 9.6×0.15 + 9.55×0.15 + 9.4×0.15 + 9.4×0.10 + 9.7×0.15 + 9.2×0.10 + 9.4×0.05 = 9.4925`）：
> - **高清精修闭环（已 2x `high` 分辨率复核）**：
>   1. 首页待办删除线改为原生 `line-through`（不再穿透 `...` 冒头），`S08` 移动端展开态收紧卡片内分组间距露出首篇固定笔记，补拍 **`S08-zen`** 默认收起态（梅枝斜垂 + 紧凑日期与搜索框，表现优异）；
>   2. `iconFallback.ts` 调整 10 枚均衡色相 + 标准 Murmur3 `fmix32` 终混，8 个测试域名分散至 6 个清晰色系（浅/深 AA `>= 4.5:1` 全过）；
>   3. AI 输入框聚焦环去除 `18px` 彩色外光晕收敛至克制 `2px / 10%` 焦边（保留 `ai-window.test.ts` `box.y - 2` 可见性契约），移动端移除发送键旁孤立 `|` 并放宽模型触发器宽度；
>   4. 笔记工具栏强化底缘分隔，分页表格改 `table-layout: auto`（主列不再折行），深色分页升级 `#1B1C24` 纸面配 `#08090C` 制图桌及微光刃纸影（`S28a-dark` 立体层次显著提升）；
>   5. 深色模式关闭态开关圆点柔化至 `76%`（选中态保持纯白锐利）。
> - **诚实保留的微瑕与未验证项**：
>   - 维度 1/4：`S28b` 移动笔记仍为 4 层顶壳、左栏 `02` 标题受上方两行标题推高仍略裁末字、6 列宽表最窄两列 `KiB` 受 680px 版心物理约束仍会折行；
>   - 维度 7：`NotesTree.tsx:308` 显式保留 `dropAnimation={null}`（防乐观重排吞点击）；**本地真机 GPU 动效流畅度与帧步调主观体验尚未实机确认**，若真机确认顺滑，本项可上修至 `9.5–9.6`（总分随之过 `9.52+`）。
> - **M3.1 外观折叠收口（方案 A）**：`SettingsPage.tsx` 外观页顶层仅保留氛围预设 + 壁纸与插画主入口（`S22` 遥测 `toggleExpanded="false"`, 顶层 0 主题/0 色点），展开 `data-appearance-advanced-toggle`（`S22b`）后完整保留 5 主题、全部 10 枚色点 `[5,5]`、4 档深色壁纸、6 枝型、玻璃档位、`pill` 形态与标签图标；顶栏快速外观弹层（`S22c`）同步精简。
> - **M3.2 体验补齐（5 项）**：① 文档分页视图（`S28a` 浅/深）与打印排印遥测对齐 `Inter Variable`、`cv02–cv05, palt`、`Noto Serif SC`、`tabular-nums`（注：`SharePage.tsx` 实为 PWA GET share target 中转页，无独立排版视图，真实 `/share` 落地已在 `S27a` 验证出现速记提示条与撤销按钮）；② `OmniboxListbox` 与 `InlineAnswerCard` 已接入 `use-smooth-height.ts` 高度平滑插值；③ 应用图标、首页固定笔记与 Dock 已接入 `drag-motion.ts` 拖拽磁吸与阻尼反馈（`NotesTree.tsx:308` 显式保留 `dropAnimation={null}` 以防乐观重排期间 overlay 吞点击）；④ 迁至单一 `@fontsource-variable/inter` `inter-latin-wght-normal-B-_oQOMI.woff2`（精确 **`48,368 B`** / 1 请求，满足 `<= 50 kB`）；⑤ 补齐窗口关闭 `originRect` 归位动效（`S26` 关闭触发 `endingStyle=true`、`originMotion="true"`、`animCount=4`；重开首帧未点击滑块 `12px/77px/183px/34px` 与激活项 0px 精确贴合）。
> - **M3.3 CSS 结构性瘦身与层叠治理**：`web/src/**/*.css`（46 文件）从 M2 `25,686` 行净削至 **`14,985` 行**（`-41.7%`，严格 4 空格多行格式，0 Sass `&--`/`&__`，0 伪元素进 `:is/:where/:not/:has`），落地 `@layer base` / `@layer components` 层叠治理并沉淀 Vibrancy 侧栏、滑动激活指示块与横滚渐隐容器原语；M3.4 收口再顺手拆解独立审查检出的全部 5 处 `:is()` 特异性膨胀隐患，并将双栏 Vibrancy 侧栏收口为 `.window-frame::before` 单层贯通毛玻璃 + 右侧连续底色，根治标题栏与内容区在任意 DPR 下的 1px/亚像素接缝。
> - **M3.4 28+ 帧 2x 实屏与专项修复**：完成 `S01–S28` 全部 37 张 2x 实屏截图与逐张人工复审：
>   - `S05`/`S06` 极端高频条纹壁纸：定位并修复 `wallpaper-accent-source.ts` 下采样过粗（`SAMPLE_SIZE: 64 → 128` + 缓存升至 `v6`）与 `resolveMastheadBackdrop` 的 `clean` 阈值过宽（`spread <= 0.14 → <= 0.07`），将 `textured`/`contrast` 次行来源透明度微调至 `0.90`/`0.96`；复拍确认 `S05` 准确命中 `textured`（`lightness: 0.776, spread: 0.071, sourceOpacity: 0.9`），羽化垫层自然承托、次行来源清晰可读；
>   - `S25` 深色多窗叠放 `seamGapPx=0`（`titlebarBottom=143, navTop=143`），`S23c` 4 张 KPI 卡片基线齐平（`225/258/275`），`S10` `375×667` `dayBottom=173.3125 <= scrollBottom=470`；
>   - `S21` 移动端 `390×844` 粗指针触控回归：全量 E2E 捕获 `window-frame.css` 中 `.ask-header--in-titlebar` 无条件锁定 `--window-title-button-size` 压掉 `44px` 触控热区，已包裹 `@media (hover: hover) and (pointer: fine)` 恢复 `pointer: coarse` 下 `44×44px` 热区；首页顶栏 4 按钮 `44×44px`、待办 checkbox `16×16px` 配 `afterInset: -15px`（等价 `46×46px`）；
>   - 独立只读审查子代理（对照本计划与 `git diff`）结论：零 High 问题，非目标边界与 6 条红线静态核查全过。
> - **自动化门禁实测**：`deno task test` 全量通过（`1074 passed (50 steps) | 0 failed`, `1m22s`）；首轮 29 文件 E2E `deno task test:e2e:full -- --parallel --no-fail-fast --timeout 5000` 为 `52 passed (184 steps) | 1 failed`（修 `ask-accessibility-retry.test.ts:355` 后复跑通过）；高清精修后 8 个受影响 E2E 首轮 `12 passed (25 steps) | 1 failed`（微调 AI 聚焦环至 `2px / 10%` 后复跑 `ai-window.test.ts` `4 passed (9 steps) | 0 failed (31s)`）；终检 `lint`（700）、`check:arch`（590/0）、`check:ui`（387/0）、`check:agents`、`check:e2e`（29）、`check:bundle`（Raw `1013.78 KiB` / Gzip `332.68 KiB` / 5 chunks）全过。

> M2 实测备注（综合加权 **`9.45`**，较 M1 `8.93` 提升 `+0.52`，达成 M2 预期；全部数据基于最终产物上采集的完整 24+ 帧 `S01–S24` 2x 实屏截图、`S05b/S06b`、`S23a–d`、`S24a–d` 与 DOM 遥测）：
> - **M2.1 Vibrancy**：`notes` / `ai` / `settings` 三扇桌面双栏窗口均实测 `backdropFilter: blur(20px) saturate(1.6)`、正文区实底、`canvas[data-motion-state="idle"]`（`S05b`/`S06b`/`S13`/`S18`/`S19`）；Notes 外圈接缝对齐（`sidebarRightFromFrame=241`、`titleBeforeW=240px`），`S14` 窗口右移不交叠刊头时刊头保持 `opacity: 1`；`S10` 短屏 `375×667` 实测 `dayBottom=173.3125 <= scrollBottom=470`。
> - **M2.2 Origin Morph**：除 Dock 外，已补齐刊头继续编辑/继续对话、笔记侧栏回收站、笔记 AI 交接、顶栏用户菜单（设置/账户/回收站）与命令面板全部触发源的 `rectFromElement` origin 记录，并保留飞行期间整棵子树 `pointer-events: none !important`；`test:workspace --timeout 5000` 全量通过（`9 passed (70 steps) | 0 failed`）。
> - **M2.3 Inter 排版**：`Inter` `400`/`500`/`600` Latin `.woff2` 已自托管加载（单字重 `23.66` / `24.27` / `24.45 kB`，合计 `72.4 kB`，零 JS 预算新增，`cv02–cv05` 生效）；正文阅读列收束至 `680px`、行高 `1.65`，标题启用 `--tracking-display` / `--tracking-heading`，表头降灰至 `#FAFAFB` / `12px` / `500` 且全站表格启用 `tabular-nums`；并在 24 帧高精复审中修复了 `.ask-table-scroll` / `.document-table-scroll` 单元格被 `overflow-wrap: anywhere` 压成单字竖排的问题。
> - **M2.4 滑动指示器与 CmdK（V7）**：`use-sliding-indicator.ts` 补齐 `aria-pressed` 监听；`Settings`（`.settings-nav` 统一包裹 `48px` 高 `账户` 档案卡与 `34px` 偏好项，实测 `navIndicatorH` 从 `34px` 平滑切换为 `48px`）、`Admin`、`Trash`、`RadioGroup[variant="segmented"]`、`TabsList[variant="line"]`（2px 底部滑条）、笔记快捷视图（`最近`/`收藏`）及 AI SVG 预览切换均已接入且附带高对比/强制色与减弱动效护栏；`S23a` 命令面板遮罩 `blur(4px)` 与柔和选中行左侧细丸效果清晰；`S24a–d` 回归确认高对比浅/深实底与减弱动效 `transitionDuration: 0s`。
> - **M2.5 管理后台（V9/V10）、移动端 AI（V11）与笔记渐隐**：`S23c/d` 四张 KPI 卡片基线精确齐平（`metricBottom=225` / `footerBottom=258` / `cardBottom=275`）且无侧栏蓝条；`AskNoModelsWorkspace` 已补齐窄屏标题栏合并 portal；`S21` 移动端 `390×844` 合并标题栏实测 `titlebarHeight=38px`、`threadTop=99px`、`titlebarScrollW=titlebarClientW=372`，`↓` 回底浮丸距输入框 `12px`（厚玻璃描边）；共享 `horizontal-overflow-fade.ts` 已同时驱动 AI 与笔记编辑器 `DocumentCodeBlockView` / `DocumentTableView` 28px 左右缘渐隐（`S15` 实测 `codeOverflowRight="true"`、`tableOverflowRight="true"`、`765 > 670`）。
> - **全量门禁实测结果**：`lint`（694 文件）、`check:arch`（584 文件 0 违例）、`check:ui`（385 文件 0 违例）、`check:agents`、`deno task test`（`1065 passed (50 steps) | 0 failed`）与 `check:bundle`（Initial Raw `994.85 KiB <= 1098.63 KiB` / Gzip `327.73 KiB <= 363.28 KiB`）在最后两处 2 文件设置回归修复（消除 `.settings-nav` 继承 `top: 20px` 透底缝与 `useSlidingIndicator` 缩放首帧误测）后重跑通过；同轮修复后复跑 `settings-shortcuts` + `ai-window`（`5 passed (13 steps)`）与 `test:workspace --timeout 5000`（`9 passed (70 steps)`）均通过；`check:e2e`（29 文件）、`test:home-masthead --timeout 5000`（`5 passed`）、`test:bundle --timeout 5000`（`3 passed (4 steps)`）、`test:wallpaper --timeout 5000`（`2 passed (9 steps)`）及 5 项专项 E2E 批次（`documents-library` / `navigation` / `settings-shortcuts` / `shortcuts-search` / `ui-feedback`，`5 passed (51 steps)`）在最后 2 文件修复前已全部通过。
> - **设置回归复核证据**：深色叠窗验证 `tbBottom=187, navTop=187`（零 20px 透明缝）；关闭重开首帧未点击验证 `x="12px", y="77px", w="183px", h="34px"`（切至快捷键后 `x="12px", y="221px", w="183px", h="34px"`）。
> - **留待 M3 收口项**：强主见外观真精简（方案 B）、遗漏项补齐（分享页/分页打印/高度平滑插值/拖拽阻尼/Inter 压体积/关闭归位）、CSS 从 `25,686` 行净压至 `<= 20,900` 行、`S05` 极端条纹壁纸次行来源对比度、`S25–S28` 实屏回归与粗指针触控热区复核。

> M1 实测备注（较预期 `8.95` 低 `0.02`，主要来自故意留待 M2/M3 处理的项目）：
> - `S01–S04`、`S07`、`S08b`（移动端 zen 态 `dayBottom=150.3` / `heroTop=340`）、`S11–S19`、`S20`、`S22`、`S22b`、`S24a/b` 均已达到预期秩序与材质；
> - `S21`（移动端 AI 顶栏三层叠加及横向溢出裁切）、`S23a`（命令面板背景微虚化与高亮框）、`S23c/d`（管理后台 KPI 基线与侧栏蓝条）按计划留待 M2.4/M2.5 处理，因此维度 5 记 **8.7**；
> - 极端条纹测试壁纸（`S05`）下刊头次行来源虽保持可读但略柔（`--masthead-task-source-opacity: 0.82/0.88`），可在 M3 结合壁纸衬垫细化复核；
> - `S24a/b` 高对比模式下装饰画布视觉完全隐藏、降级图标零 `!important` 回归黑白锐利轮廓。

---

## 九、前期承诺溯源对照表

按 `AGENTS.md`「计划保真硬门禁」要求，将前期评审、9.5+ 讨论与用户拍板的全部承诺逐条溯源，确保零静默丢项、零静默打折：

| 原承诺 | 计划落位 | 状态 | 说明 |
| :--- | :--- | :---: | :--- |
| 窗口打开时底层退让（不破坏边写笔记边勾待办） | M1.1 | `保留` | 几何碰撞驱动退让，已提交于 M1 |
| 默认开箱 `botanicalScene: "auto"` + 统一强调色 + 登录页水墨（选项 B） | M1.2 | `保留` | 已提交于 M1，保留 `null` 显式关闭语义 |
| 移动端首页垂直节奏收口（守住短屏零裁切） | M1.3 | `保留` | `clamp(210px, 35dvh, 288px)`，已提交于 M1 |
| AI 代码块共享高亮、顶栏退让、输入框统一 | M1.4 | `保留` | 已提交于 M1 |
| 刊头待办去双省略号 + 分组标题色感柔化 | M1.5 | `保留` | 已提交于 M1 |
| 莫兰迪纸感降级图标 + Dock Tooltip 材质对齐 | M1.6 | `保留` | 已提交于 M1 |
| 外观策展预设与折叠（不平铺 9 色 × 4 档玻璃 × 2 圆角） | M1.7 → **M3.1** | `调整` | 用户最终拍板 **M3.1 采用方案 A（折叠收口、保留全部能力）**：外观页顶层只留预设 + 壁纸，9 色 / 5 主题细分 / 深色壁纸 / 枝型 / 玻璃 / 形状 / 标签图标全部进折叠区，快速弹层同步精简，同步更新 E2E |
| 双栏窗口 Vibrancy 微透侧栏 + 画布降频 | M2.1 | `保留` | 已在 M2 实现并实测（含修复设置 20px 透明缝） |
| 原点生长与关闭归位动效（Origin Morph / FLIP） | M2.2 → **M3.2** | `调整` | M2.2 已实现打开与最小化归位，关闭仍为原地淡缩；关闭归位一致性已纳入 **M3.2** |
| 自托管轻量 Inter Latin 排印（原口头预算 20–30 KiB） | M2.3 → **M3.2** | `调整` | M2 实测 3 静态字重合计 `72.4 kB`；M3.2.4 经用户拍板方案 1 迁至单一 `@fontsource-variable/inter` `inter-latin-wght-normal.woff2`（`48.4 kB` / 1 请求，`-33.2%`，硬指标调整为 `<= 50 kB`） |
| 滑动激活指示器 + 命令面板微虚化精修 | M2.4 | `保留` | 已在 M2 实现并修复缩放首帧冻结回归 |
| 搜索建议 & AI 面板高度平滑插值 | **M3.2** | `保留` | 前期讨论提出但 M2 遗漏，现补入 **M3.2** 全部纳入 |
| 卡片拖拽磁吸与阻尼反馈 | **M3.2** | `保留` | 前期讨论提出但 M2 遗漏，现补入 **M3.2** 全部纳入 |
| 长尾视图（管理后台 KPI/侧栏、移动端 AI 顶栏与横滚渐隐） | M2.5 | `保留` | 已在 M2 实现并实测 |
| 分享页、文档分页/打印视图、账户页、移动端非 AI 窗口回归 | **M3.2 / M3.4** | `保留` | 前期讨论提出但 `S01–S24` 遗漏，现补入 **M3.2** 与 **S27–S28** |
| `pill` 碎片形态收口与精简 9 色（方案 B） | M3.1 | `移出` | 用户随后改选方案 A（折叠收口、保留全部能力），保留全部 9 色、完整 `pill` 形态及通用页原状 |
| CSS 结构性瘦身（较基线 `24,599` 行净减 15%–25%） | **M3.3** | `保留` | 实测 M2 后为 `25,686` 行，硬验收线 `<= 20,900` 行 |

---

## 执行前检查

- [x] 启动 **M1** 前确认当前工作区无冲突未提交改动，按 Contract → Red → Green 逐项推进 M1.1–M1.7。
- [x] M1 全仓门禁与 `S01–S24` 2x 实屏截图复核通过并回填实测分后，再进入 **M2**。
- [x] M2 完成实施、24+ 帧 2x 实屏复核、设置两处回归修复并回填实测分；修订 M3 为方案 B + 全量遗漏补齐终版。
- [x] 提交 M2 后，严格按 `M3.1 → M3.2 → M3.3 → M3.4` 逐子项小步闭环，已完成独立只读子代理复审并回填实测分与 `CHANGELOG.md` 的 `## [Unreleased]`（尚待用户本地真机 GPU 动效流畅度体感确认及 M3.4 提交指令）。
