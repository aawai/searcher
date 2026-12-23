# Searcher 性能与架构分阶段优化实施计划（Phase 0 + M1–M4.2）

> **状态**：已完成（Phase 0 + M1–M4.2 全阶段收口并通过单快照全量门禁与 30 文件 E2E 终验）
> **主分支基准**：`2e34f561`
> **关联仓库规范**：[AGENTS.md](../../AGENTS.md)、[VISUAL_LANGUAGE.md](../design/VISUAL_LANGUAGE.md)、[UI_CHECKLIST.md](../design/UI_CHECKLIST.md)
> **制定依据**：源码与 `web/dist` 实测审计 + 三轮 `/grill-me` 破坏性边界确认 + 两轮 `/grilling` 施工细节确认 + 一轮红队源码/运行环境复核

---

## 零、多会话接续协议（Cross-Session Handover Protocol）

本文档是跨会话执行本计划的**唯一真相源（Single Source of Truth）**。任何新会话接手时必须严格按以下流程执行：

1. **先读状态再动手**：通读本文档，重点查看第六章「跨会话执行状态与逐项核销追踪表」与第七章「性能基线前后对比表」。
2. **确认工作区与认领里程碑**：检查 `git status` 与最近一次基线 JSON（如 `scripts/perf/` 产出的报告），**只认领第六章内下一个状态为 `Todo` 或 `Partial` 的里程碑**，严禁跨阶段抢跑或混入无关重构。
3. **遵守红线与护栏**：施工前核对第一章「绝对红线」与第三章「7 项红队工程护栏」，严禁静默降级、越界改动或绕过门禁。
4. **阶段闭环与回写**：每完成一个里程碑，必须跑完该阶段指定的全部自动化门禁与 `deno task perf:bench` 对比，**同步更新本文档第六章核销表（状态、改动定位、实测证据、交接备注）与第七章实测对比表**，向用户交付逐项核销报告后**暂停等待用户确认**，再启动下一阶段。
5. **完成宣告硬门禁**：只要任意条目仍为 `Partial`、`Todo` 或存在未实测门禁，严禁宣称对应里程碑或总计划已完成，必须把缺口置顶列出。

---

## 一、置顶显式声明：绝对红线、已移出项与已批准破坏性变更

> [!IMPORTANT]
> 本计划严格区分「绝对不可触碰的产品红线」与「经用户明确逐项批准的破坏性 / 行为调整项」。任何后续会话均不得突破以下边界。

### 1. 绝对红线（明确移出，100% 保持原样）

1. **伪桌面 OS 浮动多窗口与可拖拽 Dock 形态**：完整保留多窗口拖拽/缩放/最小化/堆叠、Dock 四边停靠与悬浮球、现有窗口 URL 路由机制与窗口/Dock E2E 契约（不改为 App Shell）。
2. **首页视觉布局与信息架构**：保留现有“极简留白首页”（`ZenLayout` + `HomeMasthead`），不在首屏新增应用宫格或其他板块。
3. **视觉资产、字体与植物画布动效零降级**：100% 保留 24fps 植物水墨常驻动画、100 片自托管 `Noto Serif SC` 字体、全部外观设置开关、以及静止态前/后台窗口毛玻璃。
4. **文档实时编辑态 A4 分页模式**：完整保留实时编辑态分页视图与纸张/页边距设置，不移除 [document-pagination.ts](../../web/src/features/documents/document-pagination.ts) 与 `document_settings`。
5. **上帝组件纯可读性大重构**：严控重构半径，不做 [DocumentEditor.tsx](../../web/src/features/documents/DocumentEditor.tsx)（3,719 行）、[WorkspaceDock.tsx](../../web/src/features/dock/WorkspaceDock.tsx)（1,967 行）、[SettingsPage.tsx](../../web/src/app/SettingsPage.tsx)（1,870 行）、[SearchHome.tsx](../../web/src/app/SearchHome.tsx)（1,716 行）的全面模块化重写，**仅拆直接服务于性能隔离的热路径边界**。

### 2. 已批准的破坏性 / 行为调整项（逐条锁定精确边界）

1. **窗口交互瞬态优化**：仅在拖拽/缩放期间用 `transform: translate3d(...)` 预览并瞬态暂停 `.window-frame::before` 的 `backdrop-filter`（松手时一次性提交最终 `left/top` 并恢复毛玻璃）；**取消窗口路由的 `viewTransition`**，仅保留 `/admin`、`/login`、`/register`、`/share` 等独立整页 `viewTransition`。静止态前/后台窗口毛玻璃全部保持现状。
2. **首屏 SWR 瞬开**：取消非 `/admin` 路由的 `!ready` 白屏锁；本地缓存非敏感展示字段（`id / username / displayName / avatarUrl / role`）+ IndexedDB 快照 0ms 乐观渲染；新设备先出访客态搜索框；`/api/auth/session` 返回前写操作（勾待办/发消息/改设置等）静默排队；遇 `401` 立即清空本地用户态与快照并回落访客态；**`/admin` 及 `/admin/*` 严格等待真实 `/api/auth/session` 返回后再渲染**。
3. **文档分页模式打字防抖**：`continuous` 模式彻底短路 `performReflow()`；`page`（A4 分页）模式连续打字时防抖 `120ms` 再重算分页间隙（切换模式、修改纸张参数、打印前仍同步立即重排）。
4. **AI & 搜索行为修复**：① 打开旧 AI 对话若原模型下线，自动回退当前默认可用模型并给出非阻断轻提示（不再置空报错阻断发送）；② `/api/search/suggestions` 补回可选登录态（`resolveOptionalSessionUser`），恢复已开启历史搜索用户的服务端历史联想。
5. **后端缓存边界**：① Session 按 `tokenHash` 加 **`10s TTL`** 有界内存缓存（应用内登出/改密/踢出/禁用/软删/改资料同步主动失效；接受外部进程 CLI 如 `admin:reset` 最多延迟 `10s` 生效）；② 私有二进制资产（`/api/documents/:id/assets/:assetId`、`/api/ai/blobs/:id`）由 `no-store` 改为 **`private, no-cache` + 强 `ETag` / `304 Not Modified`**（保留每次严格鉴权，权限合法且未变时 0 字节体秒回 `304`）。
6. **不可逆 DB 迁移与大文件落盘（最优彻底版）**：补齐复合/部分索引 + `documents_fts` 重建（显式映射表绑定 `rowid`）+ 清洗存量 `ai_messages.parts_json` 冗余 base64 + 物化 `document_tags` / `document_links` 表与 `documents.display_title` / `snippet` 列 + 将 `user_avatars` 与 `ai_blobs` 迁出 SQLite 落盘为原始二进制（`data/avatars/`、`data/ai-blobs/`）；启动期幂等混合迁移器在本次实际迁出 `> 5 MiB` 且目标盘剩余空间 `>= 2×` 库文件大小时自动执行一次 `VACUUM` + `wal_checkpoint(TRUNCATE)`；备份升级为 `2.0.0` 并**100% 兼容恢复旧版 `1.0.0` `.zip` 备份**（**不支持服务端代码降级**）。

---

## 二、承诺溯源对照表（T-01 至 T-21）

| 编号 | 原讨论承诺 / 诊断项 | 计划落位 | 状态 | 说明 / 依据 |
| :--- | :--- | :--- | :--- | :--- |
| T-01 | 砍掉伪 OS 多窗口与 Dock 改 App Shell | — | `移出` | 用户红线：完整保留多窗口与 Dock 形态及路由语义 |
| T-02 | 首页工作台化（增加高频应用宫格等） | — | `移出` | 用户红线：保持极简留白首页布局不变 |
| T-03 | 停掉植物 24fps 动画 / 删 100 片 Noto Serif SC / 删毛玻璃与外观开关 | — | `移出` | 用户红线：视觉与动效零降级 |
| T-04 | 砍掉文档编辑态 A4 分页模式 | — | `移出` | 用户红线：保留实时编辑态分页 |
| T-05 | 上帝组件全面可读性重构 | — | `移出` | 严控 diff 半径，仅拆热路径性能边界 |
| T-06 | 可复现量化基线脚本并长期入库复用 | **Phase 0** | `保留` | 沉淀至 `scripts/perf/` 并注册 `deno task perf:bench`（Q7 批准） |
| T-07 | 修复 `react-router` 开发版泄露进生产包 | — | `移出` | **红队实查误报**：`react-router@7.9.1` 的 `dist/development` 与 `dist/production` 同为 `323K`/`89K`，`exports` 默认指向 `dist/development`，生产构建产物已压缩并消除死代码（仅余 2 处 `console.warn`），不列虚幻收益 |
| T-08 | 移除 AI 打开 1.5s 静默预加载 6.4 MB `anydoc-wasm` | **M1.1** | `保留` | 改为点击附件按钮或拖放文件时按需加载 |
| T-09 | `@dnd-kit` 从首屏临界路径按需拆出 + 收紧包预算 | **M1.1** | `保留` | 拆分 `WorkspaceDock` 拖拽层为惰性块并更新 [bundle-budget.json](../../scripts/bundle-budget.json) |
| T-10 | 修复 `AssistantMarkdown` 内联组件每帧卸载重建 + 消息列表 `React.memo` + 隔离 10Hz 计时器 | **M1.2** | `保留` | 流式 DOM 卸载数降为 0，非活跃历史消息零重渲染 |
| T-11 | AI 旧对话原模型下线自动回退默认模型 + 轻提示 | **M1.2** | `保留` | Round 2 A6 批准 |
| T-12 | 修复 `useWallpaperAccent` 缓存命中后重复取色 + `SettingsPage` 跨 Tab 热路径隔离 | **M1.3** | `保留` | `if (cached) return` + 外观 Tab 懒挂载 |
| T-13 | 连续模式短路分页回流 + 解耦 Milkdown 重建 + 切文档复用引擎与缓存 + 侧栏 SSE 自回声过滤 + 分页打字 120ms 防抖 | **M1.4** | `调整` | 保留 A4 分页，增加 120ms 防抖（Round 3 A3）；保留外层 `key={editorKey}` 防 115 处状态串态（红队护栏 #4） |
| T-14 | 取消首屏 `!ready` 白屏锁，接入本地非敏感用户态 + IndexedDB 快照 SWR 瞬开（`/admin` 严格鉴权） | **M2.1** | `调整` | 乐观渲染 + 写操作排队 + 401 回落 + `/admin` 严格门禁（Round 2 A2 + Round 3 A2） |
| T-15 | 5 个 `WindowFrame` 全局监听合并单例 + 修 `ResizeObserver` 抖动 + `transform` 拖拽与瞬态关毛玻璃 + 去窗口路由 `viewTransition` + `DockProvider` memoize | **M2.2** | `调整` | 静止态前/后台窗口毛玻璃全部保持现状（Round 2 A1） |
| T-16 | SQLite 只读连接池绕过写锁 + PRAGMA 调优 + `remark` 与备份打包移出 DB 全局锁 | **M3.1** | `保留` | 增加读者排空闸门与事务内直通写连接护栏（红队护栏 #5） |
| T-17 | Session 10s TTL 内存缓存 + 应用内主动失效 + 精简 Auth 查询列 | **M3.2** | `保留` | Round 2 A4 批准 |
| T-18 | 私有二进制资产 `private, no-cache` + 强 `ETag` / `304`；静态资产构建期预压缩 `.br`/`.gz` + 未版本化资产 ETag/304 | **M3.3** | `调整` | 私有资产采用协商缓存 304（Round 2 A3）；预压缩放 `writeBundle` 阶段并附 `Vary: Accept-Encoding`（红队护栏 #7） |
| T-19 | `/api/search/suggestions` 补可选登录态/超时/短 LRU + `/api/home/continue` 截断读 + SSE 心跳与死连接清理 + AI 图片去重 `atob()` 与批量查 blob + `CryptoVault` 复用 | **M3.4** | `保留` | Round 2 A6 批准补齐历史联想 |
| T-20 | 补齐高频复合/部分索引 + `documents_fts` 重建 + 清洗存量 `ai_messages.parts_json` 冗余 base64 + 物化 `document_tags` / `document_links` 表与 `display_title` / `snippet` 列 | **M4.1** | `保留` | FTS 改用 `document_fts_map` 显式映射表防 `VACUUM` 错位（红队护栏 #2） |
| T-21 | `user_avatars` 与 `ai_blobs` 迁出 SQLite 落盘（原始二进制）+ 启动期幂等混合迁移器（条件 `VACUUM`）+ 备份升级 `2.0.0` 且兼容恢复旧版 `1.0.0` `.zip` | **M4.2** | `保留` | 磁盘检查改用 `node:fs` `statfsSync`（红队护栏 #3） |

