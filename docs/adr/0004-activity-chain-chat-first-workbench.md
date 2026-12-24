---
status: accepted
---

# Chat-first Topic Workbench with On-demand Map for Activity Chains

We will build the Activity Chain module on top of `main` as a **Topic Workbench** inspired by AMap Wendao: users browse categorized skill cards and preset questions with editable parameter slots, edit the prompt in a side question editor, and click to enter a **Chat-first** conversation session. Unlike Traffic Pi's map-always-open simulation views, the map is summoned on demand in two places only: a composer-triggered **Spatial Selection** modal supporting point selection (activity locations) and box/polygon selection (study zones), and a right-hand split-pane preview drawer opened from compact structured summary cards in the chat stream.

## Considered Options

- **Keep the `fa03810` regex-driven map-always-open prototype**: Rejected because hardcoding three boolean flags and four fixed stops while forbidding tool calls cannot scale to real personal rescheduling or population staggered-departure simulations, and permanently occupies screen space before the user asks a question.
- **Embed full interactive maps directly inside every chat bubble**: Rejected for v1 because multiple live MapLibre instances inside a scrolling message stream degrade performance and clutter reading; compact summary cards with an on-demand split-pane drawer keep the conversation scannable while preserving full spatial inspection.

## Consequences

- `main`'s existing portal layout, top navigation, and existing simulation/analysis workbenches (`abstreet`, `smart-canvas`, `sumo`, `gis`) remain completely unchanged; the Wendao-style Topic Workbench and Chat-first flow are strictly scoped inside the newly added Activity Chain entry.
- Personal activity-chain rescheduling and population activity-chain simulation share one Topic Workbench entry and one Chat-first execution flow, distinguished by skill category rather than separate apps.
- Deterministic time-window calculations, spatial routing, and paired-seed SUMO simulations run behind real MCP tools rather than prompt-only text heuristics; outputs distinguish data facts, model estimates, and unverified suggestions.
- Activity-chain work starts from `main` (`feat/activity-chain-workbench`) rather than `whosnk/feat-activity-trip-chain`, inheriting the redesigned portal, SUMO smart canvas, and highway modules cleanly.
