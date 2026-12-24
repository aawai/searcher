# Searcher 四象限视觉风格体系设计与实施计划（Phase 1）

> **文档状态**：Phase 1 已完成（M0–M4 全部核销），Phase 2 冻结待启动
> **基线日期**：2026-12-24
> **范围定位**：Phase 1 将全站 `visualStyle` 扩展为四象限（`standard` / `vivid` / `nocturne` / `retro`），重构多风格 CSS / UI 守卫 / 对比度单测 / PWA 状态栏 / 字体裁剪底座，按 **`nocturne` → `retro`** 逐套完成全站闭环，并为冻结中的 **Phase 2（Three.js `WebGPURenderer` + `TSL` 首页插画 PoC）** 预留标准 `SceneDressId` 策略契约。
> **实页验收目标**：加权综合分 **`≥ 8.8 / 10`**（目标 `9.0 – 9.2 / 10`，经 Playwright 桌面 `1440×900` + 移动 `390×844` 实屏审计确认；对标 [VIVID_VISUAL_UPGRADE_PLAN.md](file:///home/aawei/searcher/docs/plans/VIVID_VISUAL_UPGRADE_PLAN.md) 的 `9.0 / 10` 交付标准）。

---

## 一、四象限视觉矩阵总览

| 象限 | `visualStyle` 枚举 | 中文名 | 浅色（`light`）画布气质 | 深色（`dark`）画布气质 | 材质与模糊策略 | 标志性边框 / 触感标识 | 按需展示字族（零首包膨胀） | Phase 2 WebGPU `SceneDressId` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Q1** | `standard` | 现代通透 | 中性素白 `#F4F4F6` | 深炭黑 `#0B0C10` | 通透毛玻璃 / 实色可选 | `1px` 细边 + 柔和弥散影 | 系统无衬线 + `Noto Serif SC` | `natural`（原生通透光影） |
| **Q2** | `vivid` | 鲜明撞色 | 中性画廊纸 `#F5F5F3` | 炭黑 `#0E0F13` | 100% 实色零模糊 | `2px` 粗黑/亮框 + 实心硬影 + `75ms` 机械压平 | `Space Grotesk Variable`（已有） | `risograph`（孔版双墨套印） |
| **Q3** | `nocturne` | 静谧暗房 | 日光银盐暖纸 `#EFECE6` | 静谧暗房暖炭 `#12100F` | 保留极柔雾面玻璃（`blur(18px) saturate(1.12)`）+ 35mm 画布细颗粒 | 安全灯高光丝线 + 接触印相索引 + `240–260ms` 慢呼吸柔焦 | `Newsreader Variable`（Latin 按需）+ `Noto Serif SC` | `film-nocturne`（35mm 胶片柔焦与琥珀微光） |
| **Q4** | `retro` | 复古掌机 | 温润奶油 LCD `#E7E5D5` | 16-bit 靛蓝夜空 `#11162B` | 100% 实色零模糊 + 轻 LCD 点阵微纹（仅画布） | 无损 16-bit 双线像素框 + 实体凹凸 Bevel + `steps(2, end)` 顿挫下陷 | `Silkscreen` 400/700（Latin+数字按需） | `hd2d-pixel`（HD-2D 像素量化与色板抖动） |

> **正交轴契约**：明暗（`data-theme`）× 视觉风格（`data-visual-style`）× 高对比度（`data-contrast="more"`）三轴继续完全正交叠加；派生属性 `data-visual-opaque="true"` 统一标识实色零模糊风格（`vivid` 与 `retro`），不干扰 `standard` 与 `nocturne` 的通透玻璃开关。

---

## 二、承诺溯源对照表（计划保真硬门禁）

严格对照全部 `/grill-me` 访谈轮次与计划评审轮的用户拍板决策，零静默丢项、零静默打折：

| 来源 | 原承诺 | 计划落位（Milestone & 文件） | 状态 |
| :--- | :--- | :--- | :---: |
| Phase 1 · R1-A2 / R2-A1 | 全站扩展为 **4 套** `visualStyle` 四象限：`standard` + `vivid` + `nocturne`（静谧暗房胶片）+ `retro`（复古像素掌机） | M0 `src/shared/contracts.ts`、`src/db/schema.ts`、`drizzle/` | `保留` |
| Phase 1 · R1-A3 | **全维度深度定制**：允许重构字族、边框形态、阴影物理、动效曲线与特定页面组件表现，每套风格为独立视觉世界 | M1–M3 `web/src/design-system/themes/*.css` 及组件结构特例 | `保留` |
| Phase 1 · R1-A4 + 评审拍板 | 顶层 **4 张四象限旗舰氛围预设卡**（1:1 对应四象限，自带最搭默认强调色与默认插画场景；原 `cold-porcelain` / `pure-solid` 收敛至正交混搭选项） | M0 `web/src/components/searcher/appearance-presets.ts`、`AppearanceSettingsTab.tsx`、`AppearancePickerBody.tsx` | `保留` |
| Phase 1 · R2-A2 + 评审升格 | CSS 采用「**主题主文件 + 通用语义 Token + 极少量结构特例**」收束 `vivid` 通用变量，并同步升级 `ownership.ts`、`test-helpers.ts`、`affected.ts` | M1 `tokens.css`、`themes/{vivid,nocturne,retro}.css`、`scripts/ui-guard/ownership.ts`、`test-helpers.ts`、`glass-contrast.test.ts`、`scripts/e2e/affected.ts` | `保留` |
| Phase 1 · R2-A3 + 评审升格 | 展示字体按风格动态懒加载（`main.tsx` 无 preload + `vite.config.ts` `woff2OnlyFontsPlugin` Latin 单切片裁剪与 `size-adjust` 对齐），严守 `scripts/bundle-budget.json` | M1–M3 `web/vite.config.ts`、`web/src/main.tsx`、`deno.jsonc` | `保留` |
| Phase 1 · R2-A3 | 高对比度（`contrast="more"`）保持正交叠加（保留各风格骨架/圆角/边框形态，强制纯黑白画布 + `7:1` `--accent-hc`） | M1–M3 各主题 `[data-contrast="more"]` 区块及 `glass-contrast.test.ts` | `保留` |
| Phase 1 · R2-A4 / R3-A4 | 按「先底座与工具链 → `nocturne` 全站闭环 → `retro` 全站闭环 → Phase 2 WebGPU 插画 PoC」顺序推进 | M0 → M1 → M2 → M3 → M4 | `保留` |
| Phase 1 · R3-A2 / R3-A3 + 评审升格 | `nocturne` 采用「暗房 × 银盐暖纸」双生形态，保留极柔雾面玻璃 + `240–260ms` 慢呼吸柔焦 + **安全灯高光丝线** + **接触印相编号版式** + **巴莱塔暖相纸阅读面** + 35mm 画布细颗粒 | M2 `web/src/design-system/themes/nocturne.css`、少量组件特例、`illustrations.css` | `保留` |
| Phase 1 · R3-A3 / R4-A1 + 评审升格 | `retro` 采用「黄金融合 · HD-2D 精修掌机」：大容器**无损 16-bit 像素双线框**（禁用 `clip-path` 防裁投影与缩放手柄）、控件**实体凹凸 Bevel** + `steps(2, end)` 顿挫下陷、零模糊、浅色奶油 LCD / 深色 16-bit 靛蓝夜空、标题栏点阵横纹与 RPG 锚点、长正文清晰无衬线 | M3 `web/src/design-system/themes/retro.css`、`launcher.css`、窗口/控件/独立页结构特例、`illustrations.css` | `保留` |
| 评审升格（移动端 / PWA / 窄容器） | 移动端与 PWA 状态栏 `theme-color` 四风格查表防断层；顶栏外观 Popover 紧凑 2 字标签防 `390px` 折行；移动端 Dock `pointer: coarse` 统一守卫；`launcher.css` `corner-shape` 重置 | M0 `theme-color.ts`、`manifest.test.ts`、`AppearancePickerBody.tsx`；M1 `tokens.css`；M3 `launcher.css` | `保留` |
| Phase 2（冻结共识） | 首页插画升级为 `Three.js` `WebGPURenderer` + `TSL`（自动回退 WebGL 2、全程序化几何、与照片壁纸互斥、不兼容旧配置、光学三分构图 `camera.setViewOffset` + 聚焦轻散焦、首批 `/design-lab` 3 个 PoC：① 阿莉埃蒂微距·金扇银杏庭 ② 寒梅烟岚 ③ 极光潮汐港） | M0 仅在 `src/shared/contracts.ts` 预留 `SceneDressId` / `VISUAL_STYLE_SCENE_DRESS` 映射契约；实际渲染代码冻结至 Phase 1 M4 验收后启动 | `保留` |

> **核对结论**：全部 11 项承诺状态均为 `保留`，无静默降级或移出。

---

## 三、核心工程底座与工具链同步升级（M0 + M1）

初版计划评审（`7.1 / 10` → 升格至 `9.1 / 10`）识别出 **5 项动工必踩的工具链与工程硬坑**，全部纳入 M0 / M1 前置同步解决：

### 3.1 共享契约与数据库迁移（业务硬契约）
1. **[src/shared/contracts.ts](file:///home/aawei/searcher/src/shared/contracts.ts#L58-L64)**：
   - 扩展 `VISUAL_STYLE_IDS = ["standard", "vivid", "nocturne", "retro"] as const`。
   - `normalizeVisualStyle(raw)` 改为查表校验（非法值回落 `DEFAULT_VISUAL_STYLE = "standard"`）。
   - 新增纯函数 `isOpaqueVisualStyle(style: VisualStyle): boolean`（`"vivid"` 与 `"retro"` 返回 `true`，`"standard"` 与 `"nocturne"` 返回 `false`），统一服务于首帧属性注入、设置页通透玻璃开关禁用与单测。
   - 预留 Phase 2 着装契约：
     - `export type SceneDressId = "natural" | "risograph" | "film-nocturne" | "hd2d-pixel";`
     - `export const VISUAL_STYLE_SCENE_DRESS: Record<VisualStyle, SceneDressId>`（一一对应 `standard → "natural"`、`vivid → "risograph"`、`nocturne → "film-nocturne"`、`retro → "hd2d-pixel"`）。
2. **[src/db/schema.ts](file:///home/aawei/searcher/src/db/schema.ts#L81-L138)**：
   - `preferences.visualStyle` 的 SQLite `CHECK` 约束 `preferences_visual_style_check` 改为动态基于 `VISUAL_STYLE_IDS` 生成（与 `preferences_theme_check` 写法一致）：`in ('standard','vivid','nocturne','retro')`。
   - 按仓库规范运行 `deno task db:generate` 生成并提交 `drizzle/` 迁移文件。
3. **后端单测补全**：
   - [src/features/preferences/preferences.route.ts](file:///home/aawei/searcher/src/features/preferences/preferences.route.ts#L165) 与 [src/features/auth/auth.route.ts](file:///home/aawei/searcher/src/features/auth/auth.route.ts#L95) 已基于 `VISUAL_STYLE_IDS` 自动接管 `v.picklist`；同步补全 `preferences.test.ts` 与 `auth.test.ts`，覆盖 `nocturne` / `retro` 存取及非法值拒收。

### 3.2 首帧注入、PWA 状态栏与外观入口
1. **[web/src/app/appearance-first-frame.ts](file:///home/aawei/searcher/web/src/app/appearance-first-frame.ts#L341-L355)**：
   - 泛化 `applyStyleAttributes`：非 `"standard"` 时写入 `root.dataset.visualStyle = appearance.visualStyle`，`"standard"` 时删除该属性。
   - 同步写入派生属性 `root.dataset.visualOpaque = "true"`（仅当 `isOpaqueVisualStyle(appearance.visualStyle)` 为真，否则删除），供 CSS 统一识别实色零模糊风格。
   - 确保 [web/vite-first-frame.ts](file:///home/aawei/searcher/web/vite-first-frame.ts) 内联首帧脚本零闪烁注入，不引入额外运行时依赖。
2. **[web/src/pwa/theme-color.ts](file:///home/aawei/searcher/web/src/pwa/theme-color.ts#L8-L13) 与 [web/src/pwa/manifest.test.ts](file:///home/aawei/searcher/web/src/pwa/manifest.test.ts#L101)**：
   - 现状问题：`THEME_BACKGROUND_COLORS` 硬编码 `light: "#F4F4F6"` / `dark: "#0B0C10"`，在 `retro` 深色靛蓝 `#11162B` 或 `nocturne` 浅色暖纸 `#EFECE6` 下会造成移动端状态栏与弹性下拉区严重断层。
   - 升级方案：扩展为四风格 × `light`/`dark` 查表 + 高对比度统一 `#FFFFFF`/`#000000`，仍保持 **0 次 `getComputedStyle` 调用**：
     - `standard`：`#F4F4F6` / `#0B0C10`
     - `vivid`：`#F5F5F3` / `#0E0F13`
     - `nocturne`：`#EFECE6` / `#12100F`
     - `retro`：`#E7E5D5` / `#11162B`
   - 同步更新 `manifest.test.ts`，合并读取 `tokens.css` + `themes/*.css` 校验查表与各风格 `--background` 字节级一致。
3. **[web/src/app/AppearanceSettingsTab.tsx](file:///home/aawei/searcher/web/src/app/AppearanceSettingsTab.tsx#L375-L1055) 与 [web/src/components/searcher/AppearancePickerBody.tsx](file:///home/aawei/searcher/web/src/components/searcher/AppearancePickerBody.tsx#L79-L82)**：
   - 消除所有硬编码 `=== "vivid"` 判断：`glassDisabled` 改用 `isOpaqueVisualStyle(appearance.visualStyle)`；`onValueChange` 改用 `normalizeVisualStyle(next)`；通透玻璃禁用提示区分 `vivid`（实色印刷质感）与 `retro`（实色掌机面板）。
   - **防窄容器折行**：顶栏快捷 Popover（`AppearancePickerBody.tsx`）的 Segmented 采用紧凑 2 字可见标签（`标准` / `撞色` / `暗房` / `掌机`，保留完整 `aria-label` 如 `"鲜明撞色"` / `"静谧暗房"` / `"复古掌机"`），确保桌面窄弹层与 `390px` 移动端单行零折行；设置页 Segmented 使用完整名称（`标准` / `鲜明撞色` / `静谧暗房` / `复古掌机`）并在 `390px` 实屏核验零溢出。
4. **顶层 4 张四象限旗舰氛围预设卡（[appearance-presets.ts](file:///home/aawei/searcher/web/src/components/searcher/appearance-presets.ts)）**：
   - 收敛为清爽的 **2×2 四象限旗舰卡**，原 `cold-porcelain`（极简冷瓷）与 `pure-solid`（纯粹实色）退回正交自由组合（用户仍可通过「标准 + 黑白强调色」或「标准 + 关闭通透玻璃」即时搭出）：
     1. `xuan-ink`（现代通透 · 水墨节气）：`visualStyle: "standard"`, `accent: "wallpaper"`, `glassIntensity: "clear"`, `botanicalScene: "auto"`
     2. `vivid-contrast`（鲜明撞色 · 孔版双墨）：`visualStyle: "vivid"`, `accent: "rose"`, `glassIntensity: "clear"`, `botanicalScene: null`
     3. `film-nocturne`（静谧暗房 · 银盐胶片）：`visualStyle: "nocturne"`, `accent: "orange"`, `glassIntensity: "clear"`, `botanicalScene: "ginkgo"`（Phase 2 自动映射「阿莉埃蒂微距·金扇银杏庭」+ `film-nocturne` 着装）
     4. `retro-handheld`（复古掌机 · HD-2D 像素）：`visualStyle: "retro"`, `accent: "teal"`, `glassIntensity: "clear"`, `botanicalScene: null`（Phase 2 自动映射「极光潮汐港」+ `hd2d-pixel` 着装）
   - 同步更新因预设收敛或枚举扩展受影响的结构单测：`appearance-presets.test.ts`、`AppearancePickerBody.test.tsx`、`state.test.ts`、`appearance-first-frame.test.ts`。

### 3.3 CSS 多风格分层与 5 项工具链守卫同步升级
1. **CSS 分层目录**：
   - `web/src/design-system/tokens.css`：保留 `standard` 基线、通用语义 Token 默认值、响应式密度规则与 `@media (pointer: coarse)` 守卫。
   - `web/src/design-system/themes/vivid.css`：从 `tokens.css` 抽离收口 `[data-visual-style="vivid"]` 全部变量、暗色双轨硬影、7 组主/辅墨与高对比叠加块（保持视觉零回归）。
   - `web/src/design-system/themes/nocturne.css`：`nocturne` 完整主题定义（M2）。
   - `web/src/design-system/themes/retro.css`：`retro` 完整主题定义（M3）。
   - 由 [web/src/styles/global.css](file:///home/aawei/searcher/web/src/styles/global.css#L1) 在 `tokens.css` 之后按序 `@import`，严格锁死级联优先级。
2. **统一 `data-visual-opaque="true"` 守卫与通用语义 Token**：
   - 将 [tokens.css](file:///home/aawei/searcher/web/src/design-system/tokens.css) 内原写死 `:not([data-visual-style="vivid"])` 的实色/玻璃/移动端 Dock `pointer: coarse` 守卫（第 `1104`、`1332`、`1337`、`1584`、`1615`、`1658` 行等）统一升级为 `:not([data-visual-opaque="true"])`，一次性保护 `vivid` 与 `retro` 的实色零模糊和移动端 Dock 圆角，同时放行保留柔雾玻璃的 `nocturne`。
   - 抽象通用风格语义 Token（`--font-style-display`、`--style-frame-l1` / `--style-frame-l2` / `--style-frame-l3`、`--style-press-hover`、`--style-press-active`、`--style-motion-press`），减少 21 个业务 CSS 中的重复风格分支；仅无法纯靠变量表达的结构覆写（如 `nocturne` 安全灯丝线、`retro` 标题栏点阵纹与 RPG 锚点、插画着色）留在组件 CSS 末尾隔离。
3. **升级 `check:ui` 守卫（[scripts/ui-guard/ownership.ts](file:///home/aawei/searcher/scripts/ui-guard/ownership.ts) + `ownership.test.ts`）**：
   - `scanOwnership`（第 `959–964` 行）改为合并加载 `web/src/design-system/tokens.css` + `web/src/design-system/themes/*.css`，防止 `undefined-css-token` 误报新主题 Token。
   - `ACCENT_RAW_MIX_ALLOWLIST`（第 `635–638` 行）放行 `design-system/themes/*.css`。
   - `checkAccentOnNeutralSurface`（第 `689–738` 行）同步扫描 `design-system/themes/*.css`：`GLOBAL_NEUTRAL_SURFACE_TOKENS` 在所有风格（高对比除外）继续禁止混入 `--accent`；`STANDARD_NEUTRAL_SURFACE_TOKENS` 仅允许在 `[data-visual-style="vivid"]` 与 `[data-visual-style="retro"]`（以及 `[data-contrast="more"]`）中使用实心强调色，保持 `standard` 与 `nocturne` 纯中性面洁净。
4. **升级对比度测试框架（[web/src/design-system/test-helpers.ts](file:///home/aawei/searcher/web/src/design-system/test-helpers.ts#L9-L11) + [glass-contrast.test.ts](file:///home/aawei/searcher/web/src/design-system/glass-contrast.test.ts#L332-L355)）**：
   - `test-helpers.ts` 合并读取 `tokens.css` + `themes/*.css`。
   - 将 `cascadeVividTheme` 泛化为 `cascadeVisualTheme(visualStyle, scheme, accent, highContrast)`，自动化锁死 **4 风格 × 浅/深 × 7 强调色**（常规文字/图标/主框 WCAG AA `≥ 4.5:1`、深色强调色投影/边界图形对比度 `≥ 3.0:1`）以及 **4 风格高对比模式**（主文 WCAG AAA `≥ 7.0:1`、次要文字 AA `≥ 4.5:1`）。
5. **升级 Vite 字体单切片裁剪（[web/vite.config.ts](file:///home/aawei/searcher/web/vite.config.ts#L91-L133)）**：
   - `woff2OnlyFontsPlugin` 显式剔除 legacy `.woff`，为 `@fontsource-variable/newsreader/wght.css`（拉丁单切片 + `size-adjust` 与 `Noto Serif SC` 基线对齐）和 `@fontsource/silkscreen/400.css` / `700.css`（拉丁+数字单切片 + `size-adjust` 校准防止像素大写撑破紧凑按钮/角标高度）做精确裁剪。
   - [web/src/main.tsx](file:///home/aawei/searcher/web/src/main.tsx#L14-L15) 保持无 preload `@font-face` 引入模式，确保未启用风格时浏览器**零网络下载**，构建产物体积严守 [scripts/bundle-budget.json](file:///home/aawei/searcher/scripts/bundle-budget.json)。
6. **补齐 E2E 影响面与壁纸派生色兜底检查**：
   - 检查 [scripts/e2e/affected.ts](file:///home/aawei/searcher/scripts/e2e/affected.ts) 及其路径映射配置与 [scripts/e2e/affected.test.ts](file:///home/aawei/searcher/scripts/e2e/affected.test.ts#L68)，确保 `web/src/design-system/themes/` 与 `tokens.css` 同等触发全量视觉/E2E 回归。
   - 核查 [web/src/design-system/wallpaper-accent.ts](file:///home/aawei/searcher/web/src/design-system/wallpaper-accent.ts#L88-L116) 中 `accent="wallpaper"` 的对比度兜底阈值，确保壁纸派生色落在 `nocturne`（`#F7F4EE` / `#1E1B18`）与 `retro`（`#F3F1E4` / `#1D2649`）上同样满足可读底线。

---

## 四、风格 3：`nocturne`（静谧暗房 · 胶片氛围）深度视觉规范（M2）

### 4.1 「暗房 × 银盐暖纸」双生表面色板（已脚本实测 WCAG AA）

| 角色 / Token | 浅色 · 日光银盐暖纸 | 深色 · 静谧暗房 | 实测对比度（`deno eval`） |
| :--- | :--- | :--- | :--- |
| 画布 `--background` | `#EFECE6` | `#12100F` | — |
| 窗口壳 / 侧栏 | `#E9E4DC` | `#181513` | —（M2 由 `glass-contrast.test.ts` 全量核验） |
| 常规卡片 `--surface` | `#F7F4EE` | `#1E1B18` | — |
| 凹槽 `--surface-soft` | `#E5E0D6` | `#292521` | — |
| 抬高浮层 `--surface-l3` | `#FCF9F4` | `#26221E` | — |
| 纸面（编辑器阅读面） | `#FBF8F2`（重磅巴莱塔暖相纸） | `#1C1916`（低眩光暗房台面） | —（M2 由 `glass-contrast.test.ts` 全量核验） |
| 主文 `--foreground` | `#24201C` | `#EAE3D8` | 浅：`13.72` / `14.73` / `12.30` / `15.40`｜深：`14.89` / `13.45` / `11.93` / `12.39`（bg / surf / soft / l3） |
| 次要文字 `--muted` | `#605850` | `#A69B8F` | 浅：`5.92` / `6.36` / `5.31` / `6.65`｜深：`6.96` / `6.29` / `5.58` / `5.79`（bg / surf / soft / l3） |
| 细边 `--border` | `rgb(36 32 28 / 0.12)` | `rgb(234 227 216 / 0.13)` | — |

### 4.2 7 组胶片低眩光强调色映射（已脚本实测 WCAG AA）

| 预设 | 浅色强调 / 反白字 | 浅色实测（onBg / onSurf / ink） | 深色强调 / 反白字 | 深色实测（onBg / onSurf / ink） |
| :--- | :--- | :--- | :--- | :--- |
| `blue`（普鲁士蓝） | `#2E5384` / `#FAF7F2` | `6.63` / `7.12` / `7.31` | `#7EA8DC` / `#12100F` | `7.70` / `6.96` / `7.70` |
| `teal`（青瓷胶片） | `#1F6B64` / `#FAF7F2` | `5.32` / `5.72` / `5.87` | `#5CB8AD` / `#12100F` | `8.05` / `7.28` / `8.05` |
| `violet`（烟紫） | `#60408F` / `#FAF7F2` | `6.78` / `7.28` / `7.48` | `#B296E0` / `#12100F` | `7.53` / `6.80` / `7.53` |
| **`orange`（暗房琥珀 · 默认）** | `#A8521E` / `#FAF7F2` | `4.58` / `4.92` / `5.05` | `#E5985A` / `#12100F` | `8.11` / `7.32` / `8.11` |
| `rose`（酒红暗房） | `#9E2F44` / `#FAF7F2` | `6.05` / `6.50` / `6.68` | `#E37B8E` / `#12100F` | `6.77` / `6.11` / `6.77` |
| `mono`（炭墨 / 象牙） | `#2A2520` / `#FAF7F2` | `12.87` / `13.82` / `14.20` | `#E5DDD1` / `#12100F` | `14.09` / `12.73` / `14.09` |
| `wallpaper` | `light-dark(var(--wallpaper-accent-light), var(--wallpaper-accent-dark))` | 由 `wallpaper-accent.ts` 兜底 | 同左 + 对应 foreground token | 由 `wallpaper-accent.ts` 兜底 |

### 4.3 4 项 9.0 级暗房标志性细节（避免沦为“护眼黄屏”）
1. **安全灯高光丝线（Safelight Hairline）**：激活窗口、聚焦搜索框、命令面板与活跃浮层顶边叠加一道极细 `1px` 内高光（深色 `inset 0 1px 0 rgb(255 214 165 / 0.12)` 暖钨丝微光；浅色为柔和纸白提亮），赋予真实光学暗房层次。
2. **接触印相编号版式（Contact Sheet Index）**：刊头日期/时钟、窗口计数、设置分组编号与代码块语言角标统一使用 `tabular-nums` + `letter-spacing: 0.06em` 胶片索引感；展示标题启用 `Newsreader Variable` + `Noto Serif SC`（略收字距 + 轻微斜体点缀）；正文、AI 回答与编辑器严守清晰无衬线。
3. **巴莱塔相纸层级与纯净阅读面**：窗口内部阅读区（文档纸面 `#FBF8F2` / `#1C1916`）100% 零颗粒、宽弥散柔影；保留极柔雾面玻璃（`blur(18px) saturate(1.12)`，浅透暖纸、深透暗房暖晕，仍受「通透玻璃」开关控制）；35mm 细颗粒与轻柔暗角（Vignette）仅限首页无壁纸画布。
4. **慢呼吸动效与系统插画银盐墨调**：交互过渡调至 `240–260ms cubic-bezier(0.22, 1, 0.36, 1)`，无跳跃位移，仅柔和明度与暖边提亮（`prefers-reduced-motion: reduce` 立即收敛静态）；[illustrations.css](file:///home/aawei/searcher/web/src/components/illustrations/illustrations.css) 在 `nocturne` 下切入浅色棕褐银盐墨（Sepia Ink）与深色象牙线稿 + 极柔琥珀套印。

> **正交高对比度（`nocturne + contrast="more"`）**：保留圆润柔和几何与衬线展示排版，取消颗粒与玻璃模糊，画布切为纯白/纯黑 + `7:1` `--accent-hc` + 实色高对比边。

---

## 五、风格 4：`retro`（复古掌机 · HD-2D 精修像素）深度视觉规范（M3）

### 5.1 「奶油 LCD × 靛蓝夜空」双生表面色板（已脚本实测 WCAG AA）

| 角色 / Token | 浅色 · 温润奶油 LCD | 深色 · 16-bit 靛蓝夜空 | 实测对比度（`deno eval`） |
| :--- | :--- | :--- | :--- |
| 画布 `--background` | `#E7E5D5` | `#11162B` | — |
| 窗口壳 | `#E1DEC9` | `#171E3B` | —（M3 由 `glass-contrast.test.ts` 全量核验） |
| 常规卡片 `--surface` | `#F3F1E4` | `#1D2649` | — |
| 凹槽 `--surface-soft` | `#DBD8C4` | `#141B36` | — |
| 抬高浮层 `--surface-l3` | `#F8F6EB` | `#25305C` | — |
| 主文 `--foreground` | `#1E2229` | `#EEF1FF` | 浅：`12.59` / `14.07` / `11.12` / `14.72`｜深：`15.90` / `13.09` / `15.05` / `11.27`（bg / surf / soft / l3） |
| 次要文字 `--muted` | `#525760` | `#AAB6DC` | 浅：`5.73` / `6.40` / `5.06` / `6.70`｜深：`8.89` / `7.32` / `8.42` / `6.30`（bg / surf / soft / l3） |
| 像素主框 `--retro-ink-border` | `#252932` | `#96A8DE` | 浅：`11.49` / `12.84` / `10.15` / `13.44`｜深：`7.63` / `6.28` / `7.22` / `5.41`（bg / surf / soft / l3） |
| Bevel 高光 / 暗边 | `#FDFCF5` / `#A9A692` | `#46568F` / `#0A0E1F` | — |

### 5.2 7 组 16-bit 掌机强调色映射（已脚本实测 WCAG AA）

| 预设 | 浅色强调 / 反白字 | 浅色实测（onBg / onSurf / ink） | 深色强调 / 反白字 | 深色实测（onBg / onSurf / ink） |
| :--- | :--- | :--- | :--- | :--- |
| `blue` | `#1E40AF` / `#F8F6EB` | `6.88` / `7.69` / `8.05` | `#6FA8FF` / `#0E1326` | `7.43` / `6.12` / `7.65` |
| **`teal`（默认）** | `#0E665E` / `#F8F6EB` | `5.38` / `6.01` / `6.29` | `#47D6C3` / `#0E1326` | `9.95` / `8.19` / `10.24` |
| `violet` | `#5B21B6` / `#F8F6EB` | `7.09` / `7.92` / `8.29` | `#B79CFF` / `#0E1326` | `7.85` / `6.46` / `8.08` |
| `orange` | `#B03A0B` / `#F8F6EB` | `4.79` / `5.36` / `5.61` | `#FF9D4D` / `#0E1326` | `8.68` / `7.14` / `8.93` |
| `rose` | `#AD143D` / `#F8F6EB` | `5.63` / `6.29` / `6.58` | `#FF7B9C` / `#0E1326` | `7.30` / `6.01` / `7.51` |
| `mono` | `#1E2229` / `#F3F1E4` | `12.59` / `14.07` / `14.07` | `#EEF1FF` / `#11162B` | `15.90` / `13.09` / `15.90` |
| `wallpaper` | `light-dark(var(--wallpaper-accent-light), var(--wallpaper-accent-dark))` | 由 `wallpaper-accent.ts` 兜底 | 同左 + 对应 foreground token | 由 `wallpaper-accent.ts` 兜底 |

### 5.3 4 项 9.0 级 HD-2D 掌机标志性细节（与 `vivid` 拉开“立体硬件 vs 平面海报”代差）
1. **无损 16-bit 像素双线框（严禁 `clip-path`）**：顶级大容器（窗口外壳、首页搜索框、命令面板、Dialog / AlertDialog、首页刊头卡片）使用 `border-radius: 0` + `2px solid var(--retro-ink-border)` 外框 + `inset 0 0 0 1px` 内亮呼吸缝 + `4px 4px 0` 实心像素底影；**明确禁止对带投影容器使用 `clip-path` 切角**，防止裁掉外投影或干扰 `.window-frame` 8 方向拖拽缩放手柄。
2. **完整 3D 凸 / 凹 Bevel 硬件触感体系**：
   - **凸起控件**（按钮、Switch 拨块、Segmented 滑块、Dock 激活格、Apps 实体瓷片）：上/左亮高光边 + 下/右深暗边 + 像素底影；按下瞬间（`:active`）翻转斜角亮暗 + `translate(1px, 1px)` + `transition-timing-function: steps(2, end)` 顿挫压入。
   - **凹槽控件**（单行/多行输入框、Switch 轨道、Segmented 底座、Slider 轨道、代码块井）：反向内凹 Bevel（上/左暗边、下/右亮边）。
   - **几何零模糊与 `squircle` 重置**：全站除 `.user-avatar-badge` 外全部收敛为 `0–2px` 直边；[launcher.css](file:///home/aawei/searcher/web/src/components/searcher/launcher.css#L20-L32) 在 `retro` 下显式重置 `corner-shape: round; border-radius: 0`，避免 Chromium 仍对图标边缘轻微柔化；通过 `data-visual-opaque="true"` 统一关闭全站 `backdrop-filter` 并锁定移动端 Dock 为直角防击穿。
3. **Classic 16-bit 标题栏点阵横纹 + RPG 菜单锚点**：激活窗口标题栏背景叠极克制纯 CSS 水平像素扫描线纹（非激活窗口自动退隐），焦点窗口一眼可辨；命令面板与侧栏当前高亮行左侧配 `4×8px` 实心像素锚点块，致敬经典 16-bit RPG 菜单。
4. **可读性排版铁律与系统插画适配**：`Silkscreen`（拉丁+数字，经 `size-adjust` 校准）仅用于展示标题、品牌 `S.`、刊头日期时钟、计数徽章、键帽 `<kbd>`、代码块语言标与窗口标题；**AI 问答正文、Markdown 笔记编辑器、设置说明、表格正文、输入框内容严格保持清晰系统无衬线**（禁止使用像素字体渲染大段中文）；[illustrations.css](file:///home/aawei/searcher/web/src/components/illustrations/illustrations.css) 在 `retro` 下适配像素风双墨描边与克制套印。

> **正交高对比度（`retro + contrast="more"`）**：保留 `0–2px` 像素直边与双线框骨架，取消画布 LCD 点阵微纹，画布与框线切为纯白/纯黑 + `7:1` `--accent-hc` 实心高亮。

---

## 六、全站 10 模块覆盖矩阵与 Playwright 实屏量化验收标准

### 6.1 10 模块覆盖清单（M2 `nocturne` 与 M3 `retro` 均须逐项闭环）

| # | 模块 | `nocturne`（静谧暗房 · M2）预期 | `retro`（HD-2D 精修掌机 · M3）预期 |
| :-: | :--- | :--- | :--- |
| 1 | **首页**（刊头 / 搜索 / 瓷片 / Dock） | 暖纸/暗房画布 + 35mm 细颗粒与轻暗角；`Newsreader` 衬线刊头 + 接触印相日期；柔雾搜索框带安全灯顶边；柔雾 Dock | 奶油 LCD / 靛蓝画布 + 轻点阵；`Silkscreen` 日期时钟；无损双线像素搜索框；`corner-shape: round` 硬边瓷片与 Bevel 掌机 Dock（移动端不击穿） |
| 2 | **顶栏外观弹层** | 柔雾暖玻璃弹层 + 紧凑 2 字风格项（`标准`/`撞色`/`暗房`/`掌机`）单行零折行 | 零模糊双线像素弹层 + Bevel 分段切换 + 紧凑 2 字风格项单行零折行 |
| 3 | **命令面板** | 柔雾遮罩 + 安全灯高光顶边 + 等宽印相键帽，底边零裁切 | 零模糊半透明实色遮罩 + 双线框 + 左侧 `4×8px` RPG 像素锚点块，底边零裁切 |
| 4 | **AI 工作区**（含用户气泡与代码块） | 温润暖相纸用户气泡 + `2.5px` 胶片强调色左竖条；纯中性代码块零染色 + 印相语言标；正文无衬线清晰可读 | 实心强调色用户气泡 + Bevel 硬边；内凹代码块井 + `Silkscreen` 语言角标；长回答正文清晰无衬线 |
| 5 | **文档编辑器** | 巴莱塔暖相纸 `#FBF8F2` / 低眩光台面 `#1C1916`，零颗粒弥散柔影；标题衬线、正文无衬线 | 像素双线纸面框 + 内凹工具栏凹槽与凸起图标键；正文严格无衬线零疲劳 |
| 6 | **应用库与瓷片** | 柔和圆角瓷片 + 低饱和胶片微光 hover | `corner-shape: round; border-radius: 0` 实体 Bevel 瓷片 + `steps(2)` 按压下陷 |
| 7 | **设置页** | 顶层 **2×2 四象限旗舰预设卡** + 完整 4 风格 Segmented + 通透玻璃开关可调（不受禁用）；暖纸/暗房分组层次舒展 | 顶层 **2×2 四象限旗舰预设卡** + 完整 4 风格 Segmented + 通透玻璃禁用提示为「实色掌机面板」；分组细线去嵌套噪音 |
| 8 | **管理后台** | 侧栏、三线表、刷新键与语义状态徽章适配暖纸/暗房对比度 | 侧栏 RPG 锚点、双线像素卡片、Bevel 刷新键与直角状态章 |
| 9 | **独立页**（登录 / 账号 / 分享 / 回收站 / 404） | 统一暖纸/暗房背景、安全灯卡片与衬线主标题 | 统一奶油/靛蓝背景、双线像素主卡片与 Bevel 操作键 |
| 10 | **系统插画与 `/design-lab`** | 浅棕褐银盐墨 / 深象牙线稿 + 极柔琥珀套印 | 双墨清晰描边与克制套印，无 `viewBox` 裁切 |

### 6.2 Playwright 实屏量化验收矩阵（M2 与 M3 收口门禁）
- **视口**：桌面 `1440×900` + 移动 `390×844`
- **主题组合**：`light` / `dark` / `high-contrast`（浅/深）
- **强调色抽样**：每套风格至少实测 **3 组**（默认推荐色 + `mono` + `rose`）
- **硬性过线项（任意一项失败不得宣告 Milestone 完成）**：
  1. `retro` 下除 `.user-avatar-badge` 外零圆角/零 `squircle` 漏网、零 `backdrop-filter` 模糊漏网；
  2. `nocturne` 下窗口内部阅读面零颗粒干扰、安全灯顶边清晰不脏、玻璃开关可正常切换实色；
  3. 桌面窄弹层与 `390px` 移动端外观 Popover 4 风格标签零折行零溢出；
  4. 移动端 Dock 在 `vivid` 与 `retro` 下均无「外圆内方」击穿；
  5. `<meta name="theme-color">` 与页面真实 `--background` 一致，移动端状态栏/顶边无冷色断层；
  6. 正文阅读区全部维持清晰无衬线且对比度达标；
  7. `dist/` 中未启用风格的展示字体零额外网络请求、零多余语种切片；
  8. 实页主观综合评审 **`≥ 8.8 / 10`**。

---

## 七、里程碑拆分、核销清单与 Phase 2 衔接接口

### 7.1 里程碑计划（M0–M4）

| 里程碑 | 核心目标 | 主要涉及文件 | 验收与门禁命令 |
| :--- | :--- | :--- | :--- |
| **M0：多风格契约、DB 迁移、PWA 查表与入口收口** | 扩展 `VISUAL_STYLE_IDS` 至 4 套并预留 `SceneDressId`；生成 Drizzle 迁移；泛化 `appearance-first-frame.ts`（`data-visual-opaque`）；升级 `theme-color.ts` 四风格查表与 `manifest.test.ts`；收敛 4 张四象限预设卡与 2 字 Popover 紧凑标签 | `src/shared/contracts.ts`、`src/db/schema.ts`、`drizzle/*`、`src/features/preferences/*`、`src/features/auth/*`、`web/src/app/appearance-first-frame.ts`、`web/src/pwa/theme-color.ts`、`web/src/pwa/manifest.test.ts`、`web/src/app/AppearanceSettingsTab.tsx`、`web/src/components/searcher/appearance-presets.ts`、`web/src/components/searcher/AppearancePickerBody.tsx`、对应单测 | `deno task db:generate && deno test -A src/features/preferences/preferences.test.ts src/features/auth/auth.test.ts web/src/app/appearance-first-frame.test.ts web/src/app/state.test.ts web/src/components/searcher/appearance-presets.test.ts web/src/components/searcher/AppearancePickerBody.test.tsx web/src/pwa/manifest.test.ts` |
| **M1：CSS 多风格分层底座、守卫与测试框架升级** | 建 `web/src/design-system/themes/`；抽离 `themes/vivid.css`（零视觉回归）；统一 `:not([data-visual-opaque="true"])` 守卫与通用语义 Token；升级 `ownership.ts`、`test-helpers.ts`、`glass-contrast.test.ts` 与 `affected.ts` 映射；核查 `wallpaper-accent.ts` 兜底 | `web/src/design-system/tokens.css`、`web/src/design-system/themes/vivid.css`、`web/src/styles/global.css`、`scripts/ui-guard/ownership.ts`、`scripts/ui-guard/ownership.test.ts`、`web/src/design-system/test-helpers.ts`、`web/src/design-system/glass-contrast.test.ts`、`scripts/e2e/affected.ts`、`scripts/e2e/affected.test.ts` | `deno task check:ui && deno test -A scripts/ui-guard/ownership.test.ts web/src/design-system/glass-contrast.test.ts scripts/e2e/affected.test.ts` |
| **M2：`nocturne` 静谧暗房胶片全站闭环** | 新增 `themes/nocturne.css`；`deno.jsonc` 引入 `@fontsource-variable/newsreader` + `vite.config.ts` Latin 单切片与 `size-adjust`；适配 10 模块结构特例（含安全灯丝线、接触印相、相纸面、插画银盐墨）与高对比正交叠加；完成 Playwright 实屏矩阵核验 | `web/src/design-system/themes/nocturne.css`、`deno.jsonc`、`web/vite.config.ts`、`web/src/main.tsx`、少量组件特例 CSS、`web/src/components/illustrations/illustrations.css` | `deno task check:ui && deno task check:bundle && deno test -A web/src/design-system/glass-contrast.test.ts` + Playwright 实屏复检（`≥ 8.8 / 10`） |
| **M3：`retro` HD-2D 精修掌机全站闭环** | 新增 `themes/retro.css`；`deno.jsonc` 引入 `@fontsource/silkscreen` + `vite.config.ts` Latin 单切片与 `size-adjust`；适配 10 模块结构特例（无损双线像素框、Bevel 凸/凹、`launcher.css` `corner-shape: round`、标题栏点阵横纹、RPG 锚点、零模糊、插画描边）与高对比正交叠加；完成 Playwright 实屏矩阵核验 | `web/src/design-system/themes/retro.css`、`deno.jsonc`、`web/vite.config.ts`、`web/src/main.tsx`、`web/src/components/searcher/launcher.css`、窗口/控件/独立页特例 CSS、`web/src/components/illustrations/illustrations.css` | `deno task check:ui && deno task check:bundle && deno test -A web/src/design-system/glass-contrast.test.ts` + Playwright 实屏复检（`≥ 8.8 / 10`） |
| **M4：全量门禁、文档收口与独立审查** | 更新 `docs/design/VISUAL_LANGUAGE.md` 与 `CHANGELOG.md`（仅 `## [Unreleased]`）；跑通全量自动化门禁、受影响/全量 E2E 与全量单测；派发独立只读子代理对照本计划与 `git diff` 逐条审查 | `docs/design/VISUAL_LANGUAGE.md`、`CHANGELOG.md`、受影响单测与 E2E | `deno task lint && deno task check:arch && deno task check:ui && deno task check:agents && deno task check:e2e && deno task check:bundle && deno task test`（首次本地 E2E 使用 `--timeout 5000`） |

### 7.2 逐项核销表（执行阶段实时更新）

| 条目 | 状态 | 改动定位 | 实测证据 |
| :--- | :---: | :--- | :--- |
| M0-1：`VISUAL_STYLE_IDS` 扩展、辅助函数与 `SceneDressId` 契约 | `Done` | `src/shared/contracts.ts` | `isVisualStyle` / `normalizeVisualStyle` / `isOpaqueVisualStyle` / `SceneDressId` / `VISUAL_STYLE_SCENE_DRESS` 已落盘；`deno task lint`（778 files）、`check:arch`（656 files，0 违规）通过 |
| M0-2：`preferences_visual_style_check` 迁移与后端路由单测 | `Done` | `src/db/schema.ts`、`drizzle/0059_worried_phalanx.sql`、`drizzle/meta/*`、`src/features/preferences/preferences.test.ts`、`src/features/auth/auth.test.ts` | `deno task db:generate` 生成 `drizzle/0059_worried_phalanx.sql`（仅变更 `preferences_visual_style_check` 保留全部 23 列与数据）；首轮 7 文件合跑 69 passed / 1 failed（新增 `auth.test.ts` 用例误写 `201`/挂载路由），修正后 `deno test -A src/features/auth/auth.test.ts` `21 passed \| 0 failed` |
| M0-3：首帧 `data-visual-opaque`、`theme-color.ts` 四风格查表与 `manifest.test.ts` | `Done` | `web/src/pwa/theme-color.ts`、`web/src/app/appearance-first-frame.ts`、`web/src/App.tsx`、`web/src/pwa/manifest.test.ts`、`web/src/app/appearance-first-frame.test.ts`、`web/src/app/state.test.ts` | `applyStoredFirstFrame` 已调整为先写 `data-visual-style`/`data-visual-opaque` 再调 `applyTheme`；上述 3 份单测（含 `0` 次 `getComputedStyle` 校验）均通过；`deno task build`（4.27s）通过 |
| M0-4：4 张四象限旗舰预设卡、紧凑 2 字 Popover 标签与入口改造 | `Done` | `web/src/components/searcher/appearance-presets.ts`、`web/src/app/AppearanceSettingsTab.tsx`、`web/src/components/searcher/AppearancePickerBody.tsx`、`appearance-presets.test.ts`、`AppearancePickerBody.test.tsx` | 顶层收敛为 `xuan-ink` / `vivid-contrast` / `film-nocturne` / `retro-handheld`；Popover 改 2 字紧凑标签+完整 `aria-label`；`deno task check:ui`（420 files，0 违规）、`check:agents` 与两份单测均通过 |
| M1-1：`themes/vivid.css` 抽离、`data-visual-opaque` 守卫与通用语义 Token | `Done` | `web/src/design-system/themes/vivid.css`、`web/src/design-system/tokens.css`、`web/src/styles/global.css` | 抽离全部 `[data-visual-style="vivid"]` 区块（含暗色双轨、实色零模糊、`contrast="more"` 及 `pointer: coarse` Dock 规则）；`tokens.css` 增加 `--font-style-display` / `--style-frame-l1..l3` / `--style-motion-press` 并将 `:not([data-visual-style="vivid"])` 统一为 `:not([data-visual-opaque="true"])`；`check:arch`（656 files，0 违规）、`check:ui`（421 files，0 违规）通过 |
| M1-2：`ownership.ts`、`test-helpers.ts`、`glass-contrast.test.ts`、`affected.ts` 同步升级 | `Done` | `scripts/ui-guard/ownership.ts`、`scripts/ui-guard/ownership.test.ts`、`web/src/design-system/test-helpers.ts`、`web/src/design-system/glass-contrast.test.ts`、`web/src/pwa/manifest.test.ts`、`scripts/e2e/affected.test.ts` | `ownership.ts` 支持 `design-system/themes/*.css` Token 合并、`accent-raw-mix` 放行及 `vivid`/`retro` 实心强调色规则；`test-helpers.ts` 导出 `cascadeVisualTheme`；首轮 5 文件合跑 `86 passed \| 1 failed`（新 `ownership.test.ts` 测试夹具缺 `--accent` 定义），补齐后 `ownership.test.ts` `10 passed \| 0 failed`（其余 4 文件首轮全过：`glass-contrast` 13、`wallpaper-accent` 48、`manifest` 6、`affected` 10）；`lint`（778 files）、`check:agents`、`check:bundle`（Initial Gzip `307.57 / 312.00 KiB`）通过 |
| M1-3：`wallpaper-accent.ts` 在 `nocturne`/`retro` 表面对比度兜底核查 | `Done` | `web/src/design-system/wallpaper-accent.ts`、`web/src/design-system/wallpaper-accent.test.ts` | 实测旧算法在 `nocturne-L`/`retro-L` 柔和底上最低跌至 `3.61–4.39:1`；`SURFACES` 新增 `tintedSurface` 并将 `主题表面` / `主题浅底` 纳入 `accentContrast` 求解；`wallpaper-accent.test.ts` 48/48 通过（11 组代表色在 `nocturne`/`retro` 浅深表面均满足文字 `≥ 4.5:1`、焦点环 `≥ 3.0:1`） |
| M2-1：`Newsreader Variable` Latin 单切片裁剪与按需声明 | `Done` | `deno.jsonc`、`web/vite.config.ts`、`web/src/main.tsx` | `dist/assets/newsreader-latin-wght-normal-CCVVNp6i.woff2`（单切片 `57K`，无 `vietnamese`/`latin-ext`，`size-adjust: 103%`）；Playwright 实测 `standard` 下 `0` 请求、`nocturne` 下 `1` 请求；`deno task check:bundle` Initial Raw `932.62 / 945.00 KiB`、Initial Gzip `307.56 / 312.00 KiB`（零 JS 首包增重） |
| M2-2：`themes/nocturne.css` 与 10 模块全站适配 + 高对比叠加 | `Done` | `web/src/design-system/themes/nocturne.css`、`web/src/styles/global.css`、`wallpaper.css`、`home-masthead.css`、`window-frame.css`、`search.css`、`command-palette.css`、`ask-answer.css`、`document-editor.css`、`settings.css`、`auth.css`、`admin.css`、`account.css`、`trash.css`、`illustrations.css`、`glass-contrast.test.ts`、`manifest.test.ts` | 首轮复检修复暗色滑块/设置右岛冷蓝残留、预设卡过粗激活框与窗壳透明度过低后，`glass-contrast.test.ts`（17/17，含 `nocturne` 浅深 7 强调色 × 5 表面 AA 与高对比 AAA）、`manifest.test.ts`（6/6）、`lint`（778 files）、`check:arch`（656 files，0 违规）、`check:ui`（422 files，0 违规）、`check:agents` 全过 |
| M2-3：`nocturne` Playwright 实屏矩阵核验（`≥ 8.8 / 10`） | `Done` | 临时脚本（会话 `scratch/audit-nocturne.ts` + `scratch/audit-auth-quadrant.ts`，未入仓）+ `scratch/m2-shots/*.png` + `scratch/m4-shots/*.png` | M2 完成桌面 `1440×900` 与移动 `390×844` 游客态全矩阵（深/浅 × `orange`/`mono`/`rose` + `high-contrast-dark`、外观弹层 4 项单行 `61×32px`、命令面板、设置外观、插画实验室、登录页）；M4 补拍鉴权态全部页面（首页含 Dock/头像、AI 工作区、文档编辑器、应用窗、管理后台、账号页、回收站文档列表），确认暖钨丝顶边高光与刊头极性修正生效、正文维持 `Inter Variable`、阅读面零颗粒、`<meta name="theme-color">` 实测 `#EFECE6`/`#12100F`/`#000000` |
| M3-1：`Silkscreen` 400/700 Latin 单切片裁剪与 `size-adjust` 校准 | `Done` | `deno.jsonc`、`web/vite.config.ts`、`web/src/main.tsx` | `dist/assets/silkscreen-latin-400-normal-CtPo2yA5.woff2`（`8.3K`）与 `silkscreen-latin-700-normal-CSE2nhgM.woff2`（`7.4K`），无 `latin-ext`/legacy `.woff`（`size-adjust: 86%`）；Playwright 实测 `standard` 下 `0` 请求、`retro` 下 `200` 按需加载（400 字重）；`deno task check:bundle` Initial Raw `932.62 / 945.00 KiB`、Initial Gzip `307.59 / 312.00 KiB`、Initial JS Requests `5 / 12` |
| M3-2：`themes/retro.css` 与 10 模块全站适配（无损像素框 + Bevel + `corner-shape`）+ 高对比叠加 | `Done` | `web/src/design-system/themes/retro.css`、`web/src/styles/global.css`、`primitives.css`、`wallpaper.css`、`home-masthead.css`、`window-frame.css`、`search.css`、`command-palette.css`、`dock.css`、`launcher.css`、`apps.css`、`library-apps.css`、`ask-workspace.css`、`ask-answer.css`、`document-editor.css`、`documents-workspace.css`、`markdown.css`、`settings.css`、`semantic.css`、`admin.css`、`admin-ops.css`、`admin-users-audit.css`、`auth.css`、`account.css`、`trash.css`、`illustrations.css`、`glass-contrast.test.ts`、`manifest.test.ts` | 将剩余 `:not([data-visual-style="vivid"])` 守卫（`primitives.css` / `command-palette.css` / `settings.css`）统一升级为 `:not([data-visual-opaque="true"])`；无 `clip-path` 双线像素框、凹凸 Bevel + `steps(2, end)`、`launcher.css` `corner-shape: round`；二轮复检后 3 文件单测 `37 passed \| 0 failed`（`glass-contrast` 21、`ownership` 10、`manifest` 6），`lint`（778 files）、`check:arch`（656 files，0 违规）、`check:ui`（423 files，0 违规）、`check:agents` 全过 |
| M3-3：`retro` Playwright 实屏矩阵核验（`≥ 8.8 / 10`） | `Done` | 临时脚本（会话 `scratch/audit-retro.ts` + `scratch/audit-auth-quadrant.ts`，未入仓）+ `scratch/m3-shots/*.png` + `scratch/m4-shots/*.png` | M3 二轮复检完成游客态全矩阵（含纯 LCD 点阵画布、外观弹层 4 项单行 `60×32px`、设置页玻璃开关 `disabled: true` 文案「复古掌机下以实色面板显示」、插画实验室、登录页）；M4 补拍鉴权态全部页面（桌面与移动 `390×844` 首页 Dock `2px`/`0px` 零模糊、圆形头像 `50%`、AI 工作区含 RPG 锚点、文档编辑器、应用窗 `corner-shape: round; border-radius: 0`、管理后台、账号页 `Silkscreen 400` 清晰昵称、回收站文档列表）；正文维持 `Inter Variable`，无 `clip-path`，`<meta name="theme-color">` 实测 `#E7E5D5`/`#11162B`/`#000000` |
| M4-1：更新 `VISUAL_LANGUAGE.md` 与 `CHANGELOG.md`（`[Unreleased]`） | `Done` | `docs/design/VISUAL_LANGUAGE.md`、`CHANGELOG.md` | `VISUAL_LANGUAGE.md` 更新为四象限正交架构（含 `nocturne`/`retro` 规范、7 组强调色、`data-visual-opaque`、`themes/*.css`、5 列对照表）；`CHANGELOG.md` 仅在 `## [Unreleased]` 新增 6 行摘要，未改动任何已发布版本 |
| M4-2：全量自动化门禁与单测通过 + 独立只读子代理复核 | `Done` | `web/src/design-system/themes/{nocturne,retro}.css`、`web/src/app/{admin,account}.css`、`web/src/features/ask/ask-workspace.css` | 独立只读审查子代理（`d8f42511-c07b-4442-bac7-06049d61a7bb`）核查全部 11 项 §2 承诺与仓内卫生，发现 `nocturne.css` 两处玻璃顶边/刊头极性优先级缺口，已修复；`deno task test`（`task-685`，在最后 5 处 CSS 精修前执行）`1302 passed (50 steps) \| 0 failed (1m49s)`；全量 E2E `deno task test:e2e:affected -- --timeout 5000`（`task-754`，30 文件）`56 passed (192 steps) \| 0 failed (9m51s)`；`nocturne.css` 修正后复跑 `glass-contrast`/`manifest`/`ownership`（`37 passed \| 0 failed`）、`lint`（778 files）、`check:arch`（656 files，0 违规）、`check:ui`（423 files，0 违规）、`check:agents`、`check:e2e`（30 files）、`check:bundle`（PASS，`Initial Raw 932.62 / 945.00 KiB`、`Initial Gzip 307.57 / 312.00 KiB`、`5 / 12` JS 请求），`scripts/bundle-budget.json` 零改动 |

### 7.3 Phase 2 冻结衔接接口（待 Phase 1 M4 完成后启动）

- **渲染内核**：`Three.js` `WebGPURenderer` + `TSL`（WebGPU 优先、自动回退 WebGL 2；重度 Compute 粒子仅作渐进增强；全程序化参数几何 + TSL 手绘着色器）。
- **可插拔着装接口**：直接消费 M0 预留的 `VISUAL_STYLE_SCENE_DRESS[visualStyle]`（`natural` / `risograph` / `film-nocturne` / `hd2d-pixel`），新风格接入零场景返工。
- **首批 `/design-lab` 3 个跨画风 PoC**：
  1. **阿莉埃蒂微距 · 金扇银杏庭**（吉卜力水彩微距 DoF + 巨叶伞盖 + 露珠光斑 + 飘叶草虫）
  2. **寒梅烟岚**（GPU 流体水墨 + 立体墨梅 + 飞雪栖雀）
  3. **极光潮汐港**（HD-2D 立体像素 × 现代光影 + 灯塔水波焦散 + 极光星尘）
- **构图与性能红线**：与自定义照片壁纸互斥、不兼容旧配置；全屏世界 + 光学三分构图（`camera.setViewOffset` + 聚焦搜索轻柔散焦）；统一四件套物理交互 + 场景专属访客；首页独占单 Context（失焦/遮挡休眠，桌面 DPR≤2 / 移动≤1.5）、设置页静态预览、无 GPU / `prefers-reduced-motion` 静态降级。

---

## 八、关键风险与硬防线

1. **业务硬契约与旧测试区分**：后端 `preferences` / `auth` 权限校验、WCAG AA/AAA 对比度、首包硬预算（[scripts/bundle-budget.json](file:///home/aawei/searcher/scripts/bundle-budget.json)）、键盘/Escape、`prefers-reduced-motion` 为不可妥协硬契约；若旧 UI 结构测试硬编码了 2 套风格或旧 6/4 预设 ID，须按新设计同步更新，不为少改旧测试而妥协四象限体系。
2. **`check:ui` 与预算零妥协**：严禁在 `themes/*.css` 中绕过 `undefined-css-token` 或污染全局中性内容面；若字体引入导致 `deno task check:bundle` 逼近或突破预算，立即上报决策，严禁事后修改 `bundle-budget.json` 圆场。
3. **无损像素框与缩放手柄**：`retro` 大容器严禁对带阴影/缩放边的宿主施加 `clip-path`，防止外影被裁或破坏窗口拖拽缩放热区。
