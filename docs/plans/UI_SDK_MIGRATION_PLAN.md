# Searcher 前端迁移计划：shadcn/ui（Base UI）→ ui-sdk

状态：Phase 0–5 已实施，待最终全量 E2E 验收收口（2026-12-03）。规则以
[Visual Language](../design/VISUAL_LANGUAGE.md)
与各业务契约文档为准；本计划中的架构决策已经用户确认：

- **浏览器兼容基线**：同意将 `web/vite.config.ts` 的构建与支持目标从 `chrome110 / edge110 / firefox115 / safari16` 同步提升至原生 Popover API 基线（`chrome114 / edge114 / firefox125 / safari17`）。
- **`Select` 的 `items` 形态**：在 `web/src/components/ui/select.tsx` 过渡期间按需提供兼容归一化，并统一收敛/改写全部 7 处业务调用与单测为 ui-sdk 原生 `{ value, label }[]` 形态，不保留长期历史字典包袱。
- **Agent-Ready 能力（Phase 5）纳入本轮**：同步将 `web/src/components/ui/textarea.tsx` 迁移至 `@ui-sdk/react/textarea`，补齐关键破坏性操作的 `data-agent-confirm` 安全标记及基于 `@ui-sdk/react/agent`（`createAgent`）的集成测试。
- **文档落盘**：计划归档于本文件并在 [README.md](README.md) 登记。

---

## 1. 现状盘点（基于仓库实测）

当前仓库的前端原语分层清晰，为**分阶段、低风险、基于 Facade 层的渐进迁移**提供了良好基础：

| 维度           | 现状事实                                                                                                                      | 涉及路径                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 依赖声明       | `@base-ui/react@1.0.0`、`class-variance-authority@0.7.1`、`clsx`、`tailwind-merge`                                            | `deno.jsonc`                                                                               |
| shadcn 配置    | `style: "base-nova"`, `rsc: false`, `iconLibrary: "lucide"`                                                                   | `web/components.json`                                                                      |
| 原语封装层     | `web/src/components/ui/` 共 **18 个文件**直接导入 `@base-ui/react/*`；另有 9 个纯原生/基础设施文件不依赖 Base UI              | `web/src/components/ui/`                                                                   |
| 业务层直连例外 | 全仓仅 **1 处**在 `components/ui/` 外直接导入 `@base-ui/react`（仅类型导入，但消费多个 Base UI 专属 prop）                    | `web/src/features/documents/DocumentModeSwitch.tsx:3`                                      |
| 业务消费规模   | 共 **86 个文件、263 处**导入 `components/ui/*`                                                                                | `web/src/app/`、`web/src/features/`、`web/src/components/searcher/`、`web/src/design-lab/` |
| 视觉样式层     | 自有 47 KB 原语样式表 + 88 KB Design Tokens，已完全接管全部视觉表现（未依赖 shadcn 默认 Tailwind 样式）                       | `web/src/components/ui/primitives.css`、`web/src/design-system/tokens.css`                 |
| 构建与分包     | Vite 8 + Rolldown 按 `@base-ui/react`（含 `/select/` 独立分包）划分 `ui-select-vendor` 与 `ui-vendor`                         | `web/vite.config.ts:203-215`                                                               |
| 质量门禁       | UI Guard（校验未定义 CSS 变量）、Bundle Budget（体积上限）、Agents Guard（文档互链）、Deno + `happy-dom` 单测、Playwright E2E | `scripts/ui-guard/ownership.ts`、`scripts/bundle-budget.json`                              |

### 1.1 组件清点与分类

#### A. 直接依赖 `@base-ui/react` 的 18 个原语文件 + `textarea.tsx`（必迁）

