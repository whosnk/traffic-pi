import { useEffect, useMemo, useRef, type PointerEvent, type ReactNode } from "react";
import { displayPoint, pathDirection, type Edge, type Point, type TopologyNode } from "@/lib/highway-topology";
import styles from "./HighwayTopologyView.module.css";

export type Camera = { x: number; y: number; scale: number };
export type Size = { width: number; height: number };

export function zoomAt(camera: Camera, size: Size, factor: number, fit: Camera, point?: Point): Camera {
  const scale = Math.min(fit.scale * 20, Math.max(fit.scale * 0.65, camera.scale * factor));
  const offset = point ? [point[0] - size.width / 2, point[1] - size.height / 2] : [0, 0];
  const ratio = 1 / camera.scale - 1 / scale;
  return { x: camera.x + offset[0] * ratio, y: camera.y + offset[1] * ratio, scale };
}

export function HighwayTopologyDiagram({
  edges, nodes, important, highlightedEdges, highlightedNodes, selectedNode,
  camera, fit, size, onCamera, onEdge, onNode, onClear, children,
}: {
  edges: Edge[];
  nodes: TopologyNode[];
  important: ReadonlySet<string>;
  highlightedEdges: ReadonlySet<string>;
  highlightedNodes: ReadonlySet<string>;
  selectedNode?: string;
  camera: Camera;
  fit: Camera;
  size: Size;
  onCamera: (view: Camera | ((view: Camera) => Camera)) => void;
  onEdge: (id: string) => void;
  onNode: (id: string) => void;
  onClear: () => void;
  children: ReactNode;
}) {
  const diagram = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; camera: Camera; moved: boolean } | undefined>(undefined);
  const suppressClick = useRef(false);
  const directions = useMemo(() => new Map(edges.map(edge => [edge.edge_id, pathDirection(edge.points)])), [edges]);

  useEffect(() => {
    const svg = diagram.current;
    if (!svg) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 200 : 1);
      const factor = Math.exp(Math.max(-0.5, Math.min(0.5, -delta * 0.002)));
      onCamera(current => zoomAt(current, size, factor, fit, [event.clientX - rect.left, event.clientY - rect.top]));
    };
    svg.addEventListener("wheel", wheel, { passive: false });
    return () => svg.removeEventListener("wheel", wheel);
  }, [fit, onCamera, size]);

  function startDrag(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClick.current = false;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, camera, moved: false };
  }

  function moveDrag(event: PointerEvent<SVGSVGElement>) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.moved && Math.hypot(dx, dy) < 5) return;
    if (!start.moved) event.currentTarget.setPointerCapture(event.pointerId);
    start.moved = true;
    suppressClick.current = true;
    onCamera({ ...start.camera, x: start.camera.x - dx / start.camera.scale, y: start.camera.y - dy / start.camera.scale });
  }

  function endDrag(event: PointerEvent<SVGSVGElement>) {
    if (drag.current?.id === event.pointerId) drag.current = undefined;
  }

  const width = size.width / camera.scale, height = size.height / camera.scale;
  const zoom = camera.scale / fit.scale;
  const nodeLabels = new Set<string>();
  const occupied: Point[] = [];
  const pinned = nodes.find(node => node.node_id === selectedNode);
  if (pinned) {
    nodeLabels.add(pinned.node_id);
    occupied.push(displayPoint(pinned));
  }
  for (const node of nodes) {
    if (nodeLabels.has(node.node_id) || (zoom < 5 && !(zoom >= 2.5 && important.has(node.node_id)))) continue;
    const [x, y] = displayPoint(node);
    if (Math.abs(x - camera.x) > width / 2 || Math.abs(y - camera.y) > height / 2) continue;
    if (occupied.some(([px, py]) => Math.abs(x - px) * camera.scale < 84 && Math.abs(y - py) * camera.scale < 15)) continue;
    nodeLabels.add(node.node_id);
    occupied.push([x, y]);
  }
  const edgeLabels = zoom >= 3.6;
  const corridors = useMemo(() => {
    const longest = new Map<string, Edge>();
    for (const edge of edges) {
      if (edge.road_type === "motorway" && edge.road_ref && edge.length > (longest.get(edge.road_ref)?.length ?? 0)) {
        longest.set(edge.road_ref, edge);
      }
    }
    return longest;
  }, [edges]);
  return (
    <>
      <svg ref={diagram} className={styles.diagram} role="group" aria-label="有向 SUMO 建模路网"
        viewBox={`${camera.x - width / 2} ${camera.y - height / 2} ${width} ${height}`}
        onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}
        onClickCapture={event => { if (suppressClick.current && event.detail) event.stopPropagation(); }}
        onClick={event => { if (event.target === event.currentTarget) onClear(); }}>
        {edges.map(edge => {
          const ramp = edge.road_type === "motorway_link";
          const active = highlightedEdges.has(edge.edge_id);
          const direction = directions.get(edge.edge_id);
          const showArrow = direction && (direction.length * camera.scale >= 18 || active);
          const activate = () => onEdge(edge.edge_id);
          return (
            <g key={edge.edge_id} data-edge-id={edge.edge_id} role="button" tabIndex={0} aria-label={`Edge ${edge.edge_id}`}
              data-highlighted={active} className={styles.edge} onClick={activate} onKeyDown={event => {
                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); }
              }}>
              <title>{edge.edge_id}</title>
              <path d={edge.path} className={styles.edgeLine} fill="none" vectorEffect="non-scaling-stroke"
                data-road={ramp ? "ramp" : edge.road_type === "motorway" ? "mainline" : "other"} />
              <path d={edge.path} className={styles.edgeHit} fill="none" vectorEffect="non-scaling-stroke" />
              {showArrow && (
                <g transform={`translate(${direction.x} ${direction.y}) rotate(${direction.angle}) scale(${1 / camera.scale})`} pointerEvents="none">
                  <path className={styles.arrow} data-road={ramp ? "ramp" : edge.road_type === "motorway" ? "mainline" : "other"} d="M-3 -3.5 L4 0 L-3 3.5 Z" />
                </g>
              )}
              {direction && edgeLabels && direction.length * camera.scale >= 88 && (
                <text x={direction.x} y={direction.y + 13 / camera.scale} textAnchor="middle" fontSize={10 / camera.scale}
                  strokeWidth={2 / camera.scale} className={styles.graphLabel}>{edge.edge_id}</text>
              )}
            </g>
          );
        })}
        {zoom < 2.5 && [...corridors].map(([ref, edge]) => {
          const point = directions.get(edge.edge_id);
          return point && <text key={ref} x={point.x + 8 / camera.scale} y={point.y - 7 / camera.scale}
            fontSize={12 / camera.scale} strokeWidth={3 / camera.scale} fontWeight={700} className={styles.graphLabel}>{ref}</text>;
        })}
        {nodes.map(node => {
          const id = node.node_id;
          const [x, y] = displayPoint(node);
          const active = highlightedNodes.has(id);
          const activate = () => onNode(id);
          return (
            <g key={id} data-node-id={id} role="button" tabIndex={0} aria-label={`Node ${id}`}
              className={styles.node} data-important={important.has(id)} data-highlighted={active}
              onClick={activate} onKeyDown={event => {
                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); }
              }}>
              <title>{id}</title>
              <circle cx={x} cy={y} r={7 / camera.scale} fill="transparent" />
              <circle cx={x} cy={y} r={(active ? 4.2 : important.has(id) ? 3.25 : 2.35) / camera.scale}
                className={styles.nodeDot} vectorEffect="non-scaling-stroke" />
              {nodeLabels.has(id) && (
                <text x={x + 7 / camera.scale} y={y - 6 / camera.scale} fontSize={10.5 / camera.scale}
                  strokeWidth={2 / camera.scale} className={styles.graphLabel}>{id}</text>
              )}
            </g>
          );
        })}
      </svg>
      {children}
    </>
  );
}
