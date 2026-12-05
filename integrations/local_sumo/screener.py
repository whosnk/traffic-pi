from __future__ import annotations

import json
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path

if __package__:
    from . import solver
    from .params import DEFAULT_PARAMS
else:
    import solver
    from params import DEFAULT_PARAMS


DRIVERS = {
    "Krauss": DEFAULT_PARAMS["driver"],
    "IDM": dict(carFollowModel="IDM", minGap=3.0, tau=1.4, accel=1.9, decel=3.8, sigma=0.25,
                lcStrategic=1.2, lcCooperative=0.9, lcSpeedGain=0.8),
    "Wiedemann": dict(carFollowModel="Wiedemann", minGap=2.5, tau=1.2, accel=2.2, decel=4.2, sigma=0.3,
                      lcStrategic=1.0, lcCooperative=1.0, lcSpeedGain=1.0),
}
VERDICT_LABELS = {
    "recommended": "★ 首推鲁棒方案",
    "robust": "🟢 双模稳健备选",
    "marginal": "🟡 边际改善",
    "fragile_intercepted": "🔴 脆弱方案（已拦截）",
}


def _model_routes(path, model):
    if model == "Krauss":
        return path
    tree = ET.parse(path)
    driver = DRIVERS[model]
    for kind, accel_factor, decel_factor in (("car", 1, 1), ("bus", 1.5 / 2.6, 3.6 / 4.5),
                                             ("truck", 1.7 / 2.6, 3.8 / 4.5)):
        attrs = tree.find(f"vType[@id='{kind}']").attrib
        attrs.pop("sigma", None)
        attrs.update({k: str(v) for k, v in driver.items() if k != "sigma"})
        attrs.update(accel=str(round(driver["accel"] * accel_factor, 3)),
                     decel=str(round(driver["decel"] * decel_factor, 3)))
    model_path = path.with_name(f"{model}-{path.name}")
    tree.write(model_path, encoding="utf-8", xml_declaration=True)
    return model_path


def _percentages(weights):
    total = sum(weights)
    tenths = [round(1000 * weight / total) for weight in weights]
    largest = max(range(len(tenths)), key=tenths.__getitem__)
    tenths[largest] += 1000 - sum(tenths)
    values = [value / 10 for value in tenths]
    if sum(values) == 100.0:
        return values
    # Keep one decimal in JSON even when the nearest tenths add to 99.99999999999999 as floats.
    for i, value in enumerate(tenths):
        if i == largest or not value:
            continue
        for shift in (-1, 1):
            adjusted = values.copy()
            adjusted[i], adjusted[largest] = (value + shift) / 10, (tenths[largest] - shift) / 10
            if sum(adjusted) == 100.0:
                return adjusted
    return values


def _evaluation(model, before, after, target, metering):
    before_rows, before_metrics = before
    after_rows, after_metrics = after
    before_rows = {r["roadId"]: r for r in before_rows if metering or r.get("scope") != "entry-direction"}
    after_rows = {r["roadId"]: r for r in after_rows if metering or r.get("scope") != "entry-direction"}
    base = {rid: row["waitingVehicleSeconds"] for rid, row in before_rows.items()}
    cand = {rid: row["waitingVehicleSeconds"] for rid, row in after_rows.items()}
    target_before, target_after = base.get(target, 0), cand.get(target, 0)
    net_before, net_after = sum(base.values()), sum(cand.values())
    waiting_delta = 100 * (target_after - target_before) / max(1, target_before)
    net_delta = 100 * (net_after - net_before) / max(1, net_before)
    other_increase = max([0.0] + [v - base.get(rid, 0) for rid, v in cand.items() if rid != target])
    held_before = before_metrics["exitHeldVehicleSeconds"]
    held_after = after_metrics["exitHeldVehicleSeconds"]
    return {
        "model": model,
        "targetWaitingBefore": round(target_before, 1), "targetWaitingAfter": round(target_after, 1),
        "waitingDeltaPct": round(waiting_delta, 1),
        "networkWaitingBefore": round(net_before, 1), "networkWaitingAfter": round(net_after, 1),
        "networkWaitingDeltaPct": round(net_delta, 1),
        "throughputBefore": before_rows.get(target, {}).get("passedVehicles", 0),
        "throughputAfter": after_rows.get(target, {}).get("passedVehicles", 0),
        "maxOtherWaitingIncrease": round(other_increase, 1),
        "exitHeldBefore": round(held_before, 1), "exitHeldAfter": round(held_after, 1),
        "insertionBacklogPeak": after_metrics["insertionBacklogPeak"],
        "spillbackTriggered": (held_after > held_before + 15.0 or waiting_delta > 3.0
                               or (other_increase > max(60.0, 0.40 * max(1.0, target_before)) and net_delta > 4.0)),
    }


