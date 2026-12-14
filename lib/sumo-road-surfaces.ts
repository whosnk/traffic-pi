import type { SumoMicroGeometry, SumoMicroLane } from "./sumo-canvas-types";

type Point = [number, number];

function cross(a: Point, b: Point, c: Point) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function validRing(ring: Point[]) {
  let area = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i], b = ring[i + 1];
    if (!(Math.abs(a[0]) <= 180 && Math.abs(a[1]) <= 90) || (a[0] === b[0] && a[1] === b[1])) return false;
    area += cross(ring[0], a, b);
    for (let j = i + 2; j < ring.length - 1; j++) {
      if (i === 0 && j === ring.length - 2) continue;
      const c = ring[j], d = ring[j + 1];
      if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
          Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue;
      if (cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0) return false;
    }
  }
  return area > 0;
}

function laneBoundary({ coords, width }: SumoMicroLane) {
  if (coords.length < 2 || !Number.isFinite(width) || width <= 0) return;
  const scale = 111320 * Math.cos(coords[0][1] * Math.PI / 180);
  const points = [coords[0]];
  const normals: Point[] = [];
  for (const point of coords.slice(1)) {
    const prev = points[points.length - 1];
    const dx = (point[0] - prev[0]) * scale, dy = (point[1] - prev[1]) * 111320;
    const length = Math.hypot(dx, dy);
    if (length < 0.001) continue;
    normals.push([-dy / length, dx / length]);
    points.push(point);
  }
  if (!normals.length) return;

  const left: Point[] = [], right: Point[] = [];
  for (const [i, [lon, lat]] of points.entries()) {
    const a = normals[i - 1] ?? normals[0], b = normals[i] ?? a;
    const x = a[0] + b[0], y = a[1] + b[1];
    const length = Math.hypot(x, y);
    if (length < 1e-6) return;
    // Limit the miter to twice the half-width at sharp turns.
    const offset = width / (length * Math.max(1, length));
    const dx = x * offset / scale, dy = y * offset / 111320;
    left.push([lon + dx, lat + dy]);
    right.push([lon - dx, lat - dy]);
  }
  const ring = [...right, ...left.slice().reverse(), right[0]];
  if (validRing(ring)) return { left, right, ring };
}

export function buildRoadSurfaces(micro: SumoMicroGeometry | null) {
  const surfaces: GeoJSON.FeatureCollection<GeoJSON.Polygon> = { type: "FeatureCollection", features: [] };
  const edges: GeoJSON.FeatureCollection<GeoJSON.LineString> = { type: "FeatureCollection", features: [] };
  const dividers: GeoJSON.FeatureCollection<GeoJSON.LineString> = { type: "FeatureCollection", features: [] };
  const medians = new Set(micro?.centerMedians?.flatMap(m => m.edgeIds));
  const groups = new Map<string, SumoMicroLane[]>();
  for (const lane of micro?.lanes ?? []) {
    const group = groups.get(lane.edgeId);
    if (group) group.push(lane);
    else groups.set(lane.edgeId, [lane]);
  }
  for (const [edgeId, lanes] of groups) {
    lanes.sort((a, b) => a.index - b.index);
    const boundaries = lanes.map(laneBoundary);
    for (const [i, boundary] of boundaries.entries()) {
      if (!boundary) continue;
      const { id: laneId, roadId, index } = lanes[i];
      const properties = { laneId, edgeId, roadId, index };
      surfaces.features.push({ type: "Feature", properties, geometry: { type: "Polygon", coordinates: [boundary.ring] } });
      const line = (coordinates: Point[]): GeoJSON.Feature<GeoJSON.LineString> => ({
        type: "Feature", properties, geometry: { type: "LineString", coordinates },
      });
      if (index === 0) edges.features.push(line(boundary.right));
      if (i === lanes.length - 1 && !medians.has(edgeId)) edges.features.push(line(boundary.left));
      if (boundaries[i + 1] && lanes[i + 1].index === index + 1) dividers.features.push(line(boundary.left));
    }
  }
  return { surfaces, edges, dividers };
}