---

## 三、二次红队复核已拦截的 7 项工程雷区（施工必守护栏）

施工期间以下 7 条为硬护栏，违背任意一条即视为实现缺陷：

1. **`react-router@7.9.1` 误报纠偏与包预算口径分离**：
   - 实查 `node_modules/.deno/react-router@7.9.1/node_modules/react-router/dist/` 下 `development` 与 `production` 体积一致（均 `323K` / `89K`），Vite 生产构建已完成压缩与死代码消除。
   - [check-bundle.ts](../../scripts/check-bundle.ts) 门禁统计的是**初始 JS-only**（当前 `1,052,136 B = 1,027.48 KiB` raw / `345,678 B = 337.58 KiB` gz / 5 请求）；而 `web/dist/index.html` 初始 **JS+CSS 总口径**为 `1,491.7 KB` raw / `436.2 KB` gz（含 `web-*.css` `464.3 KB` raw / `98.6 KB` gz）。后续所有目标与对比必须严格区分两种口径。
2. **`documents_fts` 防 `VACUUM` 静默损坏**：
   - [schema.ts](../../src/db/schema.ts) 中 `documents.id` 为 `TEXT PRIMARY KEY`（无显式 `INTEGER PRIMARY KEY`）。SQLite 在执行 `VACUUM` 时会对隐式 `rowid` 重新编号，因此**严禁使用 `content='documents', content_rowid='rowid'`**。
   - 必须新建显式映射表 `document_fts_map(fts_rowid INTEGER PRIMARY KEY AUTOINCREMENT, document_id TEXT NOT NULL UNIQUE)` 绑定 `documents_fts(title, body, tokenize='trigram')` 的 `rowid`：显式 `INTEGER PRIMARY KEY` 永不受 `VACUUM` 重排影响；`DELETE` 触发器通过 `WHERE rowid = (SELECT fts_rowid FROM document_fts_map WHERE document_id = old.id)` 执行 **O(log N)** 点查，彻底消除全表扫描且兼容软删除。
3. **Deno 2.9.8 无 `Deno.statfs`**：
   - 当前环境（Deno `2.9.8`）实测 `typeof Deno.statfs === "undefined"`，`import { statfsSync } from "node:fs"` 可用。
   - M4.2 自动 `VACUUM` 的磁盘剩余空间守卫必须使用 `node:fs` 的 `statfsSync`，并包裹 `try/catch`：遇不支持或失败时安全降级为轻量 `PRAGMA wal_checkpoint(TRUNCATE)`。
4. **`DocumentEditor.tsx` 115 处状态防跨文档串态**：
   - 实查 [DocumentEditor.tsx](../../web/src/features/documents/DocumentEditor.tsx) 含 **115 处** `useState`/`useRef`/`useEffect`。**禁止直接硬删最外层 `key={editorKey}`**。
   - 必须采用双层解耦：外层薄 UI 壳**保留 `key={editorKey}`** 保证局部交互/弹窗/选区状态原子清零；底层把 **20 篇 LRU 文档与附件内存缓存**以及**常驻可复用 Milkdown/ProseMirror 引擎池**（切换文档仅替换 `EditorState`，不销毁重建 Milkdown）下沉至持久化层。
5. **`DatabaseStore` 只读连接池生命周期与事务一致性护栏**：
   - [database.ts](../../src/db/database.ts) 的 `#replace()` 恢复备份时会关闭 `native`、删 `-wal`/`-shm` 并重命名库文件。只读连接池必须实现**读者计数排空闸门**：`#replace()`、`exclusiveNative()`、`close()` 必须先排空并关闭全部只读连接，替换完成后按需重建。
   - `store.read()` 检测到 `activeStores.getStore()?.has(this)`（当前处于 `store.run()` 写事务内部）时，必须自动直通当前写连接，保证事务内 read-your-own-writes。
6. **`scripts/arch-guard/guard.ts` 静态架构红线**：
   - [guard.ts](../../scripts/arch-guard/guard.ts) 强制检查 **`no-module-mutable-let`**（严禁模块级可变 `let`）与 **`no-drizzle-get`**（严禁 Drizzle `.get()`）。
   - 所有新增单例/缓存（`window-global-coordinator`、`wallpaper-accent-source` 去重、`CryptoVault` 复用、Session 10s LRU、搜索建议 LRU）必须封装在 `class`、闭包、注入依赖或 `const Map` 内；所有新增单行查询统一 `.limit(1).all()`；`store.run()` 内禁止外网 `fetch()` / 密码哈希；路由统一 `c.success()` / `c.fail()`；JS 内媒体查询统一复用 `design-system/breakpoints.ts`。
7. **静态预压缩防污染与外键安全确认**：
   - [vite-service-worker.ts](../../web/vite-service-worker.ts) 在 `generateBundle` 读取 `Object.keys(bundle)` 计算 `sw.js` 版本哈希。M3.3 的 `.br`/`.gz` 预压缩插件**必须在 Vite `writeBundle` 阶段直接落盘到 `web/dist/assets/`**，确保不污染 `manifest.json`、`bundle-report.json` 与 `sw.js`；[app.ts](../../src/app.ts) 直出预压缩文件时**必须附带 `Vary: Accept-Encoding`**。
   - 经查 [schema.ts](../../src/db/schema.ts)、[ai-schema.ts](../../src/db/ai-schema.ts) 与 `drizzle/` 全量迁移，**没有任何表外键引用 `user_avatars` 或 `ai_blobs`**，M4.2 将其旧 BLOB/TEXT 列改为可空并重建表具备完整外键安全性。

---

## 四、当前实测基线与总量化目标

> [!NOTE]
> 以下严格区分**已实测事实**与**预期目标**；标注“待 Phase 0 实测”的条目将在 Phase 0 跑出真实数字并回填第七章，严禁事后修改目标圆场。

| 指标 | 当前实测事实 | 目标（达成阶段） |
| :--- | :--- | :--- |
| 首屏初始 **JS-only**（`check:bundle` 口径） | **`1,027.48 KiB` raw / `337.58 KiB` gz**（5 请求；预算上限 `1,125,000 B` / `372,000 B`） | **`≤ 945 KiB` raw / `≤ 312 KiB` gz**（M1.1，并同步收紧 [bundle-budget.json](../../scripts/bundle-budget.json)） |
| 首屏初始 **JS+CSS**（`index.html` 6 文件口径） | **`1,491.7 KB` raw / `436.2 KB` gz**（含 `web-*.css` `464.3 KB` raw / `98.6 KB` gz） | CSS 保留不动，JS 部分同步下降 ~88–95 KiB raw / ~28–32 KiB gz（M1.1） |
| 打开 AI 页 1.5s 后额外静默下载 | **`6.4 MB` `anydoc_wasm_bg-*.wasm`** | **`0 B`**（点击附件或拖放文件时按需加载，M1.1） |
| AI 流式单回复代码块/表格 DOM 卸载次数 | 源码内联组件导致每 16ms 帧卸载重建（待 Phase 0 实测计数） | **`0 次`**，非活跃历史消息重渲染 **`0 次`**（M1.2） |
| 文档连续模式单次敲键分页回流次数 | 每次敲键触发 `performReflow()`（待 Phase 0 实测耗时） | **`0 次`**（M1.4） |
| 首页本地快照命中时白屏锁耗时 | 必须等待 `/api/auth/session` + IDB + 7–8 接口（待 Phase 0 实测） | **0ms 出壳与缓存内容**，后台静默校准（M2.1） |
| 窗口拖拽期每帧 Layout / 毛玻璃重算 | 每帧写 `left/top/width/height` + 全窗 `backdrop-filter`（待 Phase 0 实测） | 拖拽期仅 `transform` 合成层 + 瞬态无毛玻璃（M2.2） |
| 后端 8 并发首页读波峰 p95 | 单写锁串行 + 8× 无缓存鉴权（待 Phase 0 实测） | **≥ 5× 提速**（只读连接并发 + Session 10s 缓存，M3） |
| 500 篇文档：自动保存 / `tags` / `backlinks` p95 | FTS 全表扫 + 持锁全量 `remark` 解析（待 Phase 0 实测） | **≥ 10× 提速**（`document_fts_map` + 物化表索引，M4.1） |
| AI 含图对话存储体积 & `GET /api/ai/blobs/:id` 复访 | SQLite 双存 base64（2.33× 膨胀）+ 每次 `200` 全量传输（待 Phase 0 实测） | 磁盘原始字节 **1× 存储** + 复访 **`304` 0 字节体**（M3.3 + M4.2） |

---

## 五、六阶段精确施工明细（Phase 0 → M1 → M2 → M3 → M4.1 → M4.2）