| 迁移批次                      | 原语文件                 | 当前依赖                    | 业务消费者数（约）             | 核心定制与耦合点                                                                                                             |
| ----------------------------- | ------------------------ | --------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| **Phase 1（基础控件）**       | `badge.tsx`              | `use-render`, `merge-props` | 3                              | 仅用于 `render` prop 多态渲染，无交互状态                                                                                    |
| Phase 1                       | `separator.tsx`          | `separator`                 | 多处                           | `orientation` + `data-orientation`                                                                                           |
| Phase 1                       | `button.tsx`             | `button`                    | 高频                           | `cva` 7 种 variant / 3 种 size；大量 `render={<Link ... />}`                                                                 |
| Phase 1                       | `input.tsx`              | `input`                     | 高频                           | 强制 `placeholder` 契约、`variant="search"`                                                                                  |
| Phase 1                       | `textarea.tsx`           | 原生 `<textarea>`           | 多处                           | 保留强制 `placeholder` 契约，迁至 `@ui-sdk/react/textarea` 以支持 `createAgent`                                              |
| Phase 1                       | `checkbox.tsx`           | `checkbox`                  | 2                              | Base UI 专属 `nativeButton` + `render={<button />}`，`onCheckedChange`                                                       |
| Phase 1                       | `switch.tsx`             | `switch`                    | 10                             | `size="sm" \| "default"`，`nativeButton`，`onCheckedChange`                                                                  |
| Phase 1                       | `radio-group.tsx`        | `radio`, `radio-group`      | 15                             | 4 种视觉变体：`default` / `rows` / `swatch` / `segmented`                                                                    |
| Phase 1                       | `tabs.tsx`               | `tabs`                      | 3                              | `orientation`、`variant="default" \| "line"`、CSS 依赖 `[data-active]`                                                       |
| Phase 1                       | `slider.tsx`             | `slider`                    | 3（含 `SettingsPresetSlider`） | 标量/数组 `value`、`onValueCommitted`、`getAriaValueText`、SSR 单测断言 `<input type="range">`                               |
| **Phase 2（轻量浮层与模态）** | `tooltip.tsx`            | `tooltip`                   | 17                             | `TooltipProvider`（`delay=400`/`timeout=400`）、拦截 `isRecentEscape()` 时调用 `details.cancel()`                            |
| Phase 2                       | `popover.tsx`            | `popover`                   | 5（含 `AppearancePicker`）     | `side`/`sideOffset`/`align`/`alignOffset`/`collisionPadding`、`[data-popup-open]`                                            |
| Phase 2                       | `dialog.tsx`             | `dialog`                    | 高频                           | `surface="grouped"`、`size`、`placement`、`scrollable`、`initialFocus`/`finalFocus`（17+ 处）                                |
| Phase 2                       | `alert-dialog.tsx`       | `alert-dialog`              | 高频                           | `AlertDialogAction` 承载异步确认、`finalFocus`、E2E 选择器 `[data-slot="alert-dialog-action"]`                               |
| Phase 2                       | `sheet.tsx`              | `dialog`                    | 1（`ConversationSidebar`）     | `escapeLayer` 开关、退场期间不遮挡 Dock                                                                                      |
| **Phase 3（高复杂交互浮层）** | `select.tsx`             | `select`                    | 7 + 单测                       | 传入对象字典 `items={{ k: v }}`、`--anchor-width`、`SelectGroup`/`SelectGroupLabel`、`alignItemWithTrigger`                  |
| Phase 3                       | `dropdown-menu.tsx`      | `menu`                      | 高频                           | `Sub` 子菜单、`RadioGroup`/`RadioItem`、`closeOnClick`（含 `false`）、菜单内嵌 `Tooltip`、`[data-popup-open]`                |
| Phase 3                       | `context-menu.tsx`       | `context-menu`              | 6 + `PaneResizeHandle`         | 触屏长按防误触检查 `data-popup-open`、`RadioGroup`/`RadioItem`、与 `@dnd-kit` 共存、E2E `[data-slot="context-menu-content"]` |
| Phase 3（业务例外）           | `DocumentModeSwitch.tsx` | `menu`（类型）              | 1                              | `modal={false}` + `openOnHover` + `delay`/`closeDelay` + `finalFocus={(closeType) => ...}` 保留富文本选区                    |

#### B. 无需替换底层库的文件（保留）

- **纯语义/原生组件**：`breadcrumb.tsx`、`card.tsx`、`table.tsx`、`native-select.tsx`（保持不动）。
- **底层基础设施**：
  - `escape-layer-stack.tsx`：继续作为全局 Escape 仲裁器（协调 `host` / `window-overlay` / `overlay` / `tooltip`），在 Phase 0 实测验证与 ui-sdk 原生 Top Layer 的事件时序。
  - `window-overlay.tsx`：窗口内局部模态层（非 viewport 级），继续保留，需验证其内部触发 ui-sdk Top Layer 弹层时的焦点与 `inert` 边界。
  - `focus-recovery.ts`、`presence.ts`：无 Base UI 依赖，保留。

---

## 2. 架构设计原则与核心技术差异

### 2.1 总体策略：Facade-First + 短期共存 + 分批合入

