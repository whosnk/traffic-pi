# A/B Street 本地副本

版本：v0.3.49。来源：https://github.com/a-b-street/abstreet/releases/tag/v0.3.49

当前普通入口使用统一 React 对象侧栏，不再开放原生高级面板。城市默认使用30%整人行程链需求及08:00启动快照；治理确认完成后自动保存任务总报告。资源重建、版本核验、报告和本轮验收见[轻量运行与报告说明](../../docs/lightweight-governance-validation.md)。

交叉口「车辆来源」按实际驶入转向事件展示直接上游道路的通过辆次及地图箭头；支持5／15分钟和本轮累计。功能已迁入统一侧栏，原生实现仅供隔离调试。完整历史轨迹暂不提供，来源流量不等于拥堵原因。接口、记录上限及原始验收方法见[车辆来源说明](../../docs/intersection-origins-validation.md)。

- downloads/：官方 Windows 发布 ZIP 原件，未运行其中的 exe。
- web/0.3.49/：基于 A/B Street v0.3.49 构建的中文 JS、WASM、CSS 和离线数据。HTML 为 Traffic Pi 本地启动页。
- customization/：中文文案映射，以及包含 Traffic Pi 浏览器控制接口的可重放源码补丁。
- chongqing/yuzhong_core.geojson：重庆渝中半岛核心区导入边界（106.514–106.591°E，29.535–29.579°N）。
- highway/：典型高速的独立合成 OSM、边界、车辆需求和生成脚本；[重建与验收说明](highway/README.md)。顶部切换使用对应地图与需求二进制，不替换 JS/WASM。
- web/ 跟随应用提交，用于部署；downloads/ 仅保留本地。

启动 Traffic Pi 后，选择侧边栏“仿真工作台”，或访问 http://127.0.0.1:30141/abstreet/abstreet.html 。不要双击 HTML，WASM 需要 HTTP 服务。

工作台默认加载重庆渝中半岛轻量工作日08:00暂停快照，等待治理工具读取或继续运行。快照不可用时可手动完整初始化至同一起点。地图基于2026-09-20通过Overpass Kumi镜像获取的OpenStreetMap数据，© OpenStreetMap contributors，按ODbL提供；原出行需求由A/B Street `random-scenario`使用固定种子42合成，轻量需求再按人员保留30%，均不代表真实交通需求。原`weekday.bin`仍可用于隔离兼容测试。

中文治理包复现：使用独立的 A/B Street `v0.3.49` 源码检出、Rust `1.75.0`、`wasm32-unknown-unknown` 目标和 `wasm-bindgen-cli 0.2.88`。`customization/v0.3.49-traffic-pi.patch` 包含中文化及完整控制桥源码，不能再叠加旧的中文化补丁。Windows 可在 Traffic Pi 根目录执行：

```powershell
rustup target add wasm32-unknown-unknown --toolchain 1.75.0
cargo install wasm-bindgen-cli --version 0.2.88 --locked --root .next/wasm-tools
./third-party/abstreet/customization/build.ps1 -SourceRoot <独立的v0.3.49源码目录>
```

构建脚本只生成 `.next/abstreet-candidate` 候选包，不替换部署文件。手工构建可应用完整补丁、复制 `zh_cn.rs`，然后执行与脚本相同的 Cargo/wasm-bindgen 命令。临时源码目录不属于交付依赖；持久源码以补丁为准。

### 原生车辆接管（隔离候选版）

从另一份干净的 `c0d3b73` 源码开始，在项目根目录执行下列命令。使用上面的工具链，保持 30141 开发服务运行，安装 Chrome，并激活可运行 `integrations.local_sumo.solver` 的 Python 环境。任一步失败即停止。

```powershell
$src = '.traffic-pi/cache/abstreet-native'
$custom = Resolve-Path third-party/abstreet/customization
git -C $src apply "$custom/v0.3.49-traffic-pi.patch"
git -C $src apply "$custom/native-takeover.patch"
Copy-Item "$custom/zh_cn.rs" "$src/widgetry/src/zh_cn.rs"
cargo +1.75.0 build --manifest-path "$src/Cargo.toml" --target-dir "$src/target" -p game --lib --target wasm32-unknown-unknown --no-default-features --features wasm --release --locked
& .next/wasm-tools/bin/wasm-bindgen.exe "$src/target/wasm32-unknown-unknown/release/game.wasm" --out-dir "$src/wasm_pkg" --target web --out-name game
node third-party/abstreet/customization/check-native-takeover.mjs
```

