# AI 会话体验与生图流全面改造方案（一、二阶段合一 · 二轮代码级审核定稿）

状态：已完成二轮源码级审核并补齐全部 P0/P1/P2 阻断修正，待确认 4 项关键架构决策后按 M1 → M6 逐步实施（暂未改动业务代码）。

> **调整与移出显式确认（计划保真硬门禁）**：
> 1. **移出前台「任务」概念与 `TaskTray` 弹窗**：保留后端 `ai_tasks` 异步执行引擎、幂等 `requestKey`、断线恢复、临时对话清理与共享额度账本，但彻底移除前端独立「任务」入口与弹窗；进行中状态全部回流至**会话消息流实时占位 + 侧栏会话呼吸点**。同时**保留 3 个轻量安全兜底承接位**：会话内 `image-unknown` 只读核实卡（严禁显示「重试」防重复扣费）、当前会话顶部仅在存在 `unknown` / 启动前失败（含一键找回原问题）时出现的轻量 `StatusBanner`，以及工作区顶部仅在存在 `state.controls`（`redacted` 脱敏运行中任务）时出现的停止条。
> 2. **移出「即时生成 / 后台生成」双模式切换（`SendMode`）与前台排队续问（`inQueue`）**：对正式历史对话统一为单一无缝流式体验，切走/刷新自动后台续跑；对首页 `inline`、文档辅助 `editor` 与临时对话保留断连即取消（见 §2 P0-2）。同对话运行中发送区统一只显示「停止生成」，**前台移出「加入队列（`inQueue`）」入口**（后端 `predecessorId` 能力保留兼容）。
> 3. **移出图库 5 字段后台筛选表单与侧栏/空间 32 条硬分页（`ConversationPager`）**：图库改为按日时间线 + 极简单行搜索（支持提示词与对话标题）；侧栏与空间页面（覆盖 `ConversationSidebar`、`SpaceNavigator`、`SpaceHome` 三处）下线 `ConversationPager`，改为自然滚动增量展开，历史分类与筛选收进搜索框旁轻量弹层。
> 4. **移出个人路径残留的免责勾选、多步预览确认与弹窗套娃**：保留后端权限隔离（统一 404）、共享配额、跨服务商转发意图校验、全文分析 `previewId` 预检契约、记忆隐藏冲突（`unavailable`）静默预检与破坏性操作撤销/安全提示（见 §2 P0-6、P1-5）。

---

## 一、核心原则与不可妥协的硬契约

- **零数据库迁移**：复用现有 `ai_messages(parts_json, status, task_id)`、`ai_images(user_id, created_at, id)` 索引、`ai_tasks` 与 `ai_research` 表，无需修改 `src/db/schema.ts` / `ai-*-schema.ts` 或生成新的 `drizzle/` 迁移。
- **权限与安全底线**：资源 owner 仅取当前会话用户；无权访问与不存在统一返回 404；共享额度与个人 API Key 记账严格隔离；幂等 `requestKey`、恢复备份不重放收费、文档 `snippet` 脱敏与临时对话租约清理逻辑完整保留。
- **防资损与状态闭环底线**：`status === "unknown"` 任务绝不允许显示「重试」导致重复计费；`redacted` 脱敏运行中任务必须保持可停止；启动前/后台失败必须保留失败原因与原问题找回出口。
- **UI 与无障碍底线**：覆盖 `standard / pebble / vivid / retro` 四套视觉风格 × 浅/深模式与高对比度；遵守键盘导航与 Escape 层栈、`prefers-reduced-motion`；移动端 `@media (pointer: coarse)` 保留 44px 触控热区（严守 `check:ui` 规则，使用 `var(--row-min-height)` 或 `::after` 扩热区，不在 `min-height/height` 中直接写 `var(--touch-hit-size)`），桌面端恢复紧凑统一 `--control-height`。
- **测试升级边界**：所有安全、权限、账本、幂等、脱敏与崩溃恢复测试作为业务硬契约必须保持通过；锁定旧 UI 结构（如 `TaskTray` 弹窗、`reviewing` 禁发、`SendMode` 下箭头、5 字段图库表单、`ConversationPager`）的前端单测与 E2E 用例随新设计同步重写，绝不为少改旧测试而妥协体验。

---

## 二、代码级方案审核发现与修正汇总

对照现网源码完成一、二轮逐项核查后，汇总 **6 项 P0 阻断缺陷** 与 **5 项 P1 高风险**，所有修正已并入 §4 详细设计（同时修正初版中关于 `meta` 未回传 `taskId` 的事实偏差）：

