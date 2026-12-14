"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { boundsOf, displayPoint, parseHighwayTopology, type Edge, type Point, type Topology, type TopologyPayload } from "@/lib/highway-topology";
import { HighwayTopologyDiagram, zoomAt, type Camera, type Size } from "./HighwayTopologyDiagram";
import styles from "./HighwayTopologyView.module.css";

type Selection = { kind: "node" | "edge" | "linked"; id: string };
type Filter = "all" | "G15" | "S19" | "ramp" | "other";
const none = "暂无数据";
const empty = [] as Edge[];

function fitPoints(points: Point[], size: Size, padding: number, limit = Infinity): Camera {
  const { left, right, top, bottom } = boundsOf(points);
  return { x: (left + right) / 2, y: (top + bottom) / 2, scale: Math.min(limit,
    Math.max(1, size.width - padding * 2) / Math.max(1, right - left),
    Math.max(1, size.height - padding * 2) / Math.max(1, bottom - top),
  ) };
}

function edgeType(edge: Edge) {
  if (edge.road_type === "motorway") return "高速主线";
  if (edge.road_type === "motorway_link") return "互通匝道";
  return edge.road_type || none;
}

function visibleEdge(edge: Edge, filter: Filter, main: boolean, ramps: boolean) {
  const isMain = edge.road_type === "motorway", isRamp = edge.road_type === "motorway_link";
  if ((isMain && !main) || (isRamp && !ramps)) return false;
  if (filter === "all") return true;
  if (filter === "ramp") return isRamp;
  if (filter === "other") return !isMain && !isRamp;
  return isMain && edge.road_ref === filter;
}

function metrics(topology: Topology) {
  const result = { main: 0, ramps: 0, corridors: new Map<string, number>(), important: new Set<string>() };
  for (const edge of topology.edges.values()) {
    if (edge.road_type === "motorway") {
      result.main++;
      if (edge.road_ref) result.corridors.set(edge.road_ref, (result.corridors.get(edge.road_ref) ?? 0) + 1);
    } else if (edge.road_type === "motorway_link") result.ramps++;
  }
  for (const id of topology.nodes.keys()) {
    const incident = [...topology.incoming.get(id) ?? [], ...topology.outgoing.get(id) ?? []];
    if (incident.length >= 3) result.important.add(id);
  }
  return result;
}

function Detail({ selection, topology, onSelect, onClose }: {
  selection: Selection; topology: Topology; onSelect: (selection: Selection) => void; onClose: () => void;
}) {
  const node = selection.kind === "node" ? topology.nodes.get(selection.id) : undefined;
  const edge = selection.kind === "edge" ? topology.edges.get(selection.id) : undefined;
  const edgeList = (ids: readonly string[]) => ids.length ? ids.map(id => (
    <button type="button" key={id} onClick={() => onSelect({ kind: "edge", id })}>{id}</button>
  )) : none;
  const nodeLink = (id: string) => <button type="button" key={id} onClick={() => onSelect({ kind: "node", id })}>{id}</button>;
  const upstream = node ? topology.incoming.get(node.node_id) ?? empty : empty;
  const downstream = node ? topology.outgoing.get(node.node_id) ?? empty : empty;
  const neighbors = new Set([...upstream.map(e => e.from_node), ...downstream.map(e => e.to_node)]);
  return (
    <aside className={styles.detail} aria-label="拓扑属性详情" tabIndex={0}>
      <header>
        <div><small>{node ? "节点详情" : edge ? "Edge 详情" : "关联 Edge"}</small><h4>{selection.id}</h4></div>
        <button type="button" aria-label="关闭拓扑详情" onClick={onClose}>×</button>
      </header>
      {node && <dl>
        <dt>节点类型</dt><dd>{node.node_type || none}</dd>
        <dt>SUMO X</dt><dd>{node.x.toFixed(2)} m</dd>
        <dt>SUMO Y</dt><dd>{node.y.toFixed(2)} m</dd>
        <dt>连接 Edge 数</dt><dd>{new Set([...upstream, ...downstream].map(e => e.edge_id)).size}</dd>
        <dt>上游 Edge</dt><dd>{edgeList(upstream.map(e => e.edge_id))}</dd>
        <dt>下游 Edge</dt><dd>{edgeList(downstream.map(e => e.edge_id))}</dd>
        <dt>相邻节点</dt><dd>{neighbors.size ? [...neighbors].map(nodeLink) : none}</dd>
      </dl>}
      {edge && <>
        <dl>
          <dt>道路类型</dt><dd>{edgeType(edge)}{edge.road_ref && ` · ${edge.road_ref}`}</dd>
          <dt>起始节点</dt><dd>{nodeLink(edge.from_node)}</dd>
          <dt>终止节点</dt><dd>{nodeLink(edge.to_node)}</dd>
          <dt>行驶方向</dt><dd>{edge.from_node} → {edge.to_node}</dd>
          <dt>路段长度</dt><dd>{edge.length.toFixed(2)} m</dd>
          <dt>车道数量</dt><dd>{edge.lane_count}</dd>
          <dt>模型限速</dt><dd>{(edge.speed_limit * 3.6).toFixed(1)} km/h <small>SUMO</small></dd>
        </dl>
        <h5>GIS 与路段关联</h5>
        {edge.mappings.length === 0 ? <p>未关联</p> : edge.mappings.map((row, index) => (
          <dl key={`${row.gis_feature_id}-${row.road_segment_id}-${index}`}>
            <dt>GIS Feature ID</dt><dd>{row.gis_feature_id || "未关联"}</dd>
            <dt>road_segment_id</dt><dd>{row.road_segment_id || none}</dd>
          </dl>
        ))}
      </>}
      {selection.kind === "linked" && <dl><dt>全部匹配 Edge</dt><dd>
        {edgeList([...(topology.linked.get(selection.id) ?? [])])}
      </dd></dl>}
    </aside>
  );
}