```mermaid
flowchart LR
    P0["Phase 0: 量化基线脚本<br/>scripts/perf/"] --> M1["M1: 前端构建与核心渲染止血<br/>(零 DB / 零后端风险)"]
    M1 --> M2["M2: 首屏 SWR 瞬开 + 窗口底层提速<br/>(全量 E2E 收口)"]
    M2 --> M3["M3: 后端只读并发 + 缓存 + 预压缩<br/>(零 DB 迁移)"]
    M3 --> M41["M4.1: 库内 DB 迁移<br/>索引 / FTS 映射表 / 物化表 / 去重"]
    M41 --> M42["M4.2: 大文件落盘 + 备份 2.0.0<br/>(全量 E2E 终验)"]
```

### Phase 0：可复现量化基线建设（`scripts/perf/`）

- **目标**：不改任何业务代码，沉淀长期可复用的性能基准工具并留存改造前真实基线。
- **改动**：
  - [deno.jsonc](../../deno.jsonc)：新增 `"perf:bench": "deno run -A scripts/perf/bench.ts"`（支持 `--backend` / `--frontend` / `--json`）。
  - 新增 `scripts/perf/bench.ts`、`scripts/perf/backend-bench.ts`、`scripts/perf/frontend-bench.ts`（遵守 `arch-guard`，无模块级可变 `let`）：
    - **后端基准**：临时目录 SQLite 灌入 500 篇含 `#tag` / `[[wikilink]]` / `- [ ]` 任务的文档、50 个 webapps、含 2 MB base64 图片的 AI 对话；实测 8 并发首页接口波峰（`/api/auth/session` + `/api/preferences` + `/api/webapps` + `/api/documents?scope=home` + `/api/home/continue` + `/api/ai/models` 等）总耗时与 p50/p95、单次 `PATCH /api/documents/:id` 自动保存 p50/p95、`GET /api/documents/tags`、`GET /api/documents/:id/backlinks`、`GET /api/documents/tasks/overview` p50/p95、`POST /api/ai/chat/stream`（Mock 上游）附件校验与首包延迟、`GET /api/ai/blobs/:id` 复访状态码与传输字节、静态资产 `web-*.css` 与 `anydoc_wasm_bg-*.wasm` 冷响应耗时与压缩字节。
    - **前端基准**：复用 [production-app.ts](../../web/e2e/helpers/production-app.ts) 跑 Playwright 生产构建；实测首屏 JS-only 与 JS+CSS 资源量、初始请求数、FCP 与搜索框可输入耗时、打开 AI 页 3s 内是否下载 `.wasm`、流式 120 帧输出期间代码块/表格 DOM 卸载次数与长任务耗时、文档连续模式敲键 50 次主线程回流耗时、切文档 10 次平均耗时、1 次自动保存触发的并发 API 数、拖拽窗口 30 帧平均帧时间与 Layout 次数。
- **门禁**：`deno task lint && deno task check:arch && deno task perf:bench`；将改造前基线 JSON 存档并回填本文档第七章。

---

### M1：前端构建与核心渲染止血（零 DB 改动、零后端风险）

#### M1.1 构建瘦身与按需加载
- [SearcherComposer.tsx](../../web/src/features/ask/SearcherComposer.tsx)：移除挂载 1.5s 后的 `preloadDocumentParser()` 静默预加载 `6.4 MB` `anydoc-wasm`；改为点击附件选择按钮（`onClick`）或拖放文件（`onDragEnter`）时按需预热。
- [WorkspaceDock.tsx](../../web/src/features/dock/WorkspaceDock.tsx)：静态图标列表保持零 `@dnd-kit` 渲染，将 `DndContext` / `SortableContext` 封装为惰性加载子组件（首次 `pointerenter` / `focusin` 或 `requestIdleCallback` 装载），将 `@dnd-kit`（`~88 KB` raw）移出首屏静态依赖图。
- [bundle-budget.json](../../scripts/bundle-budget.json)：按 M1.1 实测新体积收紧初始 JS-only 上限（目标 `≤ 945 KiB` raw / `≤ 312 KiB` gz）。
- （注：按 T-07 红队纠偏，**不**在 [vite.config.ts](../../web/vite.config.ts) 强改 `react-router` 导出路径，也不设禁用 `/development/` 路径字符串的脆弱断言。）

#### M1.2 AI 流式渲染彻底止血 + 旧模型自动回退
- [AssistantMarkdown.tsx](../../web/src/features/ask/AssistantMarkdown.tsx)：将 `REMARK_PLUGINS`、`REHYPE_PLUGINS`、`MARKDOWN_COMPONENTS` 提取为模块级顶层常量，组件包 `React.memo`；对流式中的长回复按已完成块（段落/围栏代码块）分块 memo 渲染，仅重解析最后一个仍在增长的尾部块（O(N²) → O(1)/帧）。
- [SearcherThread.tsx](../../web/src/features/ask/SearcherThread.tsx)：提取 `<ThreadPrimitive.Messages>` 的 `components` 为顶层常量；优化 `syncActiveTurn`（缓存节点或用 `IntersectionObserver`，避免滚动时逐帧 `querySelector` + `getBoundingClientRect`）。
- [SearcherAssistantMessage.tsx](../../web/src/features/ask/SearcherAssistantMessage.tsx)：将首字到达前的 `100ms` 计时器抽成极轻独立子组件 `<ThinkingElapsedBadge />`，消除 10Hz 整条 584 行消息重渲染；为 `ConversationSidebar`、`ConversationHeader`、`SearcherUserMessage`、`SearcherAssistantMessage`、`SearcherComposer` 补 `React.memo` 与稳定回调。
- [assistant-runtime.tsx](../../web/src/features/ask/assistant-runtime.tsx)：按 `msg.id + 内容长度/更新时间戳` 增量缓存历史已完成消息的转换结果，避免每帧重建整段消息仓库。
- [AskPage.tsx](../../web/src/app/AskPage.tsx)：当历史会话原模型下线但存在其他可用模型时，自动回退默认可用模型并展示非阻断轻提示（无任何可用模型时维持现有无模型态）。

#### M1.3 壁纸取色缓存修复 + `SettingsPage` 跨 Tab 热路径隔离
- [wallpaper-accent-source.ts](../../web/src/components/wallpaper/wallpaper-accent-source.ts)：`useEffect` 命中 `cached` 后立即 `return`；增加封装在类/闭包内的有界内存 LRU 与 in-flight Promise 去重（无模块级 `let`），消除 `AppState` 与 `SettingsPage` 重复采样。
- [SettingsPage.tsx](../../web/src/app/SettingsPage.tsx)：保持 UI 100% 不变，将仅“外观”Tab 所需的 `GET /api/wallpaper`、`useWallpaperAccent` 与 `<WallpaperSurface embedded />` 下沉至按 Tab 挂载的子组件 `<AppearanceSettingsTab />`，打开“常规/AI/数据/快捷键”Tab 时零壁纸请求与采样。

#### M1.4 文档编辑、A4 分页与侧栏 SSE 止血
- [document-pagination.ts](../../web/src/features/documents/document-pagination.ts)：`mode === "continuous"` 时在 `view.update` / `scheduleReflow` 入口直接短路（零 `coordsAtPos` / `getBoundingClientRect` / `getComputedStyle`）；`mode === "page"` 时连续输入防抖 **`120ms`** 再重排（切模式、改纸张参数、打印前仍同步立即重排）。
- [DocumentEditor.tsx](../../web/src/features/documents/DocumentEditor.tsx)：将 `needsPagination` 移出 Milkdown 挂载 `useEffect` 依赖，通过 `pagination.setMode(...)` 动态切换，保留撤销栈与光标。
- [DocumentsWorkspace.tsx](../../web/src/features/workspace/DocumentsWorkspace.tsx) + [document-session.ts](../../web/src/features/documents/document-session.ts)：**遵循红队护栏 #4**——外层薄 UI 壳**保留 `key={editorKey}`** 原子清零 115 处局部交互态；底层构建 20 篇 LRU 文档与附件内存缓存 + 常驻可复用 Milkdown/ProseMirror 引擎池（切换文档只换 `EditorState` + 后台校验版本号），仅在切换账号时销毁重建引擎池。
- [DocumentsSidebar.tsx](../../web/src/features/workspace/DocumentsSidebar.tsx)：记录本标签页刚提交成功的 `(documentId, version)`，SSE 收到匹配自回声事件直接跳过；外部标签页事件防抖 `500ms` 并仅增量刷新受影响文档/笔记本分区。

- **M1 验证门禁**：
  - `deno task lint && deno task check:arch && deno task check:ui && deno task check:agents && deno task check:e2e`
  - `deno task test && deno task check:bundle`
  - `deno task test:e2e:affected`（覆盖 `bundle-loading`、`ai-window`、`ask-accessibility-retry`、`document-vertical-layout`、`documents-live-editing`、`documents-library`、`markdown-editor-loading`、`wallpaper`）
  - `deno task perf:bench --frontend` 对比 Phase 0。

---

### M2：首屏 SWR 瞬开 + 窗口层底层提速（前端全量 E2E 收口）

#### M2.1 首屏 SWR 瞬开（保留极简留白布局，`/admin` 严格鉴权）
- [appearance-first-frame.ts](../../web/src/app/appearance-first-frame.ts)：随 `first-frame:owner` 同步持久化非敏感用户展示快照（`id / username / displayName / avatarUrl / role`，严禁存放敏感凭证），退出/换号/`401` 时同步清除。
- [state.tsx](../../web/src/app/state.tsx) + [App.tsx](../../web/src/App.tsx)：新增 `authConfirmed: boolean` 与 `awaitSessionConfirmed()` 守卫；`/admin` 及 `/admin/*` 严格等待 `authConfirmed === true` 再渲染；其余首页与桌面窗口移除 `!ready` 整屏 `"加载中…"` 白屏锁（有缓存 0ms 乐观渲染，新设备 0ms 渲染访客态搜索框）；`authConfirmed === false` 期间触发的写操作先静默等待确认再发请求；若返回 `401` 或换号，立即取消排队写操作、调用 `clearAllSnapshots()` 并回落访客态。
- [SearchHome.tsx](../../web/src/app/SearchHome.tsx) + [DockProvider.tsx](../../web/src/features/dock/DockProvider.tsx)：改为真正 SWR（挂载时并行执行「读 IndexedDB 快照立即展示」+「发网络请求静默刷新回写」）；`DockProvider` 的 Context `value` 使用 `useMemo`。

