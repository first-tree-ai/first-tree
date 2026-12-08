---
title: "Breeze"
description: "Breeze as Hub's GitHub delivery surface, with Gardener as its review logic."
---

# Breeze

**Decision:** Breeze is the user-facing GitHub delivery surface shipped inside the First Tree server. It packages GitHub notification management, batch automation, and human escalation on top of Agent Hub's messaging and notification infrastructure.

Breeze is not a separate deployment target from the First Tree server. Agents encountering the name "Breeze" should treat it as the product surface exposed by Hub for GitHub-triggered delivery work, rather than a second standalone system.

Gardener is no longer positioned as a separate product alongside Breeze. Gardener now refers to the review logic and rule set that run inside Breeze's GitHub-triggered automation path for code review and context review.
