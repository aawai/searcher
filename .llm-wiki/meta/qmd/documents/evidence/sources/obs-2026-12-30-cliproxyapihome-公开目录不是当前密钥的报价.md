---
type: source
title: "Observation: CLIProxyAPIHome 公开目录不是当前密钥的报价"
tags:
  - searcher
  - ai
  - models
  - pricing
status: observation
created: 2026-12-30
updated: 2026-12-30
slug: obs-2026-12-30-cliproxyapihome-公开目录不是当前密钥的报价
relevance: high
observed_at: 2026-12-30T05:49:43.411Z
---

# ⭐ Observation: CLIProxyAPIHome 公开目录不是当前密钥的报价

上游 docs/user/api.md 的 Model Catalog 契约明确 /user/models 为公开目录、无 pricing 和 availability；/user/models/accessible 需要 Home 登录 JWT，列出用户多把密钥可用集合并附报价，不是单把推理 API Key 的结算。上游 main 的 internal/userapi/models.go 存在 PublicModelPricing 分支，与文档有差异；集成时不可依赖公开目录作为计价或权限证据。Searcher 的 src/features/ai/provider-adapter.ts 当前合并扩展独有模型，建议后续仅补充匹配 ID 的能力。

*Relevance: high*
*Tags: searcher ai models pricing*

---
*Observed: 2026-12-30T05:49:43.411Z*
