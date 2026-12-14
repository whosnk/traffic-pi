import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FeatureCollection, LineString } from "geojson";
import { endpointDirection, geographicDistance } from "@/lib/highway-gis";

type RoadProperties = {
  osm_way_id: string;
  osm_node_ids: string[];
  osm_tags: { highway: string; name?: string; ref?: string; oneway?: string; lanes?: string; maxspeed?: string };
};

type RoadMapping = {
  osm_way_id: string;
  gis_feature_id: string;
  road_segment_id: string;
  sumo_edge_id: string;
  topology_edge_id: string;
  attribute_provenance?: { lanes?: { source: string }; maxspeed?: { source: string } };
};

type TopologyEdge = {
  edge_id: string;
  from_node: string;
  to_node: string;
  length: number;
  lane_count: number;
  speed_limit: number;
};

export async function GET() {
  const root = join(process.cwd(), "data", "highway", "xinlian");
  try {
    const [geoJson, mappingJson, topologyJson] = await Promise.all([
      readFile(join(root, "gis", "roads.geojson"), "utf8"),
      readFile(join(root, "mapping", "road_mapping.json"), "utf8"),
      readFile(join(root, "topology", "edges.json"), "utf8"),
    ]);
    const roads = JSON.parse(geoJson) as FeatureCollection<LineString, RoadProperties>;
    const rows = JSON.parse(mappingJson) as RoadMapping[];
    const topology = new Map((JSON.parse(topologyJson) as TopologyEdge[]).map(edge => [edge.edge_id, edge]));
    const mappings = new Map<string, RoadMapping[]>();
    for (const row of rows) {
      const group = mappings.get(row.gis_feature_id);
      if (group) group.push(row);
      else mappings.set(row.gis_feature_id, [row]);
    }

    const features = roads.features.map(feature => {
      const id = String(feature.id);
      const related = mappings.get(id);
      if (!related || related.some(row => row.osm_way_id !== feature.properties.osm_way_id)) {
        throw new Error(`Missing or inconsistent mapping for ${id}`);
      }
      const { highway, name, ref, oneway, lanes, maxspeed } = feature.properties.osm_tags;
      const nodes = feature.properties.osm_node_ids;
      const length = feature.geometry.coordinates.reduce((sum, coordinate, index, coordinates) =>
        index === 0 ? sum : sum + geographicDistance(coordinates[index - 1], coordinate), 0);
      const roadSegments = related.map(row => {
        const edge = topology.get(row.topology_edge_id);
        if (!edge || row.sumo_edge_id !== edge.edge_id) throw new Error(`Missing SUMO topology row for ${id}`);
        return {
          road_segment_id: row.road_segment_id,
          sumo_edge_id: row.sumo_edge_id,
          topology_edge_id: row.topology_edge_id,
          length_m: edge.length,
          from_node: edge.from_node,
          to_node: edge.to_node,
          direction: endpointDirection(
            feature.geometry.coordinates[nodes.indexOf(edge.from_node)],
            feature.geometry.coordinates[nodes.indexOf(edge.to_node)],
          ),
          lane_count: edge.lane_count,
          speed_kmh: Math.round(edge.speed_limit * 36) / 10,
          lane_source: row.attribute_provenance?.lanes?.source,
          speed_source: row.attribute_provenance?.maxspeed?.source,
        };
      });
      return {
        ...feature,
        properties: {
          ...feature.properties,
          gis_feature_id: id,
          road_type: highway,
          road_name: name ?? null,
          ref: ref ?? null,
          oneway: oneway ?? null,
          lanes: lanes ?? null,
          maxspeed: maxspeed ?? null,
          length_m: length,
          from_node: oneway === "-1" ? nodes.at(-1) : nodes[0],
          to_node: oneway === "-1" ? nodes[0] : nodes.at(-1),
          road_segment_ids: related.map(row => row.road_segment_id),
          road_segments: roadSegments,
          corridor_label: false,
        },
      };
    });
    // Label the longest real centerline per corridor once, away from the interchange.
    const labelWays = new Map<string, typeof features[number]>();
    for (const feature of features) {
      const { ref, length_m } = feature.properties;
      if (ref && length_m > (labelWays.get(ref)?.properties.length_m ?? 0)) labelWays.set(ref, feature);
    }
    for (const feature of labelWays.values()) feature.properties.corridor_label = true;
    return Response.json({ ...roads, features }, {
      headers: { "Content-Type": "application/geo+json", "Cache-Control": "no-cache" },
    });
  } catch (error) {
    console.error("Unable to load Xinlian GIS roads", error);
    return Response.json({ error: "新联枢纽路网数据暂不可用" }, { status: 500 });
  }
}