| 级别 | 涉及模块 | 源码实证漏洞 | 二轮审核定稿修正 |
| :--- | :--- | :--- | :--- |
| **P0-1** | M2 生图占位可见性、终态分支与广播闭环 | ① `useConversationView.ts` + `tree-utils.ts` 从 `activeLeafMessageId` **向上回溯**，且 `conversation-service.ts` 的 `getConversation(?window=60)` 也从 `activeLeafMessageId` 向上裁剪；若 `stageImageTurn()` 不推进 `activeLeafMessageId` 且不做显式投影，已有历史对话（第 2 轮起）中占位卡与失败重试卡会被彻底藏掉（改图挂在旧 `source.messageId` 下更易漏）；② `branch.ts:66` 的 `advanceBranch()` 硬性要求 `status='complete'`，对 `failed`/`interrupted` 调 `finishImageBranch()` 必抛 409；③ `task-service.ts:1221` 终态仅对 `chat` 发 `publishAiChange("conversation")`，生图全败/取消前端不会刷新；④ `task-service.ts:564` 取消 `queued` 不调 `interrupt()`，提前建库会留空白孤儿对话；⑤ `useChatTasks.ts:206` 的 `onSettled` 仅触发 `chat`；⑥ `ask-model-fallback.ts:23` 仅跳过 `image-result/image-deleted`，会把生图模型误判为聊天模型。 | 严守与 `chat-persistence.ts` 一致的分阶段提交：`queued()` 仅在需要立即跳转时建新会话并绑定（取消 `queued` / 0 并发 / `claim` 失败时清理无消息的空新对话）；`execute()` 启动时通过 `stageImageTurn()` 插入 `user` + `assistant(id=taskId, status='streaming', task_id=taskId, parts=[image-pending...])` 且**不提前推进 `activeLeafMessageId`**；`getConversation()` 显式纳入当前对话中关联活跃生图任务的 `streaming` 轮次及挂在当前分支上的最近未提交失败/中断生图占位；前端提交后立即 `view.follow(convId, taskId)` 并投影到线程末尾。终态：**仅 `saved > 0`（全成/部分成）置 `assistant.status='complete'` 并调 `finishImageBranch()`**，`saved === 0`（全败/取消）置 `failed`/`interrupted` 且**不调 `advanceBranch()`**；`task-service.ts` 终态广播与 `useChatTasks.onSettled` 均纳入 `image-generation/image-editing`；补齐 `imageExecutor.interrupt()`；`chat-plan.ts:387`、`SearcherAssistantMessage.tsx` 与 `ask-model-fallback.ts:23` 同步识别 `image-pending`/`image-failed`/`image-unknown`；`image-gallery.ts:153` 与 `storeImage()` 协调生成中删图的 `parts_json` 按 `position` 替换。 |
| **P0-2** | M5 统一流式断连、停止竞态、`rollout` 权限与脱敏续流 | ① 事实勘误：`chat-stream-orchestrator.ts:294`、`chat-persistence.ts:425` 与 `useAskStream.ts:276` **均已回传/解析 `taskId`**，真正缺陷是 `ChatProgress["meta"]` TS 类型漏写、`useAskStream.stop()` 未调 cancel，以及 **`meta` 到达前点击「停止」尚无 `taskId`**（仅断 HTTP 在历史对话上不会取消任务，会导致后台照常扣费跑完）；② `task-service.ts:302` + `rollout.ts:89` 中 `interactiveChat = true` 豁免 `chat=send`，升级为断连续跑后须明确权限边界；③ `chat-stream-orchestrator.ts:873` 实时 SSE `sources` 含文档 `snippet`，直接写入 `ChatProgress.parts` 会泄漏敏感片段且违背 `ReplayAccess`，而 `chat-task.ts:299` `interrupt()` 会用纯文本覆盖清空 `parts_json`；④ `useChatTasks.ts:336` 全局最多 2 条 `EventSource` 且不优先当前对话；⑤ 新对话首次提问在 `meta` 前切走时 `openChat()` 不发 `conversation` 广播，侧栏无呼吸点；⑥ 移除 `SendMode` 后原有 `inQueue` 排队续问去留未定义。 | ① `POST /api/ai/chat/stream` 在 `tasks.submit()` 返回后立即通过响应头 `X-Ai-Task-Id` 下发 `taskId`（补齐 `ChatProgress["meta"]` 类型），前端 `stop()` 显式调用 `POST /api/ai/tasks/:taskId/cancel`，并在 `taskId` 尚未到达时记录“挂起取消标记”，收到响应头/`meta` 立即补发 cancel；② 断连仅 `detach #live` 仅适用于 `!request.entry && request.historyEnabled !== false` 且当前 `chat` rollout 允许 `send` 的正式历史对话，`inline` / `editor` / 临时对话（或非 `send` 降级态）保持断连即 `tasks.cancel()`；③ `ChatProgress.parts` 写入前**剥离 `document` 源的 `snippet`** 并先同步 `ai_messages.context_json`，`interrupt()` 保留已脱敏 `parts`；④ `useChatTasks.sync()` 优先把 `EventSource` 槽位分配给当前查看对话；⑤ Active Task Overlay 严格按 `!isLocalStreamingForThisTask` 去重防双气泡碰撞；⑥ `openChat()` 创建新对话后立即 `publishAiChange(userId, "conversation", convId)`；⑦ **前台移出 `inQueue` 排队续问入口**（运行中发送区统一只显示「停止生成」，后端 `predecessorId` 保留兼容）。 |
| **P0-3** | M2 + M5 移出 `TaskTray` 后的 4 类孤儿状态与防重复计费底线 | 现网 `TaskTray.tsx` 唯一承载了：① `status === "unknown"`（上游结果未知、严禁重复提交）的核实入口；② `state.controls`（引文撤权/文档锁定导致 `GET /tasks/:id` 404 降级到 `/control` 的脱敏运行中任务）的停止按钮；③ 启动前/后台失败（空 `streaming` 行被删除）的失败原因与 `/api/ai/tasks/:id/question` 原问题找回；④ `useChatTasks.ts:171` 直接 `ignored.add(id)` 忽略了 `research`/`comparison`，且生图任务 `activeIds` 会话归属记为 `null`。 | 不恢复独立任务抽屉，但在会话内与工作区补齐轻量承接位：① 新增 `image-unknown`（或 `image-failed` 的 `uncertain: true` 分支），严禁渲染「重试」，仅显示“结果未知，可能已计费”+「核实状态」；② 当前会话顶部仅在存在 `unknown` 或启动前/后台失败时显示可关闭轻量 `StatusBanner`（失败时提供一键「找回原问题到草稿」）；③ AI 工作区顶部仅在 `state.controls.length > 0` 时显示轻量运行条并提供一键「停止」；④ `useChatTasks` 纳入生图/研究/比较任务的活跃 `conversationId` 追踪以统一驱动侧栏呼吸点。 |
| **P0-4** | M5.2 分支切换改为 Switch-on-Send，避免浏览写库 | `conversation-service.ts:360-373` 在 `PATCH activeLeafMessageId` 时会无条件清空阶段摘要 `summaryJson = null`、把 `updatedAt = now`（翻旧对话顶回「今天」），并令 `branchRevision + 1`——直接击杀同对话运行中的聊天/生图/研究任务（`chat-plan.ts:1405`、`image-store.ts:186`、`research-state.ts:78` 均校验 `branchRevision` 抛 409），在无 `chat=write` 权限、目标末端 `streaming` 或连点 `< >` 时也会报错。 | **改为「延迟到发送时切分支」（Switch-on-Send）**：点击 `< 1/2 >` 保持纯本地只读切换、**零写库**；彻底移除 `reviewing` 对发送按钮的禁用和强制「从这里继续」锁定条；仅在用户于非活跃叶节点分支真正点击**发送**（且当前无运行中任务）时，由发送链路先执行 `PATCH { activeLeafMessageId: view.leaf, expectedBranchRevision }` 再提交本轮消息，遇并发 409 自动刷新并轻提示。 |
| **P0-5** | M6.4 深度研究落入对话流与 `saveReport` / 7 天清理 / 切走标 `closed` 冲突 | ① 初版在“按 `createdAt` 混排投影”与“结束后追加短消息”之间未拍板；② 现网 `research-state.ts:305` 已实现 `saveReport()`；③ `task-state.ts:147` 在任务结束 **7 天后自动 `DELETE FROM ai_research`**，仅存 `{ taskId }` 引用会变死链 404；④ `task-service.ts:873` 强制同对话任务串行化，“不阻塞并发聊天”不成立；⑤ **隐藏雷**：`AskPage.tsx:582` 切走对话会发 `PATCH { closed: true }`，而 `research-state.ts:81` 校验 `closed_at IS NULL`，会直接把运行中研究击杀报 409；⑥ `research.route.ts:99` 历史列表仅返回 `{ taskId, createdAt }` 无标题摘要。 | **统一拍板方案**：运行中在会话内展示轻量研究进度卡（支持暂停/中止/打开详情）；结束后自动复用 `saveReport()` 落盘为真实 `ai_messages`（携带完整 `MessageContext` 与 `{ type: "research-report", taskId, title, evidenceCount }` part，前端默认渲染为可展开的轻量报告卡片，正文长期可读、不依赖 7 天清理的 `ai_research` 行；并在上下文策略中默认折叠/可排除，避免撑爆后续聊天）；**修复 `AskPage.tsx:582`** 在对话存在活跃任务时不发 `PATCH { closed: true }`；扩展 `GET /api/ai/research/history/:conversationId` 返回问题摘录 `plan`。 |
| **P0-6** | M6 比较转发、全文分析契约与陈旧 `previewId` 409 防护 | `comparison-task.ts:78` 强制校验 `review/synthesis` 必须 `allowForwarding: true`（否则 403）；`chat-plan.ts:1388` 强制校验全文分批分析必须带 `previewId`（否则 409）；此外 `useAskDelivery.ts:261` 在 `previewRequired` 为 `false` 时会执行 `else if (inspected) request.previewId = inspected.id`，若缩窄触发条件时去掉了 `questionChanged`，修改问题再发送会带上陈旧 `previewId` 触发 `chat-plan.ts:1385` 409。 | 比较回答 `parallel` 模式移除勾选与费用提示；`review/synthesis` 用一行清晰外发说明 + 显式主按钮承载确认意图（提交 `allowForwarding: true` 并保留 `data-agent-confirm`）。普通带文档聊天跳过多余 `/context/preview` 往返，**仅 `reading === "analyze"` 全文分批分析保留前置预检**，且在 `useAskDelivery.ts` 中严格确保 `inspected` 仅在 `!questionChanged` 时透传（问题变化立即清空过期 `previewId`）。 |
| **P1-1** | M1 多规格落库、计价口径与协议边界 | ① `image-store.ts:319` 向 `ai_images` 插入的是顶层 `p.size, p.prompt`，会令多规格批次在图库全部错乱；② `pricing.ts:250` 中若传入 `usage.size = "auto"`，规则会跳过并静默落回基础价（`partial: false`），只有 `undefined` 才标 `unknownImage = true` & `partial`；③ `16:9` 与 `4:3` 均映射为 `1536x1024`，逻辑比例与实际计价像素值口径未拆分；④ 漏列参考图上传入口 `image-studio.route.ts:135`；⑤ `image-proposal.ts` 的 `v.strictObject` 对 LLM 字段敏感，`generate_image`/`edit_image` 共用参数需明确优先级。 | `image-store.ts:319` 改用 `part.size, part.prompt`；`size === "auto"` 时 `AttemptUsage.size` 传 `undefined` 避免误计价；明确 `ai_images.size` 存实际请求像素/比例标签且 `AttemptUsage.size` 传实际发往上游的尺寸（UI 上对映射到同像素的选项给轻提示，避免误选重复尺寸）；兼容 `image-studio.route.ts:135` 参考图上传校验；`image-proposal.ts` 明确 `items` 优先于 `count`/`aspectRatio` 并规范校验（`1 <= items.length <= 4`）。 |
| **P1-2** | M2 一键「确认生成」权限与参数面板 DOM 顺序 | ① `ImageMessage` 仅派发 `CustomEvent`，拿不到乐观锁版本、`targets`、`refreshPolicy()` 与防双击 `requestKey`；② `SearcherComposer.tsx:1303` 中 `<AskComposerTools>`（挂载 `.image-studio-card`）在 `.ask-composer-surface` **之后**，仅删 `display: none` 会使卡片跑到底部挤干视口，且需兼顾 `noTextEditor` 纯生图工作区。 | 一键「确认生成」统一接入 `ImageStudio` / 会话回调，严格执行 `refreshPolicy()`、`useAiSubmission()`、乐观锁版本、`requestKey` 防重入与已提交态，并在建议卡明示目标模型名与来源（共享/个人）及 `sideThread` 禁用；调整 `.image-studio-card` 渲染位置到输入框上方/浮层，同步兼容无对话模型的 `noTextEditor` 模式与关闭后焦点恢复。 |
| **P1-3** | M3 图库按日归并、转码性能、防 CLS 与共享壁纸逻辑 | ① 24 张/页按页分组会产生重复「今天」标题；② `image-gallery.ts:42` 原对 `c.title` 区分大小写；③ `image-studio.route.ts:212` 的 `view=thumb` 无缓存实时 `sharp` 转码（`Cache-Control: private, no-store`），从 360px 升至 640px 会令 CPU 像素量增至 ~3.16 倍并拖慢小尺寸参考图预览；④ `GalleryItem` 无 `width/height` 直接去 `aspect-ratio: 1` 易引起 CLS 抖动；⑤ 壁纸保存不可跳过 `WALLPAPER_MAX_BYTES` 与本地/云端同步。 | 前端对累加后完整 `items` 按自然日归并；后端 `q` 参数对 `i.prompt` 与 `c.title` 均做 `lower()` 模糊匹配；新增 `view=grid`（长边 640px WebP）供图库图墙使用，保留 `view=thumb`（360px）供参考图小预览，并限制并发/评估会话内缓存；可解析比例预置 `aspect-ratio`（`auto` 给默认占位比例并在加载后平滑适配）防 CLS；从 `ImageSave.tsx` 抽取共享 `applyImageAsWallpaper()`（复用 `WALLPAPER_MAX_BYTES`、`settleAppearanceSync()`、`localRef` 竞态校验）；图库容器沿用宽 `Dialog`（零路由迁移成本）。 |
| **P1-4** | M4 `SpaceHome` 漏改、深链展开、长列表性能与 `check:ui` 合规 | ① `SpaceHome.tsx:35-38` 同样引用 `ConversationPager`；② 深链打开第 40+ 条历史对话时若未挂载，侧栏抽屉 `askDrawerInitialFocus` 无法聚焦 `[aria-current="page"]`；③ 每行挂载 `ContextMenu + DropdownMenu` 在长列表展开时影响性能；④ 筛选移入 `Popover` 后，内嵌 `NativeSelect` 可能在打开原生菜单时误关 Popover；⑤ `scripts/ui-guard/ownership.ts:512-545` 禁止 `min-height/height` 直接写 `var(--touch-hit-size)`。 | 下线 `ConversationPager.tsx` 同步更新 `ConversationSidebar.tsx`、`SpaceNavigator.tsx`、`SpaceHome.tsx`；侧栏初始展开数设为 `Math.max(40, activeIndex + 10)`；菜单内容延迟到打开时挂载；筛选 Popover 内验证 `NativeSelect`（或换 `ui/select`）不触发外层意外关闭；粗指针热区统一使用 `var(--row-min-height)` / `::after` 扩展确保 `check:ui` 零违规。 |
| **P1-5** | M6 记忆隐藏冲突、研究空间工具限制、空间直接发送与显隐边界 | ① `MemoryPanel.tsx:167-197` 的 `preview: true` 用于检测来源失效被隐藏的 `unavailable` 同名旧记忆；② `ResearchPanel.tsx:246` 异步拉取 `channel` 后若盲目勾选 `web`，在 `space.toolPreference === "off"` 下提交必抛 409；③ `SpaceHome.tsx:130` 直接发送需先切出旧对话、绑定 `newSpace` 并等空间 `PurposePolicy` 加载完成；④ `MessageEvidence` 仅在全空时可隐藏，严禁隐藏 `strict` 依据不足/核验失败；⑤ `draft-notice.tsx` 去 `AlertDialog` 后需兼顾撤销安全性。 | `MemoryPanel` 单步保存仅在无可见冲突且无 `unavailable` 记忆时直接 `POST`，否则后台静默探查 `preview: true`、命中才弹确认替换；`ResearchPanel` 默认勾选联网须排除 `seed` 重启、用户手动取消与 `space.toolPreference === "off"`；`SpaceHome` 通过 `NewDraft.autoSend` 在完成 `requestDraftSwitch` 与空间 `PurposePolicy` 加载后发起发送；`MessageEvidence` 仅当 `citations/references/retrieved/coverage/verification/memories/historyIds` 全为空时隐藏；`draft-notice.tsx` 清除草稿提供轻量撤销提示（符合 `UI_CHECKLIST.md`）。 |

