# 交叉口车辆来源与原生面板验收

## 使用方式

进入重庆城市场景，在 A/B Street 地图中选择交叉口，打开原生面板的「车辆来源」。可选最近 5 分钟、最近 15 分钟或本轮累计，并通过「显示来源线路」控制地图箭头。首次 08:00 暂停时显示空状态；继续运行后才有新的实际通过记录。

本次没有修改 React HUD、场景切换、iframe 缩放、Canvas 尺寸、地图资源或 MCP 工具注册。

## 统计定义

- 由引擎 `AgentEntersTraversable(... Turn ...)` 事件记录汽车、公交实际驶入交叉口的辆次；不包含自行车、轨道车辆、接近中的车辆或规划路线。
- 入口来自转向的源车道，按有向道路汇总；上游交叉口是该有向道路的拓扑起点。这不证明车辆此前实际经过那个上游交叉口。
- 同一仿真时刻、同一汽车和转向的重复事件只计一次。同车稍后再次经过仍计一次，因此展示「通过辆次」，不是全网去重车辆数。
- 最近窗口采用 `(当前时刻 − 窗口长度, 当前时刻]`。从本轮初始化完成时开始记录，不把启动预热历史补成新记录；界面显示记录起点及窗口完整性。
- 累计计数是按路口／有向道路的有界拓扑聚合；最近记录最多保留 15 分钟、200,000 条。容量截断时标明窗口不完整，累计计数不受影响。
- 记录随本轮 Sim 检查点保存和恢复；重新加载场景会清空。没有跨版本 savestate 迁移。
- 本轮仅有直接上游来源，未实现完整历史路径追踪。来源流量不能直接作为拥堵因果结论。

## 控制桥

状态 capability：`traffic-pi-intersection-origins-v1`。

| 命令 | 参数 | 行为 |
| --- | --- | --- |
| `get_intersection_origins` | `intersectionId`；可选 `windowSeconds: 300 / 900 / null`，默认 300 | 查询实际统计，不推进时间 |
| `set_intersection_origin_visualization` | `enabled: true`、`intersectionId`、相同窗口参数 | 显示目标与入口道路箭头 |
| 同上 | `enabled: false` | 清除桥来源图层 |

查询返回 `simulationTime`、`recordingSince`、`windowStart`、`complete`、`truncated`、`totalPassages`，以及各来源的 `roadId / direction / upstreamIntersectionId / count / share`。`historyAvailable` 为 false。无效 ID、窗口和非重庆地图返回明确错误。

原生 Tab 的开关与图层由面板管理，切换 Tab／对象或关闭面板会释放；桥图层由对应命令显式管理。场景重建会同时清理两者。绘制沿真实入口车道几何，按数量占比加宽，位于治理和信号核心图层之下。

## 原生面板

交叉口标题和关闭按钮独立固定，正文按内容确定高度、超过上限内部滚动；仅交叉口面板采用新尺寸，其他对象保持原布局。标题、Tab、问题类型和相关车道文案使用中文，按钮英文 action key 保持不变。

Problems 保留原统计与筛选，五种图例垂直排列，计数轴取整数，时间轴使用紧凑 24 小时格式。没有问题时显示空状态。中文按实际渲染宽度换行，没有全局缩小字体。

## 重建与回归

源码以 `third-party/abstreet/customization/v0.3.49-traffic-pi.patch` 和 `zh_cn.rs` 交付，包含原先已有的全部控制桥改动；不依赖被忽略的临时源码目录。

固定 A/B Street `c0d3b73`、Rust 1.75.0、wasm-bindgen 0.2.88。`build.ps1` 生成候选，先验证再成对部署 JS/WASM。旧文件和修改前源码差异保存在 `.next/origins-before/`，是本地备份，不是重建输入。

```powershell
./third-party/abstreet/customization/build.ps1 -SourceRoot ./tmp_abstreet_source -OutputDirectory .next/abstreet-origins-candidate
$env:TRAFFIC_PI_CANDIDATE='1'
$env:TRAFFIC_PI_CANDIDATE_DIR='.next/abstreet-origins-candidate'
node e2e/abstreet-origins.mjs
node e2e/abstreet-origins-workspace.mjs
```

