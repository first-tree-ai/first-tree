---
title: Distribution
description: "CI/CD, npm release mechanics, package publishing, and release-channel behavior."
soft_links:
  - /open-source/NODE.md
---

# Distribution

The `system/distribution/` node owns implementation facts for how First Tree is
built, checked, released, and published.

## Leaf Nodes

- **[cicd.md](cicd.md)** — CI/CD design used by the open-source repository.
- **[npm-version-strategy.md](npm-version-strategy.md)** — npm versioning and package release mechanics.
- **[portable-node-distribution.md](portable-node-distribution.md)** — portable Node distribution, download plane, supported platforms, and install/update constraints.

## Upgrade Model

升级以 **Client 为主导**：Client 先升级，再处理本地 agent workspace 等后续小升级。从旧版
升级的迁移任务**集中到固定的「升级任务插入点」统一管理**，而非零散散落各处——散落各处
（这里 migrate 一下、那里 migrate 一下）难以维护。
