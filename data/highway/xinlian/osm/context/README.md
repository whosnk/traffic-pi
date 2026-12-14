# 新联枢纽本地地理背景

地理背景采用 OpenStreetMap 矢量数据。公开 OSM 瓦片服务有独立使用条款，采用尽力而为的服务模式。项目一次性获取小范围矢量数据后在本地渲染，地图运行时从 Traffic Pi 同源加载路网与背景。 [OSM 瓦片使用政策](https://operations.osmfoundation.org/policies/tiles/) · [OpenStreetMap 版权和许可](https://www.openstreetmap.org/copyright)

- 来源为 [Overpass dresel 亚洲实例](https://ovp.dresel.systems/api-as/interpreter)。返回的 OSM 数据库时间为 `2026-12-11T21:21:20Z`，与既有高速专项快照一致。快照按数据库 UTC 日期命名。
- 查询窗口为 WGS84 西 120.765°、南 32.178°、东 120.873°、北 32.255°，位于原先已采集研究窗口内。 [查询文件](context.overpassql)
- [背景原始快照](xinlian-context-20261211.json) 大小 269,984 字节，含 323 个 OSM 要素，SHA-256 为 `42a134dba6fae8248f1659d70eb6b5ddf8c598493daf6934beecaa251a8928a2`。原始高速快照位于相邻的 `raw/` 目录。
- [生成的 GeoJSON](../../gis/context.geojson) 将背景线和闭合面裁切到该窗口，保留 OSM ID。在原始高速快照中取带名称的新联枢纽节点 `6004390553`。地图背景包括 80 条主要道路、180 条普通道路、31 条水系线、5 个水域面、3 个居民地面、1 个绿地面、23 个地点标注和 1 个枢纽标注。数据是指定类别的 OSM 提取，面图层来自窗口内相交的闭合单 way，未引入建筑和关系多边形。
- 底图道路的原始标签和全段长度来自本背景快照。高速路段的 GIS 几何及 OSM 属性来自既有 [高速 GeoJSON](../../gis/roads.geojson)，SUMO 边和属性分别来自 [映射表](../../mapping/road_mapping.json) 与 [拓扑数据](../../topology/edges.json)。车道数和速度的模型口径在详情中显示来源。

2026 年 12 月 12 日在同一查询窗口和同一 OSM 数据库版本补查土地利用、自然地表与建筑。本次响应包含 43 个 `building=yes` 建筑轮廓和 3 个前一次已收录的居民地面。只将 43 个新增建筑导入建筑图层，原有背景数据保留独立维护。建筑标签无法确定用途，地图仅展示其轮廓。 [补充查询](surface.overpassql) · [补充原始快照](xinlian-surface-20261211.json) · [建筑 GeoJSON](../../gis/buildings.geojson)

补充原始快照为 26,721 字节，SHA-256 为 `175ee494a62555030a7c878de038194fb326a994d8d4e6d7c58bd8ad25dc191d`。本地地图未使用高德或第三方瓦片。方向箭头依据 OSM 的单行标签绘制；道路详情中的每条 SUMO 边方向依据其有序起止节点计算。

复现转换从仓库根目录运行：

```powershell
python -B data/highway/xinlian/gis/import_context.py
python -B data/highway/xinlian/gis/import_context.py --buildings
```

数据署名 **© OpenStreetMap contributors**，原始及衍生地理数据按 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 管理。

## 扩展背景与地表覆被

扩展窗口为西 120.726°、南 32.153°、东 120.916°、北 32.279°，约 18 × 14 公里，仅用于背景展示。初始与重置视野仍使用 79 条高速要素的完整边界。

- [扩展 OSM 查询](periphery.overpassql)返回 1,211 个要素，数据库时间 `2026-12-11T21:21:20Z`。[独立快照](xinlian-periphery-20261211.json) 大小为 975,260 字节，SHA-256 为 `8f593bcc2301c260ae3896b9502a9f02155c2b0ef04f999b3bf584fe525c11a0`。生成的 [扩展背景](../../gis/periphery.geojson) 包含 840 条道路、104 条水系线、49 条铁路、78 个地点、55 个建筑、49 个居民地面、16 个绿地面、15 个水域面和 5 个农业用地面。与前次数据重复的 OSM 要素由同 ID 的较完整扩展背景替代展示，前次文件独立保留。
- [ESA WorldCover 2021 v200](https://esa-worldcover.org/en/data-access) 按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 发布。Terrascope 在线 WMS 连接不可用，项目从公开 COG 读取该窗口所需的 6 个分块。原分类保存在单通道 [索引图](worldcover-2021-index.png)，空间范围、分辨率和来源见[元数据](worldcover-2021.json)。[展示栅格](../../gis/land-cover.webp)将这些类别用低饱和颜色渲染并投影到 EPSG:3857。
- ESA 署名为 **© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium**。地表颜色表达 2021 年的卫星分类，建筑轮廓、道路和地名来自 OSM 矢量数据。
- 两个背景层从 Traffic Pi 同源独立加载。应用运行时不请求外部瓦片。地表底色与矢量背景均可降级，高速路网由原有独立接口提供。

从已归档数据重新生成显示文件：

```powershell
python -B data/highway/xinlian/gis/import_context.py --periphery
python -B data/highway/xinlian/gis/import_land_cover.py
```
