# ADR 0005: Application-Scoped Shell and Session Isolation

- **Status**: accepted
- **Date**: 2026-12-24

## Context

Traffic Pi's Portal (`TrafficPortal`) presents distinct application cards across five primary modules (`abstreet`, `smart-canvas`, `activity-chain`, `sumo`, `gis`). Previously, clicking any portal card entered a single shared workspace shell displaying all five module buttons, A/B Street's `交通技能` panel, and the same active conversation session. As a result, entering `活动出行链` exposed unrelated simulation controls and appended new Activity Chain prompts into old A/B Street or SUMO sessions.

## Decision

1. **Five Isolated Application Scopes**: Treat `abstreet` (仿真工作台), `smart-canvas` (智慧画布), `activity-chain` (活动出行链), `sumo` (仿真实验), and `gis` (分析与报告) as isolated Application Scopes.
2. **App-Scoped Left Rail**: Once inside an Application Scope, the left navigation rail displays only `返回首页 (TP)`, the active application's own entry/workbench toggle, `新建对话`, `历史会话`, and `设置`. A/B Street's `交通技能` panel is visible only inside the `abstreet` scope. Switching to another major application happens by returning to the Portal (`TP`).
3. **App-Scoped Session Isolation**:
   - Sessions created inside an Application Scope are bound to that scope in client storage (`traffic-pi-session-scopes-v1`), keeping Pi's underlying `.jsonl` session format untouched.
   - Switching from the Portal into a different Application Scope detaches any active session from another scope so prompts never leak across modules.
   - Entering a conversation from a Topic Workbench (such as `活动出行链`) starts a clean session for that scope when no same-scope session is active.
   - Legacy sessions without an explicit scope default to `abstreet` (with content-based recognition for existing `/skill:activity-chain` sessions); the Portal's top-right `历史会话` button opens the sidebar in `"all"` mode so users can still browse every session across scopes.

## Consequences

- **Positive**: Each portal application feels like a cohesive, distraction-free product with clean conversation history and zero cross-module skill/context leakage.
- **Trade-off**: Users switch between major applications via `TP` (Portal) rather than a crowded multi-app sidebar; cross-scope session inspection remains available from the Portal's `历史会话` entry.
