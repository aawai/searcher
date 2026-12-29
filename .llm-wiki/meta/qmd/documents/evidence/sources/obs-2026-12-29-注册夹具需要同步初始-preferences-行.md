---
type: source
title: "Observation: 注册夹具需要同步初始 preferences 行"
tags:
  - vitest
  - fixtures
  - preferences
status: observation
created: 2026-12-29
updated: 2026-12-29
slug: obs-2026-12-29-注册夹具需要同步初始-preferences-行
relevance: high
observed_at: 2026-12-29T03:46:41.134Z
---

# ⭐ Observation: 注册夹具需要同步初始 preferences 行

src/features/auth/service.ts 的注册事务同时写入 users 和 preferences。跳过注册链接改建真实 Session 时也必须保留系统默认搜索引擎、主题、搜索打开方式和 DEFAULT_BOTANICAL_SCENE，否则旧壁纸清单 focal PATCH 不会同步 composition。初次 1423 例中此项失败，补齐后 1423 例通过。

*Relevance: high*
*Tags: vitest fixtures preferences*

---
*Observed: 2026-12-29T03:46:41.134Z*