def _verdict(evaluations):
    changes = "、".join(f"{m['model']} 目标等待 {m['waitingDeltaPct']:+.1f}%" for m in evaluations)
    for m in evaluations:
        if m["waitingDeltaPct"] > 2.0:
            return "fragile_intercepted", f"{changes}；{m['model']} 的目标等待恶化超过 2%，已拦截。"
        if m["spillbackTriggered"] and m["networkWaitingDeltaPct"] > 3.0:
            return ("fragile_intercepted", f"{changes}；{m['model']} 触发回溢风险，"
                    f"监测路网等待增加 {m['networkWaitingDeltaPct']:.1f}%，已拦截。")
        if (m["waitingDeltaPct"] > 1.0 or m["spillbackTriggered"]) and any(
                other is not m and other["waitingDeltaPct"] < -2.0 for other in evaluations):
            detail = "触发回溢风险" if m["spillbackTriggered"] else "目标等待恶化"
            return "fragile_intercepted", f"{changes}；模型结论不一致，{m['model']} {detail}，已拦截。"
    if all(m["waitingDeltaPct"] < -0.5 for m in evaluations):
        return "robust", f"{changes}；各模型均有改善，未触发拦截。"
    return "marginal", f"{changes}；改善未在所有模型达到 0.5%，未达到稳健门槛。"


def _ranking(item):
    rows = item["evaluations"].values()
    return max(m["waitingDeltaPct"] for m in rows) + 0.35 * max(m["networkWaitingDeltaPct"] for m in rows)


