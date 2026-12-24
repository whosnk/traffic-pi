# Pi Web

Pi Web hosts coding-agent sessions for user-selected projects while keeping the web server's runtime concerns separate from project work.

## Language

**Host Runtime Environment**:
The environment owned by the Pi Web server and its framework runtime.
_Avoid_: Project environment, shell environment

**Project Command Environment**:
The environment presented to a command that Pi Web runs on behalf of a user-selected project.
_Avoid_: Host environment, inherited environment

**Built-in Project Shell**:
A shell entry point owned and operated by Pi Web for commands associated with a project.
_Avoid_: Extension shell, arbitrary child process

### Activity Chain & Topic Workbench

**Activity Chain (活动链)**:
A time-ordered sequence of a single traveler's activities (with location, duration, time window, and reschedulability) connected by travel legs within a planning horizon.
_Avoid_: Route, OD pair, trip list

**Population Scenario (群体情景)**:
A simulation experiment group applying an assumed participation rate (such as staggered departure shares) and signal control setting to eligible activity chains in a target area, evaluated under paired random seeds.
_Avoid_: Observed response, field result, empirical demand

**Topic Workbench (专题工作台)**:
A domain-specific entry view composed of categorized skill cards, preset questions with editable parameter slots, and a question editor that transitions into a conversation session on submission.
_Avoid_: Tool dashboard, static demo page

**Spatial Selection (空间选区)**:
Structured geographic context (a chosen point or bounded zone) created by the user via an on-demand map picker and attached to a conversation prompt for agent and tool consumption.
_Avoid_: Map viewport, permanent map canvas

**Application Scope (应用域)**:
One of the five primary top-level modules launched from the platform portal (`abstreet`, `smart-canvas`, `activity-chain`, `sumo`, `gis`), each owning its own navigation shell, tool visibility, and session boundary.
_Avoid_: Tab, shared workspace mode

**App-Scoped Session (应用专属会话)**:
A conversation session bound to a single Application Scope so that entering an application never mixes prompts, history lists, or module-specific skills across unrelated applications.
_Avoid_: Global session, shared chat history

### Pure-SUMO Simulation Platform

**SUMO Simulation Kernel (SUMO 仿真内核)**:
The single authoritative microscopic traffic simulation runtime powered directly by SUMO, serving both interactive visualization and agent tool queries without bridging through another simulator.
_Avoid_: A/B Street bridge, 2-hop overlay, external script

**Scenario Package (标准场景包)**:
A self-contained, reproducible SUMO simulation bundle consisting of a road network, traffic demand, signal programs, and scenario metadata that can be loaded, cloned, and compared under identical random seeds.
_Avoid_: Raw net file, ad-hoc folder

**State Snapshot (仿真状态快照)**:
A saved instantaneous state of a running SUMO simulation (vehicle positions, queues, and signal states) that enables identical-origin before/after comparisons when evaluating signal or demand interventions.
_Avoid_: Reload, restart, approximation