真实桥测试串行运行。工作台测试隔离聊天/API 数据，地图与车辆使用真实 WASM，不替换仿真结果。

已获得的真实记录：08:00 初始化为 0；推进 300 秒后，交叉口 38 从道路 50（Fwd，拓扑上游交叉口 53）记录 31 辆次、占比 100%。这只是该固定种子场景本次运行结果，不是预置统计。

验收截图与原始数据在 `.next/origins-validation/`：`before-intersection.png`、`empty-origins.png`、`native-info.png`、`native-origins-off.png`、`origins-on.png`、`origins-off.png`、`problems-*.png`、`workspace-*.png`、`actual-origins.json`。测试结果见本次交付说明；未通过的检查不能以截图或编译成功替代。

## 本次改动文件

| 交付文件 | 内容 |
| --- | --- |
| `customization/v0.3.49-traffic-pi.patch` | 引擎统计、只读桥、原生 Tab、绘制及排版的完整可重放补丁 |
| `customization/zh_cn.rs` | 交叉口、相关车道及 Problems 中文映射与测试 |
| `web/0.3.49/abstreet/wasm_pkg/game.js`、`game_bg.wasm` | 成对生成的部署资源 |
| `third-party/abstreet/README.md`、本文 | 使用、接口与重建说明 |
| `e2e/abstreet-origins.mjs` | 真实事件、窗口、开关、原生控件、地图和检查点回归 |
| `e2e/abstreet-origins-workspace.mjs` | 实际 iframe 缩放下的三种视口、场景隔离和草稿回归 |

补丁中本轮涉及的源码：`sim/src/sim/origins.rs`、`sim/src/sim/mod.rs`、`sim/src/lib.rs`；`apps/game/src/traffic_pi.rs`、`info/intersection.rs`、`info/mod.rs`、`common/mod.rs`、`sandbox/mod.rs`；`widgetry/src/text.rs`、`widgetry/src/widgets/line_plot.rs`。原有定制源码均保留，未恢复 stash。

## 2026-11-09 验证记录

- Rust 来源统计 4 项、中文映射 2 项通过；相关 Node 测试 57 项通过。
- TypeScript 检查通过；ESLint 无错误，生成 JS 保留原有未使用参数警告。
- `abstreet-origins`：真实 0→31 辆次、来源比例、无效参数、5／15 分钟与累计、镜头只读、原生图层开关／关闭清理、窗口键盘选择、检查点恢复通过。编辑停车让行按钮在独立测试窗口打开原生编辑器；编辑模式不提供仿真控制桥，故控制状态断言在进入编辑器前完成。
- `abstreet-origins-workspace`：1719×889、1440×900、1280×720 实际页面截图完成；原生标题避开左侧 HUD。城市→高速→城市清理统计与图层、单 iframe、草稿保留及减少动画检查通过。
- `abstreet-workflow-bridge`：候选与旧版初始指标、信号应用／恢复、采集对比、镜头接口一致性通过。
- `abstreet-mitigation-bridge`：真实信号、租约、同起点重跑、定速推进与取消恢复通过。
- `abstreet-demand-bridge`：真实在途改道及需求延后、身份／目的地／原计划保留、同起点双轮、恢复与释放通过。
- `abstreet-metering-bridge`：真实入口观测、混合候选、双轮各 300 秒及受影响方向对齐、恢复后清理通过。本次重庆观测入口道路 50 为 31 辆，不能把随后无新车获准的时段宣称为已实施大量控流放行。
- 完整补丁的正向应用检查、当前源码反向匹配检查和固定工具链构建通过。未运行 Next.js 构建。

最终 JS/WASM 已成对部署；HTTP 实际资源哈希记录于 `.next/origins-validation/deployment.json`。旧版备份仍在 `.next/origins-before/`。刷新页面会重新初始化仿真，本轮尚未提交或推送。

本轮没有实现完整历史路径，也未验收窄于 1280px 的新增原生面板布局；保持现有 iframe 缩放后，小视口字体随画布缩小。信号、需求和控流回归检查不等于重新覆盖所有治理边界条件。