---

## 三、待拍板的 4 项关键架构决策（本稿按推荐方案编撰，请确认）

1. **移除 `SendMode` 后，同对话「运行中排队续问（`inQueue` / `predecessorId`）」去留**：本稿采用 **A（推荐）**——前台移出排队续问入口，运行中发送区统一只显示「停止生成」（后端 `predecessorId` 保留兼容）。
2. **`TaskTray` 移出后，`unknown`（防重复扣费）与 `redacted` 脱敏运行任务的承接**：本稿采用**轻量异常承接**——会话内 `image-unknown` 只读核实卡 + 顶部仅在异常（`unknown` / 启动前失败找回 / `redacted` 停止）时出现的轻量 `StatusBanner`。
3. **深度研究落入对话流的存储方式**：本稿采用**进度卡 + 自动 `saveReport()` 折叠报告卡**——长期可读、不因 7 天清理死链，且默认不撑爆后续聊天上下文。
4. **分支切换语义**：本稿采用 **Switch-on-Send（延迟到发送时切分支）**——浏览 `< 1/2 >` 零写库（不毁摘要、不改排序、不杀运行中任务），真正发送时自动切到当前所看版本继续。

---

## 四、实施顺序（6 个独立可验收里程碑）

```mermaid
flowchart LR
    M1["M1 生图多规格与协议"] --> M2["M2 会话内占位与一键确认"]
    M2 --> M3["M3 按日时间线图库与快捷另存"]
    M2 --> M4["M4 侧栏重构与自然滚动"]
    M4 --> M5["M5 统一流式续跑与分支直切"]
    M3 --> M6["M6 会话全面去工程化减负"]
    M5 --> M6
```