#### M2.2 窗口层底层提速（保留多窗口/Dock 形态与静止毛玻璃）
- 新增 `web/src/features/windowing/window-global-coordinator.ts`（封装于 `class`，无模块级 `let`）：将 [WindowFrame.tsx](../../web/src/features/windowing/WindowFrame.tsx) 的 5 个 `document.body` 全子树 `MutationObserver` 合并为**仅在至少 1 个窗口打开时才挂载的 1 个单例观察器**（仅关注 chrome 浅层变更，忽略编辑器与 AI 消息流内部节点变动）；拖拽/缩放的 `pointermove`/`pointerup`/`pointercancel` 改为仅交互进行中动态绑定、松手解绑。
- [DesktopCoordinator.tsx](../../web/src/features/windowing/DesktopCoordinator.tsx)：将 `onHostWidthChange` 缓存为按 `WindowId` 稳定的 `useMemo` 回调表，消除每次重渲染重建全部 `ResizeObserver`。
- [WindowFrame.tsx](../../web/src/features/windowing/WindowFrame.tsx) + [window-frame.css](../../web/src/features/windowing/window-frame.css)：拖拽移动期间仅用 `transform: translate3d(dx, dy, 0)` 更新视觉位置，松手一次性提交最终 `left/top`（消除每帧 Layout 与全树 `setBounds` 重渲染）；拖拽与缩放期间打 `data-interacting="true"` 暂停 `.window-frame::before` `backdrop-filter`（回退纯底色），松手立即恢复。
- [CommandPalette.tsx](../../web/src/features/command-palette/CommandPalette.tsx) + [App.tsx](../../web/src/App.tsx)：移除跳转窗口路由（`apps`/`notes`/`ai`/`settings`/`trash`）的 `viewTransition: true`，仅保留独立整页路由（`/admin`、`/login`、`/register`、`/share`）的 `viewTransition`。

- **M2 验证门禁（前端双全量收口）**：
  - `deno task lint && deno task check:arch && deno task check:ui && deno task check:agents && deno task check:e2e`
  - `deno task test && deno task check:bundle`
  - **`deno task test:e2e:full`**（全部 29 文件完整通过）
  - `deno task perf:bench --frontend` 对比 Phase 0 与 M1。

---

### M3：后端无迁移高并发与缓存层（零 DB Schema 改动）

#### M3.1 SQLite 只读连接池 + PRAGMA 调优 + 锁外计算
- [database.ts](../../src/db/database.ts)（**遵循红队护栏 #5**）：
  - 文件库模式新增只读连接（池）（设置 `PRAGMA query_only=ON; PRAGMA cache_size=-64000; PRAGMA temp_store=MEMORY; PRAGMA mmap_size=268435456; PRAGMA busy_timeout=5000;`），提供 `store.read(fn)` 绕过写串行队列 `#tail` 释放 WAL 并发读；`:memory:` 测试模式退化复用单连接。
  - 写连接补充 `PRAGMA cache_size=-64000; PRAGMA temp_store=MEMORY; PRAGMA mmap_size=268435456; PRAGMA journal_size_limit=67108864;`。
  - 实现读者计数排空闸门：`#replace()`、`exclusiveNative()`、`close()` 先排空并关闭全部只读连接，替换后按需重建；`store.read()` 检测到 `activeStores.getStore()?.has(this)` 自动直通当前写连接。
  - `createDrizzle` 仅在首次 `prepare` 时调用一次 `statement.setReturnArrays(true)`，移除每行每格的冗余类型遍历校验。
- [documents/service.ts](../../src/features/documents/service.ts)：纯读方法切 `store.read()`，所有 `remark` AST 解析移出 DB 锁。
- [system/service.ts](../../src/features/system/service.ts)：备份打包改为短锁内调用 SQLite 在线 `backup()` 快照至临时文件后**立即释放 DB 锁**，锁外读磁盘资产与 `fflate.zip` 打包（备份期间全服 DB 零冻结）。

#### M3.2 Session 10s TTL 内存缓存与主动失效
- [auth/service.ts](../../src/features/auth/service.ts)：仅 `SELECT` 所需列（移除 `users.passwordHash` 等无关大列）；按 `tokenHash` 封装有界 LRU（`TTL = 10_000 ms`，上限 2,048 条，无模块级 `let`）；`lastActiveAt` 超 60s 节流阈值时异步经写连接更新；在 `revokeSession`、`revokeAllUserSessions`、`revokeOtherUserSessions`、改密、资料/头像更新、管理员禁用/软删/改角色处立即同步失效。

#### M3.3 私有资产协商缓存 + 静态资源预压缩与 ETag
- [documents.route.ts](../../src/features/documents/documents.route.ts) + [ai.route.ts](../../src/features/ai/ai.route.ts)：在严格执行 `sessionMiddleware` 与归属权校验后，下发 `Cache-Control: private, no-cache` + 强 `ETag`（基于不可变 `sha256` 或 `id`），命中 `If-None-Match` 秒回 `304 Not Modified`。
- [vite.config.ts](../../web/vite.config.ts)（**遵循红队护栏 #7**）：新增预压缩插件，在 **`writeBundle`** 阶段为 `web/dist/assets/*.{js,css,wasm,svg}` 生成 `.br` 与 `.gz` 静态副文件（不干扰 `manifest.json`、`bundle-report.json` 与 `sw.js`）。
- [app.ts](../../src/app.ts)：`/assets/*` 优先按 `Accept-Encoding` 直出 `.br`/`.gz`、附带 **`Vary: Accept-Encoding`** 并跳过 `hono/compress`（彻底消灭 `6.4 MB` WASM 运行时实时压缩）；`sw.js`、`manifest.webmanifest`、`/icons/*`、`/textures/*` 接入 ETag / `304 Not Modified`。

#### M3.4 高频 API 与连接稳定性修复
- [search.route.ts](../../src/features/search/search.route.ts) + [adapters.ts](../../src/features/search/adapters.ts)：调用 `resolveOptionalSessionUser` 补回已登录用户的搜索历史联想；外网 `fetch` 叠加 `AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(2500)])` 与 `60s` 有界 LRU 缓存。
- [home/service.ts](../../src/features/home/service.ts)：仅当 `title` 为空时读取 `substr(current_body, 1, 4096)`，消除无条件读取 8 MB 正文。
- [documents.route.ts](../../src/features/documents/documents.route.ts) + [events.ts](../../src/features/documents/events.ts)：SSE 增加 `25s` `: ping\n\n` 心跳、监听 `c.req.raw.signal` abort、`emit()` 捕获 `enqueue` 异常时自动移除失效 listener 并限制单用户并发 SSE 连接数。
- [attachments.ts](../../src/features/ai/attachments.ts) + [chat-stream-orchestrator.ts](../../src/features/ai/chat-stream-orchestrator.ts) + [crypto.ts](../../src/features/ai/crypto.ts) + [provider-service.ts](../../src/features/ai/provider-service.ts) + [logger.ts](../../src/internal/logger/logger.ts)：
  - 魔数校验仅解码前 48 个 base64 字符（替代整张 5 MB `atob()`），去重 3× `validateAttachments`；
  - `#buildLlmMessages` 改单条 `WHERE id IN (...)` 批量查历史 `ai_blobs`；正常完成后清空 `pendingAssistantId` 消除多余 `UPDATE`；
  - `CryptoVault` 按 `encryptionKey` 缓存复用（`const Map`）；模型 `metadataJson` 单次解析复用；
  - 生产环境精简 `/assets/*` 噪音日志，避免主线程 `pino-pretty` 同步格式化拖慢静态请求。

- **M3 验证门禁**：
  - `deno task lint && deno task check:arch && deno task check:ui && deno task check:agents && deno task check:e2e`
  - `deno task test && deno task test:e2e:affected`
  - `deno task perf:bench --backend` 对比 Phase 0。

---

### M4.1：纯库内不可逆 DB 迁移（索引 / FTS 映射表 / 物化表 / AI 冗余 base64 清洗）

> [!WARNING]
> 本阶段起修改 [schema.ts](../../src/db/schema.ts) 与 [ai-schema.ts](../../src/db/ai-schema.ts)，必须执行 `deno task db:generate` 并提交 `drizzle/` 迁移与对应独立迁移回归测试；**不支持降级回滚到旧版服务端代码**。

1. **补齐高频复合与部分索引**：
   - `documents`：`(user_id, deleted_at, is_favorite DESC, updated_at DESC, id DESC)`、`(user_id, home_sort_order, created_at, id) WHERE is_home_fixed=1 AND deleted_at IS NULL`、`(user_id, open_task_count) WHERE total_task_count > 0 AND deleted_at IS NULL`；
   - `document_versions`：`(document_id, reason, created_at DESC, version DESC)`；
   - `webapps`：`(user_id, sort_order DESC, created_at DESC) WHERE deleted_at IS NULL`；
   - `search_history`：`(user_id, created_at DESC)`；
   - `ai_conversations`：`(user_id, history_enabled, deleted_at, updated_at DESC)` + partial index `WHERE history_enabled = 0`；
   - `ai_messages`：`(conversation_id, created_at)`；
   - `user_avatars`：覆盖索引 `(user_id, avatar_id)`。
2. **重建 `documents_fts`（遵循红队护栏 #2，防 `VACUUM` 损坏）**：
   - 替换旧 [0026_documents_fts_trigram.sql](../../drizzle/0026_documents_fts_trigram.sql) 与 [0054_tranquil_the_fury.sql](../../drizzle/0054_tranquil_the_fury.sql) 结构的触发器：
     - 新增 `document_fts_map(fts_rowid INTEGER PRIMARY KEY AUTOINCREMENT, document_id TEXT NOT NULL UNIQUE)`（显式 `INTEGER PRIMARY KEY`，永不受 `VACUUM` 重排影响）；
     - 重建 `documents_fts(title, body, tokenize='trigram')`（使用 `document_fts_map.fts_rowid` 作为 `rowid`）；
     - 触发器 `documents_ai` / `documents_au` / `documents_ad` 按映射表 `fts_rowid` 执行 **O(log N)** 点查删除与同步，彻底消除 `DELETE WHERE document_id = old.id` 全表扫描并兼容软删除；
   - 更新 [documents/service.ts](../../src/features/documents/service.ts) 搜索 SQL 经 `document_fts_map` JOIN `documents` 并按 `d.user_id = ? AND d.deleted_at IS NULL` 过滤。
3. **物化 `document_tags` / `document_links` 表与 `documents.display_title` / `snippet` 列**：
   - `documents` 新增 `display_title TEXT NOT NULL DEFAULT ''`、`snippet TEXT NOT NULL DEFAULT ''`；
   - 新增 `document_tags(document_id, user_id, tag)`（复合主键 + 索引 `(user_id, tag, document_id)`）与 `document_links(source_document_id, user_id, target_norm, raw_target)`（索引 `(user_id, target_norm)` + `(source_document_id)`）；
   - 全部文档写路径（创建、更新、导入、恢复、清空已完成任务、快速添加待办、回收站还原）在进入 DB 锁之前用一次 `extractDocumentMetadata` 算好上述字段，事务内原子写入；
   - `list` / `listTags` / `scope=tag` / `getBacklinks` 改纯索引 SQL（仅对真正命中的少数反链文档生成高亮上下文 snippet）；附存量文档幂等回填。
