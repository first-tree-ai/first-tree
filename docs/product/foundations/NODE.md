---
title: Product Foundations
description: "Foundational First Tree product intent: core work loop, principles, language, authentication, and data trust."
soft_links:
  - /product/NODE.md
---

# Product Foundations

Foundational product intent for First Tree: what core loop it strengthens,
which principles guide tradeoffs, and which cross-cutting product constraints
apply to every surface.

Read this section before making broad product, prioritization, onboarding,
Web Console, CLI, Context Tree, or GitHub decisions.

## Leaf Nodes

- **[account-authentication.md](account-authentication.md)** — Google,
  GitHub, and deployment-required OIDC account authentication, platform
  capability separation, provider migration, and account recovery invariants.
- **[work-loop.md](work-loop.md)** — The core product loop that all surfaces
  should strengthen.
- **[product-principles.md](product-principles.md)** — Cross-cutting product
  principles for future tradeoffs.
- **[data-trust-boundary.md](data-trust-boundary.md)** — 禁止隐藏 / 批量 / 自动的
  agent→server 数据同步（**不**限制用户可见、task-scoped 的正常产出 / 片段 /
  附件）；信任优先于服务端便利（定调 GitHub App `Contents:read` 与 GitLab
  部署授权匿名读取边界，否决 agent→server snapshot 旁路和 Cloud 收集 GitLab
  仓库凭据）。
- **[language-model.md](language-model.md)** — High-risk product terms and
  system-term boundaries that agents must not silently mix.
