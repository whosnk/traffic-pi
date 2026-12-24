from __future__ import annotations

import json
import math
import os
import random
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import libsumo
import sumolib


def emit(payload: dict[str, Any]) -> None:
    print(json.dumps(payload, separators=(",", ":"), allow_nan=False, ensure_ascii=False), flush=True)


def find_sumo_tool(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    sumo_home = os.environ.get("SUMO_HOME")
    if sumo_home:
        for ext in ("", ".exe"):
            cand = Path(sumo_home) / "bin" / f"{name}{ext}"
            if cand.exists():
                return str(cand)
    # Fallback next to python executable (pip eclipse-sumo installs sumo/bin inside site-packages)
    try:
        import sumo  # type: ignore

        sumo_dir = Path(sumo.__file__).resolve().parent / "bin"
        for ext in ("", ".exe"):
            cand = sumo_dir / f"{name}{ext}"
            if cand.exists():
                return str(cand)
    except Exception:
        pass
    return name


def ensure_builtin_arterial_grid(cache_dir: Path) -> tuple[Path, Path]:
    """Generate a reproducible 2x2 signalized urban arterial network + peak demand if missing."""
    scenario_dir = cache_dir / "arterial-grid"
    scenario_dir.mkdir(parents=True, exist_ok=True)
    net_file = scenario_dir / "arterial.net.xml"
    rou_file = scenario_dir / "arterial.rou.xml"

    if not net_file.exists():
        netgen = find_sumo_tool("netgenerate")
        cmd = [
            netgen,
            "--grid",
            "--grid.x-number=3",
            "--grid.y-number=2",
            "--grid.x-length=260",
            "--grid.y-length=220",
            "--default.lanenumber=2",
            "--default.speed=13.89",
            "--default-junction-type=traffic_light",
            "--tls.cycle.time=90",
            "--output-file",
            str(net_file),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode != 0 or not net_file.exists():
            raise RuntimeError(f"netgenerate failed: {res.stderr.strip() or res.stdout.strip()}")

    if not rou_file.exists():
        net = sumolib.net.readNet(str(net_file))
        edges = [e for e in net.getEdges() if not e.getID().startswith(":")]
        # Find pairs of edges with valid shortest paths for realistic crossing flows
        od_pairs: list[tuple[str, str, list[str]]] = []
        for src in edges:
            for dst in edges:
                if src.getID() == dst.getID():
                    continue
                path, cost = net.getShortestPath(src, dst)
                if path and len(path) >= 3 and math.isfinite(cost):
                    od_pairs.append((src.getID(), dst.getID(), [e.getID() for e in path]))
        rng = random.Random(42)
        rng.shuffle(od_pairs)
        selected = od_pairs[:16] if len(od_pairs) > 16 else od_pairs

        lines = [
            '<?xml version="1.0" encoding="UTF-8"?>',
            "<routes>",
            '  <vType id="car" accel="2.4" decel="4.5" sigma="0.5" length="4.8" minGap="2.2" maxSpeed="13.89" color="0.22,0.51,0.96"/>',
            '  <vType id="bus" accel="1.4" decel="3.5" sigma="0.4" length="11.5" minGap="3.0" maxSpeed="11.11" color="0.96,0.62,0.04"/>',
        ]
        trips: list[tuple[float, str, str, list[str]]] = []
        vid = 0
        for idx, (_s, _d, route_edges) in enumerate(selected):
            # Peak wave between t=0..900s (heavier on first 6 corridors to create realistic queues)
            count = 26 if idx < 6 else 14
            for k in range(count):
                depart = round(rng.uniform(0, 720), 1)
                vtype = "bus" if (k % 11 == 0) else "car"
                trips.append((depart, f"veh_{vid}", vtype, route_edges))
                vid += 1
        trips.sort(key=lambda item: item[0])
        for depart, veh_id, vtype, route_edges in trips:
            edges_str = " ".join(route_edges)
            lines.append(
                f'  <vehicle id="{veh_id}" type="{vtype}" depart="{depart:.1f}" departLane="best" departSpeed="max">'
                f'<route edges="{edges_str}"/></vehicle>'
            )
        lines.append("</routes>")
        rou_file.write_text("\n".join(lines), encoding="utf-8")

    return net_file, rou_file


def ensure_highway_routes(net_file: Path, cache_dir: Path) -> Path:
    scenario_dir = cache_dir / "xinlian-highway"
    scenario_dir.mkdir(parents=True, exist_ok=True)
    rou_file = scenario_dir / "xinlian.rou.xml"
    if rou_file.exists():
        return rou_file

    net = sumolib.net.readNet(str(net_file))
    edges = [e for e in net.getEdges() if not e.getID().startswith(":")]
    entries = [e for e in edges if len(e.getIncoming()) == 0] or edges[:8]
    exits = [e for e in edges if len(e.getOutgoing()) == 0] or edges[-8:]
    corridors: list[list[str]] = []
    for src in entries[:12]:
        for dst in exits[:12]:
            if src.getID() == dst.getID():
                continue
            path, cost = net.getShortestPath(src, dst)
            if path and len(path) >= 2 and math.isfinite(cost):
                corridors.append([e.getID() for e in path])
                if len(corridors) >= 12:
                    break
        if len(corridors) >= 12:
            break

    rng = random.Random(42)
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<routes>",
        '  <vType id="car" accel="2.6" decel="4.5" sigma="0.5" length="4.8" minGap="2.5" maxSpeed="27.78" color="0.22,0.51,0.96"/>',
        '  <vType id="truck" accel="1.2" decel="3.5" sigma="0.4" length="12.0" minGap="3.5" maxSpeed="22.22" color="0.96,0.62,0.04"/>',
    ]
    trips: list[tuple[float, str, str, list[str]]] = []
    vid = 0
    for route_edges in corridors:
        for k in range(18):
            depart = round(rng.uniform(0, 600), 1)
            vtype = "truck" if (k % 6 == 0) else "car"
            trips.append((depart, f"hw_{vid}", vtype, route_edges))
            vid += 1
    trips.sort(key=lambda item: item[0])
    for depart, veh_id, vtype, route_edges in trips:
        lines.append(
            f'  <vehicle id="{veh_id}" type="{vtype}" depart="{depart:.1f}" departLane="best" departSpeed="max">'
            f'<route edges="{" ".join(route_edges)}"/></vehicle>'
        )
    lines.append("</routes>")
    rou_file.write_text("\n".join(lines), encoding="utf-8")
    return rou_file


class SumoCoreEngine:
    def __init__(self, cache_dir: Path) -> None:
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.temp_dir = Path(tempfile.mkdtemp(prefix="sumo-core-"))
        self.loaded = False
        self.scenario_id: str | None = None
        self.scenario_name: str | None = None
        self.net_file: Path | None = None
        self.route_file: Path | None = None
        self.net: Any = None
        self.has_geo: bool = False
        self.origin_lng: float = 106.565
        self.origin_lat: float = 29.556
        self.snapshots: dict[str, Path] = {}
        self.seed: int = 42

    def close_sim(self) -> None:
        if self.loaded:
            try:
                libsumo.close()
            except Exception:
                pass
            self.loaded = False

    def cleanup(self) -> None:
        self.close_sim()
        shutil.rmtree(self.temp_dir, ignore_errors=True)

    def xy_to_lnglat(self, x: float, y: float) -> tuple[float, float]:
        if self.has_geo and self.net is not None:
            try:
                lon, lat = self.net.convertXY2LonLat(x, y)
                if math.isfinite(lon) and math.isfinite(lat) and -180 <= lon <= 180 and -90 <= lat <= 90:
                    return (round(float(lon), 6), round(float(lat), 6))
            except Exception:
                pass
        # Synthetic Cartesian fallback anchored near Chongqing Yuzhong for map display
        lat = self.origin_lat + (y / 110574.0)
        lng = self.origin_lng + (x / (111320.0 * math.cos(math.radians(self.origin_lat))))
        return (round(lng, 6), round(lat, 6))

    def _start_libsumo(self, net_file: Path, route_file: Path, seed: int = 42) -> None:
        self.close_sim()
        args = [
            "sumo",
            "-n",
            str(net_file),
            "-r",
            str(route_file),
            "--seed",
            str(seed),
            "--step-length",
            "1.0",
            "--no-warnings",
            "true",
            "--no-step-log",
            "true",
            "--time-to-teleport",
            "300",
        ]
        libsumo.start(args)
        self.loaded = True
        self.seed = seed

    def load_scenario(self, req: dict[str, Any]) -> dict[str, Any]:
        scenario_id = str(req.get("scenarioId") or "arterial-grid")
        seed = int(req.get("seed") or 42)
        warmup = max(0, min(600, int(req.get("warmupSteps") or 60)))

        if scenario_id == "arterial-grid":
            net_file, rou_file = ensure_builtin_arterial_grid(self.cache_dir)
            scenario_name = "城市信控干道示范场景（纯 SUMO）"
        elif scenario_id == "xinlian-highway":
            net_file = Path(req["netFile"]).resolve()
            if not net_file.exists():
                raise FileNotFoundError(f"找不到路网文件: {net_file}")
            rou_file = ensure_highway_routes(net_file, self.cache_dir)
            scenario_name = "新联高速示范场景（纯 SUMO）"
        else:
            net_file = Path(req["netFile"]).resolve()
            rou_file = Path(req["routeFile"]).resolve()
            if not net_file.exists():
                raise FileNotFoundError(f"找不到路网文件: {net_file}")
            if not rou_file.exists():
                raise FileNotFoundError(f"找不到需求文件: {rou_file}")
            scenario_name = str(req.get("name") or scenario_id)

        self.net = sumolib.net.readNet(str(net_file))
        self.has_geo = bool(self.net.hasGeoProj())
        self.net_file = net_file
        self.route_file = rou_file
        self.scenario_id = scenario_id
        self.scenario_name = scenario_name
        self.snapshots.clear()

        self._start_libsumo(net_file, rou_file, seed=seed)
        if warmup > 0:
            for _ in range(warmup):
                libsumo.simulationStep()

        context_layers: dict[str, Any] = {}
        for key, field in (("water", "waterFile"), ("parks", "parksFile"), ("buildings", "buildingsFile")):
            p_str = req.get(field)
            if p_str and Path(p_str).exists():
                try:
                    context_layers[key] = json.loads(Path(p_str).read_text(encoding="utf-8"))
                except Exception:
                    pass

        return {
            "ok": True,
            "scenarioId": self.scenario_id,
            "scenarioName": self.scenario_name,
            "seed": self.seed,
            "hasGeoProj": self.has_geo,
            "networkSummary": self._network_summary(),
            "networkGeometry": self._network_geometry(),
            "contextLayers": context_layers,
            "signals": self.list_signals(),
            "frame": self.capture_frame(),
        }

    def _network_geometry(self) -> dict[str, Any]:
        assert self.net is not None
        edge_features = []
        lanes_out = []
        dividers_out = []
        junctions_out = []

        for edge in self.net.getEdges():
            eid = edge.getID()
            if eid.startswith(":"):
                continue
            shape = edge.getShape()
            if not shape or len(shape) < 2:
                continue
            coords = [list(self.xy_to_lnglat(x, y)) for (x, y) in shape]
            lanes = edge.getLanes()
            lane_count = len(lanes)
            spd_kph = round(edge.getSpeed() * 3.6, 1)
            etype = edge.getType() or ""
            if "motorway" in etype or "trunk" in etype or spd_kph >= 65:
                road_class = "express"
            elif "primary" in etype or lane_count >= 3 or spd_kph >= 50:
                road_class = "arterial"
            elif "secondary" in etype or lane_count >= 2:
                road_class = "secondary"
            else:
                road_class = "local"

            total_width = round(sum(float(l.getWidth() or 3.2) for l in lanes), 2)
            edge_features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "edgeId": eid,
                        "name": edge.getName() or "",
                        "lanes": lane_count,
                        "widthM": total_width,
                        "speedKph": spd_kph,
                        "roadClass": road_class,
                    },
                    "geometry": {"type": "LineString", "coordinates": coords},
                }
            )

            lane_shapes_geo: list[list[list[float]]] = []
            for lane in lanes:
                lshape = lane.getShape()
                if not lshape or len(lshape) < 2:
                    continue
                lcoords = [list(self.xy_to_lnglat(x, y)) for (x, y) in lshape]
                lane_shapes_geo.append(lcoords)
                lanes_out.append(
                    {
                        "edgeId": eid,
                        "laneId": lane.getID(),
                        "width": round(float(lane.getWidth() or 3.2), 2),
                        "roadClass": road_class,
                        "path": lcoords,
                    }
                )

            # Compute exact midpoint divider lines between adjacent lanes on the same edge
            for i in range(len(lane_shapes_geo) - 1):
                a = lane_shapes_geo[i]
                b = lane_shapes_geo[i + 1]
                if len(a) == len(b):
                    mid = [
                        [round((a[k][0] + b[k][0]) / 2, 6), round((a[k][1] + b[k][1]) / 2, 6)]
                        for k in range(len(a))
                    ]
                    dividers_out.append(mid)

        for node in self.net.getNodes():
            nshape = node.getShape()
            if not nshape or len(nshape) < 3:
                continue
            poly = [list(self.xy_to_lnglat(x, y)) for (x, y) in nshape]
            if poly[0] != poly[-1]:
                poly.append(poly[0])
            junctions_out.append(poly)

        signal_points = []
        for tls_id in libsumo.trafficlight.getIDList():
            try:
                node = self.net.getNode(tls_id)
                x, y = node.getCoord()
                lng, lat = self.xy_to_lnglat(x, y)
                signal_points.append({"tlsId": tls_id, "lng": lng, "lat": lat})
            except Exception:
                pass

        return {
            "edges": {"type": "FeatureCollection", "features": edge_features},
            "lanes": lanes_out,
            "dividers": dividers_out,
            "junctions": junctions_out,
            "signalPoints": signal_points,
        }

    def _network_summary(self) -> dict[str, Any]:
        assert self.net is not None
        edges = [e for e in self.net.getEdges() if not e.getID().startswith(":")]
        tls_ids = list(libsumo.trafficlight.getIDList())
        xmin, ymin, xmax, ymax = self.net.getBoundary()
        sw = self.xy_to_lnglat(xmin, ymin)
        ne = self.xy_to_lnglat(xmax, ymax)
        center = [round((sw[0] + ne[0]) / 2, 6), round((sw[1] + ne[1]) / 2, 6)]
        return {
            "edgeCount": len(edges),
            "junctionCount": len(self.net.getNodes()),
            "signalCount": len(tls_ids),
            "center": center,
            "bounds": [sw, ne],
        }

    def capture_frame(self, bbox: list[float] | None = None) -> dict[str, Any]:
        if not self.loaded:
            raise RuntimeError("尚未加载任何 SUMO 场景，请先调用 load_scenario。")
        t = float(libsumo.simulation.getTime())
        veh_ids = list(libsumo.vehicle.getIDList())
        vehicles = []
        total_speed = 0.0
        halting = 0
        has_bbox = isinstance(bbox, list) and len(bbox) == 4
        min_lng, min_lat, max_lng, max_lat = (bbox[0], bbox[1], bbox[2], bbox[3]) if has_bbox else (0.0, 0.0, 0.0, 0.0)
        for vid in veh_ids:
            spd = float(libsumo.vehicle.getSpeed(vid))
            total_speed += spd
            if spd < 0.5:
                halting += 1
            if len(vehicles) >= 2000:
                continue
            x, y = libsumo.vehicle.getPosition(vid)
            lng, lat = self.xy_to_lnglat(x, y)
            if has_bbox and not (min_lng <= lng <= max_lng and min_lat <= lat <= max_lat):
                continue
            ang = float(libsumo.vehicle.getAngle(vid))
            vtype = libsumo.vehicle.getTypeID(vid)
            vehicles.append([vid, lng, lat, round(ang, 1), round(spd * 3.6, 1), vtype])

        congested_edges: list[str] = []
        slow_edges: list[str] = []
        for eid in libsumo.edge.getIDList():
            if eid.startswith(":"):
                continue
            q = int(libsumo.edge.getLastStepHaltingNumber(eid))
            if q >= 4:
                congested_edges.append(eid)
            elif q >= 2:
                slow_edges.append(eid)

        tls_states = {
            tls_id: {
                "phase": int(libsumo.trafficlight.getPhase(tls_id)),
                "state": str(libsumo.trafficlight.getRedYellowGreenState(tls_id)),
            }
            for tls_id in libsumo.trafficlight.getIDList()[:120]
        }
        mean_kph = round((total_speed / len(veh_ids)) * 3.6, 1) if veh_ids else 0.0
        return {
            "t": round(t, 1),
            "vehicleCount": len(veh_ids),
            "haltingCount": halting,
            "meanSpeedKph": mean_kph,
            "vehicles": vehicles,
            "congestedEdges": congested_edges,
            "slowEdges": slow_edges,
            "tlsStates": tls_states,
        }

    def step(self, steps: int = 10, bbox: list[float] | None = None) -> dict[str, Any]:
        if not self.loaded:
            raise RuntimeError("尚未加载任何 SUMO 场景。")
        n = max(1, min(600, int(steps)))
        for _ in range(n):
            libsumo.simulationStep()
        return {"ok": True, "frame": self.capture_frame(bbox=bbox)}

    def save_snapshot(self, name: str = "baseline") -> dict[str, Any]:
        if not self.loaded:
            raise RuntimeError("尚未加载任何 SUMO 场景。")
        safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in name)[:40] or "baseline"
        snap_path = self.temp_dir / f"snap_{safe}.xml"
        libsumo.simulation.saveState(str(snap_path))
        self.snapshots[safe] = snap_path
        return {
            "ok": True,
            "snapshotName": safe,
            "t": round(float(libsumo.simulation.getTime()), 1),
            "snapshots": list(self.snapshots.keys()),
        }

    def load_snapshot(self, name: str = "baseline") -> dict[str, Any]:
        if not self.loaded:
            raise RuntimeError("尚未加载任何 SUMO 场景。")
        if name not in self.snapshots or not self.snapshots[name].exists():
            raise ValueError(f"找不到状态快照 '{name}'，当前可用：{list(self.snapshots.keys())}")
        libsumo.simulation.loadState(str(self.snapshots[name]))
        return {"ok": True, "snapshotName": name, "frame": self.capture_frame()}

    def detect_congestion(self, top_k: int = 5) -> dict[str, Any]:
        if not self.loaded:
            raise RuntimeError("尚未加载任何 SUMO 场景。")
        t = round(float(libsumo.simulation.getTime()), 1)
        edge_ids = [eid for eid in libsumo.edge.getIDList() if not eid.startswith(":")]
        rows = []
        for eid in edge_ids:
            q = int(libsumo.edge.getLastStepHaltingNumber(eid))
            veh = int(libsumo.edge.getLastStepVehicleNumber(eid))
            wait_s = float(libsumo.edge.getWaitingTime(eid))
            speed_kph = float(libsumo.edge.getLastStepMeanSpeed(eid)) * 3.6
            occ = float(libsumo.edge.getLastStepOccupancy(eid))
            if q > 0 or wait_s > 5.0:
                severity = "congested" if (q >= 4 or occ >= 35.0) else "light_queue"
                rows.append(
                    {
                        "edgeId": eid,
                        "haltingVehicles": q,
                        "vehicleCount": veh,
                        "waitingTimeSec": round(wait_s, 1),
                        "meanSpeedKph": round(speed_kph, 1),
                        "occupancyPct": round(occ, 1),
                        "severity": severity,
                    }
                )
        rows.sort(key=lambda r: (r["haltingVehicles"], r["waitingTimeSec"]), reverse=True)
        top_rows = rows[: max(1, min(20, int(top_k)))]
        return {
            "ok": True,
            "engine": "libsumo",
            "scenarioId": self.scenario_id,
            "simulationTime": t,
            "scannedEdges": len(edge_ids),
            "congestedCount": sum(1 for r in rows if r["severity"] == "congested"),
            "lightQueueCount": sum(1 for r in rows if r["severity"] == "light_queue"),
            "topEdges": top_rows,
        }

    def list_signals(self) -> list[dict[str, Any]]:
        if not self.loaded:
            return []
        result = []
        for tls_id in libsumo.trafficlight.getIDList():
            logics = libsumo.trafficlight.getAllProgramLogics(tls_id)
            if not logics:
                continue
            logic = logics[0]
            phases = [
                {
                    "index": idx,
                    "duration": float(ph.duration),
                    "state": str(ph.state),
                    "minDur": float(ph.minDur),
                    "maxDur": float(ph.maxDur),
                }
                for idx, ph in enumerate(logic.phases)
            ]
            cycle = sum(p["duration"] for p in phases)
            result.append(
                {
                    "tlsId": tls_id,
                    "programId": str(logic.programID),
                    "currentPhase": int(libsumo.trafficlight.getPhase(tls_id)),
                    "cycleLength": round(cycle, 1),
                    "phases": phases,
                }
            )
        return result

    def get_signal_plan(self, tls_id: str | None = None) -> dict[str, Any]:
        if not self.loaded:
            raise RuntimeError("尚未加载任何 SUMO 场景。")
        signals = self.list_signals()
        if tls_id:
            matched = [s for s in signals if s["tlsId"] == tls_id]
            if not matched:
                raise ValueError(f"找不到信号路口 '{tls_id}'，可用路口：{[s['tlsId'] for s in signals]}")
            return {"ok": True, "signal": matched[0]}
        return {"ok": True, "signals": signals}

    def update_signal_plan(self, tls_id: str, phase_durations: list[float]) -> dict[str, Any]:
        if not self.loaded:
            raise RuntimeError("尚未加载任何 SUMO 场景。")
        logics = libsumo.trafficlight.getAllProgramLogics(tls_id)
        if not logics:
            raise ValueError(f"找不到信号路口 '{tls_id}'。")
        logic = logics[0]
        if len(phase_durations) != len(logic.phases):
            raise ValueError(
                f"相位时长数组长度 ({len(phase_durations)}) 必须等于该路口相位数 ({len(logic.phases)})。"
            )
        new_phases = []
        for idx, ph in enumerate(logic.phases):
            dur = max(3.0, min(180.0, float(phase_durations[idx])))
            new_phases.append(libsumo.trafficlight.Phase(dur, ph.state, min(dur, ph.minDur), max(dur, ph.maxDur)))
        new_logic = libsumo.trafficlight.Logic(
            logic.programID,
            logic.type,
            logic.currentPhaseIndex,
            new_phases,
        )
        libsumo.trafficlight.setProgramLogic(tls_id, new_logic)
        return {"ok": True, "updated": self.get_signal_plan(tls_id)["signal"]}

    def _run_horizon_metrics(self, horizon_sec: int) -> dict[str, Any]:
        q_sum = 0.0
        wait_sum = 0.0
        speed_sum = 0.0
        arrived = 0
        edge_ids = [eid for eid in libsumo.edge.getIDList() if not eid.startswith(":")]
        for _ in range(horizon_sec):
            libsumo.simulationStep()
            arrived += int(libsumo.simulation.getArrivedNumber())
            veh_ids = list(libsumo.vehicle.getIDList())
            step_q = sum(int(libsumo.edge.getLastStepHaltingNumber(eid)) for eid in edge_ids)
            step_wait = sum(float(libsumo.edge.getWaitingTime(eid)) for eid in edge_ids)
            step_spd = (
                sum(float(libsumo.vehicle.getSpeed(vid)) for vid in veh_ids) / len(veh_ids) * 3.6
                if veh_ids
                else 0.0
            )
            q_sum += step_q
            wait_sum += step_wait
            speed_sum += step_spd
        return {
            "horizonSec": horizon_sec,
            "meanHaltingVehicles": round(q_sum / horizon_sec, 2),
            "meanTotalWaitingSec": round(wait_sum / horizon_sec, 1),
            "meanSpeedKph": round(speed_sum / horizon_sec, 2),
            "arrivedVehicles": arrived,
        }

    def compare_scenarios(self, req: dict[str, Any]) -> dict[str, Any]:
        if not self.loaded:
            raise RuntimeError("尚未加载任何 SUMO 场景。")
        horizon = max(15, min(300, int(req.get("horizonSec") or 90)))
        tls_id = req.get("tlsId")
        phase_durations = req.get("phaseDurations")
        if not tls_id or not isinstance(phase_durations, list):
            raise ValueError("compare_scenarios 需要提供 tlsId 和 phaseDurations。")

        # Save exact origin state before running paired baseline vs candidate
        snap_name = "__compare_origin"
        self.save_snapshot(snap_name)
        origin_t = round(float(libsumo.simulation.getTime()), 1)
        original_signal = self.get_signal_plan(str(tls_id))["signal"]
        original_durations = [p["duration"] for p in original_signal["phases"]]

        baseline = self._run_horizon_metrics(horizon)

        # Restore exact origin state, apply candidate signal plan, run same horizon
        self.load_snapshot(snap_name)
        self.update_signal_plan(str(tls_id), [float(x) for x in phase_durations])
        candidate = self._run_horizon_metrics(horizon)

        # Restore origin state & original signal plan so live state stays clean
        self.load_snapshot(snap_name)
        self.update_signal_plan(str(tls_id), original_durations)

        queue_delta_pct = (
            round(((candidate["meanHaltingVehicles"] - baseline["meanHaltingVehicles"]) / baseline["meanHaltingVehicles"]) * 100, 1)
            if baseline["meanHaltingVehicles"] > 0
            else 0.0
        )
        wait_delta_pct = (
            round(((candidate["meanTotalWaitingSec"] - baseline["meanTotalWaitingSec"]) / baseline["meanTotalWaitingSec"]) * 100, 1)
            if baseline["meanTotalWaitingSec"] > 0
            else 0.0
        )
        return {
            "ok": True,
            "engine": "libsumo",
            "scenarioId": self.scenario_id,
            "originTime": origin_t,
            "seed": self.seed,
            "tlsId": str(tls_id),
            "baselineDurations": original_durations,
            "candidateDurations": [float(x) for x in phase_durations],
            "baseline": baseline,
            "candidate": candidate,
            "deltas": {
                "meanHaltingDeltaPct": queue_delta_pct,
                "meanWaitingDeltaPct": wait_delta_pct,
                "arrivedDelta": candidate["arrivedVehicles"] - baseline["arrivedVehicles"],
            },
        }

    def apply_stagger_scenario(self, req: dict[str, Any]) -> dict[str, Any]:
        """Run paired-seed baseline vs staggered-departure SUMO demand experiment."""
        if not self.loaded or not self.net_file or not self.route_file:
            self.load_scenario({"scenarioId": req.get("scenarioId") or "arterial-grid", "warmupSteps": 0})
        assert self.net_file is not None and self.route_file is not None

        pct = max(0.0, min(60.0, float(req.get("participationRatePct") if req.get("participationRatePct") is not None else 20.0)))
        shift_min = max(1.0, min(60.0, float(req.get("shiftMinutes") or 15.0)))
        horizon = max(120, min(900, int(req.get("horizonSec") or 420)))
        seed = int(req.get("seed") or self.seed or 42)

        # Build staggered route file from current route_file
        tree = ET.parse(str(self.route_file))
        root = tree.getroot()
        vehicles = root.findall("vehicle")
        rng = random.Random(seed)
        shifted_count = 0
        for veh in vehicles:
            if rng.random() < (pct / 100.0):
                dep = float(veh.attrib.get("depart", "0"))
                veh.attrib["depart"] = f"{dep + shift_min * 60.0:.1f}"
                shifted_count += 1
        # SUMO requires vehicles sorted by depart time
        other_children = [c for c in list(root) if c.tag != "vehicle"]
        vehicles.sort(key=lambda v: float(v.attrib.get("depart", "0")))
        root[:] = other_children + vehicles
        staggered_rou = self.temp_dir / f"staggered_{int(pct)}_{int(shift_min)}.rou.xml"
        tree.write(str(staggered_rou), encoding="utf-8", xml_declaration=True)

        # Save live snapshot if needed, run baseline vs staggered from t=0 with identical seed
        self._start_libsumo(self.net_file, self.route_file, seed=seed)
        baseline = self._run_horizon_metrics(horizon)

        self._start_libsumo(self.net_file, staggered_rou, seed=seed)
        staggered = self._run_horizon_metrics(horizon)

        # Restore live baseline simulation at warmup=60
        self._start_libsumo(self.net_file, self.route_file, seed=seed)
        for _ in range(60):
            libsumo.simulationStep()

        queue_delta_pct = (
            round(((staggered["meanHaltingVehicles"] - baseline["meanHaltingVehicles"]) / baseline["meanHaltingVehicles"]) * 100, 1)
            if baseline["meanHaltingVehicles"] > 0
            else 0.0
        )
        return {
            "ok": True,
            "engine": "libsumo",
            "scenarioId": self.scenario_id,
            "seed": seed,
            "participationRatePct": pct,
            "shiftMinutes": shift_min,
            "totalTrips": len(vehicles),
            "shiftedTrips": shifted_count,
            "baseline": baseline,
            "staggered": staggered,
            "deltas": {
                "meanHaltingDeltaPct": queue_delta_pct,
                "arrivedDelta": staggered["arrivedVehicles"] - baseline["arrivedVehicles"],
            },
        }