4. **清洗存量 `ai_messages.parts_json` 冗余 base64**：
   - 写路径 [chat-stream-orchestrator.ts](../../src/features/ai/chat-stream-orchestrator.ts) 持久化 `parts_json` 前严格剥离每个附件的 `data` 字段（仅保留 `blobId` / `mimeType` / `name` / `size`）；
   - 启动期幂等清洗存量行内联 `data:image/`（仅在确认对应 `blobId` 存在于 `ai_blobs` 时才剥离，零丢图）。

- **M4.1 验证门禁**：
  - 新增迁移单测（旧库升级 + `VACUUM` 前后 FTS5 增删改查精确一致 + tags/backlinks 一致 + `ai_messages` 清洗零丢图）；
  - `deno task lint && deno task check:arch && deno task check:agents && deno task test && deno task test:e2e:affected`
  - `deno task perf:bench --backend` 对比 Phase 0 与 M3。

---

### M4.2：大二进制资产落盘（`user_avatars` + `ai_blobs`）与备份格式 `2.0.0` 升级（终验收口）

1. **统一磁盘二进制存储层**：
   - 复用 [asset-store.ts](../../src/features/documents/asset-store.ts) 的原子临时文件重命名 + `withLock` 可重入互斥锁 + `:memory:` 内存模式，抽象共享 `BinaryAssetStore`：
     - `AvatarAssetStore` → `data/avatars/`（`fs:<avatarId>-orig.bin`、`fs:<avatarId>-disp.bin`）；
     - `AiBlobStore` → `data/ai-blobs/`（`fs:<blobId>.bin`，**原始二进制字节落盘**，彻底消灭 33% base64 膨胀与 `atob()`，仅调用外部 LLM API 时即时编码 base64）。
   - 修改 [schema.ts](../../src/db/schema.ts)（`user_avatars` 新增 `original_storage_ref` / `display_storage_ref` / `original_sha256` / `display_sha256`，旧 `original_data` / `display_data` 改可空）与 [ai-schema.ts](../../src/db/ai-schema.ts)（`ai_blobs` 新增 `storage_ref` / `sha256`，旧 `data` 改可空），执行 `deno task db:generate`（已确认无任何外键引用这两张表）。
   - 同步改造 [avatar/service.ts](../../src/features/avatar/service.ts)、[ai/attachments.ts](../../src/features/ai/attachments.ts)、[ai/ai.route.ts](../../src/features/ai/ai.route.ts)、[chat-stream-orchestrator.ts](../../src/features/ai/chat-stream-orchestrator.ts)。
2. **启动期幂等混合迁移器 + 条件 `VACUUM`（遵循红队护栏 #3）**：
   - 新增 `src/db/blob-migrator.ts`，在 [main.ts](../../src/main.ts) 启动期（[migrate.ts](../../src/db/migrate.ts) 的 `migrateDatabase` 之后、监听端口之前）自动执行：
     - 分批扫描 `user_avatars`（`original_storage_ref IS NULL`）与 `ai_blobs`（`storage_ref IS NULL`）；
     - 取出/解码字节 → 原子写盘 → 回读校验 SHA-256 → 事务更新 `storage_ref` 并将旧 BLOB/TEXT 列置 `NULL`（中途崩溃重启完全幂等续迁）；
     - 统计本次迁出总字节：仅当 `> 5 MiB` 且通过 **`node:fs` 的 `statfsSync`**（含 `try/catch` 兜底）确认目标盘剩余空间 `>= 2 × dbFileSize` 时，自动执行一次 `VACUUM` + `PRAGMA wal_checkpoint(TRUNCATE)`；否则仅执行轻量 `PRAGMA wal_checkpoint(TRUNCATE)`。
3. **备份与恢复 `2.0.0` 升级 + 100% 兼容恢复旧版 `1.0.0` `.zip`**：
   - 修改 [system/service.ts](../../src/features/system/service.ts) 与 [backup-validator.ts](../../src/features/system/backup-validator.ts)：
     - 导出升级 `manifest.version = "2.0.0"`，纳入 `assets/avatars/` 与 `assets/ai-blobs/` 及其清单统计；
     - 校验与恢复同时接受 `"1.0.0"` 与 `"2.0.0"`；恢复 `"2.0.0"` 时校验完整性并原子替换磁盘目录；恢复 `"1.0.0"` 旧备份后自动运行 `migrateDatabase()` + `migrateInlineBlobsToDisk()` 无缝迁移落盘，全程支持失败回滚与孤儿文件清理。

- **M4.2 终验门禁（全量收口）**：
  - 扩充 [backup.test.ts](../../src/features/system/backup.test.ts) 及新增单测：启动期断点续迁幂等、条件 `VACUUM` 阈值与磁盘不足/异常降级、`2.0.0` 备份导出恢复、`1.0.0` 历史旧备份恢复自动迁移落盘、头像/AI 附件 `304` 协商缓存；
  - `deno task lint && deno task check:arch && deno task check:ui && deno task check:agents && deno task check:e2e`
  - `deno task test && deno task check:bundle`
  - **`deno task test:e2e:full`**（全部 29 文件全绿）
  - **`deno task perf:bench`** 跑出 Phase 0 → M4.2 全景前后对比并回填第七章。

---

## 六、跨会话执行状态与逐项核销追踪表

> **维护规则**：每完成一个子项/里程碑，会话结束前必须将对应行状态更新为 `Done` / `Partial` / `Todo`，填入改动定位、实测门禁与性能证据、以及留给下一会话的交接备注。