每个里程碑严格遵循 **Contract → Red → Green**：先写/更新契约单测，再改实现，跑通聚焦测试后再进入下一步。

---

## 五、各里程碑详细技术规格

### M1. 生图协议、多规格清单与自定义尺寸

**改动文件**：
- `src/shared/ai/image-studio.ts`
- `src/features/ai/image-proposal.ts`
- `src/features/ai/image-protocol.ts`
- `src/features/ai/image-executor.ts`
- `src/features/ai/image-store.ts`
- `src/features/ai/image-studio.route.ts`（参考图上传走 `parseImageRequest`）
- （说明：`src/features/ai/pricing.ts:248-266` 无需修改，只需在 `image-executor.ts` 对 `size === "auto"` 传 `usage.size = undefined` 即可准确触发 `unknownImage = true` / `partial` 降级）

**核心改动**：
1. **共享类型扩展（`src/shared/ai/image-studio.ts`）**：
   - 新增 `ImageSpecItem = { size: string; prompt?: string }`。
   - `ImageRequest` 增加可选 `items?: ImageSpecItem[]`（校验总长 `1–4`），保留旧 `size` + `count` 字段向后兼容（`items` 缺省时自动展开为 `count` 份 `{ size, prompt }`）；`image-studio.route.ts:135` 参考图上传同步兼容。
   - `ImageTarget` 增加 `supportsCustomSize: boolean`（`openai` 为 `true`，`gemini` 为 `false`）与标准语义比例清单。
   - `ImageProposalPart` 增加可选 `items?: ImageSpecItem[]` 与 `size?: string`。
   - 新增 `ImagePendingPart` 与 `ImageFailedPart`：
     - `{ type: "image-pending", taskId: string, position: number, size: string, prompt: string }`
     - `{ type: "image-failed", taskId: string, position: number, size: string, prompt: string, reason?: string, uncertain?: boolean, modelPk?: string, sourceId?: string | null, edit?: boolean }`（其中 `uncertain: true` 表达上游结果未知 / `unknown`，前台严禁渲染「重试」按钮）。
2. **协议映射与 `auto`/自定义尺寸（`src/features/ai/image-protocol.ts`）**：
   - 统一逻辑比例输入支持：`auto`、`1:1`、`16:9`、`9:16`、`4:3`、`3:4`（Gemini 额外支持 `21:9`、`3:2`、`2:3`）；OpenAI 额外支持已有像素值（`1024x1024`、`1536x1024`、`1024x1536`）及合法自定义 `WxH`（正则 `/^\d{3,4}x\d{3,4}$/`，单边范围 `256–4096`）。
   - 映射规则：
     - `size === "auto"`：OpenAI 兼容请求**省略 `size` 字段**；Gemini 请求**省略 `imageConfig.aspectRatio`**（若 `imageConfig` 为空对象则不传 `imageConfig`）。
     - 通用比例向 OpenAI 映射：`1:1 → 1024x1024`、`16:9 / 4:3 → 1536x1024`、`9:16 / 3:4 → 1024x1536`；像素值原样透传（前端 UI 提示 `16:9` 与 `4:3` 同映射 `1536x1024` 避免重复选图）。
     - Gemini 原样透传标准 `aspectRatio`，拒绝非比例字符串。
3. **LLM 生图建议工具升级（`src/features/ai/image-proposal.ts`）**：
   - `generate_image` 与 `edit_image` 参数支持 `prompt`、`count`、`aspectRatio` 以及可选 `items: [{ prompt, aspectRatio }]`（最多 4 项）；明确 `items` 优先于 `count`/`aspectRatio` 并规范 `v.safeParse` 校验，使用户一句“画一张 PC 壁纸和一张手机壁纸”可直接生成横竖双规格建议。
4. **执行器逐项执行与准确落库（`src/features/ai/image-executor.ts`、`src/features/ai/image-store.ts`）**：
   - `authorize()` 按规范化后的 `items.length` 申报 `budget: { maxCalls: items.length, maxImages: items.length }`。
   - `execute()` 循环中按 `items[position - 1]` 分别取 `size` 和 `prompt` 发起上游调用；`AttemptUsage.size` 在 `size === "auto"` 时传 `undefined`，其他情况传实际发往上游的协议尺寸（避免 `pricing.ts:250` 静默落基础价）。
   - `image-store.ts:319` 向 `ai_images` 插入改为 **`part.size, part.prompt`**（而非顶层 `p.size, p.prompt`）。

---

### M2. 会话内实时生图占位 + 一键「确认生成」+ 移出 `TaskTray`

**改动文件**：
- `src/shared/ai/types.ts`、`src/features/ai/chat-plan.ts`、`src/features/ai/conversation-service.ts`、`src/features/ai/task-service.ts`
- `src/features/ai/image-store.ts`、`src/features/ai/image-executor.ts`、`src/features/ai/image-gallery.ts`
- `web/src/app/ask-model-fallback.ts`、`web/src/app/AskPage.tsx`
- `web/src/features/ask/useConversationView.ts`、`web/src/features/ask/tree-utils.ts`、`web/src/features/ask/useChatTasks.ts`
- `web/src/features/ask/ImageStudio.tsx`、`web/src/features/ask/image-studio.css`
- `web/src/features/ask/AnswerActions.tsx`、`web/src/features/ask/SearcherAssistantMessage.tsx`、`web/src/features/ask/SearcherComposer.tsx`、`web/src/features/ask/AskComposerTools.tsx`、`web/src/features/ask/ask-session.css`
- 下线：`web/src/features/ask/TaskTray.tsx`、`web/src/features/ask/task-tray.css`