def main() -> int:
    repo_root = Path(__file__).resolve().parents[2]
    cache_dir = repo_root / ".traffic-pi" / "sumo-core" / "scenarios"
    engine = SumoCoreEngine(cache_dir)
    emit({"type": "booted", "engine": "libsumo"})

    try:
        for line in sys.stdin:
            text = line.strip()
            if not text:
                continue
            req_id = None
            try:
                req = json.loads(text)
                req_id = req.get("reqId")
                action = req.get("action")
                if action == "load_scenario":
                    data = engine.load_scenario(req)
                elif action == "step":
                    data = engine.step(int(req.get("steps") or 10), bbox=req.get("bbox"))
                elif action == "frame":
                    data = {"ok": True, "frame": engine.capture_frame(bbox=req.get("bbox"))}
                elif action == "save_snapshot":
                    data = engine.save_snapshot(str(req.get("name") or "baseline"))
                elif action == "load_snapshot":
                    data = engine.load_snapshot(str(req.get("name") or "baseline"))
                elif action == "detect_congestion":
                    data = engine.detect_congestion(int(req.get("topK") or 5))
                elif action == "get_signal_plan":
                    data = engine.get_signal_plan(req.get("tlsId"))
                elif action == "update_signal_plan":
                    data = engine.update_signal_plan(str(req["tlsId"]), [float(x) for x in req["phaseDurations"]])
                elif action == "compare_scenarios":
                    data = engine.compare_scenarios(req)
                elif action == "apply_stagger_scenario":
                    data = engine.apply_stagger_scenario(req)
                elif action == "stop":
                    engine.cleanup()
                    emit({"reqId": req_id, "ok": True, "stopped": True})
                    return 0
                else:
                    raise ValueError(f"Unknown action: {action}")
                emit({"reqId": req_id, **data})
            except Exception as exc:
                emit({"reqId": req_id, "ok": False, "error": str(exc)})
    finally:
        engine.cleanup()
    return 0


if __name__ == "__main__":
    sys.exit(main())
