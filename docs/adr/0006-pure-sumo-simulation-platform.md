# ADR 0006: Independent Pure-SUMO Simulation Platform Alongside A/B Street Backup

- **Status**: accepted
- **Date**: 2026-12-24

## Context

Traffic Pi originally centered its urban simulation on A/B Street (WASM) and bridged SUMO into it via snapshot freezing and 2-hop subnetwork extraction. Because A/B Street and SUMO have incompatible road/lane IDs, coordinate projections, car-following models, and signal representations, bridging the two introduces state conflicts and limits rigorous signal-timing optimization, paired-seed experimentation, and activity-chain demand perturbation. Meanwhile, the repository already contains a working `libsumo` runner (`sumo-live-manager.ts`) and MapLibre 2.5D visualization layer (`SumoSmartCanvas.tsx`).

## Decision

1. **Pure-SUMO Primary Backbone, A/B Street Preserved as Backup**: Build a completely independent Pure-SUMO Simulation Kernel and dedicated SUMO MCP toolchain as the primary simulation line inside this repository, while keeping A/B Street intact as a fallback demo entry so existing demonstrations remain unbroken.
2. **Next.js-Managed Persistent `libsumo` Worker + Shared Local HTTP API**: Manage a persistent Python `libsumo` worker process from Next.js (single-command `npm run dev` startup) and expose a unified local HTTP API (`/api/sumo-core/...`) consumed by both the MapLibre 2.5D interactive canvas and the standalone SUMO MCP server (`mcp/sumo-core.mjs`). This eliminates multi-process state divergence without requiring users to launch separate backend daemons.
3. **Standardized Scenario Packages**: Define a canonical Scenario Package contract (`.net.xml` + `.rou.xml` + `scenario.json` manifest) supporting built-in showcase networks and user-imported local `.sumocfg`/`.net.xml` packages. Real-world GPS trajectory map-matching will plug into this same Scenario Package contract in Phase 2.
4. **Four-Capability MVP Loop**:
   - Scenario loading, real-time playback, and native SUMO State Snapshot save/restore.
   - Edge/lane congestion detection and junction metrics.
   - Signal plan inspection, live modification, and paired-seed identical-origin comparison.
   - Activity-chain staggered-departure demand perturbation hook linking directly to the Activity Chain Workbench.

## Consequences

- **Positive**: Eliminates all A/B Street ↔ SUMO translation conflicts; provides an academically rigorous, reproducible microscopic simulation core shared identically by the visual canvas and AI agents; preserves single-command local ergonomics.
- **Trade-off**: Next.js server restarts recycle the managed Python worker (mitigated by fast Scenario Package reload and explicit State Snapshots); external Python research scripts must call the local HTTP API rather than importing an in-process FastAPI server directly.