**核心改动**：
1. **生图占位分阶段提交、可见性与中断闭环（后端）**：
   - `imageExecutor.queued()`：若为新对话（`!p.conversationId`），立即创建并绑定 `conversationId`（历史对话与临时对话统一处理，不提前推进 `activeLeafMessageId`）。在 `task-service.ts` 取消 `queued` / 并发额度为 0 失败 / `claim` 失败时，若该绑定对话无任何 `ai_messages` 记录则一并清理，防留下空白孤儿对话。
   - 新增 `stageImageTurn()`（在 `execute()` 启动首次写盘前调用，事务内验证 `guardImage`）：插入 `user`（`生成图片：...`）与 `assistant`（`id = taskId`、`status = 'streaming'`、`task_id = taskId`、`parts_json = items.map(image-pending)`），**不修改 `activeLeafMessageId`**，并发布 `publishAiChange(userId, "conversation", convId)`。
   - 每完成第 `k` 张图：原子替换 `parts_json` 中 `position === k` 的 `image-pending` 为 `image-result` 并推送会话更新；单张失败则原地替换为 `image-failed`（上游状态未知时标记 `uncertain: true`）。`image-gallery.ts:153` 生成中删图与 `storeImage()` 统一按 `position` 替换槽位，避免串位。
   - 结束/部分完成/失败/取消/`unknown` 时：
     - **全成或部分成功（`saved > 0`）**：将残余未完成槽位结算为 `image-failed`（或 `uncertain: true`），置 `assistant.status = 'complete'`，并调 `finishImageBranch()` 推进分支。
     - **全败或取消或 `unknown`（`saved === 0`）**：置 `assistant.status = 'failed' | 'interrupted'`，槽位标记 `image-failed`（`unknown` 态必须设 `uncertain: true`），**不调用 `advanceBranch()`**（遵守 `branch.ts:66` `status='complete'` 硬契约，避免 409）。
     - 为 `imageExecutor` 实现 `interrupt(db, input)`；在 `task-service.ts:1221`（含 `catch/finally`）对 `image-generation / image-editing` 终态同样执行 `publishAiChange(userId, "conversation", convId)`。
   - `conversation-service.ts` 的 `getConversation()`：在 `?window=60` 裁剪逻辑之外，显式纳入挂在当前对话中的活跃生图 `streaming` 轮次（`user + assistant`）及挂在当前分支上的最近未提交全败/中断生图占位（附带 `taskId` 对应停止/核实接口）。
   - `chat-plan.ts:387`、`SearcherAssistantMessage.tsx` 与 `ask-model-fallback.ts:23`：统一识别 `image-pending / image-failed / image-result / image-deleted`，禁止触发文本「重新生成」，且 `latestChatReply()` 不把生图模型误判为聊天模型。
2. **生图建议一键「确认生成」（`web/src/features/ask/ImageStudio.tsx`）**：
   - `ImageMessage`（建议态）接入 `ImageStudio` / 会话回调（不再仅靠盲发 `CustomEvent`），展示提示词、规格标签（如 `16:9 ×1 · 9:16 ×1`）及**即将使用的目标模型名与来源（共享/个人）**，以及三按钮：
     - **「确认生成」**（主按钮）：`!part.edit` 且 `!sideThread` 且存在默认或唯一可用生图模型时，直接走 `refreshPolicy()` + `useAiSubmission()` + 乐观锁版本校验 + 幂等 `requestKey` 提交 `POST /api/ai/tasks` 并切入已提交态/收起建议卡（防双击重发）；若多模型未设默认、目标不支持建议比例或为编辑缺少原图，则文案为「选择参数并生成 / 选择原图并编辑」并打开参数面板。
     - **「修改参数」**（次按钮）：预填提示词、多选比例与张数进入生图参数面板。
     - **「拒绝」**（弱按钮）：折叠为轻量“已忽略”。
3. **生图参数面板去吞噬化、DOM 定位与多选比例 UI**：
   - 调整 `SearcherComposer.tsx:1303` DOM 顺序，将生图参数卡片挂载到 `.ask-composer-surface` **上方/浮层**（而非下方），去除 `.ask-composer-container:has(.image-studio-card) > .ask-composer-surface { display: none; }`；同步兼顾 `AskPage.tsx` 的无对话模型 `noTextEditor` 纯生图工作区及关闭后焦点恢复。
   - 比例控件改为**可多选芯片组**：`自动`（单选互斥）与 `1:1`、`16:9（横屏）`、`9:16（竖屏）`、`4:3`、`3:4`（支持多选，总数上限 4 张；单选时保留张数 `1–4`；当所选两比例映射到同一 OpenAI 像素值时给出轻提示）；仅 `target.supportsCustomSize` 时提供折叠的「自定义尺寸（宽×高）」输入。
   - 模型选项精简为 `模型名 · 服务商`（隐藏完整 Origin URL），去掉冗长免责段落；上传参考图改为明确 loading 态，不因缩略图 `onLoad` 静默锁死按钮。
   - 点击生成后**立即关闭参数面板、恢复聊天框**；新对话立即 `navigate` 切入并执行 `view.follow(convId, taskId)`。
4. **会话内实时占位与投影渲染**：
   - `useConversationView` / `ConversationWorkspace` 将活跃生图占位及未推进分支的全败/中断生图占位投影到当前分支末尾（保证已有对话第 2 轮起立即可见）。
   - 多张图以自适应网格排布（1 张大图原比例展示，2–4 张紧凑网格，不再硬塞 `320px` 正方形白框）。
   - `image-pending`：按目标比例渲染柔和渐变流光骨架卡（`prefers-reduced-motion` 下改为静态柔和底色），内嵌“正在生成…”及轻量「停止」按钮（调用 `POST /api/ai/tasks/:taskId/cancel`）。
   - `image-result`：原比例淡入显示；悬浮/点击操作收口为轻量条（预览、编辑、下载、设为壁纸），移出每张图下方的 3 个常驻大按钮。
   - `image-failed`：普通失败原地显示简洁原因 + 单格 **「重试」** 按钮；`uncertain: true`（上游状态未知）**严禁显示「重试」**，仅显示“结果未知，可能已计费”+「核实状态」按钮。
5. **移除 `TaskTray` 与保留轻量异常承接位**：
   - 从 `AskPage.tsx` 撤除 `<TaskTray />`，删除 `TaskTray.tsx` / `task-tray.css`。
   - `useChatTasks.ts` 退居纯后台同步 hook：`activeIds` 与 `onSettled` 覆盖 `chat`、`image-generation`、`image-editing`（并追踪 `research`/`comparison` 的活跃 `conversationId` 驱动侧栏呼吸点）。
   - 会话顶部仅在存在 `unknown` 任务或启动前/后台失败（支持一键调用 `/api/ai/tasks/:id/question` 找回原问题到草稿）时展示可关闭轻量 `StatusBanner`；工作区顶部仅在 `state.controls.length > 0`（脱敏运行中任务）时展示停止条。

---

### M3. 图库按日时间线展示 + 一键快捷另存

**改动文件**：
- `src/features/ai/image-gallery.ts`、`src/features/ai/image-studio.route.ts`
- `web/src/features/ask/ImageGallery.tsx`、`web/src/features/ask/ImageSave.tsx`、`web/src/features/ask/image-studio.css`

