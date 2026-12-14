export type TopologyNode = {
  node_id: string;
  x: number;
  y: number;
  node_type: string;
};

type EdgeExport = {
  edge_id: string;
  from_node: string;
  to_node: string;
  length: number;
  lane_count: number;
  speed_limit: number;
  road_type: string;
  road_ref: string | null;
};

type Mapping = {
  road_segment_id: string;
  gis_feature_id: string;
  sumo_edge_id: string;
  topology_edge_id: string;
};

export type Point = [number, number];
export type Edge = EdgeExport & { points: Point[]; path: string; mappings: Mapping[] };
export type Topology = {
  nodes: Map<string, TopologyNode>;
  edges: Map<string, Edge>;
  incoming: Map<string, Edge[]>;
  outgoing: Map<string, Edge[]>;
  linked: Map<string, Set<string>>;
};
export type TopologyPayload = {
  network: string;
  nodes: TopologyNode[];
  edges: EdgeExport[];
  mapping: Mapping[];
};

export function displayPoint(node: TopologyNode): Point {
  return [node.x, -node.y];
}

function indexBy<T>(rows: T[], key: (row: T) => string) {
  const index = new Map(rows.map(row => [key(row), row]));
  if (index.size !== rows.length) throw new Error("拓扑导出包含重复标识");
  return index;
}

export function parseHighwayTopology(payload: TopologyPayload): Topology {
  const doc = new DOMParser().parseFromString(payload.network, "application/xml");
  if (doc.documentElement.localName !== "net" || doc.querySelector("parsererror")) {
    throw new Error("SUMO XML 无法解析");
  }
  const elements = Array.from(doc.documentElement.children);
  const xmlNodes = indexBy(elements.filter(element => element.localName === "junction" && element.getAttribute("type") !== "internal"), x => x.id);
  const xmlEdges = indexBy(elements.filter(element => element.localName === "edge" && element.getAttribute("function") !== "internal"), x => x.id);
  const nodes = indexBy(payload.nodes, n => n.node_id);
  const exports = indexBy(payload.edges, edge => edge.edge_id);
  if (nodes.size !== xmlNodes.size || exports.size !== xmlEdges.size) {
    throw new Error("SUMO XML 与拓扑导出的节点或边数量不一致");
  }
  for (const [id, node] of nodes) {
    const xml = xmlNodes.get(id);
    if (!xml || Number(xml.getAttribute("x")) !== node.x || Number(xml.getAttribute("y")) !== node.y ||
        xml.getAttribute("type") !== node.node_type) {
      throw new Error(`SUMO XML 与节点导出不一致：${id}`);
    }
  }
  const edges = new Map<string, Edge>();
  const incoming = new Map(Array.from(nodes.keys(), id => [id, [] as Edge[]]));
  const outgoing = new Map(Array.from(nodes.keys(), id => [id, [] as Edge[]]));
  for (const [id, row] of exports) {
    const from = nodes.get(row.from_node);
    const to = nodes.get(row.to_node);
    const xml = xmlEdges.get(id);
    const lanes = xml ? Array.from(xml.children).filter(child => child.localName === "lane") : [];
    if (!xml || !from || !to || xml.getAttribute("from") !== row.from_node || xml.getAttribute("to") !== row.to_node ||
        xml.getAttribute("type") !== `highway.${row.road_type}` || lanes.length !== row.lane_count || !lanes.length ||
        lanes.some(lane => Number(lane.getAttribute("length")) !== row.length ||
          Number(lane.getAttribute("speed")) !== row.speed_limit)) {
      throw new Error(`SUMO XML 与 Edge 导出不一致：${id}`);
    }
    const shape: Point[] = (xml.getAttribute("shape") ?? "").trim().split(/\s+/).filter(Boolean).map(part => {
      const [x, y] = part.split(",").map(Number);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`无效的 SUMO Edge 形状：${id}`);
      return [x, -y];
    });
    const points = [displayPoint(from), ...shape, displayPoint(to)].filter(
      ([x, y], i, all) => i === 0 || x !== all[i - 1][0] || y !== all[i - 1][1],
    );
    const edge: Edge = { ...row, points, path: `M${points.map(p => p.join(",")).join("L")}`, mappings: [] };
    edges.set(id, edge);
    outgoing.get(row.from_node)?.push(edge);
    incoming.get(row.to_node)?.push(edge);
  }
  const linked = new Map<string, Set<string>>();
  for (const row of payload.mapping) {
    const edge = edges.get(row.topology_edge_id);
    if (!edge || row.sumo_edge_id !== edge.edge_id) continue;
    edge.mappings.push(row);
    for (const key of [row.gis_feature_id, row.road_segment_id, row.sumo_edge_id]) {
      if (!key) continue;
      const ids = linked.get(key) ?? new Set<string>();
      ids.add(edge.edge_id);
      linked.set(key, ids);
    }
  }
  return { nodes, edges, incoming, outgoing, linked };
}

export function boundsOf(points: Point[]) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const [x, y] of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { left, right, top, bottom };
}

export function pathDirection(points: Point[]) {
  const lengths = points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1]));
  const length = lengths.reduce((sum, item) => sum + item, 0);
  let remaining = length * 0.57;
  for (const [i, span] of lengths.entries()) {
    if (span > 0 && remaining <= span) {
      const [a, b] = [points[i], points[i + 1]];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      return { x: a[0] + dx * remaining / span, y: a[1] + dy * remaining / span,
        angle: Math.atan2(dy, dx) * 180 / Math.PI, length };
    }
    remaining -= span;
  }
}
