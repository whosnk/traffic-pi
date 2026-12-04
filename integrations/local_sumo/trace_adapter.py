import math
import random
from collections import defaultdict


def _number(value, default=None):
    if type(value) in (int, float) and -math.inf < value < math.inf:
        return value
    return default


def _edge_records(records):
    if isinstance(records, list):
        for row in records:
            if not isinstance(row, dict):
                continue
            road_id, direction = row.get("roadId"), row.get("direction")
            if type(road_id) is int and direction in ("fwd", "back"):
                if row.get("edgeId") == f"r_{road_id}_{direction[0]}":
                    yield row


def normalize_trace(raw_trace):
    if not isinstance(raw_trace, dict) or type(raw_trace.get("version")) is not int or raw_trace["version"] != 1:
        return None
    source, quality, raw_bins = (raw_trace.get(key) for key in ("source", "quality", "bins"))
    if source not in ("abstreet", "gps") or not isinstance(quality, dict) or not isinstance(raw_bins, list):
        return None
    if quality.get("mode") not in ("measured_trace", "partial_trace", "snapshot_fallback"):
        return None

    bins = []
    for raw in raw_bins:
        if not isinstance(raw, dict):
            return None
        start, end = _number(raw.get("tStart")), _number(raw.get("tEnd"))
        if start is None or end is None or not 0 <= start < end or (bins and start < bins[-1]["tEnd"]):
            return None
        entries, exits = {}, {}
        for row in _edge_records(raw.get("entries")):
            count = _number(row.get("entries"))
            if count is None:
                continue
            times = row.get("departTimes")
            entries.setdefault(row["edgeId"], {**row, "entries": max(0, count),
                "departTimes": sorted(t for t in times if _number(t) is not None and start <= t < end)
                if isinstance(times, list) else [],
                "queueVehicles": _number(row.get("queueVehicles"))})
        for row in _edge_records(raw.get("exits")):
            occupancy = _number(row.get("downstreamOccupancy"))
            exits.setdefault(row["edgeId"], {**row,
                "downstreamOccupancy": min(1.0, max(0.0, occupancy)) if occupancy is not None else None,
                "downstreamDepartures": _number(row.get("downstreamDepartures"), 0.0),
                "storageVehicles": _number(row.get("storageVehicles")),
                "saturationFlowVps": _number(row.get("saturationFlowVps"))})
        bins.append({**raw, "tStart": start, "tEnd": end,
                     "entries": list(entries.values()), "exits": list(exits.values())})

    if bins and bins[-1]["tEnd"] < 0.001:
        return None  # Below SUMO's time resolution; not a replayable trace.
    warnings = quality.get("warnings")
    span = max(0, _number(quality.get("spanSeconds"), bins[-1]["tEnd"] if bins else 0))
    return {**raw_trace, "bins": bins, "quality": {**quality, "binCount": len(bins), "spanSeconds": span,
            "historySufficient": quality.get("historySufficient") is True,
            "internalBalanceFallbackEdges": max(0, int(_number(quality.get("internalBalanceFallbackEdges"), 0))),
            "warnings": [w for w in warnings if isinstance(w, str)] if isinstance(warnings, list) else []}}


def uses_trace_demand(trace):
    return bool(trace and trace["bins"] and trace["quality"]["mode"] != "snapshot_fallback")


def _bin_windows(trace, duration):
    if not trace or not trace["bins"]:
        return
    period = trace["bins"][-1]["tEnd"]
    for cycle in range(math.ceil(duration / period) if trace["source"] == "abstreet" else 1):
        offset = cycle * period
        for window in trace["bins"]:
            if offset + window["tStart"] >= duration:
                return
            yield offset, window