**核心改动**：
1. **后端搜索与缩略图分层**：
   - `GET /api/ai/images` 新增 `q` 参数，对 `i.prompt` 与 `c.title` 两侧均做 `lower(...)` 模糊匹配（保留原有 `from/to/spaceId/cursor` 兼容）。
   - 新增 `view=grid`（长边 `640px` WebP quality 85）供图库宽屏图墙使用，保留 `view=thumb`（`360px`）供小尺寸参考图预览；控制 `sharp` 实时转码并发或评估会话内短缓存，避免无缓存高并发转码拖慢服务。
2. **前端按日时间线图墙（`ImageGallery.tsx`）**：
   - 图库容器继续沿用 `Dialog size="wide"`（零路由迁移成本）。
   - 砍掉顶部 5 字段管理后台表单与手动「筛选」按钮；顶部收敛为紧凑一行：标题「图库」+ 总数/空间占用轻注 + 单行防抖 `SearchField`（搜提示词/对话标题）。
   - 对累加后的完整 `items` 按本地自然日归并分组，渲染吸顶日期头（**今天 / 昨天 / M 月 D 日 / YYYY 年 M 月 D 日** + 当日张数）与保持原比例的自适应图墙；对可解析比例预置 `aspect-ratio`（`auto` 给默认占位比例并在加载后平滑适配）防 CLS 抖动；悬浮显示简短提示词，不再每张图下重复打印日期和“第 1 张”。
   - 底部通过 `IntersectionObserver` 触底自动加载下一页（保留键盘可聚焦的「加载更多」兜底）。
3. **详情与一键另存（`ImageGallery.tsx` + `ImageSave.tsx`）**：
   - 从 `ImageSave.tsx` 抽取共享 `applyImageAsWallpaper()` 辅助函数（完整保留 `WALLPAPER_MAX_BYTES` 校验、`settleAppearanceSync()` 与 `localRef` 竞态检查，兼容 `localWallpaper` / `/api/wallpaper` 双路径）。
   - 详情页操作条：主动作「编辑此图」、快捷动作「下载」与「设为壁纸」（成功后 Toast 反馈，彻底移除 `mode === "saved"` 空完成弹窗）、低频动作收进 `DropdownMenu`（设为应用图标、插入文档、存为空间参考图、版本比较、回原对话 → 分隔线 → 删除）。

---

### M4. 侧栏结构、样式与自然滚动重构

**改动文件**：
- `web/src/app/AskPage.tsx`、`web/src/features/ask/ConversationSidebar.tsx`、`web/src/features/ask/HistorySearch.tsx`、`web/src/features/ask/SpaceNavigator.tsx`、`web/src/features/ask/SpaceHome.tsx`
- `web/src/features/ask/ask-workspace.css`、`web/src/features/ask/ask-session.css`、`web/src/features/ask/spaces.css`、`web/src/features/ask/history-search.css`
- 下线：`web/src/features/ask/ConversationPager.tsx`

**核心改动**：
1. **三段式清晰层级**：
   - **固定顶区（`.ask-sidebar__top`）**：
     1) 「新建对话」+ 收起侧栏按钮；
     2) 标准导航行 **「图库」**（`.ask-sidebar__nav-item`，带图标、`min-height: var(--control-height)`，完整适配 `standard / pebble / vivid / retro` 四套主题，彻底移除 `.ask-library` 杂乱横排）；
     3) 搜索框 + 右侧轻量筛选图标按钮（点击弹 `Popover` 收纳「全部/收藏/归档/最近关闭」视图及空间/模型/日期/附件等过滤，默认不占侧栏高度；激活筛选时显示计数角标与一键清除；实测确认 `NativeSelect` 或替换为 `ui/select` 不会触发外层 Popover 失焦关闭）。
   - **滚动列表区（`.ask-sidebar__list`）**：
     1) 紧凑可折叠「空间」区块（取消桌面端 `spaces.css` 无条件的 `min-height: 44px`，粗指针下使用 `var(--row-min-height)` / `::after` 扩展热区以严守 `check:ui` 规则；行高、字号与悬停态统一对齐 `.ask-sidebar__item`）；
     2) 对话历史分组（置顶 / 今天 / 昨天 / 最近 7 天 / 更早）。
2. **自然滚动替代三处 32 条硬分页**：
   - 同步移除 `ConversationSidebar.tsx`、`SpaceNavigator.tsx` 与 `SpaceHome.tsx` 中的 `ConversationPager`，删除 `ConversationPager.tsx`。
   - 侧栏改为初始展示 `Math.max(40, activeIndex + 10)` 条（保障深链打开第 40+ 条对话时 `[aria-current="page"]` 已挂载，抽屉初始焦点正常）+ 触底 `IntersectionObserver` 自动增量展开，不再劈断日期分组。
   - 列表行操作菜单内容延迟至打开时挂载，控制长列表 DOM 性能；更新侧栏 `ArrowDown/ArrowUp/Home/End` 键盘导航直接遍历已展开列表。
3. **统一进行中指示**：侧栏接收 `streamingConversationIds: ReadonlySet<string>`（覆盖进行中的聊天、生图、深度研究与比较任务对话），复用 `.ask-sidebar__streaming-dot`。

---

### M5. 统一流式后台续跑 + 解除分支只读锁死（Switch-on-Send）

**改动文件**：
- `src/features/ai/chat-task.ts`、`src/features/ai/chat-stream-orchestrator.ts`、`src/features/ai/chat-persistence.ts`、`src/features/ai/ai.route.ts`
- `web/src/features/ask/useAskStream.ts`、`web/src/features/ask/useAskDelivery.ts`、`web/src/features/ask/useAskSession.ts`、`web/src/features/ask/useConversationView.ts`、`web/src/features/ask/useChatTasks.ts`
- `web/src/features/ask/AskComposerTools.tsx`、`web/src/features/ask/SearcherComposer.tsx`、`web/src/features/ask/leave-loss.ts`、`web/src/app/AskPage.tsx`

