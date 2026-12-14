from __future__ import annotations

import json
import math
import os
import random
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from collections import defaultdict, deque
from pathlib import Path
from typing import Any

import libsumo
import sumo
import sumolib

if __package__:
    from . import geometry, signals, trace_adapter
    from .params import load_params_store, normalize_params
else:
    import geometry
    import signals
    import trace_adapter
    from params import load_params_store, normalize_params


CLASS_CODES = {"car": 0, "bus": 1, "truck": 2}


def _netconvert_bin() -> str:
    home = Path(sumo.SUMO_HOME)
    for name in ("netconvert.exe", "netconvert"):
        candidate = home / "bin" / name
        if candidate.exists():
            return str(candidate)
    return "netconvert"


def _fmt_shape(points: list[list[float]]) -> str:
    return " ".join(f"{pt[0]:.2f},{-pt[1]:.2f}" for pt in points)


def _dedup_points(points: list[list[float]]) -> list[list[float]]:
    out: list[list[float]] = []
    for pt in points:
        if len(pt) < 2:
            continue
        x, y = float(pt[0]), float(pt[1])
        if not (math.isfinite(x) and math.isfinite(y)):
            continue
        if not out or math.hypot(x - out[-1][0], y - out[-1][1]) > 0.25:
            out.append([x, y])
    return out


def _edge_road_id(edge_id: str) -> int | None:
    if not edge_id.startswith("r_"):
        return None
    parts = edge_id.split("_")
    if len(parts) >= 3 and parts[1].isdigit():
        return int(parts[1])
    return None


def _abstreet_vehicle_center(sx, sy, angle, length):
    rad = math.radians(angle)
    return sx - 0.5 * length * math.sin(rad), -sy + 0.5 * length * math.cos(rad)


