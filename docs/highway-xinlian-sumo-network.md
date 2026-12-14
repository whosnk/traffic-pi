# 新联枢纽 SUMO 正式路网验证

验证日期为 2026 年 12 月 12 日（北京时间）。**约 13.8 公里的新联枢纽路网已通过阶段二的网络加载、几何方向、车道连接和数据映射检查。** 网络可作为后续仿真的几何和拓扑基线。现场限速、匝道车道细节及西侧合流区内部几何仍需核实。

## 建模范围与原始数据

按 [GIS 验证报告](highway-xinlian-gis-validation.md) 中的四个 OSM 截面裁切主线，保留 G15 约 6.8 公里、S19 约 7.0 公里及全部 34 条核心匝道 way。裁切只保留原有节点序列的连续区间，未移动原始坐标；四个截面以外的白蒲、刘桥互通匝道不属于本次建模范围。

- [原始 OSM 文件](../data/highway/xinlian/osm/raw/xinlian-20261211.osm) 的 SHA-256 为 `5e29cf61aed39637178035f6c2784c0cea30958a2e3ac307b9df75a3566e790c`，构建前后校验一致。
- [GIS GeoJSON](../data/highway/xinlian/gis/roads.geojson) 包含 79 个基于 OSM 的道路要素、原始节点 ID 和 OSM 标签。[导入副本](../data/highway/xinlian/sumo/xinlian-import.osm.xml) 独立保存模型补充值。
- `netconvert 1.28.0` 关闭了自动路口合并、几何简化和自动 U 形转向，并保留 `origId`。未手工改绘道路或删除核心匝道。

## 车道数和速度

| 对象 | 单向模型车道数 | 车道来源 | 模型速度 |
| --- | ---: | --- | ---: |
| G15 主线 | 3 | OSM `lanes=3` | 120 km/h，仿真假设 |
| S19 西臂 | 2 | 平潮北至新联枢纽段的交工资料报告双向四车道 | 120 km/h，以公开设计速度为依据的模型取值 |
| S19 东臂 | 3 | 南通绕城高速公开资料报告双向六车道 | 120 km/h，以公开设计速度为依据的模型取值 |
| S19 跨 G15 的两条 way | 2 | 延续西臂车道数至跨线段东端，属仿真假设 | 120 km/h，仿真假设 |
| 枢纽连接道 | 1 | 仿真假设，作为未核实匝道的初始参数 | 60 km/h，仿真假设 |

S19 的设计速度用于初始化模型，沿路标志限速和匝道控制速度尚无逐段证据。跨线段 OSM way 为 `1387163867` 和 `1387163868`。SUMO 的内部转弯连接可按曲率生成更低速度。逐项依据见 [参数文件](../data/highway/xinlian/sumo/parameters.json)，逐边追溯见 [映射表](../data/highway/xinlian/mapping/road_mapping.json)。 [锡通大桥公路接线交工报道](https://jsnews.jschina.com.cn/hxms/201909/t20190929_2397951.shtml) · [中建南通绕城高速通车报道](https://www.cscec.com/xwzx_new/zqydt_new/202502/3853985.html)

## 验收结果

| 项目 | 实测结果 |
| --- | --- |
| SUMO 网络加载 | `netconvert` 退出码 0；`sumo` 使用交付配置进行 1 秒无车加载检查，退出码 0。 |
| SUMO GUI | 用交付网络实际打开 SUMO GUI 1.28.0，获取并检查 [完整路网截图](../data/highway/xinlian/audit/xinlian-sumo-gui.png) 和 [枢纽局部截图](../data/highway/xinlian/audit/xinlian-sumo-gui-detail.png)，可见四臂主线和立交连接道。 |
| 方向与几何 | 93 条外部 edge 的起终节点均符合对应 OSM way 的单向节点顺序，合计覆盖裁切输入的全部 326 段几何。仅有 4 个门户入口和 4 个门户出口形成单端节点。 |
| 主线和小客车通行 | G15 的南北向、S19 的东西向均可仅走各自高速主线。小客车按显式车道连接检查 12 组跨门户路线全部通过。全部 93 条外部 edge 和 34 条核心匝道 way 均有门户间路径覆盖。 |
| 节点、边与映射 | 88 个外部节点、93 条外部边、179 条外部车道。98 条内部连接边保留在 SUMO XML 中。93 行映射覆盖全部 79 条 OSM ways，其中 14 条各拆为两个 SUMO edge。 |
| 坐标 | GeoJSON 采用 EPSG:4326，经度、纬度。SUMO 采用 EPSG:32651（WGS84 / UTM 51N）加 `netOffset`。对 88 个外部节点用 SUMO/PROJ 反算，回到 OSM 坐标的最大差为 0.0105 米。 |

[机器验收结果](../data/highway/xinlian/audit/sumo-network-checks.json) 记录门户 edge、主线检查、所有小客车路径检查和 netconvert 原始警告。图形检查用于查看总体几何和匝道布局，道路方向和每组可达性以 XML 与有向车道连接的程序检查为准。

## 文件与复现

- SUMO [网络 XML](../data/highway/xinlian/sumo/xinlian.net.xml)、[运行配置](../data/highway/xinlian/sumo/xinlian.sumocfg)、[转换配置](../data/highway/xinlian/sumo/xinlian.netccfg)。
- GIS 和拓扑 [roads.geojson](../data/highway/xinlian/gis/roads.geojson)、[nodes.json](../data/highway/xinlian/topology/nodes.json)、[edges.json](../data/highway/xinlian/topology/edges.json)、[坐标和单位](../data/highway/xinlian/topology/coordinates.json)。
- [road_mapping.json](../data/highway/xinlian/mapping/road_mapping.json) 保留 `road_segment_id`、`gis_feature_id`、`sumo_edge_id`、`topology_edge_id` 和 `osm_way_id`。例如 OSM `1339995031` 对应 SUMO `1339995031#0` 与 `1339995031#1`，映射依据是显式 `origId`。

`edges.json` 的 `length` 以米计，`speed_limit` 是模型速度上限，以米/秒计，判断现场属性需查映射中的来源。SUMO 节点坐标减去对应的 `netOffset` 后得到 UTM 米制坐标。原始及衍生地理数据署名 **© OpenStreetMap contributors**，按 ODbL 1.0 管理。 [OSM 版权与许可](https://www.openstreetmap.org/copyright)

在仓库根目录运行以下命令。构建脚本在临时目录生成并验证文件后再发布到项目目录。截图脚本使用 SUMO GUI 原生快照，运行中没有载入车辆或需求文件。

```powershell
python -B data/highway/xinlian/sumo/build_network.py
python -B data/highway/xinlian/sumo/capture_gui.py
sumo-gui -c data/highway/xinlian/sumo/xinlian.sumocfg
```

## 尚未解决的问题

1. 西侧合流节点 `6004376801` 的自动生成路口形状与源节点位置相距 23.92 米。两条西向直行车道和匝道汇入均有有效连接。本次保留原有线形和连接，后续进行合流、排队或容量验证时应在 NetEdit 中结合实际车道标线、加速车道长度核对其内部连接几何。
2. 匝道和辅助车道的数量、S19 跨线段的过渡位置、各段现场张贴限速及分车道限制有待核实。当前取值适用于模型基线。
3. 九条工程匝道的编号与 OSM 路径仍为 **0/9 可唯一对应**。需可定位的竣工图、匝道桩号或等价资料；本阶段的 34 条连接道均留在模型中供后续比对。

本阶段交付网络与静态地理数据，未生成交通流、车辆轨迹、模拟事件或拥堵传播结果。
