---
title: First Tree Cloud - GitHub
description: "GitHub App identity and permissions, GitHub collaboration surface, and Breeze."
soft_links: [/system/cloud/NODE.md, /system/cloud/automation/NODE.md, /system/cloud/chat/NODE.md, /system/cloud/onboarding.md]
---

# GitHub

GitHub owns the Cloud integration with GitHub as an identity,
installation-token permissions, App lifecycle, and agent collaboration
surface. Provider event routing is owned by the Automation domain.

- **[github-app.md](github-app.md)** - GitHub App authentication, installation
  token permissions contract, and webhook surface.
- **[github-webhook-routing.md](../automation/github-webhook-routing.md)** -
  PR/Issue entity follow, audience, echo, card, and wake decisions.
- **[context-tree-pr-reviewer.md](context-tree-pr-reviewer.md)** - Dedicated
  Context Tree repository pull request reviewer routing through GitHub App
  webhooks; separate from generic GitHub webhook routing.
- **[breeze.md](breeze.md)** - Breeze as the GitHub delivery surface and its
  relationship to Gardener review logic.
