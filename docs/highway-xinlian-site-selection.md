# 新联枢纽仿真路网选址与 OSM 数据获取报告

核查日期为 2026 年 12 月 12 日（北京时间）。本次完成工具链检查、候选区定位、小范围 OSM 原始快照留存和拓扑初筛。

## 选址结论

建议将江苏省南通市通州区刘桥镇的**新联枢纽**作为第一套高速仿真路网的首选。抽查的 OSM 快照中，G15 沈海高速和 S19 通锡高速双向直行均连续，四条进场方向至其他三条出场方向的 12 组连接均通过路段级有向可达检查，其中 8 组跨高速转向经由匝道。主要缺口是 S19 主线及匝道的车道数、高速及匝道的限速、汇分流车道级属性。路网足以进入后续转换验证，车道级能力仍待确认。

工程资料确认该处是 G15 与 S19 交会点，新联枢纽连接南通绕城高速与锡通大桥北接线。公开工程报道记载改建方案包含 9 条匝道，施工期间拆除部分既有匝道和跨线桥。南通绕城高速于 2025 年 1 月 10 日通车。设计资料中的匝道数、OSM 的分段 way 数和可达的转向数采用不同统计口径，后续需逐条核对设计或现状匝道。 [江苏省委新闻网](https://www.zgjssw.gov.cn/shixianchuanzhen/nantong/202404/t20240404_8244007.shtml) · [江苏交控通车报道](https://mobile.epaper.routeryun.com/index.php/home/article/index/appkey/392/date/2025-01-15/aid/8694976.html) · [刘桥镇政务服务网](https://tzlq.jszwfw.gov.cn/art/2018/6/4/art_155380_1871.html)

## 环境与仓库检查

| 检查项 | 本机结果 |
| --- | --- |
| Python | PATH 中的 `D:\Python312\python.exe` 可用，版本 3.12.10。Windows `py -0p` 未列出已安装解释器，现阶段可使用 `python` 或绝对路径。 |
| SUMO | `SUMO_HOME=D:\sumo`。从 `D:\sumo\bin` 启动 `sumo`、`netconvert`、`duarouter`、`sumo-gui` 的版本命令均输出 1.28.0，构建包含 Proj 和 GUI。 |
| Python 接口 | 默认 Python 搜索路径未找到 `sumolib`、`traci`。仅在测试进程中将 `D:\sumo\tools` 加入 `PYTHONPATH` 后，两者均成功导入。 |
| GIS 和数据包 | 默认 Python 中未找到 `osmium`、`pyproj`、`shapely`、`geopandas` 或 `pandas`，PATH 未找到 `osmium` 或 `qgis`。本次用标准库解析 XML。 |
| Web 环境 | Node.js 26.13.1、npm 11.20.0，已有 `node_modules`。 |
| 程序冒烟测试 | `netconvert --help` 退出码为 0。以 `sumolib` 读取 SUMO 安装附带的 `docs/examples/dfrouter/input_tri.net.xml`，得到 9 节点、10 边。SUMO 在该自带网络上无车辆启动至第 1 秒，退出码为 0。 |

- `components/HighwayAnalysis*.tsx`、`lib/highway-analysis.ts` 和关联样式已存在，其中部分为本次工作开始前的未跟踪文件。后续集成应基于这些页面代码。
- `integrations/local_sumo/`、`lib/local-sumo.ts`、`lib/sumo-live-manager.ts` 及 `app/api/local-sumo/`、`app/api/sumo-canvas/` 提供现有 SUMO/Python、网络展示和运行能力，可在后续评估复用。仓库的 `integrations/simtrend/` 也留有 OSM 和 SUMO 配置示例。
- `third-party/abstreet/highway/` 是仓库自建的约 2 公里合成演示路网，原有重庆路径是资源部署命名。本次仅用其 README 确认来源。现有工作区改动保持原状。

## 研究范围与数据快照

- 由两条高速各两幅主线的中心线求平面交点，得到 WGS84 约 **北纬 32.2208°、东经 120.8067°**。四个交点均无共享 OSM 节点。对应的 G15 ways 为 `225771832`、`225771833`，S19 ways 为 `1387163867`、`1387163868`，后者标有 `bridge=yes`、`layer=1`。 [OSM 交会处](https://www.openstreetmap.org/#map=16/32.2208/120.8067) · [S19 跨线 way 1387163867](https://www.openstreetmap.org/way/1387163867)
- 初选查询窗口为南 32.164°、西 120.732°、北 32.282°、东 120.875°，约南北 13.1 公里、东西 13.5 公里。窗口用于采集完整 way。后续应在现场道路线形、汇分流区及可用入口条件核实后，以沿路里程确定约 10–20 公里的建模走廊，并将截面设在离开汇分流区的双向主线位置。原始数据可因整条 way 返回而跨越查询框。
- 快照为 [xinlian-20261211.osm](../data/highway/xinlian/osm/raw/xinlian-20261211.osm)，117,667 字节，SHA-256 为 `5e29cf61aed39637178035f6c2784c0cea30958a2e3ac307b9df75a3566e790c`。文件日期取数据源 UTC 日期。响应记录的 `osm_base` 为 `2026-12-11T21:21:20Z`，即北京时间 12 月 12 日 05:21:20。
- 获取前先以区域性高速查询定位新联枢纽，再缩小范围下载。主 Overpass 服务返回查询限制，Kumi 和 Private Coffee 的查询未返回有效 OSM，OSM 编辑 API 连接超时。最终成功来源为 [Overpass dresel 亚洲实例](https://ovp.dresel.systems/api-as/interpreter)，其数据来自定期更新的 Geofabrik 区域提取。未下载江苏省级 PBF。 [Overpass 实例及更新说明](https://wiki.openstreetmap.org/wiki/Overpass_API#Instances_with_data_only_for_a_specific_region) · [Geofabrik 江苏提取页](https://download.geofabrik.de/asia/china/jiangsu.html)

复查时可将以下 Overpass QL 用 UTF-8 编码后作为 `data` 参数发送到上述 API。新查询结果可能随 OSM 更新，复算下文数据应使用仓库内快照。

```text
[out:xml][timeout:30];
way["highway"~"^(motorway|motorway_link)$"](32.164,120.732,32.282,120.875)->.highways;
way["highway"~"^(construction|proposed)$"](32.164,120.732,32.282,120.875)->.works;
rel(bw.highways)["type"="restriction"]->.restrictions;
(.highways;.works;.restrictions;);
(._;>;);
out body;
```

## 覆盖、连续性及属性

XML 校验得到 799 个节点、156 条 way，所有 way 的节点引用均能解析。87 条是双向分离的高速主线 way，66 条是 `motorway_link`，另有 2 条施工道路和 1 条规划道路。两条施工道路的 `construction=primary`。有向图只使用 `motorway`、`motorway_link`。快照内未返回所选高速 way 的 `type=restriction` 关系，现场交通限制仍需单独核对。

| 对象 | way 总数 | 标注 `oneway=yes` | 有 `lanes` | 有 `maxspeed` | 有 `bridge`、`layer` |
| --- | ---: | ---: | ---: | ---: | ---: |
| G15 主线 | 42 | 42 | 42（均为 3） | 0 | 20 |
| S19 主线 | 45 | 45 | 0 | 0 | 22 |
| 窗口内高速连接道 | 66 | 66 | 0 | 0 | 17 |

以北纬 32.222°、东经 120.812°为统计中心，至少有一个几何节点位于约 2 公里内的 `motorway_link` way 共 34 条。该数字可用于定位枢纽附近的连接道检查范围，其中一条物理匝道可跨多条 way。三个统计组均未发现 `turn:lanes` 或 `maxspeed:lanes`。对 S19 车道数可将公开工程资料的双向六车道作为核查线索，匝道和加减速车道仍需单独找证据。

连续性检验按连续 `nd` 引用构造有向边，依据 `oneway=yes` 取 OSM 节点顺序，再以广度优先搜索检查四个门户之间的路径。门户节点选在枢纽外围 G15 和 S19 的各向主线上，位置临时用于拓扑检查。

| 门户 | 进场 OSM node | 出场 OSM node | 通过检查的出场方向 |
| --- | --- | --- | --- |
| 北（G15） | 9399791573 | 2345253789 | 南、东、西 |
| 南（G15） | 9290376374 | 9290376373 | 北、东、西 |
| 西（S19） | 6004376844 | 6004376996 | 东、南、北 |
| 东（S19） | 9320004043 | 9320004051 | 西、南、北 |

四组直行路径均只使用主线。八组跨高速路径均使用 `motorway_link`，例如 G15 南侧进场至 S19 东侧出场依次经过连接道 ways `1534813736 → 1534813737 → 1339995035 → 1458118393 → 1458118392`。有向可达检查的粒度是 OSM 节点和 way，后续需要检查各转向在 SUMO 中的车道连接、交织区和运行可达性。

## 许可、存储和后续验证

OSM 原始快照及其衍生地理数据库按 ODbL 1.0 管理。地图展示应在可见位置标注 **© OpenStreetMap contributors** 并链接 OSM 版权页。分发原始或衍生数据库时应附来源和许可，公开使用衍生数据库时按 ODbL 履行同许可和提供数据库或变更文件的义务。代码、独立仿真产物与公开 GIS 分目录存储，本次快照从数据来源上标记为 OSM，后续构造的交通量、轨迹、现场情景及事件记录统一标记 `data_source=simulation`。 [OSM 版权与许可](https://www.openstreetmap.org/copyright) · [OSMF 署名指南](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines) · [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/)

1. 下一阶段先校对九条工程匝道与现状连接，对 S19、匝道、加减速车道的车道数和限速记录证据。确需采用的建模参数单独记录来源、适用区间及假设，保留原始 OSM 快照。
2. 转换前锁定建模截面及方向，生成独立的 SUMO 网络与配置，保留导入参数和日志。复核 12 组路径，验证立交交叉节点、车道连接和 GIS 到 SUMO 的一对多对应，再用图形工具抽查。SUMO 可为缺失属性应用类型默认值，报告需标明这些取值的来源。 [SUMO 的 OSM 导入文档](https://sumo.dlr.de/docs/Networks/Import/OpenStreetMap.html)
3. 如后续发现主要转向与工程资料冲突、真实匝道缺失，或车道属性不足以支持核心场景，可按同一流程核查南通兴东枢纽（G15 与 G1519）。这是待查备选，未完成该处 OSM 审计。 [南通市交通运输局高速公路网资料](https://jtysj.nantong.gov.cn/ntjy/upload/d520e03d-84fa-44a8-8cd2-506044396d9a.pdf#page=19)

本次交付止于选址报告及公开 GIS 快照。新联网络的 SUMO 转换、车辆运行测试和图形验收安排在下一阶段。