1. **保持 `web/src/components/ui/*` 作为唯一原语出口**：在过渡期内允许 `@base-ui/react` 与 `@ui-sdk/react` 共存于 `deno.jsonc`，按风险从低到高逐批替换底层实现，每完成一个 Phase 即可独立构建、验证、合入。
2. **严格遵循 ui-sdk 使用规范**：
   - 所有组件从子入口按需导入（如 `@ui-sdk/react/select`），严禁从包根导入或导入 `@ui-sdk/core/internal/*`。
   - 统一通过 `render` prop 变更渲染元素，严禁引入 `as` prop；确保所有被传入 `render` 的自定义组件（如 `Button`、React Router `Link`）正确转发 props 与 `ref`。
   - **不引入 `@ui-sdk/core/web.css`**：Searcher 已有完备的 `tokens.css` 与 `primitives.css` 视觉体系，引入 `web.css` 会与自有伪元素图标（`::before`/`::after`）、毛玻璃材质、高对比度模式产生冲突。但**必须**在 `web/src/design-system/tokens.css` 最顶部（`@import "tailwindcss";` 之前）声明 `@layer ui-sdk;`，确保 `@ui-sdk/core` 注入的行为 CSS 优先级低于应用样式。

### 2.2 六大高风险架构差异与对策

#### 差异 1：Top Layer 渲染模型与浏览器兼容基线（最高优先级）

- **现状**：Base UI 通过 `Portal` + `Positioner`（依赖 `--elevation-menu` / `--elevation-modal` / `--elevation-tooltip` 等 `z-index`）实现弹层；`web/vite.config.ts:118` 当前构建目标为 `["chrome110", "edge110", "firefox115", "safari16"]`。
- **变化**：ui-sdk 的 `Dialog`、`Drawer`、`Popover`、`Select`、`Menu`、`Tooltip` 均基于浏览器原生 Top Layer（`showPopover()` / `hidePopover()`），无需 `Portal` 与 `Positioner` 包装元素。
- **对策**：
  1. **提升浏览器构建目标**：同步将 `web/vite.config.ts` 的 `build.target` 升级至 `["chrome114", "edge114", "firefox125", "safari17"]`（与原生 Popover API 基线对齐）。
  2. **Positioner 样式迁移**：`primitives.css` 中针对 `[data-slot="dropdown-menu-positioner"]`、`[data-slot="select-positioner"]`、`.context-menu-positioner`、`[data-slot="popover-positioner"]`、`.tooltip-positioner` 的样式迁移至内容层本身；`z-index: var(--elevation-*)` 在 Top Layer 内失效，改为依赖打开顺序与 Top Layer 栈管理。
  3. **嵌套浮层验证**：重点验证 `EngineSelector`（菜单内嵌 `Tooltip`）、`Dialog` 内嵌 `Select`/`Popover`、`WindowOverlay`（普通 DOM 层）内打开 `DropdownMenu`/`Dialog` 时的视觉层叠与 `inert` 互操作。

#### 差异 2：DOM 状态属性与 `data-slot` 映射

全仓 CSS、TSX 与 E2E 对 Base UI 输出的 `data-*` 属性存在强依赖，必须在 Phase 0 依据实测 DOM 核对下表并统一映射：