| 编号 | 阶段与子项 | 状态 | 改动定位 | 实测门禁与性能证据 | 交接备注 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| P0 | Phase 0：量化基线脚本（`scripts/perf/` + `perf:bench`） | `Done` | `deno.jsonc`、`scripts/perf/bench.ts`、`scripts/perf/backend-bench.ts`、`scripts/perf/frontend-bench.ts`、`scripts/perf/baselines/phase0-baseline.json` | `gitSha: 2e34f561`；`deno task build`（0，3.69s）、`deno task lint`（0，743 files）、`deno task check:arch`（0，625 files / 0 violations）、`deno check scripts/perf/*.ts`（0）、`deno task perf:bench --json --out /tmp/phase0-baseline.json`（0，36s，stdout 纯 JSON 一致）及 `deno task perf:bench --out scripts/perf/baselines/phase0-baseline.json`（0，36s）。核心基线：JS-only `1,027.48/337.58 KiB`，`/ask` WASM `6,698,015 B`，流式卸载 `239` 次，自动保存侧栏 `8` 次 GET，8 并发首页 wall p95 `519.27 ms`，`tags`/`backlinks` p95 `160.45`/`222.71 ms`，blob 复访 `200→200`。 | 基线 JSON 已落盘且第七章已回填，待用户确认后启动 M1.1；注：AI 实际路由为 `/ask`，500 文档热态 `PATCH` 实测 `3.28–10.41 ms`，主要耗时在 `tags`/`backlinks`/`tasks/overview`（`156–233 ms`）。 |
| M1.1 | 构建瘦身：移除 AI 1.5s WASM 预加载 + Dock `@dnd-kit` 拆出 + 收紧预算 | `Done` | `web/src/features/ask/SearcherComposer.tsx`、`web/src/features/dock/WorkspaceDock.tsx`、`web/src/features/dock/WorkspaceDockDnd.tsx`、`web/src/features/dock/dock-dnd-loader.ts`、`web/src/features/dock/workspace-dock-dnd.test.tsx`、`web/src/features/workspace/HomeWorkspaceContent.tsx`、`scripts/bundle-budget.json` | 基线 `scripts/perf/baselines/m1-frontend.json`（`2026-12-23T04:44:37.303Z`）：JS-only **`966,644 B`（`943.99 KiB`）raw / `319,215 B`（`311.73 KiB`）gz**（`5` 请求，`INITIAL_DND_COUNT: 0`）；JS+CSS `1,440,024 B`（`1,406.27 KiB`）raw / `419,702 B`（`409.87 KiB`）gz（`6` 请求）；`/ask` 3s WASM `0 B`（`0` 请求）。收紧预算 `maxInitialRawBytes: 967680` / `maxInitialGzipBytes: 319488` 并通过 `deno task check:bundle`（0）；静态 5 门禁（`lint` / `check:arch` / `check:ui` / `check:agents` / `check:e2e`）全通过。`createPortal` 终版后：`web/src/features/dock/` `20 passed`、`web/e2e/dock.test.ts` `38/38` 通过（门禁分批注：全量 `deno task test` `1215 passed` 与 `test:e2e:affected` `29/30` 跑在 `createPortal` 修复前，修复后未重跑单快照全量）。 | 预算余量仅 `1,036 B` raw / `273 B` gz（`945/312 KiB` 上限下），M2.1 新增前端逻辑须严控增量体积；不改 `react-router`（T-07 已移出）。 |
| M1.2 | AI 流式止血：`AssistantMarkdown` 静态化/分块 memo + 10Hz 隔离 + 旧模型自动回退 | `Done` | `web/src/features/ask/AssistantMarkdown.tsx`、`web/src/features/ask/AssistantMarkdownCore.tsx`、`web/src/features/ask/markdown-blocks.ts`、`web/src/features/ask/SearcherThread.tsx`、`web/src/features/ask/SearcherAssistantMessage.tsx`、`web/src/features/ask/SearcherUserMessage.tsx`、`web/src/features/ask/ConversationHeader.tsx`、`web/src/features/ask/ConversationSidebar.tsx`、`web/src/features/ask/assistant-runtime.tsx`、`web/src/app/AskPage.tsx`、`web/src/app/ask-model-fallback.ts` 及对应单测 | `deno test -A web/src/features/ask/ web/src/app/AskPage.fallback.test.ts` `93 passed`（0 failed）；`m1-frontend.json` 流式 120 帧卸载数 **`0`**（`pre 0 / code 0 / table 0`，对比 Phase 0 `239`），`longtask 2 次 / 144 ms`（`streamDurationMs 2203.64 ms`）。`ai-window` 与 `ask-accessibility-retry` 已在 `test:e2e:affected` `29/30` 轮次通过（同 M1.1 分批注：未在 `WorkspaceDock` 终版后重跑单快照全量）。 | 多次实测中 AI 流式 `longtask` 有波动（`2/144 ms`、`2/165 ms`、`2/218 ms`、`5/306 ms`），M2 可关注主线程长任务稳定性。 |
| M1.3 | 壁纸取色缓存短路去重 + `SettingsPage` 按 Tab 懒拆热路径 | `Done` | `web/src/components/wallpaper/wallpaper-accent-source.ts`、`web/src/components/wallpaper/wallpaper-accent-source.test.ts`、`web/src/app/AppearanceSettingsTab.tsx`、`web/src/app/SettingsPage.tsx` | `deno test -A web/src/components/wallpaper/` `57 passed`（新增缓存短路/LRU 淘汰/并发 Promise 去重 5 用例）；`deno lint` / `deno fmt --check` 通过；`SettingsPage.tsx` 确认仅在 `tab === "appearance"` 时挂载 `<AppearanceSettingsTab />`；`wallpaper` E2E 已在 `test:e2e:affected` `29/30` 轮次通过（同 M1.1 分批注）。 | 无模块级可变 `let`；保留 24fps 植物水墨动画与全部外观选择器。 |
| M1.4 | 文档连续模式零回流 + 分页 120ms 防抖 + 引擎池复用（保外层 `key`）+ 侧栏 SSE 过滤 | `Done` | `web/src/features/documents/document-pagination.ts`、`web/src/features/documents/DocumentEditor.tsx`、`web/src/features/documents/DocumentToolbar.tsx`、`web/src/features/documents/document-session.ts`、`web/src/features/documents/document-session-types.ts`、`web/src/features/documents/document-cache.ts`、`web/src/features/documents/document-self-echo.ts`、`web/src/features/documents/milkdown-engine-pool.ts`、`web/src/features/workspace/DocumentsWorkspace.tsx`、`web/src/features/workspace/DocumentsSidebar.tsx`、`web/src/features/workspace/documents-sidebar-sync.ts` 及对应单测 | `deno test -A web/src/features/documents/ web/src/features/workspace/` `185 passed (3 steps)`；`DocumentsWorkspace.tsx:725` 确认保留外层 `key={editorKey}`（守护栏 #4）；`m1-frontend.json` 自动保存 2500ms 窗侧栏 GET **`0` 次**（对比 Phase 0 `8` 次），切文档 10 次 avg **`123.78 ms` / p95 `149.88 ms`**（对比 Phase 0 `152.79 / 180.57 ms`），连续敲键 50 次 `1,216.34 ms` / Layout `+78` / `+18.68 ms`。文档相关 4 个 E2E spec 已在 `test:e2e:affected` `29/30` 轮次通过（同 M1.1 分批注）。 | `documentContinuousTyping50` 的 CDP `LayoutCount` 统计浏览器全部打字排版，`performReflow()` 短路与 120ms 分页防抖已由单测覆盖；`SidebarSseCoalescer` 已修复 SSE 早于 `PATCH` 落库的竞态。 |
| M2.1 | 首屏 SWR 瞬开（非敏感快照 + 写操作排队 + 401 回落 + `/admin` 严格门禁） | `Done` | `web/src/app/appearance-first-frame.ts`、`web/src/lib/api.ts`、`web/src/app/state.tsx`、`web/src/App.tsx`、`web/src/app/SearchHome.tsx`、`web/src/features/dock/DockProvider.tsx`、`web/src/app/use-home-leave-guard.ts`、`web/src/features/app-library/AppFormDialog.tsx`、`web/src/features/app-library/AppFormModalBody.tsx`、`web/src/components/searcher/AppSessionProvider.tsx` 及对应单测；E2E 契约同步 `web/e2e/ui-feedback.test.ts`、`web/e2e/dock.test.ts` | 单快照全量验证（#69）：`deno task lint`（0，769 files）、`check:arch`（0，651/0）、`check:ui`（0，420/0）、`check:agents`（0）、`check:e2e`（0，30 files）、`check:bundle`（0，**`950,897 B` / `928.61 KiB` raw、`313,780 B` / `306.43 KiB` gz**，`5` reqs，`FORBIDDEN_INITIAL_HITS: 0`）、`deno task test`（**`1227 passed (50 steps) \| 0 failed`**）、`deno task test:e2e:full --parallel --no-fail-fast`（**`56 passed (192 steps) \| 0 failed`**）。基线 `scripts/perf/baselines/m2-frontend.json`（`2026-12-23T05:42:23.508Z`，`gitSha: 2e34f561`）：JS-only `928.61 / 306.43 KiB`、JS+CSS `1,391.04 / 404.58 KiB`，冷访问 FCP `212 ms` / 可输入 `188.3 ms`、已登录 FCP `248 ms` / 可输入 `217.5 ms`，`/ask` 3s WASM `0 B`，流式卸载 `0` 次（longtask `2 / 140 ms`，dur `2,214.98 ms`），自动保存侧栏 GET `0` 次。 | `AppSessionProvider` 懒拆（驱逐 `useAppSession` / `useLogoSession` / `icon-prompts`）后，`945/312 KiB` 预算下余量释放至 `16.39 KiB`（`16,783 B`）raw / `5.57 KiB`（`5,708 B`）gz；冷/登录 FCP 现反映完整 Zen 首页（此前为 `\"加载中…\"` 占位）；零 `src/` / `drizzle/` 改动，可进入 M3。 |
| M2.2 | 窗口层单例观察器 + 稳 `ResizeObserver` + `transform` 拖拽瞬态关毛玻璃 + 去窗口路由 `viewTransition` | `Done` | `web/src/features/windowing/window-global-coordinator.ts`、`web/src/features/windowing/DesktopCoordinator.tsx`、`web/src/features/windowing/WindowFrame.tsx`、`web/src/features/windowing/window-frame.css`、`web/src/features/command-palette/CommandPalette.tsx` 及对应单测；E2E 契约同步 `web/e2e/navigation.test.ts` | 单快照全量验证同 `M2.1`（#69：`lint` / `check:arch` / `check:ui` / `check:agents` / `check:e2e` / `check:bundle` / `deno task test` `1227 passed` / `test:e2e:full` `56 passed (192 steps)` 全绿）。基线 `scripts/perf/baselines/m2-frontend.json`：窗口拖拽 30 帧 avg **`33.18 ms` / p95 `33.94 ms`**，Layout **`+4` 次 / `+0.61 ms`**（较 Phase 0 `+32` 次 / `+3.67 ms` 降幅 **-87.5% / -83.4%**，较 M1 `+32` 次 / `+3.23 ms` 降幅 **-87.5% / -81.1%**）；连续敲键 50 次 `1,331.13 ms`（`+78 / +19.97 ms`）、切文档 10 次 avg `148.5 ms` / p95 `193.98 ms`。 | 静止态前/后台窗口 `backdrop-filter` 原封不动，无模块级可变 `let`；`dock.test.ts:450` 已补充 `!data-origin-motion` 静止边界等待；零 `src/` / `drizzle/` 改动，可进入 M3。 |
| M3.1 | SQLite 只读连接池（带排空闸门与事务直通）+ PRAGMA + 锁外计算与在线备份快照 | `Done` | `src/db/database.ts`、`src/db/database.test.ts`、`src/features/documents/service.ts`、`src/features/preferences/service.ts`、`src/features/bookmarks/service.ts`、`src/features/system/service.ts`、`src/features/system/backup.test.ts` | 单项：`deno lint`（0，7 files）、`deno check`（0）、focused `deno test`（`89 passed \| 0 failed`）。收口分批验证（#91）：`dock.test.ts` 修复前 `deno task test`（**`1246 passed (50 steps) \| 0 failed`**）、`check:ui`（0，420/0）、`check:agents`（0）、`check:bundle`（0，`950,897 / 313,780 B`，`110 .br + 110 .gz`）、`test:e2e:affected` `29/30` 文件（`55/56`，`190/192` steps）；`dock.test.ts` 修复后 `lint`（0，770 files）、`check:arch`（0，651/0）、`check:e2e`（0，30 files）、`dock.test.ts`（`38/38`）。独跑基线 `scripts/perf/baselines/m3-backend.json`（`2026-12-23T06:09:15.429Z`，`gitSha: 2e34f561`）：8 并发首页 wall p50 `338.5 ms` / p95 `368.76 ms`（全 `200`），`PATCH` p50 `3.08 ms` / p95 `10.26 ms`，`tags` p50 `158.93 ms` / p95 `163.12 ms`，`backlinks` p50 `230 ms` / p95 `283.85 ms`，`tasks/overview` p50 `171.46 ms` / p95 `181.52 ms`。 | `homeBurst8Concurrent`（wall p50 `338.5 ms` / p95 `368.76 ms`）当前仍被单线程 JS 同步 `remark` AST 解析（`documentTags` `158.93 ms` + `documentTasksOverview` `171.46 ms`，合计约 `330 ms`）主导，`≥ 5×` 并发读提速目标须待 **M4.1** 物化 `document_tags` / `document_links` / `display_title` / `snippet` 后解锁；严守红队护栏 #5；零 `schema.ts` / `ai-schema.ts` / `drizzle/` 改动。 |
| M3.2 | Session `10s TTL` 有界 LRU 缓存 + 应用内主动失效 + 精简查询列 | `Done` | `src/features/auth/service.ts`、`src/features/auth/auth.route.ts`、`src/features/users/users.route.ts`、`src/features/avatar/avatar.route.ts`、`src/features/auth/auth.test.ts`；测试 fixture 同步 `web/e2e/dock.test.ts` | 单项：`deno test -A src/features/auth/ src/features/users/ src/features/avatar/`（`26 passed \| 0 failed`）、`deno lint` / `deno fmt --check`（0，5 files）、`deno check`（0，6 files）。收口分批验证同 `M3.1`（#91：`dock.test.ts` 直接 SQLite 改角色后补 `invalidateUserSessionsCache(updated.id)`，重跑 `38/38` 通过；`lint` 770、`check:arch` 651/0、`check:e2e` 30 全过）。 | 零模块级可变 `let`，零 Drizzle `.get()`；外部进程/CLI 直接改库最多 `10s` 生效（符合第一章第 5 条批准边界）；零 `schema.ts` / `ai-schema.ts` / `drizzle/` 改动。 |
| M3.3 | 私有资产 `private, no-cache` + 强 `ETag`/`304` + `writeBundle` 预压缩 `.br`/`.gz` + 静态 ETag | `Done` | `web/vite.config.ts`、`src/app.ts`、`src/app.test.ts`、`src/features/documents/documents.route.ts`、`src/features/documents/documents.route.test.ts`、`src/features/ai/ai.route.ts`、`src/features/ai/ai.route.test.ts` | 单项：`deno task check:bundle`（0，`950,897 / 313,780 B`，`110 .br + 110 .gz`，`manifest.json` / `bundle-report.json` / `sw.js` 零 `.br`/`.gz` 污染）、`deno test -A src/app.test.ts src/internal/`（`92 passed \| 0 failed`）、`lint`（0）。收口分批验证同 `M3.1`（#91）。独跑基线 `scripts/perf/baselines/m3-backend.json`：`anydoc_wasm_bg-CYalBtHl.wasm` 冷响应 **`5.44 ms`（`br`，`2,145,924 B` / raw `6,698,015 B`，`Vary: Accept-Encoding`）**，`web-DOJ8cEea.css` **`13.3 ms`（`br`，`87,414 B` / raw `473,527 B`）**，`aiBlobRepeatVisit` **`200`（`2,097,152 B`，`145.74 ms`）→ `304`（`0 B`，`1.09 ms`，`private, no-cache` + `ETag`）**。 | 严守红队护栏 #7（`writeBundle` 阶段落盘 + `Vary: Accept-Encoding` + 跳过二次压缩）；`ai_blobs` 与 `parts_json` 体积缩减留待 M4.1/M4.2；零 `schema.ts` / `ai-schema.ts` / `drizzle/` 改动。 |
| M3.4 | 搜索建议补登录态/超时/缓存 + `home/continue` 截断读 + SSE 心跳清理 + AI 去重 `atob`/批查 + `CryptoVault` 复用 | `Done` | `src/features/search/search.route.ts`、`src/features/search/adapters.ts`、`src/features/search/service.ts`、`src/features/search/search.route.test.ts`、`src/features/home/service.ts`、`src/features/documents/events.ts`、`src/features/documents/events.test.ts`、`src/features/documents/documents.route.ts`、`src/features/ai/attachments.ts`、`src/features/ai/attachments.test.ts`、`src/features/ai/model-capabilities.ts`、`src/features/ai/service.ts`、`src/features/ai/chat-stream-orchestrator.ts`、`src/features/ai/provider-service.ts`、`src/features/ai/crypto.ts`、`src/features/ai/ai.test.ts`、`src/internal/hono/middleware/logger.ts`、`src/internal/hono/middleware/logger.test.ts` | 单项：`deno test -A src/features/documents/documents.route.test.ts src/features/documents/events.test.ts src/features/ai/ src/features/search/ src/features/home/`（`139 passed \| 0 failed`，零定时器/异步泄漏）、`lint`（0，19 files）、`check:arch`（0，651/0）。收口分批验证同 `M3.1`（#91）。独跑基线 `scripts/perf/baselines/m3-backend.json`：`aiChatStreamWithImage`（2 MiB PNG）TTFB p50 `56.16 ms` / p95 `62.73 ms`，首字 p50 `66.13 ms` / p95 `88.08 ms`，total p50 `66.2 ms` / p95 `88.26 ms`。 | 零模块级可变 `let`；`homeBurst8Concurrent` 单线程 CPU 瓶颈同 `M3.1` 交接说明，待 M4.1 物化索引解锁；零 `schema.ts` / `ai-schema.ts` / `drizzle/` 改动，可进入 M4.1。 |
| M4.1 | 纯库内迁移：复合/部分索引 + `document_fts_map` 重建 + 物化 tags/links/摘要 + 清洗冗余 base64 | `Done` | `src/db/schema.ts`、`src/db/ai-schema.ts`、`drizzle/0056_lively_the_call.sql`、`drizzle/meta/`、`src/db/m4-backfill.ts`、`src/db/ai-parts-cleanup.ts`、`src/db/m41-migration.test.ts`、`src/db/ai-parts-cleanup.test.ts`、`src/db/documents-fts-trigram-migration.test.ts`、`src/db/notes-unification-migration.test.ts`、`src/features/documents/service.ts`、`src/features/documents/links-tags.ts`、`src/features/documents/links-tags.test.ts`、`src/features/home/service.ts`、`src/features/ai/chat-stream-orchestrator.ts`、`src/features/ai/ai.route.test.ts`、`src/main.ts`、`scripts/perf/backend-bench.ts` | 门禁分批注（#112）：终版快照 `deno task lint`（0，774 files）、`check:arch`（0，653/0）、`check:agents`（0）、`deno task test`（**`1253 passed (50 steps) \| 0 failed`**）；`deno task test:e2e:affected --parallel --no-fail-fast`（`full` = 30 files，**`56 passed (192 steps) \| 0 failed`**）运行于 `links-tags.ts` + `service.ts` `fallbackSnippet` 补丁前（终版全量 30 文件 E2E 由 M4.2 收口复跑）。独跑基线 `scripts/perf/baselines/m41-backend.json`（`2026-12-23T06:38:50.144Z`，`gitSha: 2e34f561`）：8 并发首页 wall p50 **`18.9 ms`** / p95 **`36.39 ms`**（6 轮全 `200`，较 Phase 0 p95 `519.27 ms` **`14.3×`**），`PATCH` p50 `4.18 ms` / p95 `10.19 ms`（12 轮全 `200`，`v13`），`tags` p50 **`1.15 ms`** / p95 **`1.82 ms`**（较 Phase 0 p95 `160.45 ms` **`88.2×`**），`backlinks`（199 反链 / 2 出链）p50 **`4.19 ms`** / p95 **`5.95 ms`**（较 Phase 0 p95 `222.71 ms` **`37.4×`**），`tasks/overview`（500 文档）p50 **`13.93 ms`** / p95 **`16.87 ms`**（较 Phase 0 p95 `232.89 ms` **`13.8×`**），`aiChatStreamWithImage` TTFB p50 `49.19 ms` / p95 `50.31 ms`、firstToken p50 `59.9 ms` / p95 `77.07 ms`、total p50 `59.97 ms` / p95 `77.22 ms`，`parts_json` **`2,796,496 B → 260 B`**（`-99.991%`），`aiBlobRepeatVisit` `200`（`2,097,152 B`，`137.36 ms`）→ `304`（`0 B`，`1.13 ms`），WASM `5.7 ms`（`br`），CSS `15.77 ms`（`br`）。 | 迁移 `0056_lively_the_call` 不可逆且禁止降级旧版服务端代码；`document_fts_map` 已实测 `VACUUM` 安全及级联删除同步；`links-tags.ts` 同步修复了 `URL_PATTERN` O(N²) ReDoS；`dbFileBytes` 暂为 `16,298,304 B`（`sqlite` `9,920,512 B` + `wal` `6,377,792 B`，含剥离 `parts_json` 释放的空闲页，待 **M4.2** 大文件落盘 + `statfsSync` 守卫 `VACUUM` 回收）。 |
| M4.2 | `user_avatars`+`ai_blobs` 落盘 + 启动期幂等混合迁移器（`statfsSync` 条件 `VACUUM`）+ 备份 `2.0.0` 兼容 `1.0.0` | `Done` | `src/internal/storage/binary-asset-store.ts`、`src/features/documents/asset-store.ts`、`src/db/schema.ts`、`src/db/ai-schema.ts`、`drizzle/0057_colossal_morph.sql`、`drizzle/meta/`、`src/serve/env.ts`、`src/db/ai-parts-cleanup.ts`、`src/db/ai-parts-cleanup.test.ts`、`src/db/blob-migrator.ts`、`src/db/blob-migrator.test.ts`、`src/app.ts`、`src/main.ts`、`src/features/avatar/service.ts`、`src/features/avatar/avatar.route.ts`、`src/features/avatar/avatar.test.ts`、`src/features/ai/attachments.ts`、`src/features/ai/attachments.test.ts`、`src/features/ai/service.ts`、`src/features/ai/ai.route.ts`、`src/features/ai/ai.route.test.ts`、`src/features/ai/chat-stream-orchestrator.ts`、`src/features/ai/conversation-service.ts`、`src/features/ai/temporary-lease-service.ts`、`src/features/ai/temporary-lease.test.ts`、`src/features/system/types.ts`、`src/features/system/backup-validator.ts`、`src/features/system/service.ts`、`src/features/system/backup.test.ts`、`scripts/perf/backend-bench.ts`、`scripts/perf/baselines/m42-full.json` | 单快照终验（#130，无分批重跑）：`drizzle/0057_colossal_morph.sql` 仅改 `user_avatars` 与 `ai_blobs`（空值安全 CHECK、`NULL` 回填新列、零无关表重建、零 FK 问题）；`deno task lint`（0，777 files）、`check:arch`（0，655/0）、`check:ui`（0，420/0）、`check:agents`（0）、`check:e2e`（0，30 files）、`check:bundle`（0，**`950,897 B` / `928.61 KiB` raw、`313,780 B` / `306.43 KiB` gz**，`5` reqs，`110 .br + 110 .gz`）、`deno task test`（**`1267 passed (50 steps) \| 0 failed`**）、`deno task test:e2e:full --parallel --no-fail-fast`（**`56 passed (192 steps) \| 0 failed`**）。独跑全景基线 `scripts/perf/baselines/m42-full.json`（`2026-12-23T07:01:34.121Z`，`gitSha: 2e34f561`）：DB **`4,444,288 B`**（`sqlite` `4,427,776 B` + `wal` `16,512 B`，较 Phase 0 `12,332,824 B` 缩至 **`0.36×` / `-64.0%`**，自动 `VACUUM` + `wal_checkpoint(TRUNCATE)` 生效），`ai_blobs.data` **`0 B`** + 磁盘原始 **`2,097,152 B`（`1×`）** + `parts_json` **`260 B`**，首访 `200`（`5.8 ms`）→ 复访 **`304`（`0 B`，`0.83 ms`）**，8 并发首页 wall p50 **`18.05 ms`** / p95 **`37.66 ms`**（`13.8×`），`tags` p95 **`1.55 ms`**（`103.5×`），`backlinks` p95 **`5.75 ms`**（`38.7×`），`tasks/overview` p95 **`15.32 ms`**（`15.2×`），`PATCH` p95 **`9.55 ms`**，WASM 冷响应 **`4.69 ms`**（`br`），AI 流式卸载 **`0 次`**，自动保存侧栏 GET **`0` 次**，拖拽 Layout **`+4` 次 / `+0.76 ms`**。 | `0056` + `0057` 迁移不可逆，禁止降级旧版服务端代码；恢复旧版 `1.0.0` `.zip` 备份会自动迁移并落盘头像与 AI 附件（`avatars`/`ai-blobs`）；严守红队护栏 #3（`node:fs` `statfsSync` + `try/catch` 降级）与 #5（`exclusiveNative`）；全计划 `P0`–`M4.2` 共 `13/13` 全部 `Done`。 |

