# 仓库指南

## 工程与安全判断
- **Correctness first**：优先满足业务与 API 硬契约；修根因不堆叠 Hack；普通可逆工程决策自行判断，仅在规范、架构或契约存在真正冲突时升级询问。
- **UI 边界**：常规控件优先复用 `web/src/components/ui/` 与 `web/src/components/searcher/`；视觉、动效与布局可自由演进，业务 API 与基础可用性（浅/深可读、键盘/Escape、`prefers-reduced-motion`）为底线。
- **文案与菜单**：遵循「清晰优先、能删不写、无损精简、同屏不重复」（不牺牲语义明确性与安全提示），保留 `aria-label` / `sr-only` 无障碍语义；菜单按高频优先、字长梯度与危险项置底分隔排序，详见 `docs/design/UI_CHECKLIST.md`。
- **权限隔离**：资源 owner 仅取当前会话用户；无权访问与资源不存在统一返回 404，不泄露存在性。
- **Schema 迁移**：修改 `src/db/schema.ts` 或 `src/db/ai-schema.ts` 后须执行 `pnpm run db:generate` 并提交 `drizzle/` 迁移。
- **安全与协作**：默认使用简体中文（通用技术术语保留英文），结论与可验证依据优先，严格区分事实、推断与未验证项；未经明确要求不执行破坏性、不可逆或发布操作，不覆盖已有未提交修改。

## 验证门禁与汇报
- 自动化门禁：`pnpm run lint`、`pnpm run check:arch`、`pnpm run check:ui`、`pnpm run check:agents`、`pnpm run check:e2e`、`pnpm run test`、`pnpm run build`（全部任务见 `package.json`；E2E 定位与断言规范见 `docs/design/UI_CHECKLIST.md`）。
- 业务逻辑、API 与 Bug 修复默认采用 Contract → Red → Green；优先在最低层级运行聚焦测试（`pnpm exec vitest run <file>`），影响共享行为或定稿收口时升级到 `pnpm run test`；首次本地 E2E 使用 `--timeout 5000`。
- 诚实汇报：分批通过不得写成完整命令一次通过，局部通过不得暗示完整验收通过；`CHANGELOG.md` 仅在 `## [Unreleased]` 记录外部可观察最终变化。
- **计划保真硬门禁**：将多轮讨论沉淀为计划文档时，须附「承诺溯源对照表」（原承诺、计划落位、状态为 `保留` 或 `调整` 或 `移出`），任何降级或移出须置顶显式确认，严禁静默丢项或静默打折；区分业务硬契约与旧 UI 结构测试，不得为少改旧测试而妥协新设计；量化预算/硬指标一旦突破须立即上报决策，严禁事后修改文档预期圆场。
- **完成宣告硬门禁**：按计划或清单执行时，收尾须提供逐项核销表（条目、状态为 `Done` 或 `Partial` 或 `Todo`、改动定位、实测证据）；只要存在任意 `Partial`、`Todo` 或未实测项，严禁宣称任务或里程碑完成，须将缺口置顶列出。
- **改后自审与粒度**：多模块或里程碑级交付应按子项小步闭环；汇报前须对照原计划与 `git diff` 逐条复核（大任务收口优先使用独立只读子代理对照原计划审查，避免漏项）。