def _build_local_network(subnetwork: dict[str, Any], workdir: Path,
                         resolved_signals: dict[int, dict] | None = None) -> tuple[Path, dict[str, dict[str, Any]]]:
    nodes = subnetwork.get("nodes") or []
    roads = subnetwork.get("roads") or []
    if not nodes or not roads:
        raise ValueError("局部子网缺少节点或道路数据")

    if resolved_signals is None:
        resolved_signals = signals.resolve_junction_signal_types(subnetwork, {}, False)

    nod_path = workdir / "local.nod.xml"
    edg_path = workdir / "local.edg.xml"
    net_path = workdir / "local.net.xml"

    nod_root = ET.Element("nodes")
    node_coords: dict[int, tuple[float, float]] = {}
    for node in nodes:
        nid = int(node["id"])
        x, y = float(node["x"]), float(node["y"])
        node_coords[nid] = (x, y)
        ET.SubElement(
            nod_root,
            "node",
            id=f"n_{nid}",
            x=f"{x:.2f}",
            y=f"{-y:.2f}",
            type="traffic_light" if resolved_signals[nid]["enabled"] else "priority",
        )
    ET.ElementTree(nod_root).write(nod_path, encoding="utf-8", xml_declaration=True)

    edg_root = ET.Element("edges")
    edge_meta: dict[str, dict[str, Any]] = {}
    for road in roads:
        rid = int(road["id"])
        src = int(road["srcI"])
        dst = int(road["dstI"])
        if src == dst or src not in node_coords or dst not in node_coords:
            continue
        speed = max(4.0, min(33.3, float(road.get("speedLimitMps") or 13.89)))
        raw_pts = _dedup_points(road.get("centerPoints") or [])
        if len(raw_pts) < 2:
            sx, sy = node_coords[src]
            dx, dy = node_coords[dst]
            raw_pts = [[sx, sy], [dx, dy]]
        fwd_lanes = int(road.get("fwdLanes") or 0)
        back_lanes = int(road.get("backLanes") or 0)
        name = str(road.get("name") or f"道路 {rid}")
        one_way = (fwd_lanes > 0) != (back_lanes > 0)
        spread = "center" if one_way else "right"

        if fwd_lanes > 0:
            eid = f"r_{rid}_f"
            attrs = {
                "id": eid,
                "from": f"n_{src}",
                "to": f"n_{dst}",
                "numLanes": str(max(1, min(6, fwd_lanes))),
                "speed": f"{speed:.2f}",
                "spreadType": spread,
            }
            if len(raw_pts) >= 2:
                attrs["shape"] = _fmt_shape(raw_pts)
            ET.SubElement(edg_root, "edge", **attrs)
            edge_meta[eid] = {
                "roadId": rid,
                "name": name,
                "direction": "fwd",
                "fromI": src,
                "toI": dst,
                "lanes": fwd_lanes,
                "queue": int(road.get("fwdQueue") or 0),
                "active": int(road.get("fwdActive") or 0),
                "flowPerHour": float(road.get("fwdFlowPerHour") or 0.0),
                "isTarget": bool(road.get("isTarget")),
            }

        if back_lanes > 0:
            eid = f"r_{rid}_b"
            rev_pts = list(reversed(raw_pts))
            attrs = {
                "id": eid,
                "from": f"n_{dst}",
                "to": f"n_{src}",
                "numLanes": str(max(1, min(6, back_lanes))),
                "speed": f"{speed:.2f}",
                "spreadType": spread,
            }
            if len(rev_pts) >= 2:
                attrs["shape"] = _fmt_shape(rev_pts)
            ET.SubElement(edg_root, "edge", **attrs)
            edge_meta[eid] = {
                "roadId": rid,
                "name": name,
                "direction": "back",
                "fromI": dst,
                "toI": src,
                "lanes": back_lanes,
                "queue": int(road.get("backQueue") or 0),
                "active": int(road.get("backActive") or 0),
                "flowPerHour": float(road.get("backFlowPerHour") or 0.0),
                "isTarget": bool(road.get("isTarget")),
            }

    ET.ElementTree(edg_root).write(edg_path, encoding="utf-8", xml_declaration=True)

    cmd = [
        _netconvert_bin(),
        "--node-files",
        str(nod_path),
        "--edge-files",
        str(edg_path),
        "--output-file",
        str(net_path),
        "--default.lanewidth",
        "3.0",
        "--offset.disable-normalization",
        "true",
        "--no-turnarounds",
        "true",
        "--junctions.corner-detail",
        "2",
        "--no-warnings",
        "true",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    if proc.returncode != 0 or not net_path.exists():
        raise RuntimeError(f"netconvert 编译局部路网失败: {(proc.stderr or proc.stdout).strip()[:400]}")
    _sanitize_default_tls_phases(net_path)
    return net_path, edge_meta


def _extract_subnetwork_intersections(net, subnetwork, center_i, tls_ids, edge_meta):
    def project(points):
        return [[round(x, 2), round(-y, 2)] for x, y in points]

    incident = defaultdict(set)
    turning_arcs = defaultdict(list)
    for edge in net.getEdges():
        if edge.getID() in edge_meta:
            road_id = edge_meta[edge.getID()]['roadId']
            incident[edge.getFromNode().getID()].add(road_id)
            incident[edge.getToNode().getID()].add(road_id)
        elif edge.getFunction() == "internal" and edge.getID().startswith(":n_"):
            node_id = edge.getID()[1:].rsplit("_", 1)[0]
            for lane in edge.getLanes():
                shape = lane.getShape()
                length = sumolib.geomhelper.polyLength(shape)
                if length > 0.1:
                    inset = 2.0 if length > 7 else length * 0.12
                    _, middle, _ = sumolib.geomhelper.splitPolygonAtLengths2D(shape, [inset, length - inset])
                    turning_arcs[node_id].append(project(middle))

    intersections = []
    for item in subnetwork["nodes"]:
        nid = int(item["id"])
        node_id = f"n_{nid}"
        if not net.hasNode(node_id) or (nid != center_i and node_id not in tls_ids and len(incident[node_id]) < 3):
            continue
        node = net.getNode(node_id)
        cx, cy = node.getCoord()
        shape = node.getShape()
        if len(shape) < 3:
            shape = [(cx + 5.5 * math.cos(i * math.pi / 4), cy + 5.5 * math.sin(i * math.pi / 4))
                     for i in range(8)]
        intersections.append(dict(id=nid, center=project([(cx, cy)])[0], polygon=project(shape),
                                  turningArcs=turning_arcs[node_id], control="signal" if node_id in tls_ids else "priority",
                                  isCenter=nid == center_i))
    return intersections


def _sanitize_default_tls_phases(net_path: Path) -> None:
    """Suppress netconvert's permanent right-turn-on-red ('g'/'G') when all non-right
    movements on the same incoming approach are red or yellow, so vehicles visibly obey
    red stop bars instead of crossing through a red approach."""
    tree = ET.parse(net_path)
    root = tree.getroot()
    # Map tl_id -> from_edge -> list[(linkIndex, dir_code)]
    tl_edge_links: dict[str, dict[str, list[tuple[int, str]]]] = defaultdict(lambda: defaultdict(list))
    for conn in root.findall("connection"):
        tl_id = conn.get("tl")
        link_str = conn.get("linkIndex")
        from_edge = conn.get("from")
        if not tl_id or link_str is None or not from_edge or from_edge.startswith(":"):
            continue
        try:
            link_idx = int(link_str)
        except ValueError:
            continue
        if link_idx >= 0:
            tl_edge_links[tl_id][from_edge].append((link_idx, conn.get("dir") or ""))

    changed = False
    for tl_logic in root.findall("tlLogic"):
        tl_id = tl_logic.get("id")
        if not tl_id or tl_id not in tl_edge_links:
            continue
        edge_map = tl_edge_links[tl_id]
        for phase in tl_logic.findall("phase"):
            state = phase.get("state") or ""
            if not state:
                continue
            chars = list(state)
            for links in edge_map.values():
                non_right = [idx for idx, d in links if d not in ("r", "R") and idx < len(chars)]
                right = [idx for idx, d in links if d in ("r", "R") and idx < len(chars)]
                if not non_right or not right:
                    continue
                nr_states = {chars[idx] for idx in non_right}
                if nr_states <= {"r", "R"}:
                    for idx in right:
                        if chars[idx] in ("g", "G"):
                            chars[idx] = "r"
                            changed = True
                elif nr_states <= {"y", "Y", "r", "R"} and any(s in ("y", "Y") for s in nr_states):
                    for idx in right:
                        if chars[idx] in ("g", "G"):
                            chars[idx] = "y"
                            changed = True
            new_state = "".join(chars)
            if new_state != state:
                phase.set("state", new_state)
    if changed:
        tree.write(net_path, encoding="utf-8", xml_declaration=True)


def _find_routes(
    net: sumolib.net.Net,
    edge_meta: dict[str, dict[str, Any]],
    center_node_id: str,
    target_edge_id: str | None,
    entry_edges: set[str] | None = None,
) -> list[tuple[list[str], float]]:
    # Build directed adjacency using actual SUMO compiled outgoing connections
    adj: dict[str, list[str]] = {}
    in_deg: dict[str, int] = defaultdict(int)
    valid_edges = [e for e in net.getEdges() if not e.isSpecial() and e.getID() in edge_meta]
    valid_ids = {e.getID() for e in valid_edges}

    for edge in valid_edges:
        eid = edge.getID()
        outs = [out_e.getID() for out_e in edge.getOutgoing() if out_e.getID() in valid_ids]
        adj[eid] = outs
        for out_id in outs:
            in_deg[out_id] += 1

    # Entry candidates: edges with low in-degree or starting at boundary nodes
    entries = [eid for eid in adj if in_deg[eid] == 0]
    if entry_edges is not None:
        entries = [eid for eid in adj if eid in entry_edges]
    elif not entries:
        entries = list(adj)
    # Also ensure upstream/target edges are represented so demand actually reaches the center
    if entry_edges is None and target_edge_id and target_edge_id in valid_ids and target_edge_id not in entries:
        # Try finding edges that can reach target_edge_id
        rev_adj: dict[str, list[str]] = defaultdict(list)
        for src_e, dsts in adj.items():
            for dst_e in dsts:
                rev_adj[dst_e].append(src_e)
        upstream: list[str] = []
        q = deque([target_edge_id])
        seen = {target_edge_id}
        while q:
            curr = q.popleft()
            preds = rev_adj.get(curr, [])
            if not preds:
                upstream.append(curr)
            for p in preds:
                if p not in seen:
                    seen.add(p)
                    q.append(p)
        for u in upstream:
            if u not in entries:
                entries.append(u)
        if not upstream:
            entries.append(target_edge_id)

    routes: list[tuple[list[str], float]] = []
    seen_paths: set[tuple[str, ...]] = set()

    for start in entries:
        q = deque([[start]])
        local_found = 0
        while q and local_found < 6:
            path = q.popleft()
            last = path[-1]
            outs = [nxt for nxt in adj.get(last, []) if nxt not in path]
            if not outs or len(path) >= 6:
                key = tuple(path)
                if key not in seen_paths:
                    seen_paths.add(key)
                    touches_target = target_edge_id in path if target_edge_id else False
                    touches_center = any(
                        net.getEdge(eid).getToNode().getID() == center_node_id
                        or net.getEdge(eid).getFromNode().getID() == center_node_id
                        for eid in path
                    )
                    # Weight paths by real observed queue/active/flow on their edges
                    demand_signal = sum(
                        edge_meta[eid]["queue"] * 18.0
                        + edge_meta[eid]["active"] * 8.0
                        + edge_meta[eid]["flowPerHour"] * 0.12
                        for eid in path
                    )
                    base_weight = max(40.0, demand_signal)
                    if touches_target:
                        base_weight *= 2.4
                    elif touches_center:
                        base_weight *= 1.5
                    routes.append((path, base_weight))
                    local_found += 1
                continue
            for nxt in outs[:3]:
                q.append(path + [nxt])

    if not routes and valid_edges and entry_edges is None:
        for edge in valid_edges[:6]:
            routes.append(([edge.getID()], 120.0))
    return routes


def _write_routes(
    routes: list[tuple[list[str], float]],
    edge_meta: dict[str, dict[str, Any]],
    target_edge_id: str | None,
    duration: int,
    workdir: Path,
    seed: int,
    params: dict,
    boundary_nodes: set[int],
    trace=None,
    strict_trace_only=False,
) -> tuple[Path, int, list[dict], set[str]]:
    rou_path = workdir / "local.rou.xml"
    root = ET.Element("routes")
    driver = params["driver"]
    attrs = {key: str(value) for key, value in driver.items()
             if key != "sigma" or driver["carFollowModel"] == "Krauss"}
    for kind, vclass, length, speed, accel_factor, decel_factor in (
        ("car", "passenger", "4.5", "16.7", 1.0, 1.0),
        ("bus", "bus", "11.2", "13.9", 1.5 / 2.6, 3.6 / 4.5),
        ("truck", "truck", "7.8", "14.5", 1.7 / 2.6, 3.8 / 4.5),
    ):
        ET.SubElement(root, "vType", id=kind, vClass=vclass, length=length, maxSpeed=speed,
                      **{**attrs, "accel": str(round(driver["accel"] * accel_factor, 3)),
                         "decel": str(round(driver["decel"] * decel_factor, 3))})

    demand = params["demand"]
    mix = demand["vehicleMix"]
    flow_scale = demand["flowScale"]
    overrides = demand["entryOverridesVph"]
    trace_trips, covered = trace_adapter.build_trace_trips(trace, routes, params, duration, seed)
    trace_active = trace_adapter.uses_trace_demand(trace)
    raw_total = sum(w for _, w in routes) or 1.0
    observed_pressure = sum(m["queue"] * 22 + m["active"] * 10 for m in edge_meta.values())
    total_vph = max(480.0, min(1800.0, 520.0 + observed_pressure))
    base_flows = [max(30.0, min(650.0, total_vph * weight / raw_total)) for _, weight in routes]
    entry_roads = {}
    boundary_entries = set()
    override_groups = defaultdict(list)
    for (path, _), base_vph in zip(routes, base_flows):
        meta = edge_meta[path[0]]
        rid = meta["roadId"]
        entry = entry_roads.setdefault(rid, {"roadId": rid, "name": meta["name"], "baseFlowVph": 0.0})
        entry["baseFlowVph"] += base_vph
        if str(rid) in overrides:
            override_groups[str(rid)].append((path, base_vph))
        if meta["fromI"] in boundary_nodes:
            boundary_entries.add(rid)

    # Seed initial queued vehicles near t=0..15s on routes touching target so congestion is visible immediately
    seed_trips: list[tuple[float, str, list[str]]] = trace_trips
    target_routes = [r for r, _ in routes if target_edge_id and target_edge_id in r] or [r for r, _ in routes[:2]]
    initial_q = edge_meta[target_edge_id]["queue"] if target_edge_id and target_edge_id in edge_meta else 8
    seed_count = round(max(6, min(28, int(initial_q * 0.8) + 6)) * flow_scale)
    target_routes = [r for r in target_routes if str(edge_meta[r[0]]["roadId"]) not in overrides]
    for i in range(seed_count if target_routes and not trace_active else 0):
        path = target_routes[i % len(target_routes)]
        depart = round(i * 0.85, 2)
        seed_trips.append((depart, f"seed_{i}", path))

    for idx, ((path, _), base_vph) in enumerate(zip(routes, base_flows)):
        rid = edge_meta[path[0]]["roadId"]
        if str(rid) in overrides or path[0] in covered or (trace_active and strict_trace_only):
            continue
        interval = 3600.0 / (base_vph * flow_scale)
        t = (idx % 5) * 0.6 + 1.0
        n = 0
        while t < duration - 5:
            seed_trips.append((round(t, 2), f"flow_{idx}_{n}", path))
            t += interval
            n += 1

    # Schedule one departure stream per overridden road, then distribute it over its routes.
    for rid, group in override_groups.items():
        departures = round(duration * overrides[rid] / 3600)
        if not departures:
            continue
        rng = random.Random(f"{seed}:{rid}")
        paths, weights = zip(*group)
        for n, path in enumerate(rng.choices(paths, weights, k=departures)):
            t = (n + 0.5) * duration / departures
            seed_trips.append((round(t, 2), f"entry_{rid}_{n}", path))

    seed_trips.sort(key=lambda item: (item[0], item[1]))
    # Space the draws evenly so short runs stay close to the requested mix, then shuffle by seed.
    rng = random.Random(seed)
    scale = max(mix.values())
    car, bus, truck = (mix.get(kind, 0) / scale for kind in CLASS_CODES)
    offset = rng.random()
    classes = []
    for i in range(len(seed_trips)):
        draw = (car + bus + truck) * (i + offset) / len(seed_trips)
        classes.append("car" if draw < car else "bus" if draw < car + bus else "truck")
    rng.shuffle(classes)
    for (depart, vid, path), kind in zip(seed_trips, classes):
        veh = ET.SubElement(
            root,
            "vehicle",
            id=vid,
            type=kind,
            depart=str(depart) if vid.startswith("trace_") else f"{depart:.2f}",
            departLane="best",
            departSpeed="max",
        )
        ET.SubElement(veh, "route", edges=" ".join(path))

    ET.ElementTree(root).write(rou_path, encoding="utf-8", xml_declaration=True)
    return rou_path, len(seed_trips), [entry_roads[rid] for rid in sorted(boundary_entries or entry_roads.keys())], covered


def _reroute_trips(net, rou_path, target_edge_id, ratio, seed):
    if not target_edge_id or not ratio:
        return rou_path, set(), 0
    target = net.getEdge(target_edge_id)
    tree = ET.parse(rou_path)
    alternatives = {}
    eligible = []
    for vehicle in tree.getroot().iter("vehicle"):
        route = vehicle.find("route")
        edges = route.get("edges").split()
        if target_edge_id not in edges[1:-1] or target_edge_id in (edges[0], edges[-1]):
            continue
        vclass = "passenger" if vehicle.get("type") == "car" else vehicle.get("type")
        key = edges[0], edges[-1], vclass
        if key not in alternatives:
            first, last = map(net.getEdge, key[:2])
            parents = {first: None}
            queue = deque([first])
            while queue and last not in parents:
                edge = queue.popleft()
                for next_edge in edge.getAllowedOutgoing(vclass):
                    if next_edge != target and next_edge not in parents:
                        parents[next_edge] = edge
                        queue.append(next_edge)
            alternative = []
            if last in parents:
                edge = last
                while edge is not None:
                    alternative.append(edge.getID())
                    edge = parents[edge]
            alternatives[key] = " ".join(reversed(alternative))
        if alternatives[key]:
            eligible.append((vehicle, route, alternatives[key]))

    rerouted = set()
    for vehicle, route, alternative in random.Random(seed).sample(eligible, round(len(eligible) * ratio)):
        route.set("edges", alternative)
        rerouted.add(vehicle.get("id"))
    if not rerouted:
        return rou_path, rerouted, len(eligible)
    candidate_path = rou_path.with_name("candidate.rou.xml")
    tree.write(candidate_path, encoding="utf-8", xml_declaration=True)
    return candidate_path, rerouted, len(eligible)


def _extract_signal_bars(net: sumolib.net.Net) -> tuple[list[dict[str, Any]], list[tuple[str, int]]]:
    bars: list[dict[str, Any]] = []
    link_index_map: list[tuple[str, int]] = []
    for tls in net.getTrafficLights():
        tls_id = tls.getID()
        lane_links = {}
        for in_lane, _, link_idx in tls.getConnections():
            if link_idx >= 0:
                lane_links.setdefault(in_lane.getID(), (in_lane, set()))[1].add(link_idx)
        for in_lane, links in lane_links.values():
            shape = in_lane.getShape()
            if not shape:
                continue
            x2, y2 = shape[-1]
            prev = next((point for point in reversed(shape[:-1]) if point != shape[-1]), None)
            if prev is None:
                continue
            x1, y1 = prev
            dx, dy = x2 - x1, y2 - y1
            length = math.hypot(dx, dy)
            nx, ny = -dy / length, dx / length
            half_w = 1.35
            width = 2 * half_w / len(links)
            for i, link_idx in enumerate(sorted(links)):
                left, right = half_w - i * width, half_w - (i + 1) * width
                bars.append({
                    "x1": round(x2 + nx * left, 2),
                    "y1": round(-(y2 + ny * left), 2),
                    "x2": round(x2 + nx * right, 2),
                    "y2": round(-(y2 + ny * right), 2),
                    "tlsId": tls_id,
                    "linkIndex": link_idx,
                })
                link_index_map.append((tls_id, link_idx))
    return bars, link_index_map


def _signal_plan(tls_id, logic, start_time, offset):
    tls = libsumo.trafficlight
    links = [
        (_edge_road_id(src.rsplit("_", 1)[0]), _edge_road_id(dst.rsplit("_", 1)[0]), index)
        for index, group in enumerate(tls.getControlledLinks(tls_id))
        for src, dst, _ in group
    ]
    stages = []
    for index, phase in enumerate(logic.phases):
        movements = {}
        for src, dst, link in links:
            state = phase.state[link]
            if src is not None and dst is not None and state in "Gg":
                movements[src, dst] = movements.get((src, dst), False) or state == "G"
        stages.append({
            "index": index,
            "durationSeconds": phase.duration,
            "minimumSeconds": phase.minDur if logic.type != 0 and phase.minDur >= 0 else (
                min(phase.duration, 10) if movements and "y" not in phase.state.lower() else phase.duration
            ),
            "fixed": logic.type == 0,
            "movements": [
                {"fromRoadId": src, "toRoadId": dst, "crosswalk": False, "protected": protected}
                for (src, dst), protected in movements.items()
            ],
        })
    return {
        "intersectionId": int(tls_id[2:]),
        "offsetSeconds": offset,
        **({"programId": logic.programID, "cycleSeconds": round(sum(phase.duration for phase in logic.phases), 1)}
           if logic.programID != "0" else {}),
        "currentStage": tls.getPhase(tls_id),
        "stageRemainingSeconds": round(max(0.0, tls.getNextSwitch(tls_id) - libsumo.simulation.getTime()), 1),
        "simulationTime": start_time,
        "stages": stages,
    }


def _signal_timing_durations(phases, target_indices, mitigation):
    green_phases = signals._green_indices(phases)
    if not green_phases:
        return None, ""

    target_greens = [
        i
        for i in green_phases
        if any(idx < len(phases[i].state) and phases[i].state[idx] in ("G", "g") for idx in target_indices)
    ]
    if not target_greens:
        target_greens = [green_phases[0]]
    donor_greens = [i for i in green_phases if i not in target_greens]
    delta = mitigation["signalGreenDeltaSec"]
    min_green = mitigation["minGreenSec"]
    durations = [float(ph.duration) for ph in phases]
    reclaimed = delta
    if mitigation["lockCycle"]:
        reclaimed = 0.0
        for di in donor_greens:
            take = min(max(0.0, durations[di] - min_green), (delta - reclaimed) / len(donor_greens))
            durations[di] -= take
            reclaimed += take
        for di in donor_greens:
            take = min(max(0.0, durations[di] - min_green), max(0.0, delta - reclaimed))
            durations[di] -= take
            reclaimed += take
        if reclaimed <= 0.0:
            return None, ""

    per_target = reclaimed / len(target_greens)
    for ti in target_greens:
        durations[ti] += per_target

    change = (f"总周期保持不变，供给相位不缩短至 {min_green:g} 秒以下"
              if mitigation["lockCycle"] else "总周期随之延长")
    desc = f"目标方向绿灯相位增加 {reclaimed:g} 秒（{change}）"
    return durations, desc


def _optimize_tls_logic(
    tls_id: str,
    target_edge_id: str | None,
    mitigation: dict,
    candidate_signal_durations=None,
) -> tuple[Any | None, str]:
    tls = libsumo.trafficlight
    logics = tls.getAllProgramLogics(tls_id)
    if not logics:
        return None, ""
    program_id = tls.getProgram(tls_id)
    base = next(logic for logic in logics if logic.programID == program_id)
    phases = list(base.phases)
    greens = signals._green_indices(phases)
    explicit = (isinstance(candidate_signal_durations, list) and bool(candidate_signal_durations)
                and len(candidate_signal_durations) in (len(phases), len(greens))
                and all(type(value) in (int, float) and 0.001 <= value < 1e9
                        for value in candidate_signal_durations))
    if explicit:
        durations = [float(ph.duration) for ph in phases]
        indices = range(len(phases)) if len(candidate_signal_durations) == len(phases) else greens
        for i, duration in zip(indices, candidate_signal_durations):
            durations[i] = float(duration)
        desc = f"按候选方案回放相位时长，总周期 {sum(durations):g} 秒。"
        if base.type == 0 and durations == [ph.duration for ph in phases]:
            return None, desc
    elif base.type != 0:
        return None, "候选轮保留感应控制及已配置的绿灯时长范围。"
    else:
        target_indices = {idx for idx, links in enumerate(tls.getControlledLinks(tls_id))
                          if target_edge_id and any(link and str(link[0]).startswith(target_edge_id + "_")
                                                    for link in links)}
        durations, desc = _signal_timing_durations(phases, target_indices, mitigation)
        if durations is None:
            return None, desc

    new_phases = [libsumo.trafficlight.Phase(duration, ph.state, ph.minDur, ph.maxDur)
                  for duration, ph in zip(durations, phases)]
    # SUMO keeps the original controller type when replacing a program under the same ID.
    replay_program = base.programID if base.type == 0 else "pi_candidate_fixed"
    return tls.Logic(replay_program, 0, base.currentPhaseIndex, new_phases), desc


def _run_sumo_round(
    net_path: Path,
    rou_path: Path,
    edge_meta: dict[str, dict[str, Any]],
    monitored_roads: list[dict[str, Any]],
    signal_link_map: list[tuple[str, int]],
    duration: int,
    sample_step: int,
    frame_step: int,
    seed: int,
    start_time: float,
    apply_strategy: str | None,
    center_tls_id: str | None,
    target_edge_id: str | None,
    metering_edge_id: str | None,
    tll_path: Path | None,
    applied_signals: dict[str, dict],
    signal_offsets: dict[str, float],
    params: dict,
    planned_trips: int,
    backpressure: trace_adapter.ExitBackpressureController | None,
    rerouted_vehicles=frozenset(),
    closure_lane: str | None = None,
    record_frames: bool = True,
    candidate_signal_durations=None,
):
    step_length = params["scope"]["stepLength"]
    mitigation = params["mitigation"]
    closure = mitigation["closure"]
    substeps = int(1 / step_length)
    gated = backpressure is not None and bool(backpressure.windows)
    held_vehicles = backpressure.held if gated else {}
    sumo_args = [
        "sumo",
        "-n",
        str(net_path),
        "-r",
        str(rou_path),
        "--seed",
        str(seed),
        "--no-step-log",
        "true",
        "--no-warnings",
        "true",
        "--time-to-teleport",
        str(max(300, duration + 60)) if gated else "120",
        "--step-length",
        str(step_length),
    ]
    if closure_lane:
        # A temporary lane restriction can invalidate a turn on an otherwise valid planned route.
        sumo_args.extend(["--ignore-route-errors", "true"])
    if tll_path:
        sumo_args.extend(["-a", str(tll_path)])
    libsumo.start(sumo_args)
    strategy_note = ""
    try:
        tls = libsumo.trafficlight
        for tls_id, program in applied_signals.items():
            if tls.getProgram(tls_id) != program["programId"]:
                tls.setProgram(tls_id, program["programId"])
        if apply_strategy == "signal_timing" and center_tls_id:
            opt_logic, strategy_note = _optimize_tls_logic(
                center_tls_id, target_edge_id, mitigation, candidate_signal_durations)
            if opt_logic is not None:
                phase = tls.getPhase(center_tls_id)
                switch_program = opt_logic.programID != tls.getProgram(center_tls_id)
                elapsed = (tls.getSpentDuration(center_tls_id) if switch_program
                           else tls.getPhaseDuration(center_tls_id) - tls.getNextSwitch(center_tls_id))
                opt_logic.currentPhaseIndex = phase
                tls.setProgramLogic(center_tls_id, opt_logic)
                if switch_program:
                    tls.setProgram(center_tls_id, opt_logic.programID)
                tls.setPhaseDuration(center_tls_id, max(1.0, opt_logic.phases[phase].duration - elapsed))

        signal_plan = None
        signal_meta = []
        for tls_id in tls.getIDList():
            program_id = tls.getProgram(tls_id)
            logic = next(logic for logic in tls.getAllProgramLogics(tls_id) if logic.programID == program_id)
            signal_meta.append({
                "tlsId": tls_id,
                "intersectionId": int(tls_id[2:]),
                "cycleSeconds": round(sum(phase.duration for phase in logic.phases), 1),
                "phaseCount": len(logic.phases),
            })
            if tls_id == center_tls_id:
                signal_plan = _signal_plan(tls_id, logic, start_time, signal_offsets[tls_id])
        lane_lengths = {}

        samples: list[dict[str, Any]] = []
        frames: list[dict[str, Any]] = []
        passed_counts: dict[str, int] = defaultdict(int)
        prev_edge_vehicles: dict[str, set[str]] = defaultdict(set)
        monitored_edges = list(dict.fromkeys(eid for item in monitored_roads for eid in item["edgeIds"]))
        departed_trips = arrived_trips = backlog_peak = 0
        internal_waiting = 0.0
        metered_vehicles: set[str] = set()
        admitted_vehicles: set[str] = set()
        metering_protection = False
        last_admit_t = -999.0
        metering_interval = mitigation["meteringIntervalSec"]
        high_occ, low_occ = mitigation["meteringHighOcc"], mitigation["meteringLowOcc"]

        all_road_edges: dict[int, list[str]] = defaultdict(list)
        if record_frames:
            for eid, meta in edge_meta.items():
                all_road_edges[meta["roadId"]].append(eid)

        def capture_sample(t_sec: int) -> dict[str, Any]:
            approaches = []
            for item in monitored_roads:
                rid = item["roadId"]
                eids = item["edgeIds"]
                queue = sum(libsumo.edge.getLastStepHaltingNumber(eid) for eid in eids)
                occ = max((libsumo.edge.getLastStepOccupancy(eid) for eid in eids), default=0.0)
                waiting = sum(libsumo.edge.getWaitingTime(eid) for eid in eids)
                passed = sum(passed_counts[eid] for eid in eids)
                approaches.append(
                    {
                        "roadId": rid,
                        "name": item["name"],
                        "toIntersectionId": item["toIntersectionId"],
                        "queueVehicles": int(queue),
                        "currentWaitingSeconds": round(float(waiting), 1),
                        "waitingAtIntersection": int(queue),
                        "occupancy": round(float(occ), 3),
                        "downstreamOccupancy": 0.0,
                        "passedVehicles": int(passed),
                        **({"scope": item["scope"]} if item.get("scope") else {}),
                    }
                )
            return {
                "simulationTime": round(start_time + t_sec, 1),
                "approaches": approaches,
                "currentStage": tls.getPhase(center_tls_id) if signal_plan else None,
            }

        def capture_frame(t_sec: int) -> dict[str, Any]:
            vehicles = []
            for vid in libsumo.vehicle.getIDList():
                sx, sy = libsumo.vehicle.getPosition(vid)
                angle = libsumo.vehicle.getAngle(vid)
                cx, cy = _abstreet_vehicle_center(sx, sy, angle, libsumo.vehicle.getLength(vid))
                speed = libsumo.vehicle.getSpeed(vid)
                role = "metered" if vid in metered_vehicles else "rerouted" if vid in rerouted_vehicles else "normal"
                road_str = libsumo.vehicle.getRoadID(vid)
                rid_num: int | None = None
                dir_code = ""
                lane_idx = 0
                frac = 0.0
                if road_str in edge_meta:
                    meta = edge_meta[road_str]
                    rid_num = int(meta["roadId"])
                    dir_code = "f" if meta["direction"] == "fwd" else "b"
                    lane_idx = int(libsumo.vehicle.getLaneIndex(vid))
                    lane_id = libsumo.vehicle.getLaneID(vid)
                    if lane_id not in lane_lengths:
                        lane_lengths[lane_id] = libsumo.lane.getLength(lane_id)
                    lane_pos = float(libsumo.vehicle.getLanePosition(vid))
                    frac = max(0.0, min(1.0, lane_pos / lane_lengths[lane_id]))
                vehicles.append(
                    [
                        round(cx, 2),
                        round(cy, 2),
                        round(float(angle - 90.0), 1),
                        round(float(speed), 2),
                        role,
                        rid_num,
                        dir_code,
                        lane_idx,
                        round(frac, 4),
                        vid,
                        CLASS_CODES[libsumo.vehicle.getTypeID(vid)],
                        int(speed < 0.4 or libsumo.vehicle.getAcceleration(vid) < -0.6),
                    ]
                )

            states = {meta["tlsId"]: tls.getRedYellowGreenState(meta["tlsId"]) for meta in signal_meta}
            sig_chars = []
            for tls_id, link_idx in signal_link_map:
                state = states[tls_id]
                sig_chars.append(state[link_idx] if link_idx < len(state) else "r")
            countdowns = []
            for meta in signal_meta:
                tls_id = meta["tlsId"]
                cycle = meta["cycleSeconds"]
                remaining = round(max(0.0, tls.getNextSwitch(tls_id) - t_sec), 1)
                countdowns.append([meta["intersectionId"], tls.getPhase(tls_id), remaining, cycle])

            road_queues = []
            for rid, eids in all_road_edges.items():
                q = sum(libsumo.edge.getLastStepHaltingNumber(eid) for eid in eids)
                if q > 0:
                    road_queues.append([rid, int(q)])

            return {
                "t": t_sec,
                "v": vehicles,
                "s": "".join(sig_chars),
                "q": road_queues,
                "tls": countdowns,
            }

        samples.append(capture_sample(0))
        if record_frames:
            frames.append(capture_frame(0))

        for tick in range(1, duration * substeps + 1):
            step = tick * step_length
            exit_vehicles = (backpressure.before_step(step - step_length, libsumo, step_length) if gated else None)
            if closure_lane:
                t = step - step_length
                if t == closure["startSec"]:
                    libsumo.lane.setDisallowed(closure_lane, ["passenger", "bus", "truck"])
                elif t == closure["endSec"]:
                    libsumo.lane.setDisallowed(closure_lane, [])
            if apply_strategy == "entrance_metering" and metering_edge_id:
                occ = libsumo.edge.getLastStepOccupancy(metering_edge_id)
                if occ >= high_occ:
                    metering_protection = True
                elif occ <= low_occ:
                    metering_protection = False

                vids = list(libsumo.edge.getLastStepVehicleIDs(metering_edge_id))
                # Sort by position descending (closest to downstream intersection first)
                vids_pos = sorted(
                    ((libsumo.vehicle.getLanePosition(v), v) for v in vids),
                    reverse=True,
                )
                edge_len = libsumo.lane.getLength(f"{metering_edge_id}_0")
                for pos, vid in vids_pos:
                    if vid in admitted_vehicles or vid in held_vehicles:
                        continue
                    if not metering_protection and pos > max(5.0, edge_len - 18.0):
                        if step - last_admit_t < metering_interval:
                            libsumo.vehicle.setSpeed(vid, 0.0)
                            metered_vehicles.add(vid)
                        else:
                            libsumo.vehicle.setSpeed(vid, -1.0)
                            last_admit_t = step
                            admitted_vehicles.add(vid)
                    else:
                        libsumo.vehicle.setSpeed(vid, -1.0)
                if not strategy_note:
                    strategy_note = f"上游入口 {metering_edge_id} 实施 {metering_interval:.1f} 秒计量放行（含 {high_occ:.0%}/{low_occ:.0%} 占用保护）"

            libsumo.simulationStep()
            if exit_vehicles is not None:
                backpressure.after_step(exit_vehicles, libsumo)
            departed_trips += libsumo.simulation.getDepartedNumber()
            arrived_trips += libsumo.simulation.getArrivedNumber()
            backlog_peak = max(backlog_peak, len(libsumo.simulation.getPendingVehicles()))

            # Track departures from monitored edges
            for eid in monitored_edges:
                curr_set = set(libsumo.edge.getLastStepVehicleIDs(eid))
                passed_counts[eid] += len(prev_edge_vehicles[eid] - curr_set)
                prev_edge_vehicles[eid] = curr_set
                internal_waiting += libsumo.edge.getLastStepHaltingNumber(eid) * step_length

            if tick % substeps == 0:
                second = tick // substeps
                if second % sample_step == 0 or second == duration:
                    samples.append(capture_sample(second))
                if record_frames and (second % frame_step == 0 or second == duration):
                    frames.append(capture_frame(second))

        if closure_lane and closure["endSec"] == duration:
            libsumo.lane.setDisallowed(closure_lane, [])
        metrics = {
            "plannedTrips": planned_trips,
            "departedTrips": departed_trips,
            "arrivedTrips": arrived_trips,
            "insertionBacklogEnd": max(0, planned_trips - departed_trips),
            "insertionBacklogPeak": backlog_peak,
            "unfinishedTrips": max(0, planned_trips - arrived_trips),
            "internalWaitingVehicleSeconds": internal_waiting,
            "exitHeldVehicleSeconds": backpressure.held_vehicle_seconds if gated else 0.0,
            "exitBlockedCount": backpressure.blocked_count if gated else 0,
            "exitActualDepartures": backpressure.actual_departures if gated else 0,
            "exitTotalQuota": backpressure.total_quota if gated else 0,
        }
        return samples, frames, strategy_note, signal_plan, signal_meta, metrics
    finally:
        libsumo.close()


def _summarize(samples: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not samples:
        return []
    first = samples[0]
    summaries = []
    for app in first["approaches"]:
        rid = app["roadId"]
        queues = [
            next((a["queueVehicles"] for a in s["approaches"] if a["roadId"] == rid), 0)
            for s in samples
        ]
        times = [s["simulationTime"] for s in samples]
        waiting_vs = 0.0
        for i in range(1, len(samples)):
            dt = max(0.0, times[i] - times[i - 1])
            waiting_vs += 0.5 * (queues[i - 1] + queues[i]) * dt
        last_app = next((a for a in samples[-1]["approaches"] if a["roadId"] == rid), app)
        summaries.append(
            {
                "roadId": rid,
                "name": app["name"],
                "meanQueue": round(sum(queues) / max(1, len(queues)), 2),
                "maxQueue": max(queues),
                "waitingVehicleSeconds": round(waiting_vs, 1),
                "passedVehicles": int(last_app["passedVehicles"]),
                "endQueue": int(queues[-1]),
                **({"scope": app["scope"]} if app.get("scope") else {}),
            }
        )
    return summaries


def solve(payload: dict[str, Any]) -> dict[str, Any]:
    t0 = time.perf_counter()
    subnetwork = payload.get("subnetwork") or {}
    trace = trace_adapter.normalize_trace(payload.get("trace"))
    scenario_id = str(payload.get("scenarioId") or "abstreet-chongqing")
    project_root = Path(__file__).resolve().parents[2]
    raw_params = payload.get("params")
    if "params" not in payload and (stored := load_params_store(scenario_id, project_root)):
        raw_params = dict(stored)
        for group, keys in (("scope", ("durationSeconds", "seed")), ("demand", ("vehicleMix",)),
                            ("mitigation", ("strategy",))):
            values = stored.get(group)
            if isinstance(values, dict):
                raw_params[group] = {key: value for key, value in values.items()
                                     if key not in keys or payload.get(key) is None}
    params = normalize_params(raw_params, payload)
    scope, mitigation = params["scope"], params["mitigation"]
    duration, seed, requested_strategy = scope["durationSeconds"], scope["seed"], mitigation["strategy"]
    sample_step = max(5, min(30, int(payload.get("sampleStepSeconds") or 5)))
    frame_step = max(1, min(5, int(payload.get("frameStepSeconds") or 1)))
    exported_hops = max(1, min(3, int(subnetwork.get("hops") or 2)))
    if scope["hops"] < exported_hops and all("hop" in node for node in subnetwork.get("nodes", [])):
        nodes = [dict(node, boundary=node.get("boundary", False) or node["hop"] == scope["hops"])
                 for node in subnetwork.get("nodes", []) if node["hop"] <= scope["hops"]]
        node_ids = {int(node["id"]) for node in nodes}
        roads = [road for road in subnetwork["roads"] if int(road["srcI"]) in node_ids and int(road["dstI"]) in node_ids]
        if roads:
            subnetwork = {**subnetwork, "nodes": nodes, "roads": roads,
                          "subnetworkRoadIds": [road["id"] for road in roads]}
        else:
            scope["hops"] = exported_hops
    else:
        scope["hops"] = exported_hops
    start_time = float(subnetwork.get("simulationTime") or 28800.0)
    center_i = int(subnetwork["centerIntersectionId"])
    target_road_id = subnetwork.get("targetRoadId")
    target_road_id = int(target_road_id) if target_road_id is not None else None

    signal_store = signals.load_signal_store(scenario_id, project_root)
    overrides = payload.get("signalOverrides")
    if isinstance(overrides, dict):
        junctions = signal_store["junctions"]
        for nid, override in overrides.items():
            if isinstance(override, dict):
                stored = junctions.get(str(nid))
                junctions[str(nid)] = {**(stored if isinstance(stored, dict) else {}), **override}
    auto_guess = payload.get("autoGuessSignals")
    if not isinstance(auto_guess, bool):
        auto_guess = signal_store["autoGuessEnabled"]

    with tempfile.TemporaryDirectory(prefix="traffic-pi-sumo-") as tmp:
        workdir = Path(tmp)
        resolved_signals = signals.resolve_junction_signal_types(subnetwork, signal_store, auto_guess)
        net_path, edge_meta = _build_local_network(subnetwork, workdir, resolved_signals)
        net = sumolib.net.readNet(str(net_path), withPrograms=True, withInternal=True)
        tll_path, applied_signals = signals.validate_and_compile_tll_xml(net, edge_meta, resolved_signals, workdir)
        if tll_path:
            sumolib.net.readNet(str(tll_path), net=net, withPrograms=True)
        signal_configs = signals.extract_junction_signal_configs(net, edge_meta, resolved_signals, subnetwork)
        signal_offsets = {config["tlsId"]: config["offsetSec"] for config in signal_configs}

        center_node_id = f"n_{center_i}"
        tls_ids = {tls.getID() for tls in net.getTrafficLights()}
        center_tls_id = center_node_id if center_node_id in tls_ids else None

        # Pick target directed edge approaching center_i (or highest-queue direction of targetRoadId)
        target_edge_id: str | None = None
        if target_road_id is not None:
            candidates = [
                eid
                for eid, m in edge_meta.items()
                if m["roadId"] == target_road_id and net.hasEdge(eid)
            ]
            candidates.sort(
                key=lambda eid: (
                    edge_meta[eid]["toI"] == center_i,
                    edge_meta[eid]["queue"],
                    edge_meta[eid]["active"],
                ),
                reverse=True,
            )
            if candidates:
                target_edge_id = candidates[0]
        if target_edge_id is None:
            incoming = [
                eid
                for eid, m in edge_meta.items()
                if m["toI"] == center_i and net.hasEdge(eid)
            ]
            if incoming:
                incoming.sort(key=lambda eid: edge_meta[eid]["queue"], reverse=True)
                target_edge_id = incoming[0]
                target_road_id = edge_meta[target_edge_id]["roadId"]

        boundary_nodes = {int(node["id"]) for node in subnetwork.get("nodes", []) if node.get("boundary")}
        entry_edges = None
        if trace_adapter.uses_trace_demand(trace):
            entry_edges = {eid for eid, meta in edge_meta.items() if meta["fromI"] in boundary_nodes and net.hasEdge(eid)}
            if not entry_edges:
                entry_edges = {eid for eid, meta in edge_meta.items() if meta["toI"] == center_i}
            entry_edges.update(row["edgeId"] for b in trace["bins"] for row in b["entries"])
        routes = _find_routes(net, edge_meta, center_node_id, target_edge_id, entry_edges)
        strict_trace_only = payload.get("strictTraceOnly") is True or (trace and trace.get("strictTraceOnly") is True)
        rou_path, planned_trips, entry_roads, covered_entries = _write_routes(
            routes, edge_meta, target_edge_id, duration, workdir, seed, params, boundary_nodes, trace, strict_trace_only)
        signal_bars, signal_link_map = _extract_signal_bars(net)

        # Pick upstream entry edge for metering strategy
        metering_edge_id: str | None = None
        if target_edge_id and net.hasEdge(target_edge_id):
            preds = [
                e.getID()
                for e in net.getEdge(target_edge_id).getIncoming()
                if not e.isSpecial() and e.getID() in edge_meta
            ]
            if preds:
                preds.sort(key=lambda eid: edge_meta[eid]["flowPerHour"], reverse=True)
                metering_edge_id = preds[0]
            else:
                metering_edge_id = target_edge_id

        # Decide active strategy
        if requested_strategy in ("reroute", "incident_closure"):
            active_strategy = requested_strategy
        elif requested_strategy == "signal_timing" and center_tls_id:
            active_strategy = "signal_timing"
        elif requested_strategy == "entrance_metering" and metering_edge_id:
            active_strategy = "entrance_metering"
        elif center_tls_id:
            active_strategy = "signal_timing"
        else:
            active_strategy = "entrance_metering"

        # Monitored roads: all approaches into center_i (+ metering upstream road if distinct)
        monitored_map: dict[int, dict[str, Any]] = {}
        for eid, meta in edge_meta.items():
            if not net.hasEdge(eid):
                continue
            if meta["toI"] == center_i:
                rid = meta["roadId"]
                if rid not in monitored_map:
                    monitored_map[rid] = {
                        "roadId": rid,
                        "name": meta["name"],
                        "toIntersectionId": center_i,
                        "edgeIds": [eid],
                    }
                else:
                    monitored_map[rid]["edgeIds"].append(eid)
        if target_road_id is not None and target_road_id not in monitored_map and target_edge_id:
            meta = edge_meta[target_edge_id]
            monitored_map[target_road_id] = {
                "roadId": target_road_id,
                "name": meta["name"],
                "toIntersectionId": meta["toI"],
                "edgeIds": [target_edge_id],
            }
        if active_strategy == "entrance_metering" and metering_edge_id:
            m_meta = edge_meta[metering_edge_id]
            m_rid = m_meta["roadId"]
            if m_rid not in monitored_map:
                monitored_map[m_rid] = {
                    "roadId": m_rid,
                    "name": m_meta["name"],
                    "toIntersectionId": m_meta["toI"],
                    "edgeIds": [metering_edge_id],
                    "scope": "entry-direction",
                }
        monitored_roads = sorted(
            monitored_map.values(),
            key=lambda item: (item["roadId"] != target_road_id, item["roadId"]),
        )

        candidate_rou_path, rerouted_vehicles, eligible_trips = rou_path, set(), 0
        if active_strategy == "reroute":
            candidate_rou_path, rerouted_vehicles, eligible_trips = _reroute_trips(
                net, rou_path, target_edge_id, mitigation["rerouteRatio"], seed)
        closure = mitigation["closure"]
        closure_lane = None
        if closure["enabled"] or active_strategy == "incident_closure":
            closure_edge = target_edge_id if closure["roadId"] is None else max(
                (eid for eid, meta in edge_meta.items() if meta["roadId"] == closure["roadId"] and net.hasEdge(eid)),
                key=lambda eid: (eid == target_edge_id, edge_meta[eid]["toI"] == center_i, edge_meta[eid]["queue"]),
                default=None)
            if closure_edge:
                lanes = net.getEdge(closure_edge).getLanes()
                closure_lane = lanes[min(closure["laneIndex"], len(lanes) - 1)].getID()

        baseline_backpressure = trace_adapter.ExitBackpressureController(trace, net, duration)
        baseline_samples, baseline_frames, _, baseline_signal_plan, signal_meta, baseline_metrics = _run_sumo_round(
            net_path=net_path,
            rou_path=rou_path,
            edge_meta=edge_meta,
            monitored_roads=monitored_roads,
            signal_link_map=signal_link_map,
            duration=duration,
            sample_step=sample_step,
            frame_step=frame_step,
            seed=seed,
            start_time=start_time,
            apply_strategy=None,
            center_tls_id=center_tls_id,
            target_edge_id=target_edge_id,
            metering_edge_id=metering_edge_id,
            tll_path=tll_path,
            applied_signals=applied_signals,
            signal_offsets=signal_offsets,
            params=params,
            planned_trips=planned_trips,
            backpressure=baseline_backpressure,
            closure_lane=closure_lane if active_strategy != "incident_closure" else None,
        )

        candidate_samples, candidate_frames, strategy_note, candidate_signal_plan, _, candidate_metrics = _run_sumo_round(
            net_path=net_path,
            rou_path=candidate_rou_path,
            edge_meta=edge_meta,
            monitored_roads=monitored_roads,
            signal_link_map=signal_link_map,
            duration=duration,
            sample_step=sample_step,
            frame_step=frame_step,
            seed=seed,
            start_time=start_time,
            apply_strategy=active_strategy,
            center_tls_id=center_tls_id,
            target_edge_id=target_edge_id,
            metering_edge_id=metering_edge_id,
            tll_path=tll_path,
            applied_signals=applied_signals,
            signal_offsets=signal_offsets,
            params=params,
            planned_trips=planned_trips,
            backpressure=trace_adapter.ExitBackpressureController(trace, net, duration),
            rerouted_vehicles=rerouted_vehicles,
            closure_lane=closure_lane,
            candidate_signal_durations=payload.get("candidateSignalDurations"),
        )

        baseline_summary = _summarize(baseline_samples)
        candidate_summary = _summarize(candidate_samples)
        queue_rows = []
        for before, after in zip(baseline_samples, candidate_samples):
            base_queues = {app["roadId"]: app["queueVehicles"] for app in before["approaches"]}
            cand_queues = {app["roadId"]: app["queueVehicles"] for app in after["approaches"]}
            base_target, cand_target = base_queues.get(target_road_id, 0), cand_queues.get(target_road_id, 0)
            queue_rows.append((before["simulationTime"], base_target, cand_target,
                               sum(base_queues.values()) - sum(cand_queues.values())))
        simulation_time, base_queue, cand_queue, _ = max(
            [row for row in queue_rows if row[0] >= start_time + 10] or queue_rows,
            key=lambda row: (row[1] - row[2], row[3], row[1]),
        )
        relative_time = simulation_time - start_time
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)

        hops = scope["hops"]
        quality = trace["quality"] if trace else {}
        coupling = {
            "traceMode": quality.get("mode", "snapshot_fallback"),
            "traceSource": trace["source"] if trace else "snapshot",
            "historySufficient": quality.get("historySufficient", False),
            "binCount": quality.get("binCount", 0),
            "spanSeconds": float(quality.get("spanSeconds", 0)),
            "tiled": trace_adapter.uses_trace_demand(trace) and trace["source"] == "abstreet"
            and duration > trace["bins"][-1]["tEnd"],
            "coveredEntryEdges": sorted(covered_entries),
            "constrainedExitEdges": sorted(baseline_backpressure.lengths),
            "internalBalanceFallbackEdges": quality.get("internalBalanceFallbackEdges", 0),
            "warnings": quality.get("warnings", ["Invalid SubnetworkTrace v1; using snapshot demand."]
                                    if payload.get("trace") is not None else []),
            "baselineMetrics": baseline_metrics,
            "candidateMetrics": candidate_metrics,
            "fidelity": trace_adapter.evaluate_baseline_fidelity(trace, baseline_metrics, baseline_summary, subnetwork, hops),
        }
        title_prefix = f"SUMO {hops}跳局部"
        if active_strategy == "signal_timing":
            if candidate_signal_plan and not candidate_signal_plan["stages"][0]["fixed"]:
                strategy_title = title_prefix + "感应信号控制"
            else:
                strategy_title = title_prefix + "信号优化"
                if strategy_note and candidate_signal_plan and baseline_signal_plan:
                    gain = sum(max(0, after["durationSeconds"] - before["durationSeconds"])
                               for before, after in zip(baseline_signal_plan["stages"], candidate_signal_plan["stages"]))
                    strategy_title += f"（+{gain:g}s目标绿灯）"
        elif active_strategy == "entrance_metering":
            strategy_title = title_prefix + f"入口控流（{mitigation['meteringIntervalSec']:g}s计量）"
        elif active_strategy == "reroute":
            strategy_title = title_prefix + "绕行分流"
            strategy_note = f"已为 {len(rerouted_vehicles)}/{eligible_trips} 辆可绕行车辆安排避开目标路段的路线。"
        else:
            strategy_title = title_prefix + "事故封道推演"
            if not closure_lane:
                strategy_note = "未在局部子网中找到可封闭的目标车道。"
        if closure_lane:
            note = f"车道 {closure_lane} 在 {closure['startSec']}–{closure['endSec']} 秒封闭。"
            strategy_note = f"{strategy_note} {note}" if strategy_note else note
        selected_candidate = {
            "id": f"local-sumo-{active_strategy}",
            "title": strategy_title,
            "kind": active_strategy,
            "intersectionId": center_i,
            "durations": (
                [stage["durationSeconds"] for stage in candidate_signal_plan["stages"]]
                if active_strategy == "signal_timing" and candidate_signal_plan else []
            ),
            "reason": strategy_note or strategy_title,
            "impact": f"基于 A/B Street 导出的 {hops} 跳局部路网在 libsumo 中完成同起点双轮验证；边界之外路网未仿真。",
        }

        projector = geometry.GeoProjector(net, subnetwork=subnetwork)
        edge_id_to_road_id = {eid: meta["roadId"] for eid, meta in edge_meta.items() if net.hasEdge(eid)}
        canvas_micro = geometry.extract_micro_geometry(net, projector, edge_id_to_road_id,
                                                       {eid: meta['name'] for eid, meta in edge_meta.items()})
        state_indices = {link: i for i, link in enumerate(signal_link_map)}

        return {
            "ok": True,
            "engine": "sumo-libsumo",
            "elapsedMs": elapsed_ms,
            "hops": hops,
            "appliedParams": params,
            "entryRoads": entry_roads,
            "centerIntersectionId": center_i,
            "targetRoadId": target_road_id,
            "targetRoadName": subnetwork.get("targetRoadName") or f"道路 {target_road_id}",
            "subnetworkRoadIds": subnetwork.get("subnetworkRoadIds") or [],
            "subnetworkIntersections": _extract_subnetwork_intersections(net, subnetwork, center_i, tls_ids, edge_meta),
            "canvasMicroGeometry": canvas_micro,
            "canvasSignalsMeta": geometry.extract_signals_meta(net),
            "canvasBuildings": geometry.generate_context_buildings(net, projector),
            "canvasCenter": canvas_micro["center"],
            "canvasProjection": projector.abstreet_projection,
            "canvasStopLineStateIndices": [state_indices.get((line["tlsId"], line["linkIndex"]), -1)
                                           for line in canvas_micro["stopLines"]],
            "strategy": active_strategy,
            "strategyTitle": strategy_title,
            "strategyDescription": strategy_note or strategy_title,
            "availableStrategies": (["signal_timing"] if center_tls_id else [])
            + ["entrance_metering", "reroute", "incident_closure"],
            "subnetworkStats": {
                "nodeCount": len(subnetwork.get("nodes") or []),
                "roadCount": len(subnetwork.get("roads") or []),
                "compiledEdgeCount": len([e for e in net.getEdges() if not e.isSpecial()]),
                "signalizedJunctions": len(tls_ids),
                "plannedTrips": planned_trips,
            },
            "signalBars": [[b["x1"], b["y1"], b["x2"], b["y2"]] for b in signal_bars],
            "signalMeta": signal_meta,
            "signalConfigs": signal_configs,
            "autoGuessSignals": auto_guess,
            "guessedSignalCount": sum(c["enabled"] and c["source"] == "auto_guessed" for c in signal_configs),
            "signalPlan": baseline_signal_plan,
            "candidateSignalPlan": candidate_signal_plan,
            "abstreetLiveReady": True,
            "coupling": coupling,
            "criticalMoment": {
                "tSec": float(round(relative_time, 1)),
                "simulationTime": float(simulation_time),
                "baselineQueue": float(base_queue),
                "candidateQueue": float(cand_queue),
                "label": (f"t=+{int(round(relative_time))}s 排队分水岭"
                          f"（原状态 {base_queue:.0f} 辆 vs 新方案 {cand_queue:.0f} 辆）"),
            },
            "comparison": {
                "baseline": baseline_summary,
                "candidate": candidate_summary,
                "baselineSamples": baseline_samples,
                "candidateSamples": candidate_samples,
                "startTime": start_time,
                "duration": duration,
                "selected": selected_candidate,
                "message": f"SUMO {hops}跳局部子网已完成双轮 {duration} 秒验证（计算耗时 {(elapsed_ms / 1000.0):.2f} 秒）。",
            },
            "playback": {
                "durationSeconds": duration,
                "frameStepSeconds": frame_step,
                "baselineFrames": baseline_frames,
                "candidateFrames": candidate_frames,
            },
        }


def main() -> None:
    raw = sys.stdin.read()
    if not raw.strip():
        print(json.dumps({"ok": False, "error": "缺少输入参数"}, ensure_ascii=False))
        sys.exit(1)
    try:
        payload = json.loads(raw)
        result = solve(payload)
        print(json.dumps(result, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
