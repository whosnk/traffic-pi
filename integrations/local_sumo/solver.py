from __future__ import annotations

import json
import math
import os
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


def _build_local_network(subnetwork: dict[str, Any], workdir: Path) -> tuple[Path, dict[str, dict[str, Any]]]:
    nodes = subnetwork.get("nodes") or []
    roads = subnetwork.get("roads") or []
    if not nodes or not roads:
        raise ValueError("局部子网缺少节点或道路数据")

    nod_path = workdir / "local.nod.xml"
    edg_path = workdir / "local.edg.xml"
    net_path = workdir / "local.net.xml"

    nod_root = ET.Element("nodes")
    node_coords: dict[int, tuple[float, float]] = {}
    for node in nodes:
        nid = int(node["id"])
        x, y = float(node["x"]), float(node["y"])
        node_coords[nid] = (x, y)
        is_sig = bool(node.get("signalized")) and not bool(node.get("boundary"))
        ET.SubElement(
            nod_root,
            "node",
            id=f"n_{nid}",
            x=f"{x:.2f}",
            y=f"{-y:.2f}",
            type="traffic_light" if is_sig else "priority",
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
    return net_path, edge_meta


def _find_routes(
    net: sumolib.net.Net,
    edge_meta: dict[str, dict[str, Any]],
    center_node_id: str,
    target_edge_id: str | None,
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
    entries = [eid for eid in valid_ids if in_deg[eid] == 0]
    if not entries:
        entries = list(valid_ids)
    # Also ensure upstream/target edges are represented so demand actually reaches the center
    if target_edge_id and target_edge_id in valid_ids and target_edge_id not in entries:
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

    if not routes and valid_edges:
        for edge in valid_edges[:6]:
            routes.append(([edge.getID()], 120.0))
    return routes


def _write_routes(
    routes: list[tuple[list[str], float]],
    edge_meta: dict[str, dict[str, Any]],
    target_edge_id: str | None,
    duration: int,
    workdir: Path,
) -> tuple[Path, int]:
    rou_path = workdir / "local.rou.xml"
    root = ET.Element("routes")
    ET.SubElement(
        root,
        "vType",
        id="car",
        accel="2.6",
        decel="4.5",
        sigma="0.35",
        length="4.5",
        minGap="2.2",
        maxSpeed="16.7",
    )

    # Normalize total hourly demand to realistic observable local subnetwork flow (350..1600 veh/h)
    raw_total = sum(w for _, w in routes) or 1.0
    observed_pressure = sum(m["queue"] * 22 + m["active"] * 10 for m in edge_meta.values())
    total_vph = max(480.0, min(1800.0, 520.0 + observed_pressure))

    planned_trips = 0
    # Seed initial queued vehicles near t=0..15s on routes touching target so congestion is visible immediately
    seed_trips: list[tuple[float, str, list[str]]] = []
    target_routes = [r for r, _ in routes if target_edge_id and target_edge_id in r] or [r for r, _ in routes[:2]]
    initial_q = edge_meta[target_edge_id]["queue"] if target_edge_id and target_edge_id in edge_meta else 8
    seed_count = max(6, min(28, int(initial_q * 0.8) + 6))
    for i in range(seed_count):
        path = target_routes[i % len(target_routes)]
        depart = round(i * 0.85, 2)
        seed_trips.append((depart, f"seed_{i}", path))

    for idx, (path, weight) in enumerate(routes):
        vph = max(30.0, min(650.0, total_vph * (weight / raw_total)))
        interval = 3600.0 / vph
        t = (idx % 5) * 0.6 + 1.0
        n = 0
        while t < duration - 5:
            seed_trips.append((round(t, 2), f"flow_{idx}_{n}", path))
            t += interval
            n += 1

    seed_trips.sort(key=lambda item: (item[0], item[1]))
    for depart, vid, path in seed_trips:
        veh = ET.SubElement(
            root,
            "vehicle",
            id=vid,
            type="car",
            depart=f"{depart:.2f}",
            departLane="best",
            departSpeed="max",
        )
        ET.SubElement(veh, "route", edges=" ".join(path))
        planned_trips += 1

    ET.ElementTree(root).write(rou_path, encoding="utf-8", xml_declaration=True)
    return rou_path, planned_trips


def _extract_signal_bars(net: sumolib.net.Net) -> tuple[list[dict[str, Any]], list[tuple[str, int]]]:
    bars: list[dict[str, Any]] = []
    link_index_map: list[tuple[str, int]] = []
    for tls in net.getTrafficLights():
        tls_id = tls.getID()
        seen_lanes: set[str] = set()
        for conn in tls.getConnections():
            in_lane = conn[0]
            link_idx = int(conn[2])
            lane_id = in_lane.getID()
            if lane_id in seen_lanes:
                continue
            seen_lanes.add(lane_id)
            shape = in_lane.getShape()
            if len(shape) < 2:
                continue
            x2, y2 = shape[-1]
            x1, y1 = shape[-2]
            dx, dy = x2 - x1, y2 - y1
            length = math.hypot(dx, dy) or 1.0
            nx, ny = -dy / length, dx / length
            half_w = 1.5
            # Convert back to A/B Street coordinates (y flipped)
            bars.append(
                {
                    "x1": round(x2 + nx * half_w, 2),
                    "y1": round(-(y2 + ny * half_w), 2),
                    "x2": round(x2 - nx * half_w, 2),
                    "y2": round(-(y2 - ny * half_w), 2),
                    "tlsId": tls_id,
                    "linkIndex": link_idx,
                }
            )
            link_index_map.append((tls_id, link_idx))
    return bars, link_index_map


def _optimize_tls_logic(
    tls_id: str,
    target_edge_id: str | None,
) -> tuple[Any | None, str]:
    logics = libsumo.trafficlight.getAllProgramLogics(tls_id)
    if not logics:
        return None, ""
    base = logics[0]
    controlled = libsumo.trafficlight.getControlledLinks(tls_id)
    target_indices: set[int] = set()
    if target_edge_id:
        for idx, links in enumerate(controlled):
            for link in links:
                if link and str(link[0]).startswith(target_edge_id + "_"):
                    target_indices.add(idx)

    phases = list(base.phases)
    if len(phases) < 2:
        return None, ""

    green_phases = [
        i
        for i, ph in enumerate(phases)
        if ("G" in ph.state or "g" in ph.state) and "y" not in ph.state and "Y" not in ph.state
    ]
    if len(green_phases) < 2:
        return None, ""

    target_greens = [
        i
        for i in green_phases
        if any(idx < len(phases[i].state) and phases[i].state[idx] in ("G", "g") for idx in target_indices)
    ]
    if not target_greens:
        target_greens = [green_phases[0]]
    donor_greens = [i for i in green_phases if i not in target_greens]
    if not donor_greens:
        return None, ""

    delta = 8.0
    durations = [float(ph.duration) for ph in phases]
    reclaimed = 0.0
    for di in donor_greens:
        spare = max(0.0, durations[di] - 10.0)
        take = min(spare, (delta - reclaimed) / max(1, len(donor_greens)))
        if take > 0:
            durations[di] -= take
            reclaimed += take
    # Second pass if still short
    for di in donor_greens:
        if reclaimed >= delta - 0.01:
            break
        spare = max(0.0, durations[di] - 10.0)
        take = min(spare, delta - reclaimed)
        durations[di] -= take
        reclaimed += take

    if reclaimed < 2.0:
        return None, ""

    per_target = reclaimed / len(target_greens)
    for ti in target_greens:
        durations[ti] += per_target

    new_phases = [
        libsumo.trafficlight.Phase(durations[i], ph.state, ph.minDur, ph.maxDur)
        for i, ph in enumerate(phases)
    ]
    new_logic = libsumo.trafficlight.Logic(
        base.programID,
        base.type,
        base.currentPhaseIndex,
        new_phases,
    )
    desc = f"目标方向绿灯相位增加 {reclaimed:.0f} 秒（总周期保持不变，非目标绿灯相位等量微调且不低于 10 秒）"
    return new_logic, desc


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
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str]:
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
        "120",
        "--step-length",
        "1.0",
    ]
    libsumo.start(sumo_args)
    strategy_note = ""
    try:
        if apply_strategy == "signal_timing" and center_tls_id:
            opt_logic, desc = _optimize_tls_logic(center_tls_id, target_edge_id)
            if opt_logic is not None:
                libsumo.trafficlight.setProgramLogic(center_tls_id, opt_logic)
                strategy_note = desc

        samples: list[dict[str, Any]] = []
        frames: list[dict[str, Any]] = []
        passed_counts: dict[str, int] = defaultdict(int)
        prev_edge_vehicles: dict[str, set[str]] = defaultdict(set)
        metered_vehicles: set[str] = set()
        # Metering state (80%/60% occupancy hysteresis)
        metering_protection = False
        last_admit_t = -999.0
        metering_interval = 2.8

        all_road_edges: dict[int, list[str]] = defaultdict(list)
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
                "currentStage": (
                    int(libsumo.trafficlight.getPhase(center_tls_id))
                    if center_tls_id and center_tls_id in libsumo.trafficlight.getIDList()
                    else None
                ),
            }

        def capture_frame(t_sec: int) -> dict[str, Any]:
            vehicles = []
            for vid in libsumo.vehicle.getIDList():
                sx, sy = libsumo.vehicle.getPosition(vid)
                angle = libsumo.vehicle.getAngle(vid)
                speed = libsumo.vehicle.getSpeed(vid)
                role = "metered" if vid in metered_vehicles else "normal"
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
                    lane_len = max(1.0, float(libsumo.lane.getLength(lane_id)))
                    lane_pos = float(libsumo.vehicle.getLanePosition(vid))
                    frac = max(0.0, min(1.0, lane_pos / lane_len))
                # Convert SUMO (sx, sy, compass) -> A/B Street (x, -sy, angle - 90)
                vehicles.append(
                    [
                        round(float(sx), 2),
                        round(float(-sy), 2),
                        round(float(angle - 90.0), 1),
                        round(float(speed), 2),
                        role,
                        rid_num,
                        dir_code,
                        lane_idx,
                        round(frac, 4),
                    ]
                )

            tls_cache: dict[str, str] = {}
            sig_chars = []
            for tls_id, link_idx in signal_link_map:
                if tls_id not in tls_cache:
                    tls_cache[tls_id] = libsumo.trafficlight.getRedYellowGreenState(tls_id)
                st = tls_cache[tls_id]
                sig_chars.append(st[link_idx] if link_idx < len(st) else "r")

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
            }

        samples.append(capture_sample(0))
        frames.append(capture_frame(0))

        for step in range(1, duration + 1):
            if apply_strategy == "entrance_metering" and metering_edge_id:
                occ = libsumo.edge.getLastStepOccupancy(metering_edge_id)
                if occ >= 0.80:
                    metering_protection = True
                elif occ <= 0.60:
                    metering_protection = False

                vids = list(libsumo.edge.getLastStepVehicleIDs(metering_edge_id))
                # Sort by position descending (closest to downstream intersection first)
                vids_pos = sorted(
                    ((libsumo.vehicle.getLanePosition(v), v) for v in vids),
                    reverse=True,
                )
                edge_len = libsumo.lane.getLength(f"{metering_edge_id}_0")
                for pos, vid in vids_pos:
                    if not metering_protection and pos > max(5.0, edge_len - 18.0):
                        if step - last_admit_t < metering_interval:
                            libsumo.vehicle.setSpeed(vid, 0.0)
                            metered_vehicles.add(vid)
                        else:
                            libsumo.vehicle.setSpeed(vid, -1.0)
                            last_admit_t = float(step)
                    else:
                        libsumo.vehicle.setSpeed(vid, -1.0)
                if not strategy_note:
                    strategy_note = f"上游入口 {metering_edge_id} 实施 {metering_interval:.1f} 秒计量放行（含 80%/60% 占用保护）"

            libsumo.simulationStep()

            # Track departures from monitored edges
            for item in monitored_roads:
                for eid in item["edgeIds"]:
                    curr_set = set(libsumo.edge.getLastStepVehicleIDs(eid))
                    left = prev_edge_vehicles[eid] - curr_set
                    if left:
                        passed_counts[eid] += len(left)
                    prev_edge_vehicles[eid] = curr_set

            if step % sample_step == 0 or step == duration:
                samples.append(capture_sample(step))
            if step % frame_step == 0 or step == duration:
                frames.append(capture_frame(step))

        return samples, frames, strategy_note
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
    duration = max(60, min(600, int(payload.get("durationSeconds") or 300)))
    sample_step = max(5, min(30, int(payload.get("sampleStepSeconds") or 5)))
    frame_step = max(1, min(5, int(payload.get("frameStepSeconds") or 1)))
    seed = int(payload.get("seed") or subnetwork.get("randomSeed") or 42)
    requested_strategy = str(payload.get("strategy") or "auto")
    start_time = float(subnetwork.get("simulationTime") or 28800.0)
    center_i = int(subnetwork["centerIntersectionId"])
    target_road_id = subnetwork.get("targetRoadId")
    target_road_id = int(target_road_id) if target_road_id is not None else None

    with tempfile.TemporaryDirectory(prefix="traffic-pi-sumo-") as tmp:
        workdir = Path(tmp)
        net_path, edge_meta = _build_local_network(subnetwork, workdir)
        net = sumolib.net.readNet(str(net_path), withPrograms=True)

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

        routes = _find_routes(net, edge_meta, center_node_id, target_edge_id)
        rou_path, planned_trips = _write_routes(routes, edge_meta, target_edge_id, duration, workdir)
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
        if requested_strategy == "signal_timing" and center_tls_id:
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

        baseline_samples, baseline_frames, _ = _run_sumo_round(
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
        )

        candidate_samples, candidate_frames, strategy_note = _run_sumo_round(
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
            apply_strategy=active_strategy,
            center_tls_id=center_tls_id,
            target_edge_id=target_edge_id,
            metering_edge_id=metering_edge_id,
        )

        baseline_summary = _summarize(baseline_samples)
        candidate_summary = _summarize(candidate_samples)
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)

        strategy_title = (
            "SUMO 2跳局部信号优化（+8s目标绿灯）"
            if active_strategy == "signal_timing"
            else "SUMO 2跳局部入口控流（2.8s计量）"
        )
        selected_candidate = {
            "id": f"local-sumo-{active_strategy}",
            "title": strategy_title,
            "kind": active_strategy,
            "intersectionId": center_i,
            "durations": [],
            "reason": strategy_note or strategy_title,
            "impact": "基于 A/B Street 导出的 2 跳局部路网在 libsumo 中完成同起点双轮验证；边界之外路网未仿真。",
        }

        return {
            "ok": True,
            "engine": "sumo-libsumo",
            "elapsedMs": elapsed_ms,
            "hops": int(subnetwork.get("hops") or 2),
            "centerIntersectionId": center_i,
            "targetRoadId": target_road_id,
            "targetRoadName": subnetwork.get("targetRoadName") or f"道路 {target_road_id}",
            "subnetworkRoadIds": subnetwork.get("subnetworkRoadIds") or [],
            "strategy": active_strategy,
            "strategyTitle": strategy_title,
            "strategyDescription": strategy_note or strategy_title,
            "availableStrategies": (
                ["signal_timing", "entrance_metering"] if center_tls_id else ["entrance_metering"]
            ),
            "subnetworkStats": {
                "nodeCount": len(subnetwork.get("nodes") or []),
                "roadCount": len(subnetwork.get("roads") or []),
                "compiledEdgeCount": len([e for e in net.getEdges() if not e.isSpecial()]),
                "signalizedJunctions": len(tls_ids),
                "plannedTrips": planned_trips,
            },
            "signalBars": [[b["x1"], b["y1"], b["x2"], b["y2"]] for b in signal_bars],
            "comparison": {
                "baseline": baseline_summary,
                "candidate": candidate_summary,
                "baselineSamples": baseline_samples,
                "candidateSamples": candidate_samples,
                "startTime": start_time,
                "duration": duration,
                "selected": selected_candidate,
                "message": f"SUMO 2跳局部子网已完成双轮 {duration} 秒验证（计算耗时 {(elapsed_ms / 1000.0):.2f} 秒）。",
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