验收脚本仅在测试页替换 JS/WASM，完整初始化至 08:00，不使用正式版快照。截图写入 `.traffic-pi/cache/native-check`。`nativeTakeover: true` 暂停 A/B Street，隐藏子网道路和相连转向上的非停放小汽车，空帧仍保持接管；静态预览不接管。清除后恢复原车但保留暂停状态。SUMO 车辆只参与绘制，不写入原生仿真或统计。正式切换前需为新引擎重新生成并核验快照。

替换前保留部署中的 `game.js` 与 `game_bg.wasm`。先用 `node e2e/abstreet-workflow-bridge.mjs` 采集旧版对照，再设置 `TRAFFIC_PI_CANDIDATE=1` 运行同一测试，验证指标、信号、采集对比及镜头接口。通过后成对替换生成文件，并运行 `e2e/congestion-bridge.mjs` 与 `TRAFFIC_PI_REAL_BRIDGE=1` 的工作区测试。不要单独替换其中一个文件。

该 WASM 包暴露 Traffic Pi 命令桥，读取仿真状态、道路与路口指标，移动镜头和高亮道路，推进仿真，保存、修改及恢复信号方案，并按同一检查点和统计时段采集 A/B 指标。

新版桥在状态中声明 `traffic-pi-ui-v1`，增加 `set_native_ui`、`set_speed`、`get_view_state`、`fit_roads`、`global_view`、`zoom_view`、`cancel_camera`；`focus_on_road` 可接收 `smooth`。这些接口操作画布与面板，不改变仿真时间控制。统一界面关闭被替代原生面板的绘制和事件；原生开关仅保留供隔离调试，普通工作台不再提供入口。暂停时仍处理桥命令及镜头动画，不推进仿真。

道路速度沿用旧桥的在途车辆行程累计距离／累计时间平均值，并非路侧瞬时测速；道路查询默认仅返回排队排名前 20 条机动车道路。指标中的缺失值及采集范围需要在解释结果时保留。常驻流程接通拥堵检测及拥堵溯源与配时验证，其他技能保持原行为。

`focus_on_road`、`fit_roads` 和 `global_view` 支持可选 `padding: { left, top, right, bottom }`，单位为仿真画布内的 CSS 像素。省略时保持居中行为；传入时在剩余可视区域内居中及适配范围。Traffic Pi 根据悬浮控件尺寸及 iframe 缩放换算留白，避免目标道路被流程或详情面板遮挡。留白不得为负或占满画布。

配时验证桥声明 `traffic-pi-mitigation-v1`，源码位于补丁中的 `traffic_mitigation.rs`。`mitigation_context` 返回道路端点、进口车道、转向／相位、当前等待、下游占用和累计通过数；`mitigation_begin/checkpoint/restore/cancel/finish/heartbeat` 使用任务租约保存及恢复本轮状态。检查点使用仿真器二进制 savestate 保存调度、车辆、需求、随机及信号控制状态，避免多个完整对象副本耗尽 WASM 内存。30 秒失去心跳时尝试恢复起点；页面销毁后不能承诺恢复已销毁实例。

任务锁阻止普通时间／配时写入，地图与查询仍可用。`run_for` 的 `displaySpeed: 5` 按实际经过时间定速推进并保持显示，结束后暂停。候选只支持固定配时，保持周期、offset 与转向权限，并经过行人约束校验。含自适应阶段（包括自适应行人阶段）的路口不会被自动转换。

新桥兼容测试：`TRAFFIC_PI_CANDIDATE=1` 和 `TRAFFIC_PI_CANDIDATE_DIR=.next/abstreet-mitigation-candidate` 运行 `e2e/abstreet-workflow-bridge.mjs`；`node e2e/abstreet-mitigation-bridge.mjs` 检查真实重庆桥的同起点重跑、可见推进、锁与取消恢复。后者在独立测试窗口临时构造固定配时，不修改交付场景。`node e2e/mitigation-workspace.mjs` 使用真实 MCP/SSE 接收链与仿真替身验证选择授权、六阶段流程、方案弹窗、结果及窄屏交互。

信号动态展示声明 `traffic-pi-signal-visual-v1`。`set_signal_visualization` 接收 `enabled`、`intersectionId` 和可选 `previewStage`；任务期间校验 `leaseId`。Rust 每帧按实际相位的 `TurnPriority` 绘制保护放行绿箭头、让行琥珀虚线和禁止红色停止线；预览仅画轮廓。`focus_on_intersection` 支持与道路定位相同的 `smooth`、`zoom`、`padding`，不修改时间控制。取消、完成和租约失效清理信号图层。