| Base UI 属性/选择器                                                             | 出现位置                                                                                                  | ui-sdk 对齐预期（Phase 0 实测确认）                                                                                                                                                                                       |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[data-popup-open]`（触发器）                                                   | `context-menu.tsx:38`、`web/src/app/settings.css:417,422`、`web/src/components/searcher/semantic.css:666` | 触发器一般为 `[data-open]` 或 `[aria-expanded="true"]`                                                                                                                                                                    |
| `[data-active]`（Tabs 选中项）                                                  | `primitives.css` 多处 `[data-slot="tabs-trigger"][data-active]`                                           | 核对是 `[data-selected]` 还是 `[aria-selected="true"]`                                                                                                                                                                    |
| `[data-unchecked]`（Menu Radio 指示器）                                         | `primitives.css:806`                                                                                      | 改为 `:not([data-checked])` 或对应 indicator 状态                                                                                                                                                                         |
| `[data-starting-style]` / `[data-ending-style]`                                 | `primitives.css` 全部弹层动画、`web/e2e/ui-feedback.test.ts:1313`                                         | ui-sdk 同样提供 `data-starting-style` / `data-ending-style`，需实测动画卸载时机                                                                                                                                           |
| `[data-highlighted]` / `[data-selected]` / `[data-checked]` / `[data-disabled]` | `primitives.css`、`semantic.css`、`web/e2e/helpers/menu.ts:5`、`select.test.tsx:158`                      | 核对各组件实际输出的属性名                                                                                                                                                                                                |
| `data-slot` 约定                                                                | `primitives.css`、E2E（`alert-dialog-action`、`context-menu-content`、`alert-dialog-content`）            | ui-sdk 原生输出 `<component>-<part>`；若与本仓现有 `data-slot` 不一致（如 `alert-dialog-overlay` vs `alert-dialog-backdrop`、`tabs-trigger` vs `tabs-tab`），统一在 `components/ui/*` 封装层显式透传或同步更新 CSS 与 E2E |

#### 差异 3：`EscapeLayerStack` 协作与关闭拦截

- **现状**：7 个弹层原语通过 `useEscapeLayerForOpenState` 注册到 `EscapeLayerStack`，保证 `Escape` 每次只关闭最顶层（`tooltip > overlay / window-overlay > host`），并且 `Tooltip` 在 `stack?.isRecentEscape()` 窗口（600ms）内通过 `details.cancel()` 阻止焦点回落重新弹出 Tooltip。
- **对策**：
  - 核实 ui-sdk `onOpenChange(open, details)` 的 `details.reason` 枚举值（如 `"escape-key"`、`"outside-press"`、focus/hover 触发原因）及 `details.cancel()` 是否同步生效。
  - 在 Phase 0 PoC 中实测：**`WindowOverlay`（侧栏抽屉）内打开 ui-sdk `DropdownMenu` / `Select` 时按一次 `Escape`**，确认不会同时关闭菜单和侧栏；关闭菜单后焦点回到带 `Tooltip` 的触发器时，不会立即弹出 Tooltip 截获下一次 `Escape`。

#### 差异 4：Base UI 专属 Prop 与高耦合消费者适配

1. **`Select` 的 `items` 对象字典**：当前 7 处业务组件及 `select.test.tsx:88` 使用 `items={{ bing: "Bing", google: "Google" }}`。
   - **对策**：Phase 3 迁移 `select.tsx` 时将全部 7 处业务调用与 `select.test.tsx` 统一改写为 ui-sdk 原生的 `{ value, label }[]` 数组形态，消除历史对象字典形态。
2. **`Dialog` / `AlertDialog` 的 `initialFocus` 与 `finalFocus`**：共 17+ 处业务调用，涵盖 `RefObject`、`false` 和回调函数 `(closeType) => HTMLElement | boolean`。
   - **对策**：在 `dialog.tsx` / `alert-dialog.tsx` 封装层做类型转换（如将 `false` 映射为 `"none"`，将 `RefObject` 转为 `() => ref.current`），确保 `CommandPalette`、`LibraryPopup`、Admin 弹窗、密码修改弹窗焦点管理 100% 保持原契约。
3. **`AlertDialogAction` 的异步确认行为**：ui-sdk 推荐 `<AlertDialogClose value="confirm">`；但 Searcher 多处删除确认按钮在异步请求期间处于 `disabled` / pending 状态，请求完成后由父级受控关闭。
   - **对策**：核实 `AlertDialogClose value="confirm"` 在受控 `open` 或 `onOpenChange` 中调用 `details.cancel()` 时的行为；异步场景在 pending 期间阻止关闭，同步确认场景直接使用 `AlertDialogClose value="confirm"`，并统一支持 `data-agent-confirm`。
4. **`DocumentModeSwitch.tsx` 的 hover 触发 + 非模态 + 选区焦点保持**：
   - 该文件同时依赖 `modal={false}`、`openOnHover`、`delay={60}`、`closeDelay={140}`、`finalFocus={(closeType) => ...}` 和 `closeOnClick`。
   - **对策**：Phase 0 先核查 `@ui-sdk/react/menu` 是否原生支持 hover 打开与非模态；若不支持，在 `DocumentModeSwitch.tsx` 内以受控 `open` + 轻量 hover 定时器（60ms/140ms）包装 `DropdownMenu`，并复用 `finalFocus` 逻辑保留 ProseMirror 选区。
5. **`DropdownMenuItem` / `ContextMenuRadioItem` 的 `closeOnClick`**：
   - 全仓多处显式传入 `closeOnClick`，且 `web/src/components/searcher/EngineSelector.tsx:236` 依赖 `closeOnClick={false}`（点击“重新检测”时菜单不关闭）。
   - **对策**：核实 ui-sdk `Menu` 的 `MenuItem` / `MenuRadioItem` 选中后默认关闭规则及阻止关闭方式（如 `details.cancel()` 或对应 prop），在 `dropdown-menu.tsx` / `context-menu.tsx` 封装统一能力。
6. **`Slider` 的 SSR 契约与 `onValueCommitted`**：
   - `slider.test.tsx` 断言 `renderToString` 输出 `<input type="range" aria-label="..." aria-valuenow="...">`；`SettingsPresetSlider.tsx:120` 依赖 `onValueCommitted` 与 `getAriaValueText`。
   - **对策**：Phase 0 核查 `@ui-sdk/react/slider` 的 DOM 结构与事件名，同步调整 `slider.tsx` 适配层与单测断言（保护可访问性契约而非绑定 Base UI 内部 DOM 实现）。

#### 差异 5：Deno + `happy-dom` 单测环境适配

- 本仓单测运行于 `Deno.test` + `happy-dom`（非 Vitest + jsdom）。ui-sdk 的弹层与动效依赖浏览器 Popover API 与 Web Animations API。
- **对策**：新建共享测试夹具 `web/src/components/ui/test-dom.ts`，统一封装 `happy-dom` 挂载与 ui-sdk 所需 stubs：
  - `HTMLElement.prototype.showPopover` / `hidePopover`
  - `Element.prototype.getAnimations`、`scrollIntoView`、`checkVisibility`、`getClientRects`
  - `document.elementFromPoint` / `elementsFromPoint`、`ResizeObserver`
  - 注入 `[popover] { display: block !important }`
  - 开启 `globalThis.__UI_SDK_STRICT__ = true` 让开发期警告直接暴露为测试失败。

#### 差异 6：构建分包、Bundle 预算与 UI Guard 同步

- `web/vite.config.ts:203-215`：将 `@base-ui/react` 匹配规则迁移为 `@ui-sdk/core` 与 `@ui-sdk/react`（评估是否仍拆分 `ui-select-vendor`，并通过 `deno task check:bundle` 验证不突破 `scripts/bundle-budget.json` 阈值）。
- `scripts/ui-guard/ownership.ts:68-74`：更新 `RUNTIME_CSS_VARIABLE_REGISTRY` 中 `--transform-origin`、`--available-height`、`--anchor-width` 的归属注释；如使用 ui-sdk 新增的运行态 CSS 变量，须同步登记，否则 `deno task check:ui` 会报 `undefined-css-token`。

---

## 3. 分阶段实施路线图

### Phase 0：依赖接入、API 实测核验与高风险 PoC（预估 1–2 天）

**目标**：消除所有 API 未知数与架构风险，不改动业务功能。

1. **安装与构建冒烟**
   - 在 `deno.jsonc` 的 `imports` 中加入 `@ui-sdk/core` 与 `@ui-sdk/react`（锁定精确版本，暂保留 `@base-ui/react` 以便渐进迁移）。
   - 将 `web/vite.config.ts` 的 `build.target` 升级为 `["chrome114", "edge114", "firefox125", "safari17"]`。
   - 执行 `deno install`、`deno task build`，确认 Deno `npm:` specifier + Vite 8 + Rolldown + React 19 能正常解析 `@ui-sdk/react/<component>` 子路径导出。
2. **精读安装版文档并产出《API 核对表》**
   - 阅读 `node_modules/@ui-sdk/react/docs/llms.txt` 及对应 18 个组件文档（`docs/components/*.md`）与 `.d.ts`，逐项确认以下**待验证项**：
     - [ ] `ContextMenu` 是否独立入口还是整合在 `@ui-sdk/react/menu`（右键触发方式）？
     - [ ] `Menu` 是否支持 `Submenu`、`RadioGroup`/`RadioItem`、`openOnHover`、非模态、阻止点击关闭？
     - [ ] `Dialog` / `Drawer` / `AlertDialog` 的 `initialFocus`、`finalFocus`、`modal`、`keepMounted` 精确签名？
     - [ ] `Tooltip` 是否有共享延迟容器（替代 `TooltipProvider`）以及 `onOpenChange` 的 `details.reason` 枚举？
     - [ ] `Checkbox` / `Switch` / `Radio` / `Tabs` / `Select` / `Slider` / `Textarea` 的精确事件签名、`data-*` 状态属性名与默认 `data-slot` 值？
3. **全局基础设施准备**
   - 在 `web/src/design-system/tokens.css` 顶部添加 `@layer ui-sdk;`（位于 `@import "tailwindcss";` 之前）。
   - 创建 `web/src/components/ui/test-dom.ts`（`happy-dom` + Popover/Animation stubs + `__UI_SDK_STRICT__ = true`）。
4. **双项关键 PoC 验证**
   - **PoC A**：`EscapeLayerStack` + `WindowOverlay` + ui-sdk `Dialog` / `Select` / `Tooltip` 嵌套按 Escape，验证层级顺序与 `isRecentEscape()` 抑制逻辑。
   - **PoC B**：`DocumentModeSwitch` 的 hover 触发 + 选区保持方案原型验证。

**Phase 0 退出标准**：构建通过、`API 核对表` 全部项已核实、PoC A/B 方案拍板无阻塞。

---

### Phase 1：基础与表单控件迁移（10 个原语，低风险，预估 2 天）

**迁移顺序与要点**：

1. `badge.tsx`：用轻量自研 `render` prop 合并 helper 替换 `@base-ui/react/use-render` + `merge-props`。
2. `separator.tsx`：迁移至 `@ui-sdk/react/separator`，核对 `data-orientation`。
3. `button.tsx`：迁移至 `@ui-sdk/react/button`，保留 `buttonVariants`（`cva`）及全部 7 种 variant / 3 种 size；重点回归全仓 `render={<Link ... />}` 路由跳转与 `disabled` / `[data-disabled]` 样式。
4. `input.tsx` & `textarea.tsx`：分别迁移至 `@ui-sdk/react/input` 与 `@ui-sdk/react/textarea`，保留 `placeholder: string` 必填契约与 `input` 的 `variant="search"`。
5. `checkbox.tsx` & `switch.tsx`：迁移至 `@ui-sdk/react/checkbox` 与 `@ui-sdk/react/switch`；移除 `nativeButton`；统一或兼容 `onCheckedChange` 回调签名；核对 `primitives.css` 中 `[data-checked]`、`[data-disabled]` 与触控热区 `::after`。
6. `radio-group.tsx`：迁移至 `@ui-sdk/react/radio`，保留 `default` / `rows` / `swatch` / `segmented` 四种变体与 `semantic.css` 中 `.theme-choice[data-checked]` / `.botanical-choice[data-checked]` / `.appearance-picker-wallpaper-item[data-checked]` 样式。
7. `tabs.tsx`：迁移至 `@ui-sdk/react/tabs`，同步更新 `primitives.css` 中 `[data-slot="tabs-trigger"][data-active]` 为 ui-sdk 实际选中态属性，回归 `TrashPage`、`SaveToNoteDialog`、`DesignLab`。
8. `slider.tsx`：迁移至 `@ui-sdk/react/slider`，适配标量/数组 `value`、`onValueCommitted`、`getAriaValueText` 与多 thumb `aria-label`；更新并运行 `slider.test.tsx` 与 `SettingsPresetSlider.test.tsx`。

**Phase 1 验收**：

- 聚焦单测：`deno test -A web/src/components/ui/slider.test.tsx web/src/components/searcher/SettingsPresetSlider.test.tsx web/src/components/searcher/semantic.test.tsx`
- 构建与门禁：`deno task build && deno task check:ui`
- 视觉自检：在 `/design-lab`、`/settings`、`/trash` 检查全部基础控件的 hover / focus-visible / checked / disabled / dark / 高对比度状态。

---

### Phase 2：轻量浮层与对话框迁移（5 个原语，中风险，预估 2–3 天）

**迁移顺序与要点**：

1. `tooltip.tsx`：
   - 迁移至 `@ui-sdk/react/tooltip`；适配 `TooltipProvider`（保留导出以兼容 `App.tsx` 与 `AskNoModelsWorkspace.test.tsx`）。
   - 接入 `EscapeLayerStack` 与 `isRecentEscape()` 拦截逻辑；验证禁用按钮上的 Tooltip 与入/退场动画；清理 `primitives.css` 中 `.tooltip-positioner`。
2. `popover.tsx`：
   - 迁移至 `@ui-sdk/react/popover`；移除 `PopoverPortal` / `PopoverPositioner` 内部嵌套。
   - 同步更新 `semantic.css:666` 中 `.appearance-picker-trigger[data-popup-open]`。
   - 重点回归：`AppearancePicker`、`NoteMentionPicker`、`SearcherComposer`、`AdminAuditView`。
3. `dialog.tsx`：
   - 迁移至 `@ui-sdk/react/dialog`；保留 `surface="grouped"`、`size`、`placement`（`center` / `top` / `anchored`）、`scrollable` 等自定义属性与 Top Layer 定位样式。
   - 实现 `initialFocus` / `finalFocus` 兼容转换器，回归 `CommandPalette`、`LibraryPopup`（含 `data-anchored` 偏移样式）、`AdminUserDialogs`、`AdminAuditView`、`SecurityPasswordSection`、`AvatarCropDialog`、`ConflictDialog`。
4. `alert-dialog.tsx`：
   - 迁移至 `@ui-sdk/react/alert-dialog`；保证点击遮罩不误关闭、Esc 行为符合预期、保留 `[data-slot="alert-dialog-content"]` 与 `[data-slot="alert-dialog-action"]`（E2E 强依赖）。
   - 妥善处理同步确认与异步 pending 确认，支持透传 `data-agent-confirm`。
5. `sheet.tsx`：
   - 基于 `@ui-sdk/react/drawer`（首选）或 `@ui-sdk/react/dialog` 重写，保留 `escapeLayer` 控制。
   - 回归移动端 `ConversationSidebar` 抽屉开关、焦点回归与退场动画期间 Dock 可立即点击（不阻塞）。

**Phase 2 验收**：

- 聚焦单测：`deno test -A web/src/components/ui/escape-layer-stack.test.ts web/src/features/ask/AskNoModelsWorkspace.test.tsx web/src/features/ask/NoteMentionPicker.test.tsx web/src/features/ask/SaveToNoteDialog.test.tsx web/src/features/documents/EditorAiAssist.test.tsx`
- 构建与门禁：`deno task build && deno task check:ui`
- 代表性 E2E（首轮限时 `--timeout 5000`）：
  - `NODE_ENV=test E2E_TIMEOUT_MS=5000 deno test -A --no-check web/e2e/ui-feedback.test.ts`
  - `NODE_ENV=test E2E_TIMEOUT_MS=5000 deno test -A --no-check web/e2e/dock.test.ts`

---

### Phase 3：高复杂交互浮层迁移（3 个原语 + 1 个业务组件，高风险，预估 2–3 天）

**迁移顺序与要点**：

1. `select.tsx`：
   - 迁移至 `@ui-sdk/react/select`；将全部 7 处业务调用及 `select.test.tsx` 统一改写为 `{ value, label }[]` 形态；迁移 `--anchor-width` / `--available-height` 宽高约束到 `SelectContent`；移除 Base UI 专属 `alignItemWithTrigger`；保持 `SelectGroup` / `SelectGroupLabel` / `SelectSeparator` 及选中勾选指示器布局稳定。
   - 更新并验证 `select.test.tsx`（使用 `test-dom.ts`）。
2. `dropdown-menu.tsx`：
   - 迁移至 `@ui-sdk/react/menu`；对齐 `Group`、`Label`、`Separator`、`RadioGroup`/`RadioItem`、`Sub`/`SubTrigger`/`SubContent`；实现 `closeOnClick` 契约（重点验证 `EngineSelector.tsx:236` 的 `closeOnClick={false}` 及菜单项内嵌 `Tooltip`）。
   - 更新 `settings.css:417,422` 中的 `[data-popup-open]` 与 `primitives.css:806` 中的 `[data-unchecked]`。
   - 校验 `web/e2e/helpers/menu.ts:5` 中 `[role="menuitem"][data-highlighted]` 选择器是否匹配。
3. `context-menu.tsx`：
   - 按 Phase 0 核实结果基于 `@ui-sdk/react/menu`（或对应右键菜单入口）重写；更新第 38 行触屏长按防误触检测属性（替换 `data-popup-open`）；保持 `data-slot="context-menu-content"` 以满足 `apps-pinning.test.ts` 与 `launcher.test.ts` E2E 契约。
   - 重点回归：应用桌面右键/长按菜单与 `@dnd-kit` 拖拽共存、笔记树右键菜单、`PaneResizeHandle` 右键宽度切换菜单。
4. `DocumentModeSwitch.tsx`：
   - 移除 `import type { DropdownMenu as DropdownMenuRoot } from "@base-ui/react/menu"`，按 Phase 0 PoC B 落地 hover 触发 + 视图切换 + ProseMirror 选区焦点保持。

**Phase 3 验收**：

- 聚焦单测：`deno test -A web/src/components/ui/select.test.tsx web/src/components/searcher/selectors.test.tsx`
- 构建与门禁：`deno task build && deno task check:ui`
- 代表性 E2E（首轮限时 `--timeout 5000`）：
  - `NODE_ENV=test E2E_TIMEOUT_MS=5000 deno test -A --no-check web/e2e/launcher.test.ts`
  - `NODE_ENV=test E2E_TIMEOUT_MS=5000 deno test -A --no-check web/e2e/apps-pinning.test.ts`
  - `deno task test:documents --timeout 5000`

---

### Phase 4：去依赖清理、构建优化与文档收口（预估 1 天）

1. **彻底移除 Base UI 与 shadcn 残留**
   - 从 `deno.jsonc` 移除 `@base-ui/react`，执行 `deno install` 更新 `deno.lock`。
   - 全仓排查 `grep -rn "@base-ui" web/ src/ scripts/`，确认 0 命中。
   - 删除 `web/components.json`。
   - 评估 `class-variance-authority`：仅用于 `button.tsx`，可保留或替换为简单映射表顺带清依赖。
2. **更新构建分包与 UI Guard**
   - 更新 `web/vite.config.ts:203-215` 的 `vendor-groups`：将 `@base-ui/react` 替换为 `@ui-sdk/core` / `@ui-sdk/react`（按实测 chunk 分布决定是否保留 `ui-select-vendor` 懒加载边界）。
   - 更新 `scripts/ui-guard/ownership.ts:68-74` 中运行时 CSS 变量的注释与登记表。
3. **清理无用兼容代码与注释**
   - 按 `ui-sdk` 规范检查全部 diff 注释，删除冗余说明与临时过渡层。
4. **同步文档与变更日志**
   - 更新 `AGENTS.md`、`docs/frontend.md`、`docs/design/VISUAL_LANGUAGE.md` 中关于 shadcn/ui / Base UI 的描述为 ui-sdk。
   - 在 `CHANGELOG.md` 的 `## [Unreleased]` 下记录底层 UI 原语迁移与浏览器基线变更。

---

### Phase 5：Agent-Ready 能力补齐与测试（本轮纳入，预估 1–2 天）

1. **控件命名与安全标记审计**
   - 确保所有交互控件（含已迁移的 `Textarea`、表单控件、开关、滑块、对话框与菜单触发器）均具备清晰且同域唯一的可访问名称（`aria-label` 或对应 Label part），装饰性图标与辅助容器正确标注 `aria-hidden="true"`。
   - 为破坏性/不可逆操作确认按钮补齐 `data-agent-confirm="<面向用户的明确后果说明>"`（覆盖：删除用户/账号、清空或永久删除回收站条目、覆盖恢复备份、删除笔记/笔记本/应用/AI Provider/历史对话、重置会话或密码等）。
   - 为 API Key、密码等敏感输入核验 `data-agent-secret`，为敏感只读凭证区域按需标注 `data-agent-hidden`。
2. **补充 Agent 集成单测（`@ui-sdk/react/agent`）**
   - 基于 `test-dom.ts` 为核心交互界面（如设置表单/控件组、外观选择器、危险操作 `AlertDialog`、对话/笔记关键对话框）编写 `createAgent` 单测：
     - 断言 `agent.snapshot()` 中无匿名组件且关键控件均可检索；
     - 断言关键动作可通过 `agent.act({ steps })` 执行并同步到应用状态与 DOM；
     - 断言带 `data-agent-confirm` 的破坏性动作在 `allow` 返回 `false` 时被拒绝且关闭弹窗，在 `allow` 返回 `true` 时正常执行。
3. **WebMCP 桥接预留（非本轮必做）**
   - 保持应用状态流经 `onValueChange` / `onOpenChange` 回调而非纯 DOM 监听，为后续按需启用 `registerTools(agent, { allow })` 或接入内置 AI 工作台留好接口边界。

---

## 4. 全量验收门禁清单

全部 Phase 完成后，须按以下顺序完成最终验收（遵循 [测试文档](../testing.md) 与 [UI 验收清单](../design/UI_CHECKLIST.md)）：

| 门禁类别                   | 执行命令 / 方式                                                                                          | 验收标准                                                                                                                                                                                            |
| -------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 单元与契约测试             | `deno task test`                                                                                         | 全部后端与前端单测（含 `__UI_SDK_STRICT__ = true` 与 Phase 5 `createAgent` 测试）100% 通过                                                                                                          |
| UI 静态门禁                | `deno task check:ui`                                                                                     | 无未定义 CSS 变量、无原生 `confirm()`、无裸控件违规                                                                                                                                                 |
| 构建与体积门禁             | `deno task check:bundle`                                                                                 | 生产构建成功，且首屏/入口/共享 chunk 满足 `scripts/bundle-budget.json`                                                                                                                              |
| 指南与文档校验             | `deno task check:agents`                                                                                 | 路径、task、文档互链全部有效                                                                                                                                                                        |
| 完整浏览器 E2E             | `deno task test:e2e:full`（首轮摸底可 `--parallel --no-fail-fast --timeout 5000`，验收不带 `--timeout`） | 全量 E2E 通过，特别关注 `ui-feedback`、`launcher`、`apps-pinning`、`dock`、`workspace`、`documents`、`routing`                                                                                      |
| 真实浏览器视觉与无障碍验收 | 手工 + 截图核查（按 `UI_CHECKLIST.md`）                                                                  | ① 亮/暗/高对比度 + 毛玻璃层叠下文本 ≥ 4.5:1、控件边界/焦点环/选中态 ≥ 3:1；② 仅键盘 `Tab` / `Escape` / 方向键走通首页、命令面板、设置、笔记、AI 问答、管理后台；③ 移动端 320px 抽屉与触屏长按无回归 |

---

## 5. 回滚与风险控制

- **按 Phase 独立分支 / PR 交付**：Phase 0 → 1 → 2 → 3 → 4 → 5 拆分为独立可合入提交；在 Phase 4 之前保留 `@base-ui/react`，任意单原语在 E2E 中发现严重缺陷时可局部回退该文件，不阻断整体进度。
- **严禁为过测试弱化验收契约**：E2E 失败必须先按 `Call log` 归因（Top Layer 行为差异、焦点回归 bug、还是旧的 Base UI 专属 DOM 选择器过时），仅允许调整确实依赖 Base UI 内部实现细节的选择器（如 `data-popup-open`）。
