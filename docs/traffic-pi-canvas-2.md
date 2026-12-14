# Traffic Pi Canvas 2.0：路口原型与验收

智慧画布自主构建场景，A/B Street 只作设计参照，SUMO 提供运动和信号状态。「精细路面」只验证静态几何，不改变仿真、采纳或全城回写行为。

## 源码调查与取舍

参考源码在本机 tmp_abstreet_source/，以下路径相对该目录：

| 参考实现 | Traffic Pi 采用的思路 |
| --- | --- |
| `map_model/src/objects/lane.rs:309`、`map_gui/src/render/lane.rs:23` | 用 SUMO 车道中心线与宽度生成车道面，不从道路中心重复偏移。 |
| `map_gui/src/render/intersection.rs:39` | 先采用路口面，再构建路缘、行人空间和标线。转向辅助线不作为路面。 |
| `map_gui/src/render/map.rs:203`、`map_gui/src/render/road.rs:109` | 远近景分开，静态对象与仿真帧分开。先用 MapLibre 填充图层，实测后再决定是否自建 GPU 批次。 |
| `sim/src/mechanics/car.rs:76`、`apps/game/src/render/car.rs:60` | 车身参考车辆长度和前序轨迹。后续先核对 SUMO 车头与车身中心的约定，避免重复偏移。 |

## 首版数据流

`integrations/local_sumo/geometry.py:extract_micro_geometry` → `SumoMicroGeometry` → `lib/sumo-road-surfaces.ts:buildRoadSurfaces` → `components/SumoSmartCanvas.tsx`。只接受经纬度几何，不直接传入 A/B Street 平面坐标。以车道起点纬度作局部米制近似，按半宽展开左右边界，限制尖角斜接。按 edgeId 分组、按 index 升序，分隔线取低索引车道左边界，中央分隔带避免重复绘制。保留 laneId、edgeId、roadId、index。

开关默认关闭。开启时，车道面数量必须与输入车道数一致且非零，否则整组回退并提示。路口仍采用 SUMO 的环，人行道和路缘沿用旧描边；未修复相邻车道误差、入口裁剪或桥隧分层。几何按微观数据对象和开关缓存，不随播放帧重建。自交检查是单车道点数的平方复杂度，全城扩展前需测量。

## 验收与后续顺序

1. 几何：`node --test lib/sumo-road-surfaces.test.mjs`。四交叉口 `c10` 和南京南站 `7390332001` 两跳子网分别生成 60/60、46/46 个车道面。数量相符不能证明无缝。
2. 显示：在「智慧交通画布 → 视图与图层 → 精细路面」切换，固定相机、轮次、时间。首次 Chrome 对照使用 Python 求解的四交叉口样本替代测试浏览器中的路网与求解响应，并非接口验收。规则直路差异有限，不能判定视觉达标。
3. 下一验收点：用渝中 08:00 合成场景通过 `export_local_subnetwork` 获取弯曲、多进口路口，记录中心 ID、需求、种子与范围。固定视角比较 A/B Street、原画布和精细模式。优先处理弯道裂缝、路口接缝、路缘与人行道连续性。区域边界 GeoJSON 不是路网。
4. 动态验收：选择有车的相同时间窗，逐帧检查直行、换道、转弯、排队和灯色，车辆与灯态必须来自同一 SUMO 会话。记录设备、在途车辆数、帧耗时分位数和切换耗时。通过前不切换默认视图，不移除旧实现。

## 方案 C：开源组件隔离评测（2026-12-13）

评测对象：WebSUMO `5bad2df`（EUPL-1.2）、osm2streets `fc119c4`（Apache-2.0）、UrbanFlow-AI `98e8edb`（Apache-2.0）、SimWrapper `85c2286`（GPL-3.0）。后两者只审查源码。实际几何测试采用 StreetExplorer 官方预编译 WASM，SHA256 `9E13ACEAF6ABDC3629BF4C62590295F8325C3721E5C3630855CFCEF5E8F96237`，不假设与源码 HEAD 完全一致。未引入第三方项目代码或依赖。

### 南京南站复核方法

- `integrations/simtrend/simtrend_scenarios/nanjing_south_ride_hailing`，用原始 `raw/nanjing_south.osm.xml` 导入 JsStreetNetwork，右行，不裁剪，关闭推断人行道、双幅合并实验与侧道合并实验，开启推断路缘。输出 1,416 条路、1,053 个交叉口和 2,255 个车道面（Driving 1,928）。
- `network/intersection.net.xml` 中 1,484 条无 function 的 edge，去掉负号与 # 分段后对应原始 570 个 way。1,243 条 edge 的 way 不唯一。不得按 way 单键回写信号或绑定车辆。
- 用场景 cfg 运行 libsumo，种子 42，第 1–120 秒逐秒采样。2,177 个车辆位置中 133 个在内部边，单独统计。对其余车头坐标作 SUMO XY → 经纬度转换，在同源 way 的任意 Driving 外环做点包含测试：1,712 个命中、332 个未命中。未判方向、车道序号和高架层级，命中不能证明匹配正确，未命中也不等于最终渲染错误。各秒 SUMO 全部 edge（含内部边）车辆数之和与在途车数均一致。这里只验总数，不代表分路段、前端时钟或缩放已验收。
- 运行 WebSUMO `backend/network.py:build_network_geojson`：普通 edge 下的 1,917 个 lane ID 全部存在于 lane、cyclelane、footpath 的并集中。88 个停车线段在全部采样时刻均可索引信号状态。`frontend/src/MapView.tsx:554` 的普通车道仍是线图层。无地理投影的 four_intersections 原样转换失败，需沿用本项目局部坐标适配。

### 取舍与下一道验收

保留 SUMO 几何与信号连接主键，osm2streets 仅在验证匹配后补充路缘等非控制细节。参考 WebSUMO 同帧车辆与信号、SimWrapper 同路段差值展示，不整体移植。先在现有 MapLibre 画布测试远景路段聚合与近景车辆同帧切换，内部边单列，空数据不当作畅通。用有车弯道路口复核偏差，再做重庆场景实测和 deck.gl 对照。未测试完整候选前端、FPS、内存或全城回写。