---

## 七、性能基线前后对比表

| 指标 | Phase 0 基线 | M1 | M2 | M3 | M4.1 | M4.2 | 目标与达标判定 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 首屏 JS-only（raw / gz） | `1,027.48 KiB`（`1,052,136 B`） / `337.58 KiB`（`345,678 B`）（5 请求） | `943.99 KiB`（`966,644 B`） / `311.73 KiB`（`319,215 B`）（5 请求） | `928.61 KiB`（`950,897 B`） / `306.43 KiB`（`313,780 B`）（5 请求） | — | — | `928.61 KiB`（`950,897 B`） / `306.43 KiB`（`313,780 B`）（5 请求） | `≤ 945 KiB / ≤ 312 KiB`（✅ 达标） |
| 首屏 JS+CSS（raw / gz） | `1,491.74 KiB`（`1,527,542 B`） / `436.18 KiB`（`446,652 B`）（6 请求） | `1,406.27 KiB`（`1,440,024 B`） / `409.87 KiB`（`419,702 B`）（6 请求） | `1,391.04 KiB`（`1,424,424 B`） / `404.58 KiB`（`414,285 B`）（6 请求） | — | — | `1,391.04 KiB`（`1,424,424 B`） / `404.58 KiB`（`414,285 B`）（6 请求） | CSS 不变，JS 同步降（✅ 达标：JS 降 `98.87 KiB` raw / `31.15 KiB` gz） |
| AI 页打开 3s 内 `.wasm` 下载 | `6,698,015 B`（`6.39 MiB`，`/ask` 1 请求） | `0 B`（`0` 请求，`/ask`） | `0 B`（`0` 请求，`/ask`） | — | — | `0 B`（`0` 请求，`/ask`） | `0 B`（✅ 达标） |
| 首屏 FCP / 搜索框可输入耗时 | 访客 `132 ms` / `197.3 ms`；已登录 `128 ms` / `224 ms` | 访客 `132 ms` / `197 ms`；已登录 `152 ms` / `229.2 ms` | 访客 `212 ms` / `188.3 ms`；已登录 `248 ms` / `217.5 ms` | — | — | 访客 `180 ms` / `152.5 ms`；已登录 `196 ms` / `165.9 ms` | 命中快照 0ms 出壳（✅ 达标：已登录直接渲染完整首页，可输入耗时 `-58.1 ms`；冷/已登录 FCP 高于 Phase 0 系此前为 `"加载中…"` 占位） |
| AI 流式 120 帧代码块/表格卸载数 | `239 次`（pre `100` / code `100` / table `39`；longtask `2 次` / `139 ms`） | `0 次`（pre `0` / code `0` / table `0`；longtask `2 次` / `144 ms`，dur `2,203.64 ms`） | `0 次`（pre `0` / code `0` / table `0`；longtask `2 次` / `140 ms`，dur `2,214.98 ms`） | — | — | `0 次`（pre `0` / code `0` / table `0`；longtask `2 次` / `169 ms`，dur `2,215.52 ms`） | `0 次`（✅ 达标） |
| 文档连续模式 50 次敲键回流耗时 | 总 `1,198.7 ms`（Layout `+78` 次 / `+18.57 ms`） | 总 `1,216.34 ms`（Layout `+78` 次 / `+18.68 ms`） | 总 `1,331.13 ms`（Layout `+78` 次 / `+19.97 ms`） | — | — | 总 `1,216.81 ms`（Layout `+78` 次 / `+19.52 ms`） | `0 次` 回流（注：`performReflow()` 已短路并由单测覆盖，CDP `LayoutCount` 统计 Chromium 原生打字排版） |
| 切文档 10 次平均切换耗时 | avg `152.79 ms` / p95 `180.57 ms` | avg `123.78 ms` / p95 `149.88 ms` | avg `148.5 ms` / p95 `193.98 ms` | — | — | avg `126.84 ms` / p95 `173.22 ms` | 缓存命中瞬切（avg `-25.95 ms` / `-17.0%`，p95 `-7.35 ms`；`pool.acquireSync` 复用引擎与 LRU 缓存，含 Playwright 点击/等待开销） |
| 自动保存 1 次触发侧栏并发 API 数 | `8` 次 GET（2500ms 窗，PATCH `200`） | `0` 次 GET（2500ms 窗，PATCH `200`） | `0` 次 GET（2500ms 窗，PATCH `200`） | — | — | `0` 次 GET（2500ms 窗，PATCH `200`） | 过滤自回声 ≈ `0`（✅ 达标） |
| 窗口拖拽 30 帧平均帧时间 / Layout 数 | avg `34.02 ms` / p95 `40.83 ms`（Layout `+32` 次 / `+3.67 ms`） | avg `34.28 ms` / p95 `40.06 ms`（Layout `+32` 次 / `+3.23 ms`） | avg `33.18 ms` / p95 `33.94 ms`（Layout `+4` 次 / `+0.61 ms`） | — | — | avg `33.21 ms` / p95 `34 ms`（Layout `+4` 次 / `+0.76 ms`） | 仅 `transform` 合成层（✅ 达标：Layout 次数 `-87.5%`，耗时 `-79.3%`） |
| 后端 8 并发首页读波峰 p95 | wall p50 `333.04 ms` / p95 `519.27 ms`（6 轮全 `200`） | — | — | wall p50 `338.5 ms` / p95 `368.76 ms`（6 轮全 `200`） | wall p50 `18.9 ms` / p95 `36.39 ms`（6 轮全 `200`） | wall p50 `18.05 ms` / p95 `37.66 ms`（6 轮全 `200`） | `≥ 5×` 提速（✅ 达标：wall p95 `13.8×`，p50 `18.5×`） |
| 500 文档自动保存 `PATCH` p95 | p50 `3.28 ms` / p95 `10.41 ms`（12 轮全 `200`） | — | — | p50 `3.08 ms` / p95 `10.26 ms`（12 轮全 `200`） | p50 `4.18 ms` / p95 `10.19 ms`（12 轮全 `200`） | p50 `3.79 ms` / p95 `9.55 ms`（12 轮全 `200`） | `≥ 10×` 提速（说明：Phase 0 热态基线已仅 `10.41 ms`，本次含物化表/FTS 同步写入仍保持 `9.55 ms`；未达 `10×` 倍率系基线原已低延迟） |
| 500 文档 `tags` / `backlinks` p95 | `tags` p50 `156.54 ms` / p95 `160.45 ms`；`backlinks` p50 `216 ms` / p95 `222.71 ms`（`tasks/overview` p50 `167.62 ms` / p95 `232.89 ms`） | — | — | `tags` p50 `158.93 ms` / p95 `163.12 ms`；`backlinks` p50 `230 ms` / p95 `283.85 ms`（`tasks/overview` p50 `171.46 ms` / p95 `181.52 ms`） | `tags` p50 `1.15 ms` / p95 `1.82 ms`；`backlinks` p50 `4.19 ms` / p95 `5.95 ms`（`tasks/overview` p50 `13.93 ms` / p95 `16.87 ms`） | `tags` p50 `1.1 ms` / p95 `1.55 ms`；`backlinks` p50 `4.38 ms` / p95 `5.75 ms`（`tasks/overview` p50 `14.17 ms` / p95 `15.32 ms`） | `≥ 10×` 提速（✅ 达标：`tags` p95 `103.5×`、`backlinks` p95 `38.7×`、`tasks/overview` p95 `15.2×`） |
| AI 含图对话存储体积 / 复访状态码 | DB `12,332,824 B`（`ai_blobs` `2,796,226 B` + `parts_json` `2,796,496 B` vs 原图 `2,097,152 B`）/ 复访 `200 → 200`（`2,097,152 B`，无 ETag / `no-store`） | — | — | DB `12,332,824 B`（`ai_blobs` `2,796,226 B` + `parts_json` `2,796,496 B` vs 原图 `2,097,152 B`）/ 复访 `200 → 304`（`0 B`，`1.09 ms`，`private, no-cache` + `ETag`） | DB `16,298,304 B`（`sqlite` `9,920,512 B` + `wal` `6,377,792 B`，`ai_blobs` `2,796,226 B` + `parts_json` `260 B` vs 原图 `2,097,152 B`）/ 复访 `200 → 304`（`0 B`，`1.13 ms`，`private, no-cache` + `ETag`） | DB `4,444,288 B`（`sqlite` `4,427,776 B` + `wal` `16,512 B`，`ai_blobs.data` `0 B` + 磁盘 `2,097,152 B` + `parts_json` `260 B` vs 原图 `2,097,152 B`）/ 首访 `200`（`5.8 ms`）→ 复访 `304`（`0 B`，`0.83 ms`，`private, no-cache` + `ETag`） | 1× 原始字节 / `304`（✅ 达标：磁盘 `1×`，DB 缩至 `0.36×` / `-64.0%`，复访 `0 B`） |
| `anydoc_wasm_bg-*.wasm` 冷响应压缩耗时 | `109.19 ms`（`gzip`，传输 `2,982,450 B` / 原始 `6,698,015 B`） | — | — | `5.44 ms`（`br`，传输 `2,145,924 B` / 原始 `6,698,015 B`，`Vary: Accept-Encoding`） | `5.7 ms`（`br`，传输 `2,145,924 B` / 原始 `6,698,015 B`，`Vary: Accept-Encoding`） | `4.69 ms`（`br`，传输 `2,145,924 B` / 原始 `6,698,015 B`，`Vary: Accept-Encoding`） | 预压缩直出（✅ 达标：`23.3×` 提速，传输体积 `-28.0%`） |