**核心改动**：
1. **合并即时与后台流式（含 `meta` 前停止竞态与脱敏保护）**：
   - `ai.route.ts` / `chat-task.ts`：补齐 `ChatProgress["meta"]` 中 `taskId?: string` 类型（后端 `chat-stream-orchestrator.ts:294` 与 `chat-persistence.ts:425` 已回传 `taskId`）；`POST /api/ai/chat/stream` 在 `tasks.submit()` 完成后立即通过响应头 **`X-Ai-Task-Id`** 返回 `taskId`。
   - `chat-task.ts`：`ChatTaskExecutor.immediate()` 仅针对 `!request.entry && request.historyEnabled !== false`（正式历史对话，且 `rollout` 策略允许 `chat=send`；非 `send` 降级态保持断连即取消）在流 `cancel()` 回调中**仅 `this.#live.delete(taskId)`，不再自动调用 `tasks.cancel()`**；`entry === "inline"`、`entry === "editor"` 与临时对话保持断连即取消。
   - `chat-task.ts`：`ChatProgress` 增加可选 `parts?: MessageContentPart[]`，写入前**剥离 `document` 源的 `snippet`** 并先同步 `ai_messages.context_json`；`interrupt()` 保留已脱敏 `parts` 而非覆盖清空。
   - `chat-persistence.ts`：`openChat()` 创建新对话后立即 `publishAiChange(userId, "conversation", convId)`，防止 `meta` 到达前切走时侧栏缺少新对话与呼吸点。
   - 前端 `useAskStream` / `useChatTasks` / `useAskSession`：
     - 点击「停止生成」显式调用 `POST /api/ai/tasks/:taskId/cancel` 并中止本地 reader；若 `taskId` 尚未到达，记录“挂起取消标记”，收到 `X-Ai-Task-Id` 响应头或 `meta` 后立即补发 `cancel`；
     - `useChatTasks.sync()` 优先将 `EventSource` 槽位（上限 2）分配给当前查看对话；
     - Active Task Overlay 严格按 `!isLocalStreamingForThisTask` 去重，将切回/刷新时进行中任务的 `text` 与脱敏 `parts` 实时投影到末尾 `assistant` 气泡中（底部直接展示「停止」按钮）；
     - 彻底移除 `SendMode`、前台 `inQueue` 排队续问入口（运行中发送区统一只显示「停止生成」；后端 `predecessorId` 保留兼容）与顶部 `<details>后台回答预览</details>`；
     - `leave-loss.ts`：非临时对话在 `switch` 切换对话时不再因 `streaming` 弹出拦截确认框；
     - **`AskPage.tsx:582`**：切走对话时若该对话存在活跃任务（聊天/生图/研究/比较），跳过 `PATCH { closed: true }`（防止误杀运行中的深度研究）。
2. **Switch-on-Send 延迟切分支**：
   - `useConversationView.ts`：点击回答版本切换器（`< 1/2 >`）或比较选分支保持纯本地只读切换，**绝不触发写库 `PATCH`**（保护阶段摘要 `summaryJson`、侧栏 `updatedAt` 排序、只读权限及运行中任务）；
   - 取消 `reviewing` 对发送按钮的禁用和顶部「仅查看此分支 [从这里继续]」强制锁定条；
   - `useAskDelivery.ts`：在用户点击**发送**且 `view.leaf !== conversation.activeLeafMessageId` 时（且当前无运行中任务），先执行 `PATCH /api/ai/conversations/:id { activeLeafMessageId: view.leaf, expectedBranchRevision }` 再以最新 `branchRevision` 提交本轮请求；若遇并发 `409` 则刷新分支并轻提示，草稿保留。
   - 搜索跳转到历史中段某条消息时，仅滚动定位高亮并提供可关闭的轻量「回到底部」提示，不禁用输入。

---

### M6. 会话全面去工程化减负

**改动文件**：
- `web/src/features/ask/AnswerActions.tsx`、`web/src/features/ask/MessageEvidence.tsx`、`web/src/features/ask/MessageDetailsDialog.tsx`
- `web/src/features/ask/SearcherComposer.tsx`、`web/src/features/ask/ContextInspector.tsx`、`web/src/features/ask/useAskDelivery.ts`
- `web/src/features/ask/ComparisonPanel.tsx`、`web/src/features/ask/ResearchPanel.tsx`
- `src/features/ai/research-executor.ts`、`src/features/ai/research.route.ts`、`src/features/ai/research-state.ts`
- `web/src/features/ask/MemoryPanel.tsx`、`web/src/features/ask/SpaceHome.tsx`、`web/src/features/ask/WorkbenchActions.tsx`
- `web/src/features/ask/SelectionActions.tsx`、`web/src/features/ask/draft-notice.tsx`

**核心改动**：
1. **轻量菜单替换居中大模态框**：
   - `AnswerActions.tsx`：消息右下角 `...` 与「保存到」统一改为轻量 `DropdownMenu`（按 `UI_CHECKLIST.md` 分组排序，去除居中 `Dialog` 套娃与冗余免责文）。
2. **隐藏工程噪音、裸 `<button>` 与数据库 UUID**：
   - `MessageEvidence.tsx`：仅当 `citations`、`references`、`retrieved`、`coverage`、`verification`、`memories`、`historyIds` **全部为空**时隐藏「来源与依据」折叠条（`strict` 依据不足/核验失败等必须常驻可见）；`空间修订`、`未用阶段摘要`、`Token 估算/预留` 等工程明细移入 `MessageDetailsDialog`。
   - `draft-notice.tsx`：移除常驻「草稿仅存本机，退出账户时清除」文案，仅异常/冲突时提示；清除草稿去掉 `AlertDialog` 并提供轻量「撤销」提示；裸 `<button>` 全部换为 `ui/button`。
   - `WorkbenchActions.tsx`：空间与文档列表隐藏底层 UUID。
   - `SelectionActions.tsx`：旁支顶栏改用 `ui/button`，结论带回简化为一键引用。
3. **收敛上下文控制台与工具区**：
   - 输入框底栏常驻的 `ScanText`（发送范围）退居工具弹层「高级上下文」（仅当当前轮次启用了严格引文/固定背景/资料源时，在上下文区显示紧凑可点标签）。
   - `useAskDelivery.ts`：普通带文档聊天跳过多余前置 `/context/preview` 拦截，**仅 `reading === "analyze"` 全文分批分析保留预检**（契合 `chat-plan.ts:1388`）；严格确保 `inspected.id` 仅在 `!questionChanged` 时透传，问题变化立即清空过期 `previewId`（防止 `chat-plan.ts:1385` 409）。
   - 工具开关 `建议生成图片（确认后执行）` 简化为 `生成图片`；嵌套 `<details>个人检索默认值</details>` 简化为单行次按钮「设为默认」。
4. **比较回答 / 深度研究 / 记忆 / 空间首页减负**：
   - `ComparisonPanel.tsx`：去掉「调用模型比较（可能产生费用）」前置折叠按钮与强制免责复选框；`review/synthesis` 保留一行清晰外发提示，点击主按钮提交 `allowForwarding: true` 并保留 `data-agent-confirm`。
   - `ResearchPanel.tsx`、`src/features/ai/research-executor.ts`、`src/features/ai/research.route.ts`、`src/features/ai/research-state.ts`：
     - 调用上限与时限默认折叠；
     - 异步拉取 `channel` 可用时默认勾选联网，但**必须排除**：复用 `seed` 重启旧研究、用户手动取消勾选、以及 **`space.toolPreference === "off"`**（防 409）；
     - 扩展 `GET /api/ai/research/history/:conversationId` 返回问题摘录 `plan`，记录列表隐藏 `taskId` 前 6 位；
     - **拍板方案**：研究运行中在会话内展示轻量进度卡；结束后自动复用 `saveReport()` 落盘为带完整 `MessageContext` 与 `{ type: "research-report", taskId, title, evidenceCount }` part 的真实 `ai_messages`（前端默认折叠为轻量报告卡片，点击展开完整报告与证据，长期可读、不因 7 天清理 `ai_research` 行死链，且默认不撑爆后续聊天上下文）。
   - `MemoryPanel.tsx`：普通新增合并为单步保存（无可见冲突且无 `unavailable` 隐藏记忆时直接 `POST`；若存在 `unavailable` 隐藏记忆，后台静默先探一次 `preview: true`，仅命中冲突才弹确认替换）；有效期折叠为可选。
   - `SpaceHome.tsx`：填写问题后主按钮改为「发送」（通过 `NewDraft.autoSend` 走 `requestDraftSwitch`、绑定 `spaceId` 并等待空间 `PurposePolicy` 加载完成后发起流式提问），空白时为「新建对话」。