真实治理复用右侧“当前治理”面板，预设模型仍使用带来源说明的独立弹窗。`get_signal_plan` 在治理画面可见时单请求轮询，约每次完成后 250ms 读取相位、剩余秒数与仿真时刻。原配时独立保存，两轮曲线使用各自每 5 秒的实际样本；方案应用需读取核对。暂停观察只在采样段结束后生效，不释放租约或延长执行时限。

串行运行 `e2e/abstreet-signal-visual.mjs` 验证实际路口、相位变化、预览隔离、镜头与检查点恢复；`e2e/mitigation-workspace.mjs` 验证右侧授权、配时条、双轮曲线和不同视口。前者使用真实 WASM，后者使用受控仿真替身，不能互相替代。重庆含自适应相位的目标不自动生成配时或转换控制类型；统一治理继续检查路径诱导与需求延后。

`e2e/abstreet-signal-workspace.mjs` 在隔离窗口临时设置固定配时，用真实 WASM 验证工作台内的实时读取、地图标记、暂停与取消，并保存 1719×889、1440×900、1280×720 页面截图。`e2e/abstreet-signal-trials.mjs` 以 5× 跑完两轮各 300 秒，每轮读取 61 个采样点，检查同起点时间对齐、候选读回及基准结束状态恢复；原始样本写入 `.next/signal-visual/real-trials.json`。这些测试不修改交付地图或需求。


需求治理桥声明 `traffic-pi-demand-management-v1`：`mitigation_prepare_demand` 只读生成当前目标的候选；`mitigation_demand_preview` 显示代表路线及来源，不能替代授权；`mitigation_apply_demand` 仅使用当前租约和已准备候选；`mitigation_demand_status` 返回实际改道、延后、释放、跳过、未完成及等待代价。`mitigation_demand_audit` 是租约内只读核验接口，返回选中行程身份、原始计划、活动汽车位置和真实剩余路径，供回归测试核对连续性，不对 Agent 注册。

在途普通汽车仅在当前车道安全状态且没有路口通行预留时替换剩余路径，保留汽车、人员、行程和目的地。正在过路口、换道或已进入目标道路的车辆不会被强制改道。未来汽车在原有 SpawnCar 路由生成时再次校验路线；不删除重生汽车。避让只用于选中行程，不修改全局路网；因引擎现有 avoid_roads 以 RoadID 表达，搜索保守地避让该道路双向，资格判定仍针对目标拥堵方向。绕行上限为原剩余路线的1.5倍且增加不超过3000米。

无合法诱导车辆时检查后续300秒尚未出发的驾驶行程，原始 TripInfo.departure 保持不变，调度器只把选中 StartTrip 延后一次。同一人后续行程等待此前延后行程开始，新增等待计入代价；释放后仍由原引擎处理车辆、停车和后续行程约束。保留结果后停止新增控制，已经延后的出行继续释放；尚未全部释放时不能开启另一治理任务覆盖记录。取消从完整 Sim 检查点恢复调度、路线、策略、随机和需求。地图／需求二进制格式不变；新增字段只用于本轮运行时检查点，不提供跨版本 savestate 迁移。

前端统一使用 `analyze_congestion_cause → evaluate_mitigation_plan → finalize_mitigation_trial`，验证与最终处置均需面板生成的授权。旧信号工具继续支持信号任务，不能用于需求治理。两轮各300秒、5×、每5秒采样；目标进口与原有关联进口按方向统计，新增受影响道路按双向全路段统计。道路通过量来自引擎驶入转向的普通汽车计数，排队等待车辆秒为采样梯形积分；额外距离是已应用路线的计划新增距离，包含尚未走完部分。两轮的未完成行程、未释放需求及出发等待均独立保存，不把局部排队减少等同于整体改善。

验证命令（真实 WASM 与工作区测试须串行）：

```powershell
$env:TRAFFIC_PI_CANDIDATE='1'
$env:TRAFFIC_PI_CANDIDATE_DIR='.next/abstreet-demand-release'
node e2e/abstreet-demand-bridge.mjs
node e2e/abstreet-demand-workspace.mjs
```