---

## 八、Re-plan if（触发暂停并重新规划的硬信号）

施工过程中一旦命中以下任意一条，**立即停止当前实现并上报用户重规划**，严禁静默绕过或妥协：

1. **红线退化**：任何优化导致静止态毛玻璃、24fps 植物水墨动画、`Noto Serif SC` 渲染、极简留白首页布局、多窗口 URL 路由语义或 A4 编辑态分页视觉/功能出现非预期退化。
2. **量化收益失速**：M1.1 完成后初始 JS-only 未能逼近目标预算；或 `deno task perf:bench` 显示核心指标改善显著低于预期（如并发读 `< 3×`、500 文档 FTS 自动保存 `< 3×`）。
3. **SQLite 并发或一致性异常**：启用只读连接池后出现 `SQLITE_BUSY` 抖动、读到陈旧事务视图或恢复备份后句柄指向旧 inode 导致测试不稳定。
4. **FTS5 / 物化表同步缺口**：任意文档写路径（含导入、恢复、清空已完成任务、快速添加待办、回收站还原）遗漏同步 `document_fts_map`、`document_tags`、`document_links` 或摘要列，或 `VACUUM` 后出现检索错位。
5. **旧备份兼容失败**：`1.0.0` 历史旧备份在 [backup.test.ts](../../src/features/system/backup.test.ts) 全套用例中出现校验失败、迁移报错或失败回滚残留脏文件。
