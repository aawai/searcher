# Searcher Phase 2 首页程序化 3D 插画（WebGPU + TSL）设计与实施计划

> **文档状态**：V4 视觉对齐与封顶升格版（`9.7 / 10`）— 待指令启动 M0（已同步工作区视觉风格：标准通透 / 鲜明撞色 / 银盐画册 / 复古掌机 V4）
> **基线日期**：2026-12-24
> **技术选型**：`Three.js@0.188.0`（`three/webgpu` + `three/tsl` + `THREE.RenderPipeline`）+ `@types/three@0.188.0`，WebGPU 优先、WebGL 2 自动回退；**「3D 为骨，绘画为魂」——100% 非真实感艺术渲染（NPR：宋元水墨 / 吉卜力水彩赛璐璐动漫 / 诗意绘本 × HD-2D 艺术像素）**，Three.js 仅作为空间纵深、视差、流体与光影引擎，绝不追求写实 PBR 3D 实物感（零外部 glTF、零外部纹理贴图依赖）。
> **范围定位**：采用「**单一总计划 + 两阶段硬闸口**」推进——`M0–M2` 仅构建渲染引擎底座与独立评审路由 `/design-lab/scenes`，交付 3 个跨画风 PoC（此阶段**不修改首页、不改动 DB Schema、不删除旧 Canvas 2D 代码**），经实屏评审达标（`≥ 8.8 / 10`）作为硬闸口；通过后再进入 `M3–M4`，接入首页、迁移 `preferences.ambient_scene` Schema、升级外观设置与 4 张旗舰预设卡，并彻底删除旧 `BotanicalSceneCanvas` 及 `botanical/` 全部旧代码。
> **量化硬指标**：
> - **实屏美学审计**：加权综合分 **`≥ 8.8 / 10`**（目标 `9.3 – 9.7 / 10`，覆盖三大场景 × 日/夜 × 4 套着装 × 四时微光 × 双端后端对比与首页叠层可读性）。
> - **帧率目标**：桌面 `60fps`（DPR `≤ 2.0`）、移动平稳流畅（DPR `≤ 1.5`）；30 帧滑动窗口平均帧时 `> 22ms` 自动阶梯降档。
> - **首包硬预算**：[scripts/bundle-budget.json](file:///home/aawei/searcher/scripts/bundle-budget.json) 现有指标**零放宽**（`maxInitialRawBytes: 967680` / `945.00 KiB`、`maxInitialGzipBytes: 319488` / `312.00 KiB`、`maxInitialRequests: 12`、`maxEntryChunkRawBytes: 420000`、`maxEntryChunkGzipBytes: 140000`、`maxSharedEditorGzipBytes: 200000`）。`main @ c8f1fe61` 首包基线为 `932.62 / 945.00 KiB` raw、`307.57 / 312.00 KiB` gzip、`5 / 12` JS 请求（余量仅 `4.43 KiB` gzip）；M0 首次构建须以工作区 V2 基线（含 `@fontsource/fusion-pixel-12px-proportional-sc`）核验首包预算零增长，`three` 必须严格隔离在动态 `import()` 懒加载边界之后，零进入首包。
> - **场景异步运行时预算**：新增 `maxSceneRuntimeGzipBytes: 266240`（`260 KiB` gzip），仅监控 `three-vendor` 与场景核心运行时异步 chunk 聚合体积；一旦突破立即上报决策，严禁静默修改预算值。
> - **零下载降级红线**：在 `prefers-reduced-motion: reduce`、无 GPU（既无 WebGPU 又无 WebGL 2）、高对比主题（`high-contrast-light` / `high-contrast-dark`）或激活照片壁纸模式下，**网络零请求 `three-vendor` 与场景运行时 chunk**。

---

## 一、三大旗舰场景与风格映射总览

### 1.1 场景枚举与 `auto` 智能解析规则

```ts
export const CONCRETE_AMBIENT_SCENE_IDS = [
    "ginkgo-courtyard",
    "plum-mist",
    "aurora-harbor",
] as const;
export type ConcreteAmbientSceneId = (typeof CONCRETE_AMBIENT_SCENE_IDS)[number];

export const AMBIENT_SCENE_IDS = [
    "auto",
    ...CONCRETE_AMBIENT_SCENE_IDS,
] as const;
export type AmbientSceneId = (typeof AMBIENT_SCENE_IDS)[number];
export const DEFAULT_AMBIENT_SCENE: AmbientSceneId = "auto";
```

`auto` 模式通过纯函数 `resolveAutoAmbientScene(visualStyle: VisualStyle): ConcreteAmbientSceneId | null` 随四象限视觉风格自动推荐默认氛围（架构采用插件式注册表留扩展位，宁精勿滥；任意风格下用户均可手选任意具体 3D 场景或关闭）：

| `visualStyle`（V2 实仓定义） | `VISUAL_STYLE_SCENE_DRESS` | `auto` 解析结果 | 搭配逻辑与默认预设卡（Option B 留白） |
| :--- | :--- | :--- | :--- |
| `standard`（标准通透 · `#F4F4F6`/`#0B0C10`，**全站唯一保留通透毛玻璃**） | `natural`（唯一全彩原生艺术） | `"plum-mist"`（寒梅烟岚） | 宣纸留白与全彩水墨/吉卜力/绘本原生光影；旗舰卡 `xuan-ink` 默认启用 `"auto"` |
| `vivid`（鲜明撞色 · `#F5F5F3`/`#0E0F13`，实色零模糊） | `risograph`（实时双墨错版套印） | `null`（纯色画廊纸画布） | 手选任意场景即读取 `--vivid-fill` 主墨 + `--vivid-secondary` 辅墨 + 纸白现场换墨重印；旗舰卡 `vivid-contrast` 默认 `null` |
| `nocturne`（银盐画册 · `#E8E2D7`/`#110F0E`，100% 哑光实色相纸 + `12px` 装裱内框） | `film-nocturne`（银盐退饱和微暖褐 + 15%–25% 局部暖金留色） | `"ginkgo-courtyard"`（金扇银杏庭） | 显式选 `auto` 时匹配最佳拍档；**旗舰卡 `film-nocturne` 按 Option B 默认设为 `null` 保持纯画布留白** |
| `retro`（复古掌机 V4 · `#FFFFFF`/`#141C38`，纯白像素微点纸/晴空浅蓝顶栏 × 星夜靛蓝/暖奶白墨 + 有色 `2px` 像素缺角框 + 垂直积木底座） | `hd2d-pixel`（4 阶晴空纯白/星夜靛蓝液晶 + 4×4 Bayer 1-bit 网点 + 10%–15% 16-bit 彩屏微光） | `"aurora-harbor"`（极光潮汐港） | 显式选 `auto` 时匹配最佳拍档；**旗舰卡 `retro-handheld` 按 Option B 默认设为 `null` 保持纯画布留白** |

### 1.1.5 艺术渲染宪章（100% NPR · 零写实塑料感）

Phase 2 **不是写实 3D 实物建模**，而是用 GPU 驱动的动态数字艺术画作——「**3D 为骨，绘画为魂**」：

- **`plum-mist`（寒梅烟岚）＝ 宋元写意水墨卷轴**：会呼吸的动态水墨画，强调中锋墨边、飞白皴法与多层水墨夹心云岚，彻底禁用 3D 塑料高光。
- **`ginkgo-courtyard`（金扇银杏庭）＝ 吉卜力 / 新海诚手绘水彩赛璐璐动漫**：对标《借东西的小人阿莉埃蒂》原画帧，采用手绘软阶梯明暗、水彩颜料积边（Edge Pooling）、暖金逆光透射、冷暖互补阴影与奶油动漫散景。
- **`aurora-harbor`（极光潮汐港）＝ 现代诗意绘本彩绘 × HD-2D 艺术像素插画**：对标《Gris》/新海诚绘本海港与《八方旅人》HD-2D，绝非写实海岸或生硬积木；在 `standard` 下呈全彩浪漫水彩绘本海港，在 `nocturne` 下呈银盐暖金显影，在 `retro` 下化为 4 阶晴空纯白 / 星夜靛蓝液晶点阵海港。

**反塑料感 4 项美术硬标准**：
1. **轻量程序化 Sky IBL 色彩融合**：引擎初始化时使用 `PMREMGenerator` 从程序化艺术天穹离线烘焙极轻 `64×32` 环境贴图（零外部 HDR、`< 1ms`），让露珠、水波、叶缘与暗部天然浸润在同一套艺术色调中。
2. **阴影锚定与零脏黑法则**：关键主体具备柔和主光投影或接触 AO（防止“悬浮感”）；所有阴影暗部一律染环境冷暖补色（日间暖紫/群青、夜间深青/暖褐），杜绝发灰发黑的脏阴影。
3. **三层大气纵深与水墨夹心**：每个场景强制建立「前景框景 → 中景主角 → 指数高度雾远景」三层纵深；`plum-mist` 墨雾在枝干前后夹心穿插，绝不退化为贴在树后的一张平面雾。
4. **风格化 NPR 着色取代默认 PBR**：禁用生硬塑料 GGX 高光，全部采用手绘阶梯色带、水彩边缘加深、飞白墨线等 NPR TSL 节点。

**四套媒介着装 × V2 风格对齐规则（`PaletteMediaMap` + 4 项封顶升级）**：
1. **统一媒介色板映射节点（`PaletteMediaMap`）**：单一轻量 TSL 节点同时承载 3 套实色风格的物理显影语言——`vivid`（`risograph`）实时映射纸白 + `--vivid-fill` 主墨 + `--vivid-secondary` 辅墨双墨错版套印；`nocturne`（`film-nocturne`）执行 75%–82% 银盐退饱和微暖褐 + 15%–25% 局部暖金/琥珀微光留色并尊重 `12px` 装裱内框；`retro`（`hd2d-pixel`）严格重映射为 4 阶晴空纯白（`#FFFFFF → #E6F1FE → #7B9BD4 → #1E2D52`）/ 星夜靛蓝（`#141C38 → #28386A → #8EB4F5 → #F5F3EC`）液晶色板 + 4×4 Bayer 1-bit 网点 + 10%–15% 16-bit 彩屏 `--accent` 微光；仅 `standard`（`natural`）保留全彩原生光谱。
2. **按媒介分级的昼夜四时微光**：零新增几何与包体，由连续 uniform 驱动晨曦/正午/鎏金/暮色/深夜演变——`standard` 完整全彩色温演变，`nocturne` 色温偏移限幅 `≤ 30%` 侧重光角/影长/反差，`vivid` 转为双墨光影面积占比与斜射投影角度，`retro` **零色相偏移**仅变光角、影向与 Bayer 网点明暗密度。
3. **剪影颜料微抖动（Silhouette Pigment Wobble）分档**：`natural` 与 `film-nocturne` 开启 `0.8–1.5px` 宣纸/水彩渗边微扰，`risograph` 用 `0.6px` 粗糙油墨印版边缘，**`hd2d-pixel` 强制归零（`wobble = 0`）** 死守 `crispEdges` 锐利像素格。
4. **「画作苏醒」确定性 `t = 0` 衔接与弱机抗锯齿**：全场景采用确定性种子与 `t = 0` 静止首帧对齐静态海报 → `320ms` 淡入后 `1.2s` 渐起微风；冷启动复用 6 张基础海报 + [wallpaper.css](file:///home/aawei/searcher/web/src/components/wallpaper/wallpaper.css) 同款银盐/液晶显影层实现零色差衔接；降 DPR 至 `1.0` 时对前三风格自动开启轻柔 FXAA 守住细枝，**`retro` 严禁开启模糊抗锯齿**。

### 1.2 三大旗舰场景全景对比表

| 场景 ID | 中文名（艺术媒介） | 推荐象限（V2） / `dressWeight` | 日景（`light`）意象与基调 | 夜景（`dark`）意象与基调 | 程序化几何与 NPR / TSL 核心 | WebGPU Compute 增强 vs WebGL 2 回退 | 专属灵物与空白点击反馈 | 横 / 竖屏双构图与搜索留白 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `ginkgo-courtyard` | 金扇银杏庭<br>（吉卜力水彩动漫） | `银盐画册` (`nocturne`) / `0.72` | 全彩暖金晨雾原画（`#F6EFE2`）；`nocturne` 显影为亚麻棉纸银盐微褐 + 暖金透光点睛 | 全彩蓝调月光庭院（`#0E1420`）；`nocturne` 显影为暗房炭黑 + 琥珀石灯微光 | 参数曲面银杏叶 + 叶脉 + 苔石/石灯笼 + 露珠；Soft Cel-Ramp 软阶梯 + 水彩积边 Edge Pooling + 逆光 SSS + 冷暖互补暗部与叶间叠影 + 奶油动漫 Bokeh | **WebGPU**：`instancedArray` 模拟 `5,000` 金尘/花粉/流萤与飘叶（卷曲噪声风场 + 鼠标排斥）<br>**WebGL 2**：`400` InstancedMesh 解析涡旋粒子 | 日间偶发振翅草蛉/金龟掠过；夜间流萤呼吸聚散；空白点击掀起微风吹散落叶并激发露珠光斑涟漪 | **横屏**：右侧/右上前景伞盖、左侧留白<br>**竖屏**：顶部/右上银杏伞盖垂落，中下留白 |
| `plum-mist` | 寒梅烟岚<br>（宋元写意水墨） | `标准通透` (`standard`) / `0.55` | 素宣暖灰白（`#F3F1EC`），淡墨云岚绕枝，朱砂花蕊微绽 | 冷月玄青（`#0C1018`），银雪冷雾沉浮，墨梅剪影含光 | 分形/L-System 古梅苍枝（单合并 `BufferGeometry`）+ 五瓣梅花 `InstancedMesh` + 分段低模栖雀；宣纸纤维天穹 + 视图法线中锋焦墨轮廓 + 纵向皴法飞白 + 前/中/后夹心墨雾（零 PBR 塑料反光） | **WebGPU**：`192×128` 轻量化流体/平流扩散缓冲驱动前后夹心水墨烟岚 + `4,000` 飞雪/梅瓣粒子<br>**WebGL 2**：多层域扭曲（Domain-Warped）TSL FBM 夹心水墨烟雾 + `350` InstancedMesh 飞雪梅瓣 | 枝头栖雀轻颤整理羽翼；空白点击触发墨滴晕染冲击波并惊起栖雀绕枝振翅复落 | **横屏**：右侧斜出主枝、左侧素宣留白<br>**竖屏**：右上斜探入画，左侧与中下宣纸留白 |
| `aurora-harbor` | 极光潮汐港<br>（诗意绘本 × HD-2D 液晶像素） | `复古掌机` (`retro`) / `0.85` | `standard` 晨雾绘本海港；`retro` 显影为 4 阶晴空纯白 LCD（`#FFFFFF→#E6F1FE→#7B9BD4→#1E2D52`）+ 扫描线 | `standard` 深蓝极光夜幕；`retro` 显影为星夜靛蓝 4 阶 LCD（`#141C38→#28386A→#8EB4F5→#F5F3EC`）+ 极微 16-bit 彩屏极光星光 | 阶梯礁石 + 诗意绘本栈桥 + 柔光灯塔与体积光锥 + 浪漫低模层峦 + 海面 + 系泊渔船；手绘阶梯色带海面 + 星芒高光 + Voronoi 焦散 + 单盏柔和主光 Shadow Map（`1024²`）与岩礁接触 AO | **WebGPU**：Compute Shader 模拟 `6,000` 极光星尘、海雾水沫与光束浮尘<br>**WebGL 2**：`450` InstancedMesh 星尘与海面闪光粒子 | 日间掠海剪影海鸥；夜间随波起伏的渔船暖灯；空白点击在对应海面激起扩散水波纹并触发灯塔扫光脉冲 | **横屏**：右侧礁石灯塔重心、左侧宽阔海天<br>**竖屏**：中下部海平线礁石灯塔，上半极光托举搜索框 |

> **正交维度**：每个场景独立承载「日景 `light` / 夜景 `dark`」两套完整光照与氛围世界，再叠加 `VISUAL_STYLE_SCENE_DRESS[visualStyle]` 的 4 套可插拔着色/后处理着装层（共 `8` 种视觉态）；高对比度模式（`data-contrast="more"`）下直接隐藏 3D 场景、零下载 Three.js，确保纯高对比实色画布与 WCAG AAA 可读性。

---

## 二、承诺溯源对照表（计划保真硬门禁）

严格溯源 Phase 1 冻结衔接契约与 Phase 2 `/grill-me` 两轮访谈全部拍板决策（零静默丢项、零静默打折）：

| 编号 | 来源 | 原承诺 | 计划落位（Milestone & 模块） | 状态 |
| :---: | :--- | :--- | :--- | :---: |
| 1 | Phase 1 §7.3 | 渲染内核采用 `Three.js` `WebGPURenderer` + `TSL`（WebGPU 优先、WebGL 2 自动回退；全程序化参数几何 + 手绘着色器，零外部 glTF/贴图） | M0 `deno.jsonc`、`web/src/components/wallpaper/scenes/runtime/engine.ts` | `保留` |
| 2 | Phase 1 §7.3 | 直接消费 Phase 1 预留 `VISUAL_STYLE_SCENE_DRESS[visualStyle]`（`natural` / `risograph` / `film-nocturne` / `hd2d-pixel`）可插拔着装接口 | M0 `dress-pipeline.ts`、M3 `AmbientSceneCanvas.tsx` | `保留` |
| 3 | Phase 1 §7.3 | 全屏世界 + 光学三分构图（`camera.setViewOffset` + 搜索聚焦轻柔散焦） | M0 `engine.ts`、M1–M2 三大场景插件、M3 `AmbientSceneCanvas.tsx` | `保留` |
| 4 | Phase 1 §7.3 | 首页独占单 GPU Context（失焦/遮挡 `dormant` 休眠，桌面 DPR `≤ 2.0` / 移动 `≤ 1.5`）、设置页静态预览、无 GPU / `prefers-reduced-motion` 静态降级 | M0 `engine.ts`/`governor.ts`、M3 `AmbientSceneCanvas.tsx`/`AmbientSceneChoices.tsx` | `保留` |
| 5 | Phase 2 · Q1 | 单一总计划两阶段硬闸口：`M0–M2` 在 `/design-lab/scenes` 独立交付并通过 `≥ 8.8 / 10` 实屏评审后，再执行 `M3–M4` 切换首页、迁移 Schema 并彻底删旧代码 | 全文 M0–M2 与 M3–M4 硬闸口定义（见 §7） | `保留` |
| 6 | Phase 2 · Q2 | 聚焦 3 个旗舰场景（`ginkgo-courtyard` / `plum-mist` / `aurora-harbor`）+ 随风格智能解析的 `auto` + 可扩展插件注册表 | M0 `src/shared/ambient-scene.ts`、`web/src/components/wallpaper/scenes/runtime/registry.ts` | `保留` |
| 7 | Phase 2 · Q3 | 昼夜（`light`/`dark`）与 4 套 `SceneDressId` 两层正交架构，带场景级 `dressWeight` 权重上限防画风打架 | M0 `dress-pipeline.ts`、M1–M2 场景双极日夜配置与 `dressWeight` | `保留` |
| 8 | Phase 2 · Q4 | 离线渲染每场景日/夜 WebP 静帧海报（`~15–30 KiB`/张，复用为设置页与外观弹层预览）+ 首帧海报瞬出 + 空闲动态 `import()` + 首帧就绪 `320ms` 淡入 + 降级/照片壁纸零下载 Three.js | M2 静帧导出（6 张 `.webp`）、M3 `AmbientSceneCanvas.tsx`/`WallpaperSurface.tsx` | `保留` |
| 9 | Phase 2 · Q5 | 统一 TSL Vertex/Fragment 核心（WebGPU & WebGL 2 双端构图美感 `90%+` 一致）+ WebGPU Compute Shader 渐进增强（5,000+ 粒子与寒梅流体水墨），WebGL 2 回退 InstancedMesh `300–600` 粒子 + 多层 FBM 水墨烟雾 | M0 `engine.ts`、M1–M2 各场景粒子与流体模块 | `保留` |
| 10 | Phase 2 · Q6 | DB `preferences` 干净重命名 `ambient_scene` 并移除 `botanical_scene`（不兼容旧配置）；选场景清空激活照片但保留 `/api/wallpaper` 历史、选/传照片清零 `ambientScene`，后端强制互斥不变量；高对比主题自动隐藏 3D 场景保 WCAG AAA | M3 `src/db/schema.ts`、`drizzle/`、`src/features/preferences/service.ts`、`WallpaperSurface.tsx` | `保留` |
| 11 | Phase 2 · Q7 | 原定 4 张四象限旗舰预设卡更新（`xuan-ink`/`auto`、`vivid-contrast`/`null`、`film-nocturne`/`ginkgo-courtyard`、`retro-handheld`/`aurora-harbor`）与 `accent="wallpaper"` 静态校准日/夜元数据（0ms 首帧生效，零 `readPixels`） | 按用户拍板 **Option B** 对齐 V2 留白克制：仅 `xuan-ink`（「水墨烟岚」/`standard`）默认启用 `ambientScene: "auto"`（→ 寒梅烟岚），`vivid-contrast` / `film-nocturne`（银盐画册）/ `retro-handheld`（复古掌机）3 张旗舰预设卡默认保持 `ambientScene: null`（用户手选场景或切换至 `auto` 时仍自动呈现对应媒介显影画作）；`accent="wallpaper"` 静态校准元数据保持 `保留`。落位 M0 `src/shared/ambient-scene.ts`、M3 `appearance-presets.ts`、`state.tsx`、`appearance-first-frame.ts` | `调整` |
| 12 | Phase 2 · Q8 | 升级通用 `scene-resonance.ts`，实现统一四件套物理交互（桌面 `±3°` 阻尼微视差+风场、空白点击灵物反馈、搜索聚焦 `350ms` DoF 散焦与主景微退让、主题切换 `600ms` 昼夜光照插值）+ 7 类业务共振分级响应；移动端关悬停视差且不请求陀螺仪权限、DPR `≤ 1.5` | M0 `scene-resonance.ts`/`engine.ts`、M1–M2 场景响应、M3 全站 3 处调用方替换 | `保留` |
| 13 | Phase 2 · Q9 | 锁定三大 PoC 右侧光学三分构图与专属灵物规格；新建独立路由 `/design-lab/scenes` 评审台（含场景/昼夜/4 着装/强切 WebGL 2 `forceWebGL`/7 类共振触发器/FPS·DrawCall·DPR HUD/静帧 WebP 海报导出）；M4 再清理 `IllustrationLab.tsx` 旧植物台 | M0 `SceneLab.tsx`、`web/src/App.tsx`、`DesignLab.tsx`、M4 `IllustrationLab.tsx` | `保留` |
| 14 | Phase 2 · Q10 | 首包 `312 KiB` gzip 零放宽 + `forbiddenPatterns` 隔离 `three`/场景块 + 新增 `maxSceneRuntimeGzipBytes: 260 KiB`；30 帧窗口 `> 22ms` 阶梯降 DPR（`2.0→1.5→1.0`）+ `dormant`/失焦归零休眠；`device.lost` & `webglcontextlost` 静默回退静态海报；单测 + Playwright 零报错/零降级请求校验 + 每场景实屏美学审计 `≥ 8.8 / 10` | M0 `scripts/check-bundle.ts`/`scripts/bundle-budget.json`/`governor.ts`/`device-loss.ts`、M1–M4 验证门禁 | `保留` |
| 15 | Phase 2 · 评审升格与艺术定调 | 确立「100% 非真实感艺术渲染（NPR）宪章」并合入 5 项高杠杆视觉升级：① 三段式两阶后处理反转（前置 `hd2d-pixel` / `risograph` 轮廓色阶 → 高分辨率丝滑 Bloom & 移轴 DoF → 后置纸感/半调网点/暗角）；② 反塑料感 4 项美术硬标准（`64×32` 程序化 Sky IBL、投影/接触 AO 与冷暖互补暗部、三层纵深与水墨夹心、NPR 着色取代生硬 PBR）；③ 升级 `risograph` 为深度/法线墨线轮廓 + 旋转半调网点 + 纸纹，天穹吸收 `15%–25%` 风格画布色温并耦合移动端 `theme-color`；④ 横竖屏双构图与静帧焦点 `object-position` 适配；⑤ 长周期（`12–28s`）错频耐看运动学与搜索聚焦 **`0.35×` 降速** | M0 `engine.ts` / `dress-pipeline.ts` / `src/shared/ambient-scene.ts`、M1–M2 三大场景与静帧海报、M3 `web/src/pwa/theme-color.ts` / `AmbientSceneCanvas.tsx` | `保留` |
| 16 | Phase 2 · V2 视觉对齐与 `9.7` 封顶升格 | 按工作区 V2 视觉风格微调并合入 4 项封顶升级：① 统一 `PaletteMediaMap` TSL 节点（`vivid` 实时 `--vivid-fill`/`--vivid-secondary` 双墨错版套印 + `nocturne` 银盐退饱和微暖褐与 15%–25% 暖金留色 + `retro` 4 阶晴空纯白/星夜靛蓝液晶网点与 10%–15% 彩屏 `--accent` 微光 + `standard` 唯一全彩）；② 按媒介分级的昼夜四时微光（`standard` 全彩四时、`nocturne` 色温限幅 `≤ 30%` 重光角影长与反差、`vivid` 变双墨光影占比、`retro` 零色偏仅变光角与 Bayer 密度）+ `/design-lab/scenes` `0–24h` 时辰滑块；③ 剪影颜料微抖动分档（`natural`/`film-nocturne` `0.8–1.5px` 渗边微扰、`risograph` `0.6px` 粗糙墨边、`hd2d-pixel` 强制 `0` 死守 `crispEdges`）；④ 「画作苏醒」确定性种子 `t = 0` 首帧对齐 + `1.2s` 渐起微风 + 6 张海报复用 `wallpaper.css` 银盐/液晶显影层实现零色差衔接 + 弱 GPU 降档柔边抗锯齿排除 `retro` | M0 `engine.ts` / `dress-pipeline.ts` / `governor.ts` / `AmbientSceneCanvas.tsx` / `SceneLab.tsx`、M1–M2 三大场景与静帧、M3 `wallpaper.css` / `appearance-presets.ts` | `保留` |

> **核对结论**：全部 **16 项**承诺中 **15 项 `保留`**、**1 项（编号 11：3 张实色旗舰预设卡默认 scene）经用户显式拍板 `调整`（选 B）**，零静默丢项或静默打折。

---

## 三、核心渲染引擎与工程底座架构（M0）

### 3.1 依赖、Vite 分块与包体守卫

1. **依赖引入（[deno.jsonc](file:///home/aawei/searcher/deno.jsonc)）**
   - `imports` 新增 `"three": "npm:three@0.188.0"` 与 `"@types/three": "npm:@types/three@0.188.0"`（已核实 `three@0.188.0` 原生导出 `"."`、`"./tsl"`、`"./webgpu"`、`"./addons/*"`，与 `@types/three@0.188.0` 版本精确对齐）。
2. **Vite 懒分块与 Service Worker（[web/vite.config.ts](file:///home/aawei/searcher/web/vite.config.ts) & [web/vite-service-worker.ts](file:///home/aawei/searcher/web/vite-service-worker.ts)）**
   - 在 `core-and-lazy-vendors` 分组中新增：
     ```ts
     if (pkg === "three") {
         return "three-vendor";
     }
     ```
   - 核验现有 `build.target: ["chrome114", "edge114", "firefox125", "safari17"]` 与 `three@0.188.0` 打包无顶层语法/polyfill 报错（如遇到 WebGPU 类型或构建产物异常，先查明根因，必要时仅对打包配置做最小调整）。
   - [web/vite-service-worker.ts](file:///home/aawei/searcher/web/vite-service-worker.ts) 仅预缓存 `index.html` 直接引用的壳资产，天然不会把异步 `three-vendor` 或离线 WebP 海报写入首包 precache；M0 与 M2 构建后通过检查 `web/dist/sw.js` 再次确认。
3. **包体守卫与独立运行时预算（[scripts/check-bundle.ts](file:///home/aawei/searcher/scripts/check-bundle.ts) & [scripts/bundle-budget.json](file:///home/aawei/searcher/scripts/bundle-budget.json)）**
   - 现有 `baselineInitial*`、`maxInitial*`、`maxEntryChunk*`、`maxSharedEditorGzipBytes` 全部**保持原值零放宽**。
   - 新增字段 `"maxSceneRuntimeGzipBytes": 266240`（`260 KiB` gzip）。
   - `forbiddenPatterns` 追加：
     - `"three"`（同时核对不误伤已有无害模块名；若出现字符串误匹配则收紧为 `"/three/"`、`"/three@"`、`three-vendor`）
     - `"three-vendor"`
     - `"src/components/wallpaper/scenes/"`
     - `"AmbientSceneCanvas"`
     （M0–M2 期间**保留**现有 `BotanicalSceneCanvas` / `botanical/` 守卫，待 M4 删除旧代码后再清理。）
   - 新增异步场景运行时聚合审计：从 `manifest.json` 定位 `SceneLab`（M0–M2）及 `AmbientSceneCanvas`（M3+）的动态入口闭包，汇算 `three-vendor` 与 `scenes/runtime/` 公共运行时 chunk 的总 raw/gzip 字节数，断言 `gzipBytes <= budget.maxSceneRuntimeGzipBytes`。各场景独有代码按动态 `import()` 拆分并单独打印，避免单场景增量彼此叠加虚高。一旦总运行时 gzip 超过 `260 KiB`，立即停止并上报决策，**严禁事后调大 `bundle-budget.json` 圆场**。

### 3.2 目录边界与模块契约

全部新增模块严格遵守 [scripts/arch-guard/guard.ts](file:///home/aawei/searcher/scripts/arch-guard/guard.ts) 的 9 条架构规则——尤其注意：
- **规则 3**：后端非测试 `src/` 禁止模块顶层 `let`；
- **规则 7**：禁止在 `web/src/design-system/breakpoints.ts` 之外出现 `matchMedia(...)` 硬编码 `px` 字面量（视口与指针检测统一使用 `matchMedia("(pointer: coarse)")`、`matchMedia("(prefers-reduced-motion: reduce)")` 或导入 `breakpoints.ts` 常量）；
- **规则 9**：前端 `web/src/` 禁止导入后端 `src/*`、`@internal/*`、`@logger`（仅允许 `@shared/*`）。

```text
src/shared/
  ambient-scene.ts                          # 纯契约、校验器、auto 解析、日/夜静态色板与元数据

web/src/components/wallpaper/
  scene-resonance.ts                        # 解耦窗口事件总线（"searcher:scene-resonance"，7 类事件）
  AmbientSceneCanvas.tsx                    # React 薄壳（静帧占位、降级门控、空闲懒加载、320ms 淡入）
  scenes/
    runtime/
      types.ts                              # AmbientScenePlugin / SceneRuntimeState / 遥测快照类型
      engine.ts                             # AmbientSceneEngine 单例托管、视口三分、四件套状态机、休眠
      dress-pipeline.ts                     # RenderPipeline + Bloom + DoF + 4 套 SceneDressId TSL 管线
      governor.ts                           # 30 帧滑动窗口自适应 DPR 与特效阶梯降级
      device-loss.ts                        # device.lost & webglcontextlost 静默回退与安全重建
      registry.ts                           # 按场景 ID 动态 import() 插件注册表
    ginkgo-courtyard/                       # 场景 1（M1）
      index.ts                              # 插件入口与日/夜光照配置
      geometry.ts                           # 银杏巨叶曲面、苔石/灯笼、露珠球冠程序化几何
      particles.ts                          # WebGPU Compute 5,000 粒子 + WebGL 2 400 粒子回退
      visitors.ts                           # 草蛉/金龟与萤火虫灵物行为
    plum-mist/                              # 场景 2（M2）
      index.ts                              # 插件入口与日/夜宣纸配置
      geometry.ts                           # L-System 古梅苍枝、五瓣梅花、低模栖雀
      ink-fluid.ts                          # WebGPU 192×128 Compute 流体墨雾 + WebGL 2 FBM 烟岚回退
      particles.ts                          # WebGPU 4,000 飞雪梅瓣 + WebGL 2 350 粒子回退
    aurora-harbor/                          # 场景 3（M2）
      index.ts                              # 插件入口与日/夜极光海港配置
      geometry.ts                           # 阶梯礁石、HD-2D 栈桥、灯塔与光锥、群山、海面、渔船
      shaders.ts                            # Gerstner+FBM 海浪、Voronoi 焦散、丝带极光窗帘 TSL 节点
      particles.ts                          # WebGPU 6,000 星尘/海沫 + WebGL 2 450 粒子回退

web/src/assets/scenes/                      # M2 离线渲染导出的 6 张静态 WebP 海报（15–30 KiB/张）
  ginkgo-courtyard-light.webp
  ginkgo-courtyard-dark.webp
  plum-mist-light.webp
  plum-mist-dark.webp
  aurora-harbor-light.webp
  aurora-harbor-dark.webp

web/src/design-lab/
  SceneLab.tsx                              # M0–M2 独立评审工作台（/design-lab/scenes）
```

关键模块职责与契约细节：

1. **`src/shared/ambient-scene.ts`**（零 DOM 依赖、前后端共用）：
   - 导出 `CONCRETE_AMBIENT_SCENE_IDS`、`AMBIENT_SCENE_IDS`、`DEFAULT_AMBIENT_SCENE`、`normalizeAmbientScene(raw)`、`isConcreteAmbientSceneId(raw)`、`resolveAutoAmbientScene(visualStyle)`。
   - 导出 `AMBIENT_SCENE_CATALOG: Readonly<Record<ConcreteAmbientSceneId, AmbientSceneMetadata>>`，每项声明：
     - `label`（中文名）、`subtitle`（精简副标）、`shortNote`、`dressWeight`（`0..1`）；
     - `palette`：`light` / `dark`（各含 `accent`、`hover`、`active`、`foreground`、`masthead`、`canvasBg`、`topEdgeColor`、`ambientPrimary`、`ambientSecondary`）与 `highContrast`（`light` / `dark` 各 3 色组）；
     - `backdropPolarity` & `mastheadBands`（左右刊头带亮度与离散度估算值，直接喂给 [appearance-first-frame.ts](file:///home/aawei/searcher/web/src/app/appearance-first-frame.ts) 链路，**0ms 首帧生效、零 GPU `readPixels`**）；
     - 全部静态色板须在 M0/M3 经单测校验符合 WCAG AA（`≥ 4.5:1`）/ AAA（高对比 `≥ 7.0:1`）。
2. **`web/src/components/wallpaper/scene-resonance.ts`**：
   - 事件常量：`SCENE_RESONANCE_EVENT = "searcher:scene-resonance"`。
   - 保留 7 类语义事件类型：`"quick-capture" | "task-completed" | "tasks-cleared" | "theme-ripple" | "search-submit" | "ai-thinking" | "ai-complete"`。
   - 纯函数 `emitSceneResonance(kind)`，严禁静态依赖任何 Three.js 模块，可安全被首包首页组件导入。
3. **`scenes/runtime/types.ts`**：
   - `AmbientScenePlugin` 统一契约：
     - `readonly id: ConcreteAmbientSceneId`
     - `readonly dressWeight: number`
     - `mount(ctx: SceneMountContext): void | Promise<void>`
     - `update(dt: number, state: SceneRuntimeState): void`
     - `onTap(ndcX: number, ndcY: number): void`
     - `onResonance(kind: SceneResonanceKind): void`
     - `onSchemeChange(scheme: "light" | "dark", progress: number): void`
     - `onBackendTierChange(tier: BackendTier, particleScale: number): void`
     - `dispose(): void`
   - `SceneTelemetrySnapshot`：`backend`（`"webgpu" | "webgl2"`）、`fps`、`avgFrameMs`、`dpr`、`qualityTier`（`0 | 1 | 2`）、`drawCalls`、`triangles`、`particles`。
4. **`scenes/runtime/engine.ts`**：
   - 创建 `new THREE.WebGPURenderer({ canvas, antialias: true, alpha: false, forceWebGL: options.forceWebGL })` 并 `await renderer.init()`；读取 `renderer.backend.isWebGPUBackend` 判定 `"webgpu"` / `"webgl2"`。
   - **轻量程序化 Sky IBL 色彩融合**：初始化阶段使用 `PMREMGenerator` 从当前场景程序化艺术天穹离线烘焙 `64×32` 环境贴图（零外部 HDR、`< 1ms`），让露珠、水波、叶缘与暗部天然浸润同一艺术色调。
   - **横竖屏双构图策略**：
     - **桌面横屏（`aspect ≥ 1.0`）**：`camera.setViewOffset(width, height, offsetX, offsetY, width, height)` 结合 `sceneSide`（默认 `"right"`，复用刊头侧边避让逻辑）与 `dockInsets`（读取 `--dock-inset-*` 与 `--wallpaper-safe-bottom`），让主视觉稳居右侧三分线、左侧与中上方自然留白；
     - **移动竖屏（`aspect < 0.85`）**：自动切换上下画幅构图（银杏伞盖自顶部/右上垂落、梅枝自右上斜探、灯塔礁石落于中下部海平线、上半极光托举搜索框），中间过渡区间（`0.85 ≤ aspect < 1.0`）平滑插值视角偏移。
   - **天穹色温与画布/状态栏缝合**：远景天穹边缘吸收 `15%–25%` 当前 `SceneDressId` 对应视觉风格的画布色温锚点，避免画面与四象限 UI 壳体产生割裂感；M3 接入首页时同步由 [web/src/pwa/theme-color.ts](file:///home/aawei/searcher/web/src/pwa/theme-color.ts) 输出激活场景的 `topEdgeColor`，消除移动端刘海/状态栏与弹性回弹区的色差断层。
   - **按媒介分级的昼夜四时微光（零几何/包体开销）**：由本地时钟（或 `/design-lab/scenes` 的 `0–24h` 时辰滑块）驱动 3 个连续 uniform——`sunAzimuth`、`warmth`、`twilightBlend`，按 `SceneDressId` 执行分级约束：
     - `standard`（`natural`）：完整全彩色温演变（晨曦薄雾 → 朗润日间 → 落日鎏金 Golden Hour → 蓝调暮色 Blue Hour → 静谧深夜）；
     - `nocturne`（`film-nocturne`）：色温偏移限幅 `≤ 30%`，以太阳倾角、影长与明暗反差呈现高调晨雾银盐 → 硬朗午后 → 暖褐斜影；
     - `vivid`（`risograph`）：转化为双墨主/辅色光影面积占比与斜射投影角度变化；
     - `retro`（`hd2d-pixel`）：**零色相偏移**（死守晴空纯白 / 星夜靛蓝液晶底色），四时仅表现为光源角度、影向与 4×4 Bayer 网点明暗密度演变。
   - **「画作苏醒」确定性首帧协议**：全部粒子、枝干与波形采用确定性 PRNG 种子挂载，首帧严格锁定 `t = 0` 静止姿态与离线 WebP 海报像素级对齐；`320ms` 淡入完成后在 `1.2s` 内将微风与微动幅度由 `0 → 1` 平滑唤醒（观感如画作自行苏醒，杜绝静图切 Canvas 的跳变重影）。
   - **日常耐看运动学（Ambient Choreography）与统一四件套物理状态机**：
     - 长周期错频自然呼吸：循环律动采用 `12–28s` 非整数倍错频周期，杜绝机械短周期循环感；
     - 指针阻尼微视差：目标倾角上限 `±3°`，弹簧阻尼平滑逼近；`pointer: coarse` 移动端自动禁用悬停视差且**不请求陀螺仪权限**；
     - 局部风场衰减：移动指针或点击产生瞬时风脉冲，指数衰减归于基础微风；
     - 空白点击反馈：沿用 `INTERACTIVE_SELECTOR` 过滤（忽略按钮、链接、输入框、搜索栏、刊头、Dock、弹层），仅将画布空白处点击转为 NDC 坐标派发至 `plugin.onTap(ndcX, ndcY)`；
     - 搜索聚焦柔和散焦与降速：`focusSoften` 在 `350ms` 内缓动 `0 → 1`，除拉大 DoF 散焦光斑与相机轻微退让外，同步将场景时间步长流速平滑降至 **`0.35×`**（输入时世界安静放缓）；
     - 昼夜过渡插值：`schemeBlend` 在 `600ms` 内平滑插值光源角度、色温、天穹色与雾效。
   - **单 Context 独占与休眠**：监听 `document.visibilitychange`、`window` 的 `blur`/`focus` 以及外部 `dormant`（应用窗/文档编辑器全屏遮挡）；休眠时调用 `renderer.setAnimationLoop(null)` 并停止帧推进，归零 GPU 占用。
   - **生命周期清理**：卸载或切换场景时依次调用 `plugin.dispose()`、释放 `RenderPipeline` 与烘焙 PMREM、移除全部 DOM/事件监听、置空引用，必要时调用 `renderer.dispose()`。
5. **`scenes/runtime/dress-pipeline.ts`**：
   - 基于 Three.js r188 `new THREE.RenderPipeline(renderer)`（**禁止**使用已弃用别名 `PostProcessing`）+ `pass(scene, camera)` 构建**三段式两阶着装管线**（统一封装 **`PaletteMediaMap`** 媒介重映射节点与分档 **`Silhouette Pigment Wobble`**），**优先使用精简自定义 TSL 节点实现像素栅格、色板映射、旋转半调网点与轻量化 Bloom/DoF（避免整包拉入重型 addons，利好 `maxSceneRuntimeGzipBytes: 260 KiB` 包体达标）**：
     - **Stage A · 前置造型与媒介重映射层（作用于 `scenePass` 源缓冲）**：
       - `hd2d-pixel`（复古掌机 V4）：按视口高度自适应像素栅格 + 4 阶亮度量化 + 4×4 Bayer 1-bit 网点，严格映射到晴空纯白四阶（浅 `#FFFFFF → #E6F1FE → #7B9BD4 → #1E2D52`）或星夜靛蓝四阶（深 `#141C38 → #28386A → #8EB4F5 → #F5F3EC`），点缀 `10%–15%` 16-bit 彩屏 `--accent` 高光微光；**强制 `wobble = 0`** 死守 `crispEdges`；
       - `risograph`（鲜明撞色）：深度/法线暗墨轮廓 + `0.6px` 粗糙油墨印版边 + **真·双墨错版套印**（实时读取 CSS `--vivid-fill` 主墨、`--vivid-secondary` 辅墨与纸白，带 `1.5px` 孔版错位）；
       - `film-nocturne`（银盐画册 V2）：`75%–82%` 银盐退饱和微暖褐显影 + 按发光遮罩保留 `15%–25%` 局部暖金/琥珀微光点睛 + `0.8–1.5px` 宣纸渗边微扰；
       - `natural`（标准通透）：唯一全彩原生水墨/吉卜力/绘本光谱 + `0.8–1.5px` 宣纸/水彩剪影渗边微扰。
     - **Stage B · 高分辨率丝滑光学氛围层**：
       - `natural` / `film-nocturne` / `risograph`：在高分辨率缓冲上运行 Selective Bloom（灯塔/极光/萤火/露珠高光）+ 柔和移轴/聚焦 DoF 景深（随 `focusSoften` 平滑增强）；
       - `hd2d-pixel`：极克制单色液晶背光柔晕，仅对灯塔/极光/萤火最亮点缀 `10%–15%` 硬件 LED `--accent` 微光。
     - **Stage C · 后置媒介纸感与收口层（按场景 `dressWeight` 混合）**：
       - `natural`：原生线性空间 → ACES Filmic / 艺术清透色调映射，零多余风格滤镜；
       - `film-nocturne`：宣纸（浅）/ 丝绒（深）细颗粒 + 柔和暗角 + 尊重 `12px` 装裱内框构图留白；
       - `risograph`：旋转半调网点（Rotated Halftone Dot Screen）+ 纸纤维微纹，呈现高定独立孔版海报质感；
       - `hd2d-pixel`：细微 LCD 水平扫描线与像素格收口。
   - **r188 硬约束**：首帧后每次更改 `renderPipeline.outputNode` 或 `outputColorTransform` 必须显式置 `renderPipeline.needsUpdate = true`；所有自定义着色逻辑一律用纯 TSL `Fn()` 编写，**严禁** `ShaderMaterial`、`RawShaderMaterial`、`onBeforeCompile`、`glslFn`、`wgslFn`。
6. **`scenes/runtime/governor.ts`**：
   - 维护 30 帧滑动窗口帧时样本；平均帧时 `> 22ms`（触发冷却期防抖动）依次降级：
     - 桌面 DPR：`2.0 → 1.5 → 1.0`；移动 DPR：`1.5 → 1.0`；
     - 降 DPR 至 `1.0` 时，对 `natural` / `film-nocturne` / `risograph` 自动开启轻量柔边抗锯齿（FXAA / 轮廓柔化）守住细梅梢锯齿底线；**对 `hd2d-pixel`（复古掌机）严禁开启模糊抗锯齿**；
     - 仍超时则进入 `qualityTier = 1`（关闭次级 DoF/Bloom 或降半分辨率）；
     - 仍超时则进入 `qualityTier = 2`（回调 `onBackendTierChange` 将粒子规模减半）。
   - 向遥测 HUD 输出当前 `fps`、`avgFrameMs`、`dpr`、`qualityTier`。
7. **`scenes/runtime/device-loss.ts`**：
   - WebGPU 路径：在 `await renderer.init()` 后读取 `renderer.backend.device?.lost`，仅挂载 `.then((info) => ...)` 回调（**严禁 `await`** 阻塞主流程）；当 `info.reason === "unknown"` 时立即通知宿主切换为纯静态 WebP 海报并安全执行 `renderer.dispose()`，按退避策略尝试一次重建（避免驱动异常死循环）。
   - WebGL 2 路径：监听 `canvas` 的 `webglcontextlost`（`event.preventDefault()`）与 `webglcontextrestored`，丢失即显露底层静态海报，恢复后重建管线并重新挂载当前场景。
8. **`AmbientSceneCanvas.tsx`**（React 薄壳）：
   - 第 0ms 渲染 CSS 氛围底色 + 对应日/夜静态 WebP 海报层（**仅维持 6 张基础日/夜全彩海报，不膨胀至 24 张**）；在 `nocturne` / `retro` 模式下自动对海报层复用 [wallpaper.css](file:///home/aawei/searcher/web/src/components/wallpaper/wallpaper.css) 同款银盐 / 单色液晶点阵显影层，保证 0ms 海报与 `t = 0` 淡入 3D 零色差跳变；海报配合响应式 `object-position`（横屏默认对齐三分原图 `center`，竖屏聚焦主体所在侧如 `72% 50%`），确保移动端冷启动与静态降级不裁丢主角。
   - **严格零下载门控**：以下任一条件成立时直接停留在静态海报，**绝对不触发 `import("./scenes/runtime/engine.ts")`**：
     - `disableScene === true`
     - `highContrast === true`（此时由上层连海报一并隐藏，呈现纯高对比实色）
     - `matchMedia("(prefers-reduced-motion: reduce)").matches === true`
     - 能力探测既无 `navigator.gpu` 又无法创建 WebGL 2 context（使用一次性探测并释放测试 context，或仅做 API/context 可用性检查避免残留 GPU 上下文）。
   - 通过门控后通过 `requestIdleCallback`（不可用时回退 `requestAnimationFrame`）异步加载运行时；首帧绘制完毕后以 `320ms` CSS opacity 过渡淡入覆盖海报；监听搜索输入聚焦状态与 `scene-resonance` 事件，卸载时彻底清理。

---

## 四、三大跨画风 PoC 场景详细美术与技术规格（M1 + M2）

> **TSL Compute 编码铁律（适用于所有场景）**：在 `Fn()` 与 `If()` 中严禁使用 JS 变量重赋值（如 `v = v.add(1)`），可变标量/向量必须使用 `.toVar()` + `.assign()`、条件取值用 `select(cond, a, b)`、存储缓冲直接用 `buffer.element(index).assign(...)`；采样统一使用 `texture(map).sample(uv)`，插值传递用 `varying(node, "vName")`，常量用 `TWO_PI`，雾效用 `fog(color, rangeFogFactor(near, far))`。

### 4.1 场景 1（M1）：阿莉埃蒂微距 · 金扇银杏庭（`ginkgo-courtyard` · 吉卜力手绘水彩赛璐璐动漫）

- **艺术定位**：对标《借东西的小人阿莉埃蒂》原画帧，追求温润通透的手绘水彩与赛璐璐动漫光感，彻底摒弃写实 PBR 塑料叶片质感。
- **程序化几何与预算（总 DrawCall `≤ 18`、三角面 `≤ 45k`）**：
  - **巨型银杏扇叶伞盖**：基于扇形极坐标参数曲面（波浪叶缘、微缺刻、弧形叶柄弯曲、顶点法线沿叶脉微凸扰动）生成 3 种叶片变异几何，以 `InstancedMesh` 编排为前景框景伞盖、中景主叶与远景散景层，建立明确三层纵深。
  - **庭园焦外配景**：右下侧低细分程序化圆润苔石与微缩石灯笼剪影（灯芯在夜景自发光进入高分辨率 selective Bloom）。
  - **叶面露珠阵列**：主前景叶片上布置半球冠露珠 `InstancedMesh`，捕捉逆光高光与奶油动漫 Bokeh 圆斑。
- **日/夜双套光照与 NPR / TSL 材质**：
  - **叶片手绘水彩赛璐璐着色**：基于 Soft Cel-Ramp 软阶梯明暗 + Watercolor Edge Pooling（FBM 水彩颜料边缘积聚加深）+ 笔触（Brush-Stroke）法线微扰 + 暖金/月银逆光 SSS（`pow(saturate(dot(-lightDir, viewDir)), 3.0)`）；暗部一律染冷暖互补色（日间偏暖紫/靛灰、夜景偏深青/琥珀），加层叠叶间叠影防止悬浮。
  - **露珠材质**：融合程序化 `64×32` Sky IBL 环境色 + Fresnel 边缘光 + 双高光点模拟奶油动漫散景。
  - **日景（`light`）**：暖金琥珀低斜日光 + `#F6EFE2` 晨雾渐变天穹 + 指数高度雾柔化远景。
  - **夜景（`dark`）**：`#0E1420` 蓝调月夜天穹 + 冷月轮廓逆光 + 石灯暖琥珀点光。
- **WebGPU Compute vs WebGL 2 回退**：
  - **WebGPU**：`instancedArray` 存储 `5,000` 粒子（金尘花粉/夜间萤火虫与少数飘落银杏扇叶），Compute Shader 驱动长周期卷曲噪声（curl-like）漂浮、重力摆荡、指针局部风场排斥与越界循环重生。
  - **WebGL 2**：自动切换 `400` InstancedMesh 解析涡旋轨迹粒子（共享外观着色逻辑，零存储缓冲依赖）。
- **4 套 `SceneDressId` 表现（`dressWeight: 0.72`）**：
  - `natural`：唯一全彩清透吉卜力水彩动漫原画（含 `0.8–1.5px` 渗边微扰与完整四时色温演变）；
  - `risograph`：深度墨线轮廓 + 实时联动 `--vivid-fill`/`--vivid-secondary` 双墨错版套印 + 旋转半调网点海报（切换 `vivid` 强调色即现场换墨重印）；
  - `film-nocturne`（银盐画册 V2）：75%–82% 银盐退饱和微暖褐显影 + 15%–25% 石灯/露珠暖金留色点睛 + 宣纸/丝绒颗粒，尊重 `12px` 装裱内框与四时影长变化；
  - `hd2d-pixel`（复古掌机 V4）：4 阶晴空纯白 / 星夜靛蓝液晶点阵 + Bayer 1-bit 网点 + 细微扫描线 + 极微 16-bit 彩屏露珠微光（`wobble = 0`、零色偏）。
- **专属灵物与 7 类共振响应**：
  - 灵物：日间偶发振翅草蛉/金龟沿贝塞尔弧线掠过主叶；夜间萤火虫群落异步明灭呼吸。
  - `quick-capture`：近景叶片轻颤抖落露珠微光；`task-completed` / `tasks-cleared`：触发一波金叶微雨；`search-submit` / `ai-thinking`：微尘与流萤向右侧主叶轻柔聚拢律动；`ai-complete`：石灯/露珠单次暖金脉动；`theme-ripple`：`600ms` 平滑过渡暖阳→月庭；空白点击：在点击方向掀起阵风吹散落叶并激发露珠光斑涟漪。
- **横 / 竖屏构图安全区**：横屏左侧 `0%–52%` 画面维持低对比柔和焦外负空间；竖屏（`aspect < 0.85`）自动将巨叶伞盖切至顶部/右上垂落，中下方承接刊头与搜索框。

### 4.2 场景 2（M2）：寒梅烟岚（`plum-mist` · 宋元写意水墨卷轴）

- **艺术定位**：会呼吸的动态宋元写意水墨画卷，彻底禁用默认 PBR 塑料反光，全部采用纯自定义 TSL 水墨光照与纸墨融合着色。
- **程序化几何与预算（总 DrawCall `≤ 16`、三角面 `≤ 40k`）**：
  - **古梅苍枝**：确定性种子 L-System / 分形曲线生成弯曲主干、二级主枝与纤细梢枝（沿切线放样变截面圆管并合并为单个 `BufferGeometry`，零多余 DrawCall）。
  - **逐瓣梅花与花蕾**：程序化五瓣微凹花瓣 + 朱砂细蕊 + 含苞花蕾，通过 `InstancedMesh` 依分枝法向自然簇生于枝梢，随生长权重呈现疏密有致的构图节奏。
  - **枝头栖雀**：极简优雅低模剪影雀鸟（躯干、头部、分段可扇动双翅与翘尾），栖息于主枝中段黄金点位。
- **日/夜双套光照与 NPR / TSL 材质**：
  - **宣纸天穹**：程序化宣纸长纤维噪点 + 极轻水平云母墨晕，日间素宣暖灰白 `#F3F1EC`，夜景冷月玄青 `#0C1018` 配左上淡月光晕；边际按 `15%–25%` 吸收当前视觉风格画布色温。
  - **苍枝飞白水墨（零 PBR 反光）**：视图法线勾勒中锋焦墨轮廓 + 沿树皮纵向延伸的皴法 FBM 飞白纹理，呈现干笔枯墨质感。
  - **梅瓣点厾着色**：日间淡粉水粉点厾晕染配朱砂花蕊；夜景冷玉霜白微透月色。
- **WebGPU Compute vs WebGL 2 回退**：
  - **WebGPU**：核心技术亮点——维护 `192×128` 轻量化 Ping-Pong 存储缓冲流体网格（平流 + 扩散 + 涡量扰动 + 指针/点击墨滴注入），并以**前 / 中 / 后多层夹心水墨雾幕**穿插于梅枝前后（杜绝单一背景贴片感）；同时以 Compute Shader 驱动 `4,000` 飘雪/梅瓣物理粒子。
  - **WebGL 2**：无缝切换为多层域扭曲（Domain-Warped）TSL FBM 夹心水墨烟雾 + `350` InstancedMesh 飘雪/梅瓣，保证水墨意境与留白构图 `90%+` 一致。
- **4 套 `SceneDressId` 表现（`dressWeight: 0.55`）**：
  - 特意压低 `dressWeight` 上限至 `0.55`，防止 `risograph` 或 `hd2d-pixel` 强纹理破坏留白韵味：`natural` 呈唯一全彩素雅宣纸水墨（含 `0.8–1.5px` 宣纸渗边微扰与四时色温）；`film-nocturne`（银盐画册 V2）呈银盐微暖褐墨卷 + 朱砂梅蕊局部留色，尊重 `12px` 装裱内框；`risograph` 实时读取 `--vivid-fill`/`--vivid-secondary` 双墨套印与半调纸纹；`hd2d-pixel`（复古掌机 V4）呈现 4 阶晴空纯白/星夜靛蓝水墨液晶点阵（`wobble = 0`、禁用弱机 FXAA 守住像素锐边）。
- **专属灵物与 7 类共振响应**：
  - 灵物：枝头栖雀间歇微偏头、轻颤尾羽；空白点击在夹心墨雾中注入**墨滴晕染冲击波**，并惊起栖雀沿预设弧线绕枝振翅飞旋后轻盈复落。
  - `quick-capture`：墨雾轻点涟漪；`task-completed` / `tasks-cleared`：梅瓣与飞雪加速轻舞；`search-submit` / `ai-thinking`：背景烟岚轻旋汇流；`ai-complete`：梅梢柔和微亮回落；`theme-ripple`：`600ms` 素宣→冷月平滑转换。
- **横 / 竖屏构图安全区**：横屏主枝根部从右侧 `x > 85%` 斜切入画、枝梢止于画面 `x ≈ 52%–60%`，左侧大片宣纸/玄青留白；竖屏（`aspect < 0.85`）切换为右上角斜探入画，左侧与中下方维持宽阔留白。

### 4.3 场景 3（M2）：极光潮汐港（`aurora-harbor` · 现代诗意绘本彩绘 × HD-2D 艺术像素）

- **艺术定位**：对标《Gris》/新海诚绘本海港与《八方旅人》HD-2D，绝非写实海岸或生硬 3D 积木——`natural`/`nocturne` 下呈浪漫水彩层叠绘本插画，`retro` 下化为「锐利像素形体 × 现代丝滑光晕与移轴景深」的艺术像素海港。
- **程序化几何与预算（总 DrawCall `≤ 22`、三角面 `≤ 50k`）**：
  - **诗意绘本礁石与栈桥**：柔化阶梯状低模岩礁台地、立体木柱栈桥与系缆桩；启用**单盏柔和主光 Shadow Map（`1024²`）+ 岩礁接触 AO** 牢牢锚定港湾与栈桥，消除悬浮感。
  - **柔光微缩灯塔与体积光锥**：红白/石砌圆柱塔身、玻璃灯室（自发光触发高分辨率 Selective Bloom）、缓慢旋转的半透明体积光锥（带距离与菲涅尔软衰减）。
  - **海面、浪漫剪影群山与系泊渔船**：远景多层柔和剪影群山配指数高度雾纵深；细分海面网格；1–2 艘微型系泊渔船（船头挂暖琥珀小灯，随波高与法线同步俯仰摇晃）。
- **日/夜双套光照与 NPR / TSL 材质**：
  - **绘本海面**：多层 Gerstner + FBM 柔化波形搭配**手绘阶梯色带水色**、程序化 `64×32` Sky IBL 环境色反射、风格化星芒高光、灯塔扫过水面的高光带，以及浅滩/栈桥脚下的程序化 Voronoi 水下焦散；暗部染深青/靛蓝补色（零脏黑）。
  - **丝带动漫极光幕**：夜间多层垂直波动丝带状程序化极光窗帘（翡翠 → 青蓝 → 淡紫柔顺过渡，配柔和星野底幕）；日间平滑切换为晨雾海港微光、天际淡虹、暖金灯塔玻璃与柔和薄雾。
- **WebGPU Compute vs WebGL 2 回退**：
  - **WebGPU**：Compute Shader 模拟 `6,000` 极光星尘、海面水沫与光束浮尘。
  - **WebGL 2**：回退 `450` InstancedMesh 星尘与海面闪光粒子。
- **4 套 `SceneDressId` 表现（`dressWeight: 0.85`）**：
  - `hd2d-pixel`（复古掌机 V4）：天生契合彩色 16-bit 日系轻快掌机气质——4 阶晴空纯白（浅 `#FFFFFF → #E6F1FE → #7B9BD4 → #1E2D52`）或星夜靛蓝（深 `#141C38 → #28386A → #8EB4F5 → #F5F3EC`）液晶 + 4×4 Bayer 1-bit 网点 + 细微扫描线 + 极克制 `10%–15%` 16-bit 彩屏 `--accent` 灯塔/极光微光（`wobble = 0`、零色相偏移仅变光角与网点密度）；
  - `natural`：唯一全彩浪漫绘本海港 + 完整晨曦/鎏金/暮色/极光四时演变；
  - `film-nocturne`（银盐画册 V2）：银盐海雾退饱和显影 + 暖琥珀灯塔/渔船灯火留色点睛，尊重 `12px` 装裱内框；
  - `risograph`：深度墨线轮廓 + 实时 `--vivid-fill`/`--vivid-secondary` 双墨套印版画海港海报。
- **专属灵物与 7 类共振响应**：
  - 灵物：日间远方掠海盘旋剪影海鸥；夜间随潮汐起伏摇晃的渔船暖灯。
  - 空白点击：在海面点击落点激起扩散圆形水波纹（通过 uniform 环波注入海面 TSL 节点），并触发灯塔一次明亮扫光脉冲。
  - `quick-capture`：港湾浮灯微闪；`task-completed` / `tasks-cleared`：触发海天极光星辉爆发；`search-submit` / `ai-thinking`：极光波动与潮汐光影轻微增速；`ai-complete`：灯塔光束温柔归位；`theme-ripple`：`600ms` 晨雾海港→极光夜潮平滑切换。
- **横 / 竖屏构图安全区**：横屏灯塔、礁石、栈桥锚定于右侧 `x ≈ 62%–92%`，左侧海面与天幕保持开阔平滑低频渐变；竖屏（`aspect < 0.85`）将礁石灯塔落于中下部海平线，上半宽阔极光/晨雾托举刊头与搜索栏。

---

## 五、`/design-lab/scenes` 全维评审工作台规格（M0–M2 硬闸口）

在 [web/src/App.tsx](file:///home/aawei/searcher/web/src/App.tsx) 新增独立懒加载路由 `/design-lab/scenes`（`web/src/design-lab/SceneLab.tsx`），并在 [web/src/design-lab/DesignLab.tsx](file:///home/aawei/searcher/web/src/design-lab/DesignLab.tsx) 添加入口卡片；**M0–M2 期间绝不修改现有 `/design-lab/illustrations`（[IllustrationLab.tsx](file:///home/aawei/searcher/web/src/design-lab/IllustrationLab.tsx)）与首页**。

评审台必须提供以下 **6 项能力**：
1. **核心状态切换器（含时辰与双墨联动）**：三大场景（金扇银杏庭 / 寒梅烟岚 / 极光潮汐港）× 昼夜（`light` / `dark`）× 4 套 `SceneDressId`（`natural` / `risograph` / `film-nocturne` / `hd2d-pixel`）即时切换；附 **`0:00–24:00` 时辰滑块**（清晨 / 正午 / 鎏金 / 暮色 / 深夜快捷档，核验按媒介分级的四时微光）与 **`vivid` 7 组双墨强调色联动选择器**（直观核验实时换墨重印）。
2. **真实 WebGL 2 回退对比开关**：以 `forceWebGL: true` 安全重建渲染器实例，直接肉眼比对 WebGPU 与 WebGL 2 的构图、色温、粒子/墨烟一致性（目标 `≥ 90%` 观感一致）。
3. **首页模拟叠层模式与视口画幅切换**：开关叠加轻量模拟的首页刊头、居中搜索框与底部 Dock，并提供「**桌面横屏 `1440×900` / 移动竖屏 `390×844`**」一键预览框；点击模拟搜索框可实屏验收 `350ms` DoF 散焦退让、`0.35×` 降速与文字对比度，以及竖屏上下画幅与静帧 `object-position` 焦点。
4. **7 类 `scene-resonance` 一键触发器**：提供全部 7 个共振事件按钮与空白点击提示，逐项验看反馈幅度与复位流畅度。
5. **可折叠实时遥测 HUD（左上角）**：实时显示当前后端（`WebGPU` / `WebGL 2`）、FPS、平均帧时（ms）、当前 DPR 档位、`qualityTier`、DrawCalls、Triangles、当前粒子数。
6. **离线静态 WebP 海报导出器**：一键固定相机到标准三分构图（`1600×1000`、`dpr = 1`、关闭 HUD 与模拟叠层、**严格锁定 `t = 0` 确定性初始姿态**以对齐「画作苏醒」首帧），导出 `.webp`（`canvas.toBlob(..., "image/webp", 0.84)`）下载；M2 末期统一导出并入仓 6 张基础全彩海报至 `web/src/assets/scenes/{ginkgo-courtyard,plum-mist,aurora-harbor}-{light,dark}.webp`（目标单张 `15–30 KiB`，若超 `45 KiB` 优先调优分辨率/质量确保首帧瞬开）。

---

## 六、首页集成、Schema 迁移与旧代码清退方案（M3 + M4）

> **硬闸口**：仅当 M0–M2 在 `/design-lab/scenes` 经过实屏矩阵评审达到 **`≥ 8.8 / 10`** 并获确认后，才启动 M3 与 M4。

### 6.1 M3：Schema 迁移、后端互斥契约、预设卡与首页切换

1. **数据库 Schema 与迁移（[src/db/schema.ts](file:///home/aawei/searcher/src/db/schema.ts)）**
   - `preferences` 表移除旧 `botanicalScene: text("botanical_scene")` 列（不兼容旧配置）。
   - 新增 `ambientScene: text("ambient_scene")` 列（可为 `NULL`），附加 CHECK 约束：`preferences_ambient_scene_check` 校验 `ambient_scene is null or ambient_scene in ('auto','ginkgo-courtyard','plum-mist','aurora-harbor')`（基于 `AMBIENT_SCENE_IDS` 动态生成）。
   - 执行 `deno task db:generate` 生成并提交 `drizzle/` 迁移文件，同步验证全新建库与从 Phase 1 库升级两条路径无异常。
2. **共享契约与后端服务互斥不变量**
   - [src/shared/contracts.ts](file:///home/aawei/searcher/src/shared/contracts.ts)：导出 `ambient-scene.ts`，`PreferencesDto` 替换 `botanicalScene` → `ambientScene: AmbientSceneId | null`，默认 `DEFAULT_AMBIENT_SCENE = "auto"`；不再依赖旧 `BOTANICAL_SPECIES` / `parseBotanicalSceneSource`（保留照片壁纸解析 `parseWallpaperSource` 于 [src/shared/wallpaper.ts](file:///home/aawei/searcher/src/shared/wallpaper.ts)）。
   - [src/features/preferences/service.ts](file:///home/aawei/searcher/src/features/preferences/service.ts)、`preferences.route.ts`、[src/features/auth/service.ts](file:///home/aawei/searcher/src/features/auth/service.ts)、`auth.route.ts`、[src/commands/admin.ts](file:///home/aawei/searcher/src/commands/admin.ts)：统一接入 `ambientScene` 并严格强制以下 **4 条单真源互斥不变量**：
     1. `PATCH` 传入非空 `ambientScene`（不含照片字段）时，服务端强制清零 `backgroundImage = null` 与 `darkBackgroundImage = null`；
     2. `PATCH` 传入非空 `backgroundImage` 或 `darkBackgroundImage`（不含非空场景字段）时，服务端强制清零 `ambientScene = null`；
     3. 同一次 `PATCH` 同时传入非空 `ambientScene` 与非空照片路径时，抛出 `PreferencesValidationError` 返回 HTTP `400`；
     4. `GET /api/wallpaper` 的已上传照片历史表完全不受清零影响，用户随时可一键切回历史照片。
   - 同步更新后端单测：`src/features/preferences/preferences.test.ts`、`src/features/auth/auth.test.ts`、`src/commands/admin.test.ts`（覆盖合法存取、非法值拒收、双向互斥、同请求冲突 400、历史照片保留）。
3. **前端状态、首帧强调色与 4 张四象限旗舰预设卡**
   - [web/src/app/state.tsx](file:///home/aawei/searcher/web/src/app/state.tsx)、[web/src/app/appearance-first-frame.ts](file:///home/aawei/searcher/web/src/app/appearance-first-frame.ts) & [web/src/pwa/theme-color.ts](file:///home/aawei/searcher/web/src/pwa/theme-color.ts)：外观状态切换至 `ambientScene`；当 `accent === "wallpaper"` 且激活 3D 场景时（`auto` 经 `resolveAutoAmbientScene(visualStyle)` 解析出具体场景），直接读取 `AMBIENT_SCENE_CATALOG[sceneId]` 的静态校准日/夜 `palette`、`backdropPolarity` 与 `topEdgeColor` 写入首帧快照（`0ms` 同步生效、零 GPU `readPixels`、对比度稳定达标）；激活 3D 场景时 `theme-color.ts` 同步采用该场景 `topEdgeColor` 缝合移动端状态栏与弹性回弹区。
   - [web/src/components/searcher/appearance-presets.ts](file:///home/aawei/searcher/web/src/components/searcher/appearance-presets.ts) 四象限旗舰卡升级（遵循 **Option B** 对齐 V2 留白克制，仅 `standard` 默认开启场景，3 张实色风格卡默认纯画布留白）：
     - `xuan-ink`（标签由「水墨节气」更新为「**水墨烟岚**」）：`visualStyle: "standard"`, `ambientScene: "auto"`（→ 寒梅烟岚）, `accent: "wallpaper"`, `glassIntensity: "clear"`
     - `vivid-contrast`（鲜明撞色）：`visualStyle: "vivid"`, `ambientScene: null`（纯画廊纸留白；手选任意场景即呈双墨错版套印海报）, `accent: "rose"`, `glassIntensity: "clear"`
     - `film-nocturne`（银盐画册）：`visualStyle: "nocturne"`, `ambientScene: null`（遵循 Option B 保持 V2 哑光棉纸留白；手选场景即呈银盐退饱和微暖褐 + 暖金点睛显影）, `accent: "orange"`, `glassIntensity: "clear"`
     - `retro-handheld`（复古掌机）：`visualStyle: "retro"`, `ambientScene: null`（遵循 Option B 保持 V4 纯白像素纸/星夜靛蓝画布留白；手选场景即呈 4 阶晴空纯白/星夜靛蓝液晶点阵显影）, `accent: "teal"`, `glassIntensity: "clear"`
4. **首页宿主、静态预览选择器与全站共振接入**
   - [web/src/components/wallpaper/WallpaperSurface.tsx](file:///home/aawei/searcher/web/src/components/wallpaper/WallpaperSurface.tsx)：将 `BotanicalSceneCanvas` 替换为懒加载 `AmbientSceneCanvas`；当存在激活照片壁纸、处于高对比主题（`high-contrast-light` / `high-contrast-dark`）、或 `disableScene` 时，**完全跳过渲染 `AmbientSceneCanvas`**（零请求 Three.js chunk）。**保留并兼容** V2 [wallpaper.css](file:///home/aawei/searcher/web/src/components/wallpaper/wallpaper.css) 中的银盐 `12px` 装裱内框与液晶点阵显影样式，确保 6 张静态 WebP 海报在 `nocturne` / `retro` 下与实时 3D 显影无缝衔接。
   - 新增 `web/src/components/searcher/AmbientSceneChoices.tsx`：使用 6 张静态 WebP 海报缩略图呈现「自动 / 金扇银杏庭 / 寒梅烟岚 / 极光潮汐港 / 关闭」（零 GPU 上下文）；接入 [AppearanceSettingsTab.tsx](file:///home/aawei/searcher/web/src/app/AppearanceSettingsTab.tsx) 与 [AppearancePickerBody.tsx](file:///home/aawei/searcher/web/src/components/searcher/AppearancePickerBody.tsx)，明确提示与照片壁纸互斥切换且保留历史照片；选场景时无需展示 `darkWallpaperMode` 控件。
   - 全站 3 处业务共振调用方迁移至 `emitSceneResonance`：
     - [web/src/app/SearchHome.tsx](file:///home/aawei/searcher/web/src/app/SearchHome.tsx)
     - [web/src/features/home-masthead/MastheadSections.tsx](file:///home/aawei/searcher/web/src/features/home-masthead/MastheadSections.tsx)
     - [web/src/features/inline-ai/useInlineAnswer.ts](file:///home/aawei/searcher/web/src/features/inline-ai/useInlineAnswer.ts)
   - 同步更新因字段名变更受影响的既有前端测试（如 `state.test.ts`、`appearance-presets.test.ts`、`AppearancePickerBody.test.tsx`、`WallpaperSurface.test.ts`、`appearance-first-frame.test.ts`）。

### 6.2 M4：彻底拆除旧 Canvas 2D 代码、文档与全量收口

1. **前置解耦（保护照片壁纸强调色缓存）**：先将 `hashFnv1a` 从 [web/src/components/wallpaper/solar-terms.ts](file:///home/aawei/searcher/web/src/components/wallpaper/solar-terms.ts) 迁移至独立的 `web/src/lib/hash.ts`（附简短单测），并更新 [web/src/components/wallpaper/wallpaper-accent-source.ts](file:///home/aawei/searcher/web/src/components/wallpaper/wallpaper-accent-source.ts#L12) 导入路径。
2. **彻底删除旧植物插画实现**：
   - `web/src/components/wallpaper/BotanicalSceneCanvas.tsx`
   - `web/src/components/wallpaper/botanical/` 整目录（共 `18` 个文件）
   - `web/src/components/wallpaper/solar-terms.ts`
   - `web/src/components/wallpaper/botanical-resonance.ts`
   - `web/src/components/wallpaper/botanical.test.ts`
   - `web/src/components/searcher/BotanicalSceneChoices.tsx`
   - 同步清理 [src/shared/wallpaper.ts](file:///home/aawei/searcher/src/shared/wallpaper.ts) 中已无引用的 `BOTANICAL_SPECIES` / `parseBotanicalSceneSource` / `normalizeBotanicalSpecies`。
3. **清理实验台与构建守卫**：
   - [web/src/design-lab/IllustrationLab.tsx](file:///home/aawei/searcher/web/src/design-lab/IllustrationLab.tsx)：删除 `BotanicalCanvasWorkbench`（完整保留 `ILLUSTRATION_CATALOG` SVG 空态插画展板），并在 [DesignLab.tsx](file:///home/aawei/searcher/web/src/design-lab/DesignLab.tsx) 保持指向 `/design-lab/scenes` 的清晰导航。
   - [scripts/check-bundle.ts](file:///home/aawei/searcher/scripts/check-bundle.ts)：移除已删除的 `BotanicalSceneCanvas` / `botanical/` 历史守卫字符串，保留 `three` / `three-vendor` / `scenes/` / `AmbientSceneCanvas` 隔离守卫及 `maxSceneRuntimeGzipBytes` 预算校验。
4. **文档与变更记录**：
   - 更新 [docs/design/VISUAL_LANGUAGE.md](file:///home/aawei/searcher/docs/design/VISUAL_LANGUAGE.md)（首页动态场景由 Canvas 2D 植物升级为 WebGPU + TSL 三大旗舰程序化场景体系）。
   - 更新 [CHANGELOG.md](file:///home/aawei/searcher/CHANGELOG.md)（仅在 `## [Unreleased]` 记录外部可观察变化）。
5. **独立复核与全量门禁**：按仓库规范派发独立只读审查子代理对照本计划与 `git diff` 逐项核销，确保无旧 `botanical` 残留引用、无违背硬门禁项。

---

## 七、里程碑排期、验证门禁与逐项核销表（M0–M4）

### 7.1 里程碑拆解与聚焦验证

| Milestone | 范围与核心交付件 | 聚焦验证（Contract → Red → Green） |
| :--- | :--- | :--- |
| **M0：引擎底座与评审台壳** | `deno.jsonc` 引入 `three@0.188.0` / `@types/three@0.188.0`；`vite.config.ts` 新增 `three-vendor` 分块；`check-bundle.ts` / `bundle-budget.json` 隔离守卫与 `maxSceneRuntimeGzipBytes: 260 KiB`；`src/shared/ambient-scene.ts` + `scene-resonance.ts`；`scenes/runtime/{types,engine,dress-pipeline,governor,device-loss,registry}.ts`；`AmbientSceneCanvas.tsx`（薄壳，先服务评审台）；`/design-lab/scenes`（`SceneLab.tsx` + `App.tsx` + `DesignLab.tsx` 入口） | 新增并跑通 `ambient-scene.test.ts`、`scene-resonance.test.ts`、`governor.test.ts`、`dress-pipeline` 参数测试；`deno task check:arch`、`deno task check:ui`、`deno task check:bundle`（验证首包 `≤ 312 KiB` gzip 且零混入 `three`） |
| **M1：金扇银杏庭 PoC** | `scenes/ginkgo-courtyard/{index,geometry,particles,visitors}.ts` 完整实现日/夜双极、SSS 水彩银杏叶、露珠光斑、Compute `5,000` 粒子 + WebGL 2 `400` 粒子回退、草蛉/萤火虫与空白点击反馈 | `SceneLab` 桌面 `1440×900` + 移动 `390×844` 实屏渲染核验（零 console/shader 报错、非黑屏、4 套着装 + 强切 WebGL 2 对比 + 7 共振触发 + 首页叠层可读性） |
| **M2：寒梅烟岚 & 极光潮汐港 PoC + 静帧海报 + 硬闸口评审** | `scenes/plum-mist/{index,geometry,ink-fluid,particles}.ts`（含 `192×128` GPU Compute 流体墨雾与惊雀反馈）；`scenes/aurora-harbor/{index,geometry,shaders,particles}.ts`（含 Gerstner+FBM 海浪、Voronoi 焦散、丝带极光、灯塔扫光与水波点击）；通过 `SceneLab` 导出 6 张 `web/src/assets/scenes/*.webp`（`15–30 KiB`/张） | 全 3 场景 × 2 昼夜 × 4 着装 × 双后端（WebGPU / WebGL 2）Playwright 实屏审计；`deno task check:bundle` 确认 `maxSceneRuntimeGzipBytes ≤ 260 KiB`；**硬闸口：人工美学评审加权分 `≥ 8.8 / 10` 后方可进入 M3** |
| **M3：Schema 迁移、外观 UI 与首页上线** | `src/db/schema.ts` + `drizzle/` 迁移（删 `botanical_scene` 建 `ambient_scene`）；后端 `preferences`/`auth`/`admin` 切换与 4 条互斥不变量；`state.tsx` + `appearance-first-frame.ts` 接入静态校准色板；`appearance-presets.ts` 4 卡更新；`WallpaperSurface.tsx` 换接 `AmbientSceneCanvas`；`AmbientSceneChoices.tsx` 接入设置与外观弹层；3 处共振调用方迁至 `emitSceneResonance` | 聚焦单测：`preferences.test.ts`、`auth.test.ts`、`admin.test.ts`、`appearance-presets.test.ts`、`AppearancePickerBody.test.tsx`、`WallpaperSurface.test.ts`、`state.test.ts`、`appearance-first-frame.test.ts`；Playwright `deno task test:wallpaper -- --timeout 5000` |
| **M4：旧代码清退、文档与全量收口** | `hashFnv1a` 迁至 `web/src/lib/hash.ts`；删除旧 `BotanicalSceneCanvas.tsx`、`botanical/`（18 文件）、`solar-terms.ts`、`botanical-resonance.ts`、`botanical.test.ts`、`BotanicalSceneChoices.tsx` 及废弃 `BOTANICAL_*` 契约；清理 `IllustrationLab.tsx` 旧植物台（保留 SVG 插画展板）；清理 `check-bundle.ts` 历史项；更新 `VISUAL_LANGUAGE.md` 与 `CHANGELOG.md`（`[Unreleased]`） | 全量自动化门禁 + `deno task test` + `deno task test:e2e:affected -- --timeout 5000` + 独立只读子代理对照本计划与 `git diff` 逐项审查 |

### 7.2 必过自动化门禁与 Playwright 专项断言

- **仓内全量门禁**：`deno task lint`、`deno task check:arch`、`deno task check:ui`、`deno task check:agents`、`deno task check:e2e`、`deno task check:bundle`、`deno task test`、`deno task test:e2e:affected -- --timeout 5000`（首次本地 E2E 使用 `--timeout 5000`）。
- **Playwright 专项验收清单（桌面 `1440×900` + 移动 `390×844`）**：
  1. `/design-lab/scenes` 与首页在 3 场景 × 日/夜 × 4 着装下零控制台错误、零未捕获异常、零着色器编译警告/报错，Canvas 采样非纯黑/全透明；
  2. 强切 WebGL 2（`forceWebGL: true`）后正常渲染且核心构图/色温与默认路径高度一致；
  3. 模拟 `prefers-reduced-motion: reduce`、切换至 `high-contrast-light` / `high-contrast-dark`、以及启用自定义照片壁纸时，监听 Playwright `page.on("request")` 断言 **0 次请求 `three-vendor` 与场景运行时 chunk**；
  4. 首页冷启动首帧先呈现静态 WebP 海报（无白闪），切换为场景后再切回历史照片，确认 `GET /api/wallpaper` 历史列表完好且 `ambientScene` 正确清零；
  5. 切换至应用窗/文档编辑器触发 `dormant` 休眠后暂停帧推进，返回首页无缝恢复。

### 7.3 逐项核销表（执行期如实更新）

| 核销项 | 状态 | 改动定位 | 实测证据 |
| :--- | :---: | :--- | :--- |
| M0-1：引入 `three@0.188.0` / `@types/three@0.188.0` 与 `three-vendor` 分块隔离 | `Todo` | 待实施 | 待验证 |
| M0-2：`check-bundle.ts` / `bundle-budget.json` 隔离守卫与 `maxSceneRuntimeGzipBytes: 260 KiB` | `Todo` | 待实施 | 待验证 |
| M0-3：`src/shared/ambient-scene.ts`（含日/夜静态色板与 WCAG 单测）与 `scene-resonance.ts` | `Todo` | 待实施 | 待验证 |
| M0-4：`scenes/runtime/` 引擎（`64×32` Sky IBL、横竖屏双构图、分级四时微光、确定性 `t = 0` 画作苏醒、聚焦 `0.35×` 降速）、三段式两阶 `RenderPipeline`（含统一 `PaletteMediaMap` 与分档微抖动）、降档 FXAA（排除 `retro`）、`device.lost` 自愈与 `AmbientSceneCanvas`（海报复用 V2 显影层 + 响应式 `object-position`） | `Todo` | 待实施 | 待验证 |
| M0-5：独立评审路由 `/design-lab/scenes`（6 项评审工具 + 横竖屏预览框 + `0–24h` 时辰滑块 + `vivid` 双墨选择器齐全） | `Todo` | 待实施 | 待验证 |
| M1-1：`ginkgo-courtyard` 吉卜力水彩动漫 PoC 完整实现（Soft Cel-Ramp/积边/叶间叠影/双墨与银盐/液晶显影/双后端/横竖屏/叠层实屏核验） | `Todo` | 待实施 | 待验证 |
| M2-1：`plum-mist` 宋元写意水墨 PoC（零 PBR 塑料反光、中锋焦墨/飞白、`192×128` 夹心流体墨雾、惊雀互动与 4 着装显影） | `Todo` | 待实施 | 待验证 |
| M2-2：`aurora-harbor` 诗意绘本 × HD-2D 液晶像素 PoC（Shadow Map `1024²`/接触 AO、手绘阶梯海浪焦散、丝带极光、4 阶单色液晶与 `wobble = 0`、水波点击） | `Todo` | 待实施 | 待验证 |
| M2-3：导出 6 张 `t = 0` 确定性基础静态 WebP 海报（`web/src/assets/scenes/*.webp`，`15–30 KiB`/张） | `Todo` | 待实施 | 待验证 |
| M2-4：**硬闸口** — 3 场景实屏全矩阵美学评审 `≥ 8.8 / 10` | `Todo` | 待实施 | 待验证 |
| M3-1：`preferences.ambient_scene` Schema 迁移（删 `botanical_scene`）与后端 4 条互斥不变量 | `Todo` | 待实施 | 待验证 |
| M3-2：前端状态、首帧静态校准强调色、`theme-color.ts` 场景 `topEdgeColor` 缝合与 4 张旗舰预设卡更新（Option B：仅 `standard` 默认开场景，3 实色风格卡默认 `null`） | `Todo` | 待实施 | 待验证 |
| M3-3：`WallpaperSurface` 切换（兼容 V2 银盐/液晶显影层）、`AmbientSceneChoices` 与 3 处共振调用方迁移 | `Todo` | 待实施 | 待验证 |
| M4-1：迁移 `hashFnv1a` 并彻底删除旧 `BotanicalSceneCanvas` / `botanical/` 等全部旧代码与 `IllustrationLab` 植物台 | `Todo` | 待实施 | 待验证 |
| M4-2：更新 `check-bundle.ts`、`VISUAL_LANGUAGE.md`、`CHANGELOG.md`（`[Unreleased]`）、全量门禁与独立只读审查 | `Todo` | 待实施 | 待验证 |

---

## 八、关键技术风险与硬防线

1. **`three@0.188.0` 异步包体红线**：`three/webgpu` 树摇后体积接近 `200 KiB` gzip 量级，故将异步场景核心运行时预算钉死在 `maxSceneRuntimeGzipBytes: 260 KiB`；同时严禁在 `scenes/runtime/` 中无节制整包引入多余 addons。一旦突破 `260 KiB` 立即停止并上报决策，严禁事后修改 [scripts/bundle-budget.json](file:///home/aawei/searcher/scripts/bundle-budget.json) 圆场。
2. **Three.js r188 TSL API 陷阱**：
   - 后处理必须使用 `new THREE.RenderPipeline(renderer)`（非已弃用的 `PostProcessing`）；首帧后每次变更 `outputNode` 或 `outputColorTransform` 须显式设置 `renderPipeline.needsUpdate = true`。
   - Compute Shader 中严禁 JS 变量重赋值（如 `v = v.add(1)`），必须使用 `.toVar()` + `.assign()`、`select()` 或直接写存储缓冲 `.element(i).assign(...)`。
   - 统一使用 `texture(map).sample(uv)`、`varying(node, "vName")`、`TWO_PI`、`fog(color, rangeFogFactor(near, far))`、`setName()`；**严禁** `ShaderMaterial`、`RawShaderMaterial`、`onBeforeCompile`、`glslFn`、`wgslFn`（保证 WebGPU 与 WebGL 2 单套着色源码通用）。
3. **`solar-terms.ts` 拆除依赖防断**：[wallpaper-accent-source.ts](file:///home/aawei/searcher/web/src/components/wallpaper/wallpaper-accent-source.ts#L12) 仍依赖 `solar-terms.ts` 导出的 `hashFnv1a`；M4 删除旧文件前必须先将 `hashFnv1a` 独立迁移至 `web/src/lib/hash.ts` 并确认引用归零。
4. **`check:arch` 规则 7 硬约束**：严禁在 `web/src/design-system/breakpoints.ts` 之外任何文件中编写带 `px` 数字字面量的 `matchMedia(...)`（如 `(max-width: 768px)`）；移动端与动效探测统一使用 `(pointer: coarse)`、`(prefers-reduced-motion: reduce)` 或导入 `breakpoints.ts` 常量。
5. **Headless Playwright SwiftShader 帧率局限性**：CI 与本地无头 Chromium 的 SwiftShader 软件渲染无法代表真实核显/独显/移动 GPU 帧率，也不能验证真机 WebGPU 硬件性能；因此自动化测试专注断言「零控制台/着色器报错、非纯黑画布、降级路径零下载 Three.js、互斥不变量」，而真实 `60fps` 目标、WebGPU 流体效果与 `≥ 8.8 / 10` 美学分须通过 `/design-lab/scenes` 实屏评审双轨把关。
6. **业务硬契约与旧 UI 测试区分**：偏好权限隔离、场景/照片互斥不变量、WCAG 对比度、首包 `312 KiB` 与运行时 `260 KiB` 预算、零下载降级、键盘/Escape、`prefers-reduced-motion` 为不可妥协硬契约；旧 `botanicalScene` 结构测试与 `botanical.test.ts` 在 M3/M4 随新契约同步重构或删除，不为少改旧测试而保留兼容包袱。
7. **工作区 V2 字体基线首包核验**：工作区 V2 视觉风格改动引入了 `@fontsource/fusion-pixel-12px-proportional-sc`（复古掌机统一中英像素字体，unicode-range 切片零首包下载）；M0 执行 `deno task check:bundle` 时须基于 V2 基线确认首包体积零新增，并严防任何字体切片或 Three.js 场景模块泄漏入首包静态依赖图。