`abstreet-demand-bridge` 在独立重庆窗口检查道路37合法改道，并在独立边界需求测试窗口检查延后回退，包括原状态重跑、身份与位置连续、同起点双轮、实际数量、取消和保留后释放。延后测试复用典型高速资源作为无替代路线、车辆可用的引擎夹具，不开放工作台高速治理能力，也不修改交付路网。候选数量及改善取决于当前场景和时刻，并非保证道路37在所有时刻都有合法绕行。原始试验记录与截图写入 `.next/demand-validation/`，该目录是本地验收产物，不是构建依赖。

未来需求初筛排除当前应有停放车辆但车辆不存在的行程；重庆合成需求中发现过此类原状态即会取消的出行。仍可能因后续引擎条件取消的行程单独计数，并包含在未完成量中，不记作完成或成功治理。


## 单入口计量放行

能力声明 `traffic-pi-entrance-metering-v1`。`mitigation_metering_observe` 找出直接进入目标方向的上游入口并保存起始准入计数，执行器在原规则下以5×观察60秒；`mitigation_prepare_metering` 使用普通汽车实际准入计数、结束车道占用生成候选，或按本次观测改选入口。缺少5辆保守空间、复合连续转向、流量不足5辆或结束占用达到80%的入口保留不支持原因。入口的道路方向／路口／转向与拥堵目标分别保存。

`mitigation_metering_preview/apply/status` 仅在任务租约内工作。预览绘制源车道、进入转向与本轮设置的控流点，不改变许可；应用只能使用已准备的候选与相同仿真步数／时刻。`mitigation_metering_audit` 只供隔离测试，核对活动车辆身份、目的地、位置、剩余路径与实际准入记录，不注册给Agent。

仿真源码 `sim/src/sim/metering.rs` 保存入口资格、计数、间隔、保护状态、实际准入和等待重试集合；`mechanics/intersection.rs` 在新转向请求的副作用之前检查间隔，未到时预约 `UpdateCar` 重试。真正通过原信号、冲突及空间检查后才消耗一次放行。已预留或在途连续转向豁免，不撤销许可。受控新请求不能通过原引擎的溢出逃生机制强行进入满载车道；基准轮不添加该限制。车道占用包含已占用及预留长度，任一达到80%解除额外间隔，全部低于60%恢复并重新等待一个间隔，不补发积攒额度。保护状态及调度器均在完整Sim检查点中。

无合法配时后并列展示路径诱导／入口控流，二者均不可执行才进入需求延后。候选期间允许多种措施并存，执行由实际授权候选确定，旧信号工具不能执行控流。两轮各300秒，5×，每5秒采样；受控入口按方向统计，源共享车道及其他受影响道路同时入表。区域合计是所列道路范围内的等待、结束排队和道路通过辆次，不代表全网独立车辆数。

取消／失败恢复任务起点。最终保留候选结束状态或恢复基准结束状态时，**两者都撤除临时控流**，唤醒间隔等待车辆，并恢复原播放状态与速度；保留按钮明确“保留本轮结束状态，控流到此结束”。地图、需求和车辆身份不通过控流改变。

验证（与其他真实桥测试串行执行）：

```powershell
$env:TRAFFIC_PI_CANDIDATE='1'
$env:TRAFFIC_PI_CANDIDATE_DIR='.next/abstreet-metering-candidate'
node e2e/abstreet-metering-bridge.mjs
node e2e/abstreet-metering-workspace.mjs
node --test lib/entrance-metering.test.mjs
```

源码补丁包含入口控流实现和阈值／间隔Rust单元测试，构建仍使用上文固定工具链。场景二进制不变；运行时savestate不提供跨版本迁移。


`node e2e/abstreet-metering-fixture.mjs` 使用独立窗口的高速边界需求作引擎夹具，检查多入口改选、真实排队、放行间隔及保留清理，不开放工作台高速治理。设置 `TRAFFIC_PI_METERING_SURGE=1` 时只在该窗口拦截需求为 `e2e/fixtures/metering-surge.bin`，验证80%保护触发及全部低于60%退出；不覆盖交付路网／需求。夹具生成代码保留在同一脚本：显式设置 `TRAFFIC_PI_TEST_CLI` 为按本补丁构建的 v0.3.49 cli.exe 后可重建到 `.next/metering-surge-fixture`。保留08:01之前的原需求，并在08:01–08:01:40每0.7秒添加同一西向入口OD的独立普通汽车，随后结束突发；平时运行此测试无需源码临时目录或CLI。
