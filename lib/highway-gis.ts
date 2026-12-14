export type RoadSegment = {
  road_segment_id: string;
  sumo_edge_id: string;
  topology_edge_id: string;
  length_m: number;
  from_node: string;
  to_node: string;
  direction?: string;
  lane_count: number;
  speed_kmh: number;
  lane_source?: string;
  speed_source?: string;
};

export type GisRoad = {
  gis_feature_id: string;
  osm_way_id: string;
  road_type: string;
  road_name?: string | null;
  name?: string | null;
  ref?: string | null;
  oneway?: string | null;
  lanes?: string | null;
  maxspeed?: string | null;
  length_m: number;
  from_node?: string;
  to_node?: string;
  road_segments?: RoadSegment[];
  road_segment_ids?: string[];
  corridor_label?: boolean;
};

export function geographicDistance(a: readonly number[], b: readonly number[]) {
  const rad = Math.PI / 180;
  const latitude = Math.sin((b[1] - a[1]) * rad / 2);
  const longitude = Math.sin((b[0] - a[0]) * rad / 2);
  const h = latitude ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * longitude ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function endpointDirection(a: readonly number[] | undefined, b: readonly number[] | undefined) {
  if (!a || !b || (a[0] === b[0] && a[1] === b[1])) return undefined;
  const rad = Math.PI / 180;
  const delta = (b[0] - a[0]) * rad;
  const latA = a[1] * rad;
  const latB = b[1] * rad;
  const bearing = Math.atan2(
    Math.sin(delta) * Math.cos(latB),
    Math.cos(latA) * Math.sin(latB) - Math.sin(latA) * Math.cos(latB) * Math.cos(delta),
  ) / rad;
  return ["向北", "向东北", "向东", "向东南", "向南", "向西南", "向西", "向西北"][
    (Math.round(bearing / 45) + 8) % 8
  ];
}