def build_trace_trips(trace, routes, params, duration, seed):
    if not uses_trace_demand(trace):
        return [], set()
    groups = defaultdict(list)
    for path, weight in routes:
        groups[path[0]].append((path, weight))
    covered = {row["edgeId"] for b in trace["bins"] for row in b["entries"] if row["edgeId"] in groups}
    demand = params["demand"]
    overrides = demand["entryOverridesVph"]

    origins = trace.get("origins")
    prior = {}
    if isinstance(origins, dict) and isinstance(origins.get("sources"), list):
        for row in origins["sources"]:
            if isinstance(row, dict) and type(row.get("roadId")) is int:
                direction = str(row.get("direction", "")).lower()
                if direction in ("fwd", "back"):
                    prior[f"r_{row['roadId']}_{direction[0]}"] = max(0, min(1, _number(row.get("share"), 0)))
    # Origins are directed approaches to the selected intersection, not extra trips.
    weighted_routes = {eid: tuple(zip(*[(path, weight * (1 + sum(prior.get(e, 0) for e in path)))
                                        for path, weight in groups[eid]])) for eid in covered}
    rng = random.Random(seed)
    trips = []
    for offset, window in _bin_windows(trace, duration):
        start, end = window["tStart"], window["tEnd"]
        for row in window["entries"]:
            eid = row["edgeId"]
            if eid not in covered or str(row["roadId"]) in overrides:
                continue
            count = round(row["entries"] * demand["flowScale"])
            if not count:
                continue
            times = row["departTimes"]
            if len(times) > count:
                times = [times[(2 * i + 1) * len(times) // (2 * count)] for i in range(count)]
            missing = count - len(times)
            if missing:
                times = times + [start + (i + 0.5) * (end - start) / missing for i in range(missing)]
            paths, weights = weighted_routes[eid]
            for t in sorted(times):
                if offset + t < duration:
                    trips.append((offset + t, f"trace_{len(trips)}", rng.choices(paths, weights)[0]))
    return trips, covered


class ExitBackpressureController:
    def __init__(self, trace, net, duration):
        self.windows = []
        self.lengths = {}
        self.total_quota = self.actual_departures = self.blocked_count = 0
        self.held_vehicle_seconds = 0.0
        self.held = {}
        self.index = 0
        self.bin_departed = defaultdict(int)
        if not trace or not any(row["downstreamOccupancy"] is not None and net.hasEdge(row["edgeId"])
                                for b in trace["bins"] for row in b["exits"]):
            return
        self.lane_lengths = {}
        for offset, window in _bin_windows(trace, duration):
            quotas = {}
            dt = window["tEnd"] - window["tStart"]
            for row in window["exits"]:
                eid, occupancy = row["edgeId"], row["downstreamOccupancy"]
                if occupancy is None or not net.hasEdge(eid):
                    continue
                edge = net.getEdge(eid)
                length = self.lengths.setdefault(eid, edge.getLength())
                if eid not in self.lane_lengths:
                    self.lane_lengths[eid] = {lane.getID(): lane.getLength() for lane in edge.getLanes()}
                lanes = edge.getLaneNumber()
                s, storage = row["saturationFlowVps"], row["storageVehicles"]
                s = 0.48 * lanes if s is None else max(0, s)
                storage = max(2.0, length / 7.5 * lanes) if storage is None else max(0, storage)
                receiving = max(0.0, storage * (1.0 - occupancy) + row["downstreamDepartures"])
                quotas[eid] = math.floor(min(s * dt, receiving))
            if quotas:
                self.windows.append((offset + window["tStart"], offset + window["tEnd"], quotas))
                self.total_quota += sum(quotas.values())

    def before_step(self, now, sumo, dt):
        while self.index < len(self.windows) and now >= self.windows[self.index][1]:
            self.index += 1
            self.bin_departed.clear()
        quotas = {}
        if self.index < len(self.windows) and now >= self.windows[self.index][0]:
            quotas = self.windows[self.index][2]

        vehicle = sumo.vehicle
        present = {eid: set(sumo.edge.getLastStepVehicleIDs(eid)) for eid in quotas}
        approaching = defaultdict(dict)
        short = {eid for eid in quotas if min(self.lane_lengths[eid].values()) <= 18.0}
        if short:
            # A vehicle can cross a short link without appearing in its end-of-step vehicle list.
            for vid in vehicle.getIDList():
                index = vehicle.getRouteIndex(vid)
                for offset, eid in enumerate(vehicle.getRoute(vid)[index:]):
                    if eid in short and vid not in present[eid]:
                        distance = vehicle.getDrivingDistance(vid, eid, self.lengths[eid])
                        if 0 <= distance <= 18.0:
                            approaching[eid][vid] = (index + offset, distance)

        hold = set()
        for eid, allowed in quotas.items():
            remaining = allowed - self.bin_departed[eid]
            near_end = []
            for vid in present[eid]:
                length = self.lane_lengths[eid][vehicle.getLaneID(vid)]
                pos = vehicle.getLanePosition(vid)
                if pos >= max(2.0, length - 18.0) or length <= 18.0:
                    near_end.append((pos - length, vid))
            near_end.extend((-distance, vid) for vid, (_, distance) in approaching[eid].items())
            # Reserve the last slots before stepping so simultaneous discharges share one edge quota.
            hold.update(vid for _, vid in sorted(near_end, reverse=True)[max(0, remaining):])

        releasing = self.held.keys() - hold
        if releasing:
            active = set(vehicle.getIDList())
            for vid in releasing:
                mode = self.held.pop(vid)
                if vid in active:
                    vehicle.setSpeedMode(vid, mode)
                    vehicle.setSpeed(vid, -1.0)
        for vid in sorted(hold - self.held.keys()):
            mode = self.held[vid] = vehicle.getSpeedMode(vid)
            # Ignore max deceleration for the virtual gate, while retaining car-following safety.
            vehicle.setSpeedMode(vid, mode & ~4)
            vehicle.setSpeed(vid, 0.0)
            self.blocked_count += 1
        self.held_vehicle_seconds += len(hold) * dt
        return present, approaching

    def after_step(self, observed, sumo):
        present, approaching = observed
        if present:
            teleported = set(sumo.simulation.getStartingTeleportIDList())
            has_approaches = any(approaching.values())
            active = set(sumo.vehicle.getIDList()) if has_approaches else set()
            arrivals = set(sumo.simulation.getArrivedIDList()) if has_approaches else set()
            for eid, before in present.items():
                current = sumo.edge.getLastStepVehicleIDs(eid)
                departed = len(before.difference(current, teleported))
                for vid, (index, _) in approaching[eid].items():
                    if vid in teleported or vid in current:
                        continue
                    if vid in arrivals or (vid in active and sumo.vehicle.getRouteIndex(vid) >= index):
                        departed += 1
                self.bin_departed[eid] += departed
                self.actual_departures += departed


def evaluate_baseline_fidelity(trace, baseline_metrics, baseline_summary, subnetwork, hops):
    quality = trace["quality"] if trace else {}
    widen, caution = [], []
    if baseline_metrics["insertionBacklogPeak"] > max(8, 0.25 * baseline_metrics["plannedTrips"]):
        widen.append("Baseline demand backed up at the insertion boundary.")

    target = subnetwork.get("targetRoadId")
    center = subnetwork.get("centerIntersectionId")
    road = next((r for r in subnetwork.get("roads", []) if r["id"] == target), {})
    direction = "back" if road.get("backLanes") and (road.get("srcI") == center or not road.get("fwdLanes")) else "fwd"
    queues = [row["queueVehicles"] for b in (trace["bins"] if trace else []) for row in b["entries"]
              if row["roadId"] == target and row["direction"] == direction and row["queueVehicles"] is not None]
    snapshot = _number(road.get(direction + "Queue"))
    observed = max(queues) if queues else snapshot
    modeled = next((row["maxQueue"] for row in baseline_summary if row["roadId"] == target), None)
    if observed is not None and modeled is not None and abs(observed - modeled) >= max(8, 0.5 * max(observed, modeled)):
        widen.append(f"Baseline target queue peaked at {modeled:g} vehicles versus {observed:g} observed.")

    if quality.get("mode", "snapshot_fallback") == "snapshot_fallback":
        caution.append("Boundary inflow was estimated from a snapshot instead of measured over time.")
    if quality.get("internalBalanceFallbackEdges", 0) > 0:
        caution.append("Some entry edges used an internal-balance estimate.")
    return {"status": "widen_recommended" if widen else "caution" if caution else "aligned",
            "recommendedHops": min(3, hops + 1) if widen else hops, "reasons": widen + caution}
