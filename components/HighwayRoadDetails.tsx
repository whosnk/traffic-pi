import type { GisRoad } from "@/lib/highway-gis";
import styles from "./HighwayGisMap.module.css";

const roadTypes: Record<string, string> = {
  motorway: "高速公路主线", motorway_link: "高速互通匝道",
  trunk: "城市快速路 / 干线", primary: "主要道路", secondary: "次要道路",
  tertiary: "地区道路", residential: "居民区道路", unclassified: "普通道路",
  living_street: "生活街道", service: "服务道路",
  trunk_link: "干线连接道", primary_link: "主要道路连接道",
  secondary_link: "次要道路连接道", tertiary_link: "地区道路连接道",
};
const directions: Record<string, string> = { yes: "单向 · 按 OSM 节点顺序", "-1": "单向 · 逆 OSM 节点顺序", no: "双向" };
const modelSources: Record<string, string> = { osm: "OSM 原始标签", public_design: "公开设计资料", simulation_assumption: "仿真假设" };
const missing = "暂无数据";

export function HighwayRoadDetails({ road, onClose }: { road: GisRoad; onClose: () => void }) {
  const name = road.road_name ?? road.name;
  const segments = road.road_segments ?? [];
  return (
    <aside className={styles.detail} aria-label="道路属性详情" tabIndex={0}>
      <header className={styles.detailHeader}>
        <div><h4>道路属性详情</h4><span>{name ?? road.ref ?? roadTypes[road.road_type] ?? "OSM 道路"}</span></div>
        <button type="button" onClick={onClose} aria-label="关闭道路详情">×</button>
      </header>
      <section>
        <h5 className={styles.sectionTitle}>基本信息</h5>
        <dl>
          <dt>道路名称</dt><dd>{name ?? missing}</dd>
          <dt>道路编号</dt><dd>{road.ref ?? missing}</dd>
          <dt>道路类型</dt><dd>{roadTypes[road.road_type] ?? road.road_type}</dd>
          <dt>行驶方向</dt><dd>{directions[road.oneway ?? ""] ?? road.oneway ?? missing}</dd>
          <dt>路段长度</dt><dd>{road.length_m.toFixed(1)} m <small>{segments.length ? "GIS" : "OSM 全段"}</small></dd>
        </dl>
      </section>
      <section>
        <h5 className={styles.sectionTitle}>数据关联信息</h5>
        <dl>
          <dt>OSM Way ID</dt><dd>{road.osm_way_id}</dd>
          <dt>GIS Feature ID</dt><dd>{road.gis_feature_id}</dd>
          <dt>road_segment_id</dt><dd>{segments.length ? segments.map(segment => segment.road_segment_id).join(" · ") : missing}</dd>
          <dt>SUMO Edge ID</dt><dd>{segments.length ? segments.map(segment => segment.sumo_edge_id).join(" · ") : missing}</dd>
          <dt>topology_edge_id</dt><dd>{segments.length ? segments.map(segment => segment.topology_edge_id).join(" · ") : missing}</dd>
        </dl>
      </section>
      <section>
        <h5 className={styles.sectionTitle}>道路属性</h5>
        <dl>
          <dt>车道数量</dt><dd>{road.lanes ?? missing}</dd>
          <dt>限制速度</dt><dd>{road.maxspeed ? /^\d+(\.\d+)?$/.test(road.maxspeed) ? `${road.maxspeed} km/h` : road.maxspeed : missing}</dd>
          <dt>起始节点</dt><dd>{road.from_node ?? missing}</dd>
          <dt>终止节点</dt><dd>{road.to_node ?? missing}</dd>
        </dl>
        {segments.map(segment => (
          <section key={segment.road_segment_id} className={styles.segment} aria-label={`SUMO Edge ${segment.sumo_edge_id}`}>
            <h6>SUMO Edge {segment.sumo_edge_id}</h6>
            <dl>
              <dt>行驶方向</dt><dd>{segment.direction ?? missing}</dd>
              <dt>起始 / 终止</dt><dd>{segment.from_node} → {segment.to_node}</dd>
              <dt>模型长度</dt><dd>{segment.length_m.toFixed(1)} m</dd>
              <dt>模型车道数</dt><dd>{segment.lane_count} <small>{modelSources[segment.lane_source ?? ""] ?? missing}</small></dd>
              <dt>模型速度</dt><dd>{segment.speed_kmh} km/h <small>{modelSources[segment.speed_source ?? ""] ?? missing}</small></dd>
            </dl>
          </section>
        ))}
      </section>
    </aside>
  );
}
