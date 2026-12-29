---
type: source
title: "Observation: Vitest 文件去重、视觉分片与资源报告"
tags:
  - testing
  - vitest
  - e2e
status: observation
created: 2026-12-29
updated: 2026-12-29
slug: obs-2026-12-29-vitest-文件去重-视觉分片与资源报告
relevance: high
observed_at: 2026-12-29T03:54:03.873Z
---

# ⭐ Observation: Vitest 文件去重、视觉分片与资源报告

scripts/e2e/run.ts 支持逗号套件并按路径合并；scripts/e2e/suites.ts 取消旧 Deno 权重，Vitest 自带 sequencer 按缓存或大小排序。完整 37 文件包含 visual；10 个重叠套件运行仍为 37 个文件。pnpm run verify 统一 worker 并记录 artifacts/tests 与 artifacts/e2e 下的 metrics.json；test:e2e:balance 需要每文件同环境同并发 3–5 个成功样本。最终本地 verify 1423/1423，36.7s；E2E 首轮 76/77，修复夹具时间线后受影响 8 文件 16/16 单独通过，并非全量一次通过。

*Relevance: high*
*Tags: testing vitest e2e*

---
*Observed: 2026-12-29T03:54:03.873Z*