export function HighwayTopologyView({ active }: { active: boolean }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [topology, setTopology] = useState<Topology>();
  const [error, setError] = useState("");
  const [size, setSize] = useState<Size>();
  const [view, setView] = useState<Camera>();
  const [selection, setSelection] = useState<Selection>();
  const [mode, setMode] = useState<Selection["kind"]>("node");
  const [query, setQuery] = useState("");
  const [searchStatus, setSearchStatus] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [main, setMain] = useState(true);
  const [ramps, setRamps] = useState(true);

  useEffect(() => {
    if (!active || topology) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/highway/xinlian/topology", { signal: controller.signal });
        if (!response.ok) throw new Error("无法读取新联枢纽 SUMO 网络");
        const payload = await response.json() as TopologyPayload;
        if (!controller.signal.aborted) {
          setTopology(parseHighwayTopology(payload));
          setError("");
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "路网拓扑加载失败");
      }
    }
    void load();
    return () => controller.abort();
  }, [active, topology]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      const { width, height } = contentRect;
      if (width && height) setSize({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const stats = useMemo(() => topology && metrics(topology), [topology]);
  const allPoints = useMemo(() => topology && [
    ...Array.from(topology.nodes.values(), displayPoint), ...Array.from(topology.edges.values()).flatMap(edge => edge.points),
  ], [topology]);
  const fit = useMemo(() => size && allPoints?.length ? fitPoints(allPoints, size, Math.min(22, size.height * 0.09)) : undefined, [allPoints, size]);
  const camera = view ?? fit;
  const edges = useMemo(() => topology ? [...topology.edges.values()].filter(e => visibleEdge(e, filter, main, ramps)) : [], [topology, filter, main, ramps]);
  const nodes = useMemo(() => {
    if (!topology) return [];
    if (filter === "all" && main && ramps) return [...topology.nodes.values()];
    const visible = new Set(edges.flatMap(edge => [edge.from_node, edge.to_node]));
    return [...topology.nodes.values()].filter(node => visible.has(node.node_id));
  }, [edges, filter, main, ramps, topology]);
  const onCamera = useCallback((next: Camera | ((current: Camera) => Camera)) => {
    if (fit) setView(previous => typeof next === "function" ? next(previous ?? fit) : next);
  }, [fit]);

  function resetFilter() {
    setFilter("all"); setMain(true); setRamps(true);
  }

  function locate(target: Selection) {
    if (!topology || !fit || !size) return;
    const node = target.kind === "node" ? topology.nodes.get(target.id) : undefined;
    const ids = target.kind === "linked" ? [...topology.linked.get(target.id) ?? []] : [target.id];
    const matches = node ? [...topology.incoming.get(node.node_id) ?? [], ...topology.outgoing.get(node.node_id) ?? []]
      : ids.flatMap(id => { const edge = topology.edges.get(id); return edge ? [edge] : []; });
    if (matches.some(edge => !visibleEdge(edge, filter, main, ramps))) resetFilter();
    const points = node ? [displayPoint(node)] : matches.flatMap(edge => edge.points);
    if (!points.length) return;
    setSelection(target);
    const focused = fitPoints(points, size, Math.min(60, size.height * 0.23), fit.scale * 5);
    // Leave some room for the details overlay on wider panes.
    if (size.width > 540) focused.x += Math.min(103, size.width * 0.11) / focused.scale;
    setView(focused);
  }

  function search() {
    const id = query.trim();
    if (!topology || !id) return;
    const index = mode === "node" ? topology.nodes : mode === "edge" ? topology.edges : topology.linked;
    if (!index.has(id)) {
      setSearchStatus(mode === "linked" ? "未关联该标识" : "未找到该标识");
      return;
    }
    setSearchStatus("");
    locate({ kind: mode, id });
  }

  const selectedNode = selection?.kind === "node" ? selection.id : undefined;
  const highlightedEdges = new Set<string>();
  const highlightedNodes = new Set<string>();
  if (selection && topology) {
    const ids = selectedNode ? [
      ...(topology.incoming.get(selectedNode) ?? []).map(e => e.edge_id),
      ...(topology.outgoing.get(selectedNode) ?? []).map(e => e.edge_id),
    ] : selection.kind === "linked" ? [...(topology.linked.get(selection.id) ?? [])] : [selection.id];
    if (selectedNode) highlightedNodes.add(selectedNode);
    for (const id of ids) {
      const edge = topology.edges.get(id);
      if (!edge) continue;
      highlightedEdges.add(id); highlightedNodes.add(edge.from_node); highlightedNodes.add(edge.to_node);
    }
  }

  return (
    <div className={styles.frame} data-topology-status={error ? "error" : topology ? "ready" : "loading"}
      onKeyDown={event => { if (event.key === "Escape" && selection) { event.stopPropagation(); setSelection(undefined); } }}>
      <header className={styles.header}>
        <strong>南通新联枢纽<span>SUMO 外部拓扑</span></strong>
        {topology && stats && <ul aria-label="拓扑统计">
          <li><b>{topology.nodes.size}</b> 节点</li>
          <li><b>{topology.edges.size}</b> Edge</li>
          <li><b>{stats.main}</b> 主线边</li>
          <li><b>{stats.ramps}</b> 匝道边</li>
        </ul>}
      </header>
      <div className={styles.toolbar}>
        <form onSubmit={event => { event.preventDefault(); search(); }}>
          <select aria-label="拓扑搜索类型" value={mode} onChange={event => { setMode(event.target.value as Selection["kind"]); setSearchStatus(""); }}>
            <option value="node">Node ID</option><option value="edge">Edge ID</option><option value="linked">GIS / 路段标识</option>
          </select>
          <input aria-label="拓扑标识" value={query} placeholder="输入完整 ID" onChange={event => { setQuery(event.target.value); setSearchStatus(""); }} />
          <button type="submit" disabled={!topology || !query.trim()}>定位</button>
        </form>
        <div className={styles.filters}>
          <select aria-label="道路类型筛选" value={filter} onChange={event => {
            const value = event.target.value as Filter;
            setFilter(value);
            if (value === "ramp") setRamps(true);
            if (value === "G15" || value === "S19") setMain(true);
          }}>
            <option value="all">全部道路</option><option value="G15">G15 主线</option><option value="S19">S19 主线</option>
            <option value="ramp">互通匝道</option><option value="other">其他道路</option>
          </select>
          <label><input type="checkbox" checked={main} onChange={event => setMain(event.target.checked)} />主线</label>
          <label><input type="checkbox" checked={ramps} onChange={event => setRamps(event.target.checked)} />匝道</label>
        </div>
        {searchStatus && <p className={styles.searchStatus} role="status">{searchStatus}</p>}
      </div>
      <div className={styles.viewport} ref={viewport}>
        {topology && stats && size && fit && camera && (
          <HighwayTopologyDiagram edges={edges} nodes={nodes} important={stats.important}
            highlightedEdges={highlightedEdges} highlightedNodes={highlightedNodes} selectedNode={selectedNode}
            camera={camera} fit={fit} size={size} onCamera={onCamera}
            onEdge={id => setSelection({ kind: "edge", id })} onNode={id => setSelection({ kind: "node", id })}
            onClear={() => setSelection(undefined)}>
            <div className={styles.controls} aria-label="拓扑视野">
              <button type="button" aria-label="放大拓扑" onClick={() => onCamera(current => zoomAt(current, size, 1.4, fit))}>+</button>
              <button type="button" aria-label="缩小拓扑" onClick={() => onCamera(current => zoomAt(current, size, 1 / 1.4, fit))}>−</button>
              <button type="button" aria-label="恢复全域拓扑" onClick={() => { setView(undefined); resetFilter(); setSelection(undefined); setSearchStatus(""); }}>全域</button>
            </div>
            <div className={styles.legend} aria-label="拓扑图例">
              {[...stats.corridors].sort().map(([ref, count]) => (
                <span key={ref} className={styles.mainLegend}>{ref} · {count} 边</span>
              ))}
              <span className={styles.rampLegend}>匝道</span><span className={styles.nodeLegend}>节点</span>
              <span>{edges.length} / {topology.edges.size} 边可见</span>
            </div>
            {selection && <Detail key={`${selection.kind}:${selection.id}`} selection={selection} topology={topology}
              onSelect={locate} onClose={() => setSelection(undefined)} />}
          </HighwayTopologyDiagram>
        )}
        {!topology && <p className={styles.notice} role={error ? "alert" : "status"}>{error || "正在读取 SUMO 路网拓扑…"}</p>}
        {topology && !edges.length && <p className={styles.notice} role="status">当前筛选没有可见道路</p>}
      </div>
    </div>
  );
}