def screen(payload: dict) -> dict:
    t0 = time.perf_counter()
    subnetwork = payload["subnetwork"]
    trace = solver.trace_adapter.normalize_trace(payload.get("trace"))
    if type(payload.get("durationSeconds")) is int and payload["durationSeconds"] == 0:
        payload = {**payload, "durationSeconds": 60}
    params = solver.normalize_params(payload.get("params"), payload)
    # A custom saved driver should not change the reference Krauss replay.
    replay_driver = {"driver": DRIVERS["Krauss"]} if params["driver"] != DRIVERS["Krauss"] else {}
    params["driver"] = DRIVERS["Krauss"]
    scope, mitigation = params["scope"], params["mitigation"]
    duration, seed = scope["durationSeconds"], scope["seed"]
    exported_hops = max(1, min(3, int(subnetwork.get("hops") or 2)))
    if scope["hops"] < exported_hops and all("hop" in node for node in subnetwork["nodes"]):
        nodes = [dict(node, boundary=node.get("boundary", False) or node["hop"] == scope["hops"])
                 for node in subnetwork["nodes"] if node["hop"] <= scope["hops"]]
        ids = {int(n["id"]) for n in nodes}
        roads = [r for r in subnetwork["roads"] if int(r["srcI"]) in ids and int(r["dstI"]) in ids]
        if roads:
            subnetwork = {**subnetwork, "nodes": nodes, "roads": roads}
        else:
            scope["hops"] = exported_hops
    else:
        scope["hops"] = exported_hops
    start_time = float(subnetwork.get("simulationTime") or 28800.0)
    center = int(subnetwork["centerIntersectionId"])
    target = subnetwork.get("targetRoadId")
    target = int(target) if target is not None else None
    requested_models = payload.get("models")
    models = (list(dict.fromkeys(m for m in requested_models if isinstance(m, str) and m in DRIVERS))
              if isinstance(requested_models, list) else []) or ["Krauss", "IDM"]

    signal_store = solver.signals.load_signal_store(str(payload.get("scenarioId") or "abstreet-chongqing"),
                                                   Path(__file__).resolve().parents[2])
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

    with tempfile.TemporaryDirectory(prefix="pi_sumo_screen_") as tmp:
        workdir = Path(tmp)
        resolved = solver.signals.resolve_junction_signal_types(subnetwork, signal_store, auto_guess)
        net_path, edge_meta = solver._build_local_network(subnetwork, workdir, resolved)
        net = solver.sumolib.net.readNet(str(net_path), withPrograms=True, withInternal=True)
        tll_path, applied = solver.signals.validate_and_compile_tll_xml(net, edge_meta, resolved, workdir)
        if tll_path:
            solver.sumolib.net.readNet(str(tll_path), net=net, withPrograms=True)
        offsets = {c["tlsId"]: c["offsetSec"] for c in
                   solver.signals.extract_junction_signal_configs(net, edge_meta, resolved, subnetwork)}
        center_node = f"n_{center}"
        tls_ids = {tls.getID() for tls in net.getTrafficLights()}
        center_tls = center_node if center_node in tls_ids else None

        edges = {eid: m for eid, m in edge_meta.items() if net.hasEdge(eid)}
        target_edge = max((eid for eid, m in edges.items() if m["roadId"] == target),
                          key=lambda eid: (edges[eid]["toI"] == center, edges[eid]["queue"], edges[eid]["active"]),
                          default=None)
        if target_edge is None:
            target_edge = max((eid for eid, m in edges.items() if m["toI"] == center),
                              key=lambda eid: edges[eid]["queue"], default=None)
            if target_edge:
                target = edges[target_edge]["roadId"]
        target_name = subnetwork.get("targetRoadName") or f"道路 {target}"

        boundary = {int(n["id"]) for n in subnetwork["nodes"] if n.get("boundary")}
        entry_edges = None
        if solver.trace_adapter.uses_trace_demand(trace):
            entry_edges = ({eid for eid, m in edges.items() if m["fromI"] in boundary}
                           or {eid for eid, m in edge_meta.items() if m["toI"] == center})
            entry_edges.update(row["edgeId"] for b in trace["bins"] for row in b["entries"])
        routes = solver._find_routes(net, edge_meta, center_node, target_edge, entry_edges)
        strict = payload.get("strictTraceOnly") is True or (trace and trace.get("strictTraceOnly") is True)
        rou_path, planned, _, covered = solver._write_routes(
            routes, edge_meta, target_edge, duration, workdir, seed, params, boundary, trace, strict)
        reroute_path, rerouted, eligible = solver._reroute_trips(net, rou_path, target_edge, 0.35, seed)

        metering_edge = None
        if target_edge:
            metering_edge = max((e.getID() for e in net.getEdge(target_edge).getIncoming()
                                 if not e.isSpecial() and e.getID() in edges),
                                key=lambda eid: edges[eid]["flowPerHour"], default=target_edge)
        monitored = {}
        for eid, meta in edges.items():
            if meta["toI"] == center:
                row = monitored.setdefault(meta["roadId"], dict(roadId=meta["roadId"], name=meta["name"],
                                                               toIntersectionId=center, edgeIds=[]))
                row["edgeIds"].append(eid)
        for eid, extra in ((target_edge, {}), (metering_edge, {"scope": "entry-direction"})):
            if eid:
                meta = edges[eid]
                monitored.setdefault(meta["roadId"], dict(roadId=meta["roadId"], name=meta["name"],
                                                         toIntersectionId=meta["toI"], edgeIds=[eid], **extra))
        # Sample the extra metering approach once; only include it in metering comparisons, as solve() does.
        monitored_roads = sorted(monitored.values(), key=lambda r: (r["roadId"] != target, r["roadId"]))

        closure = mitigation["closure"]
        closure_lane = None
        if closure["enabled"]:
            closure_edge = target_edge if closure["roadId"] is None else max(
                (eid for eid, m in edges.items() if m["roadId"] == closure["roadId"]),
                key=lambda eid: (eid == target_edge, edges[eid]["toI"] == center, edges[eid]["queue"]), default=None)
            if closure_edge:
                lanes = net.getEdge(closure_edge).getLanes()
                closure_lane = lanes[min(closure["laneIndex"], len(lanes) - 1)].getID()

        run_count = 0

        def run(path, strategy=None, patch=None, durations=None, gated=True):
            nonlocal run_count
            run_count += 1
            backpressure = solver.trace_adapter.ExitBackpressureController(trace, net, duration) if gated else None
            samples, _, note, plan, _, metrics = solver._run_sumo_round(
                net_path, path, edge_meta, monitored_roads, [], duration, 5, 1, seed, start_time,
                strategy, center_tls, target_edge, metering_edge, tll_path, applied, offsets,
                {**params, "mitigation": {**mitigation, **(patch or {})}}, planned, backpressure,
                closure_lane=closure_lane, record_frames=False, candidate_signal_durations=durations)
            return samples, solver._summarize(samples), note, plan, metrics

        baseline_samples, baseline_summary, _, signal_plan, base_metrics = run(rou_path)
        _, no_spill_summary, _, _, no_spill_metrics = run(rou_path, gated=False)
        green_summary, green_metrics = no_spill_summary, no_spill_metrics
        if center_tls:
            _, green_summary, _, _, green_metrics = run(
                rou_path, "signal_timing", dict(signalGreenDeltaSec=18.0, minGreenSec=5.0, lockCycle=True), gated=False)

        def probe(summary, metrics):
            waiting = next((r["waitingVehicleSeconds"] for r in summary if r["roadId"] == target), 0.0)
            other = sum(r["waitingVehicleSeconds"] for r in summary if r["roadId"] != target)
            held = metrics["exitHeldVehicleSeconds"]
            return dict(burden=waiting + 0.5 * other + held, targetWaiting=waiting,
                        otherWaiting=other, exitHeldVehicleSeconds=held)

        base, no_spill, green = (probe(s, m) for s, m in ((baseline_summary, base_metrics),
                                                        (no_spill_summary, no_spill_metrics), (green_summary, green_metrics)))
        spillback = max(0.0, base["burden"] - no_spill["burden"], base["exitHeldVehicleSeconds"])
        signal = max(0.0, no_spill["burden"] - green["burden"])
        weaving = max(1.0, 0.35 * green["burden"] + 15.0 * base_metrics["insertionBacklogPeak"]) if base["burden"] else 0.0
        weights = [spillback, signal, weaving]
        if not any(weights):
            occupancy = max((r["downstreamOccupancy"] or 0 for b in (trace["bins"] if trace else [])
                             for r in b["exits"] if r["edgeId"] in edges), default=0.0)
            weights = [occupancy, float(bool(center_tls)), max(1.0, sum(m["queue"] for m in edges.values()))]
        spill_pct, signal_pct, weaving_pct = _percentages(weights)
        factors = ("downstream_spillback", "signal_bottleneck", "weaving_demand")
        primary = factors[max(range(3), key=weights.__getitem__)]
        probes = [dict(id=factor, label=label, pct=pct, deltaVehicleSeconds=round(delta, 1), **details)
                  for factor, label, pct, delta, details in zip(
                      factors, ("下游回溢", "信号瓶颈", "交织与需求"), (spill_pct, signal_pct, weaving_pct),
                      (spillback, signal, weaving), (dict(baseline=base, counterfactual=no_spill),
                                                    dict(baseline=no_spill, counterfactual=green, ran=bool(center_tls)),
                                                    dict(insertionBacklogPeak=base_metrics["insertionBacklogPeak"])))]
        attribution = dict(downstreamSpillbackPct=spill_pct, signalBottleneckPct=signal_pct, weavingDemandPct=weaving_pct,
                           primaryFactor=primary, baselineTargetWaiting=base["targetWaiting"],
                           baselineExitHeld=base["exitHeldVehicleSeconds"], probes=probes,
                           summary=(f"基线目标道路等待 {base['targetWaiting']:.1f} 车秒，出口门控 {base['exitHeldVehicleSeconds']:.1f} 车秒。"
                                    f"解除门控后负担为 {no_spill['burden']:.1f} 车秒，扩绿后为 {green['burden']:.1f} 车秒；"
                                    f"归因：下游回溢 {spill_pct:.1f}%，信号瓶颈 {signal_pct:.1f}%，交织与需求 {weaving_pct:.1f}%。"
                                    + ("未观测到拥堵负担，比例采用拓扑和快照先验。" if not any((spillback, signal, weaving)) else "")))

        specs = []
        if center_tls:
            tls = net.getTLS(center_tls)
            program = tls.getPrograms()[applied.get(center_tls, {}).get("programId", "0")]
            phases = program.getPhases()
            links = {index for lane, _, index in tls.getConnections() if lane.getEdge().getID() == target_edge}
            previous = None
            for suffix, delta, title in (
                ("balanced", 8.0, "信号配时微调（目标绿灯 +8s · 保周期）"),
                ("aggressive", 16.0, "主干道激进扩绿（目标绿灯 +16s）"),
            ):
                patch = dict(signalGreenDeltaSec=delta, minGreenSec=mitigation["minGreenSec"], lockCycle=True)
                durations, note = (solver._signal_timing_durations(phases, links, patch)
                                   if program.getType() == "static" else (None, ""))
                effective = [round(d, 3) for d in durations or [p.duration for p in phases]]
                if effective != previous:
                    specs.append((f"sumo-signal-{suffix}", "signal_timing", title, patch, durations, note, {}))
                previous = effective
        if metering_edge:
            specs.append(("sumo-metering-hysteresis", "entrance_metering", "上游入口滞回控流（2.8s 计量 · 80%/60% 保护）",
                          dict(meteringIntervalSec=2.8, meteringHighOcc=0.80, meteringLowOcc=0.60), None, "",
                          dict(intervalSeconds=2.8, affectedRoadIds=[edges[metering_edge]["roadId"]])))
        if rerouted:
            specs.append(("sumo-reroute-35", "reroute", "局部路径诱导分流（35% 可绕行车流）", dict(rerouteRatio=0.35),
                          None, f"为 {len(rerouted)}/{eligible} 辆可绕行车辆提供避开目标路段的路线。",
                          dict(percentage=35, affectedRoadIds=[target])))

        model_paths = {model: _model_routes(rou_path, model) for model in models}
        baselines = {"Krauss": (baseline_summary, base_metrics)}
        for model in models:
            if model != "Krauss":
                _, summary, _, _, metrics = run(model_paths[model])
                baselines[model] = summary, metrics

        matrix, candidate_metrics = [], {}
        for cid, kind, title, patch, durations, reason, details in specs:
            evaluations = []
            for model in models:
                path = _model_routes(reroute_path, model) if kind == "reroute" else model_paths[model]
                _, summary, note, plan, metrics = run(path, kind, patch, durations)
                evaluations.append(_evaluation(model, baselines[model], (summary, metrics), target,
                                               kind == "entrance_metering"))
                reason = reason or note
                if model == "Krauss" or cid not in candidate_metrics:
                    candidate_metrics[cid] = metrics
            durations = ([s["durationSeconds"] for s in plan["stages"]]
                         if kind == "signal_timing" and plan and plan["stages"][0]["fixed"] else [])
            verdict, verdict_reason = _verdict(evaluations)
            matrix.append(dict(id=cid, candidateId=cid, kind=kind, title=title, intersectionId=center, durations=durations,
                               reason=reason or "原信号方案没有可重新分配的绿灯时长。",
                               impact="同一局部子网、出发需求及下游门控下的多模型仿真对照。", **details,
                               verdict=verdict, verdictLabel=VERDICT_LABELS[verdict], verdictReason=verdict_reason,
                               solvePatch=dict(strategy=kind, params=dict(mitigation={"strategy": kind, **patch},
                                                                         **replay_driver),
                                               candidateSignalDurations=durations or None),
                               evaluations={m["model"]: m for m in evaluations}))

        selectable = [item for item in matrix if item["verdict"] == "robust" or (
            item["verdict"] == "marginal" and min(m["waitingDeltaPct"] for m in item["evaluations"].values()) < 0)]
        recommended = min((item for item in selectable if item["verdict"] == "robust"), key=_ranking, default=None)
        if recommended is None:
            recommended = min((item for item in selectable
                               if item["evaluations"].get("Krauss", {}).get("waitingDeltaPct", 0) < 0),
                              key=_ranking, default=None)
        if recommended is not None:
            fallback = recommended["verdict"] == "marginal"
            promotion = ("无跨模型稳健方案；按 Krauss 改善列为优先复验。"
                         if fallback else "按最不利模型的目标及路网等待综合排序，建议优先复验。")
            recommended.update(verdict="recommended", verdictLabel=VERDICT_LABELS["recommended"],
                               verdictReason=f"{recommended['verdictReason']}{promotion}")
        order = list(VERDICT_LABELS)
        matrix.sort(key=lambda item: (order.index(item["verdict"]), _ranking(item)))
        candidates = [item for item in matrix if item in selectable]

        road = next((r for r in subnetwork["roads"] if int(r["id"]) == target), None)
        endpoints = [dict(intersectionId=int(road[end]), signalised=f"n_{road[end]}" in tls_ids,
                          queueVehicles=float(road.get(queue) or 0))
                     for end, queue in (("srcI", "backQueue"), ("dstI", "fwdQueue"))] if road else []
        context = dict(roadId=target, roadName=target_name, intersectionId=center, endpoints=endpoints,
                       targetStages=[s["index"] for s in (signal_plan["stages"] if signal_plan else [])
                                     if any(m["fromRoadId"] == target for m in s["movements"])],
                       approaches=baseline_samples[0]["approaches"], signal=signal_plan, simulationTime=start_time,
                       map=subnetwork.get("map") or "", scene=subnetwork.get("scene") or "", randomSeed=seed)
        quality = trace["quality"] if trace else {}
        coupling = dict(traceMode=quality.get("mode", "snapshot_fallback"), traceSource=trace["source"] if trace else "snapshot",
                        historySufficient=quality.get("historySufficient", False), binCount=quality.get("binCount", 0),
                        spanSeconds=float(quality.get("spanSeconds", 0)),
                        tiled=solver.trace_adapter.uses_trace_demand(trace) and trace["source"] == "abstreet"
                        and duration > trace["bins"][-1]["tEnd"], coveredEntryEdges=sorted(covered),
                        constrainedExitEdges=sorted(solver.trace_adapter.ExitBackpressureController(trace, net, duration).lengths),
                        internalBalanceFallbackEdges=quality.get("internalBalanceFallbackEdges", 0),
                        warnings=quality.get("warnings", ["Invalid SubnetworkTrace v1; using snapshot demand."]
                                             if payload.get("trace") is not None else []), baselineMetrics=base_metrics,
                        candidateMetrics=candidate_metrics[candidates[0]["id"]] if candidates else None,
                        fidelity=solver.trace_adapter.evaluate_baseline_fidelity(trace, base_metrics, baseline_summary,
                                                                                subnetwork, scope["hops"]))
        return dict(ok=True, engine="sumo-libsumo-screener", elapsedMs=round((time.perf_counter() - t0) * 1000, 1),
                    runCount=run_count, equivalentSimSeconds=run_count * duration, hops=scope["hops"],
                    centerIntersectionId=center, targetRoadId=target, targetRoadName=target_name,
                    subnetworkIntersections=solver._extract_subnetwork_intersections(net, subnetwork, center, tls_ids, edge_meta),
                    subnetworkStats=dict(nodeCount=len(subnetwork["nodes"]), roadCount=len(subnetwork["roads"]),
                                         compiledEdgeCount=sum(not e.isSpecial() for e in net.getEdges()), signalizedJunctions=len(tls_ids), plannedTrips=planned),
                    baselineContext=context, baselineSamples=baseline_samples, coupling=coupling,
                    attribution=attribution, models=models, matrix=matrix, candidates=candidates)


def main():
    raw = sys.stdin.read()
    if not raw.strip():
        print(json.dumps({"ok": False, "error": "缺少输入参数"}, ensure_ascii=False))
        sys.exit(1)
    try:
        print(json.dumps(screen(json.loads(raw)), ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
