---
title: Data Trust Boundary
description: "No hidden, bulk, or automatic agent-to-server data sync; remote content is read only through user-authorized, visibly scoped channels."
soft_links:
  - /product/foundations/product-principles.md
  - /system/cloud/github/github-app.md
  - /system/cloud/context-tree/context-tab.md
  - /system/cloud/context-tree/binding.md
  - /system/cloud/automation/gitlab-integration.md
---

# Data Trust Boundary

## Decision

First Tree 的服务端**不引入隐藏的、批量的、自动的 agent→server 数据同步** —— 即**不**把「用户本地 agent 能访问、但用户没有可见地指示要发送」的敏感数据（仓库源码、本地文件、Context Tree 全量内容等）在后台回传给 server。需要在 web / server 呈现远端内容时，走**用户已授权、范围可见**的通道：GitHub 使用范围受限的 App installation token；GitLab 仅匿名读取精确的 `https://gitlab.com` 公网目标，或部署方显式授权的其他精确目标，且仓库必须无需凭据即可读取。两者都不能退化成让 agent 把本地能读到的内容悄悄 push 给 server。

**允许边界（不在此约束内）：** 用户可见、task-scoped、用户主动指示的 agent 产出 —— 任务结果、review 产物、代码片段、用户主动上传的附件等 —— 照常通过 chat 等**可见通道**发送。本约束禁止的是**隐形 / 批量 / 自动的旁路同步**，不是正常工作产出。

## Rationale

用户对 First Tree 的信任，建立在「它只拿它该拿、且用户能看见自己授予 / 发送了什么」之上。一条**用户看不见、也无从授权约束的后台 agent→server 数据流**，即便功能上更省事，也会让用户怀疑 First Tree 在偷偷收集数据，直接损害信任（与 [product-principles.md](product-principles.md)「过度自动化会丢失 human trust and control」一脉相承）。区分点是**可见性与用户意图**：用户主动通过 chat 发的产出是透明的；agent 在后台把它本地能读到的东西批量同步给 server 是不透明的。信任是一等约束：当某设计能用「服务端少拿数据」换「用户更信任」，优先后者，宁可降级服务端功能。

## Constraints

- 「让本地 agent 在后台把它能读到的内容批量 / 自动 push 给 server」的设计**默认否决**；要做必须有显式用户授权 + 可见范围说明，并经 owner 评估。
- web 呈现需要远端数据时，走**用户授权、范围可见**的通道。GitHub 可以使用 org 对应的 installation token；GitLab Cloud 读取必须是精确目标上的匿名 HTTPS。内置授权仅限解析到公网地址的 `https://gitlab.com`；其他公网或私网目标都需要部署方显式授权，私网目标还必须限制在明确的可信 CIDR。Cloud 不能收集、保存或注入 GitLab 仓库凭据，也不能把 inbound webhook bearer 当作读权限。
- GitLab private repo、目标未授权、provider 无法可靠识别或匿名读取失败时，Web Context 应明确降级；agent 本机 Git 访问和 inbound automation 是否可用按各自权限独立判断。
- 宁可降级服务端功能，也不引入隐形数据回传。
- 本约束**不**限制用户主动、可见、task-scoped 的 agent 产出（任务结果、片段、附件上传等）。
- 可分享的 agent 产出报告可以上传到远端对象存储，但它必须是用户可见的任务产物，而不是后台汇总语料。报告地址使用不可猜测的 per-artifact 随机 key，不提供公开索引页，并通过 robots.txt 或等价机制避免搜索引擎索引；用户可以分享该链接，但 First Tree 不把这些报告默认聚合成公开案例库。

## Cross-Domain

定调 [github-app.md](../../system/cloud/github/github-app.md) 缩权方向中 `Contents: read` 的取舍，以及 [context-tab.md](../../system/cloud/context-tree/context-tab.md) 的 tree 快照来源：**保留**「服务端用 installation token 读已授权 GitHub tree repo」和「服务端匿名读取内置精确 `https://gitlab.com` 公网目标或部署方显式授权的其他 GitLab tree repo」；**否决**「agent→server 推 tree snapshot」（隐形旁路）以及「Cloud 收集 GitLab 仓库凭据」。远端内容能力不满足时，应降级 Web Context、保留独立可用的遥测或本机工作流，而非用 agent snapshot 回填。