---

## 六、验证门禁计划

1. **分里程碑聚焦单测（覆盖本次二轮审核全部关键契约）**：
   - 后端：`pnpm exec vitest run src/features/ai/image-studio.test.ts src/features/ai/image-gallery.test.ts src/features/ai/chat-task.test.ts src/features/ai/chat-context.test.ts src/features/ai/comparison-task.test.ts src/features/ai/research-flow.test.ts`
     - 必验断言：`size: "auto"` 计价 `partial`、`ai_images` 按 `part.size`/`part.prompt` 落库、第 2 轮生图占位经 `getConversation(?window=60)` 可见、全败 `saved===0` 不抛 409、终态广播与 `queued` 空对话清理、`X-Ai-Task-Id` 响应头、`ChatProgress.parts` 剥离文档 `snippet`、`interrupt()` 保留脱敏 `parts`、`openChat()` 广播新对话、研究历史返回 `plan`、自动 `saveReport()` 长期可读。
   - 前端：`pnpm exec vitest run web/src/features/ask/ImageStudio.test.tsx web/src/features/ask/ImageSave.test.tsx web/src/features/ask/ConversationSidebar.test.tsx web/src/features/ask/useAskSession.test.tsx web/src/features/ask/useAskStream.test.ts web/src/features/ask/useChatTasks.test.ts web/src/features/ask/ComparisonPanel.test.tsx web/src/features/ask/ResearchPanel.test.tsx`
     - 必验断言：`image-unknown` 禁重试防双扣、`state.controls` 可停止、启动前失败可找回原问题、`ask-model-fallback` 跳过 `image-pending`/`image-failed`、`SpaceHome` 无分页、深链第 50+ 条自动展开、`meta` 前点停止能补发 cancel、浏览 `< 1/2 >` 零写库不毁摘要/不杀运行中任务、Switch-on-Send 续写成功、切走活跃研究不发 `closed: true`、改问后不发过期 `previewId`、记忆 `unavailable` 隐藏冲突确认、空间禁工具时不自动勾选研究联网、`draft-notice` 清除草稿可撤销。
2. **全量自动化门禁（收口）**：
   - `pnpm run lint && pnpm run typecheck && pnpm run check:arch && pnpm run check:ui && pnpm run check:agents && pnpm run check:e2e && pnpm run test && pnpm run build`
3. **浏览器 E2E 与四主题视觉核验**：
   - 设置 `E2E_EVIDENCE_DIR` 后更新并运行 `web/e2e/ai-conversation.test.ts`、`web/e2e/ai-images.test.ts`、`web/e2e/ai-appearance.test.ts`、`web/e2e/ai-window.test.ts`、`web/e2e/ask-accessibility-retry.test.ts`（首次本地带 `--timeout 5000`）。
   - 对 `standard / pebble / vivid / retro` × `light / dark` 截取侧栏、会话内流光生图占位、按日时间线图库与窄屏触控态核查排版、对比度与动效降级。

---

## 七、承诺溯源对照表

| 原承诺（两轮讨论与二轮审核汇总） | 计划落位 | 状态 |
| :--- | :--- | :--- |
| 1. 生图建议追加一键「确认」按钮 | M2.2（默认/唯一模型一键确认生成，复用权限/防重入/模型名明示） | 保留 |
| 2. 尺寸比例支持自定义、多选（PC + 手机壁纸）与自动由提示词决定 | M1.1–M1.4（多选语义预设 + `auto` 省略强传与 `partial` 计价 + OpenAI 兼容自定义 `WxH` + `ai_images` 按格落库） | 保留 |
| 3. 点击生成后去除「任务」概念，改为会话内实时占位生成 | M2.1、M2.4–M2.5（分阶段提交占位格、第 2 轮可见、逐张淡入、单格重试、`saved===0` 不 409、移除 `TaskTray`） | 保留 |
| 4. 修复侧栏被任务/图库破坏的样式 | M4.1（撤除 `.ask-library`，图库归位顶区标准导航行，粗指针合规 `var(--row-min-height)`，补 4 主题适配） | 保留 |
| 5. 图库搜索改为按日时间线展示 | M3.1–M3.2（砍 5 字段表单，按自然日归并吸顶 + `view=grid` 640px 原比例防 CLS 图墙 + `lower()` 搜索） | 保留 |
| 6. 合并即时/后台生成双模式 | M5.1（历史对话断连仅 detach 不 cancel；inline/editor/临时对话及非 `send` 降级态保持断连即取消；`X-Ai-Task-Id` 消除 `meta` 前停止竞态；移除 `SendMode`） | 调整（按二轮审核补齐停止竞态、脱敏与 rollout 边界） |
| 7. 解除分支阅读锁死发送 | M5.2（Switch-on-Send：浏览 `< 1/2 >` 零写库不毁摘要/排序/运行中任务，发送时自动切分支并保留并发 409 防护） | 调整（按二轮审核避免浏览写库） |
| 8. 收敛「发送范围」超级控制台 | M6.3（移出底栏收进工具二级项；仅全文分批分析保留前置预检；问题变化清空过期 `previewId`） | 调整（按审核保留全文分析 `previewId` 契约与防 409） |
| 9. 清理免责勾选、多步审阅、图片另存套娃、工程指标噪音 | M3.3、M6.2、M6.4（比较/记忆/另存减步；保留 `allowForwarding`、隐藏记忆冲突探查、`MessageEvidence` 完整显隐与清除草稿撤销） | 保留 |
| 10. 消息操作改回轻量菜单，修复裸 `<button>` 与裸露 UUID | M6.1–M6.2（`DropdownMenu` 替换模态框，统一 `ui/button`，隐藏 UUID） | 保留 |
| 11. 取消侧栏 32 条硬分页与臃肿常驻筛选 | M4.1–M4.2（同步清理 `ConversationSidebar`、`SpaceNavigator`、`SpaceHome` 三处 `ConversationPager`，自然滚动 + `activeIndex` 自动展开，筛选收进 Popover） | 保留 |
| 12. 深度研究、空间首页、旁支、工具文案收口 | M6.2–M6.4（空间首页 `autoSend` 直接发送；研究运行进度卡 + 自动 `saveReport()` 长期可读折叠卡片；切走活跃任务不标 `closed`；研究排除空间禁工具） | 调整（按二轮审核规避 7 天清理死链与 409） |
| 13. 异常任务轻量兜底承接（替代 `TaskTray`） | M2.4–M2.5（会话内 `image-unknown` 只读核实卡禁重试 + 顶部按需轻量 `StatusBanner` 承接 `unknown`、启动前失败找回与 `redacted` 停止） | 调整（防双扣资损与脱敏不可停） |
| 原 `#561` 独立 `TaskTray` 弹窗与 `SendMode` 双开关 | 顶部显式确认：保留底层 `ai_tasks` 引擎，移出前台 UI | 移出 |
| 同对话运行中前台排队续问（`inQueue`）入口 | 顶部显式确认：运行中发送区统一只显示「停止生成」（后端 `predecessorId` 保留兼容） | 移出 |
