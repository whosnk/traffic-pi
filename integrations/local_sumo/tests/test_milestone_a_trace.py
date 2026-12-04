import math
import unittest
import xml.etree.ElementTree as ET
from unittest.mock import patch

from integrations.local_sumo import solver
from integrations.local_sumo.params import normalize_params
from integrations.local_sumo.trace_adapter import build_trace_trips, evaluate_baseline_fidelity, normalize_trace


def network(lanes=1, other_entry=False):
    nodes = [dict(id=i, x=x, y=y, boundary=i != 10, hop=int(i != 10), signalized=False)
             for i, x, y in [(1, 0, 0), (10, 105, 0), (2, 153, 0), (3, 105, 100)]]
    roads = [dict(id=100, srcI=1, dstI=10, fwdLanes=lanes, fwdQueue=0),
             dict(id=200, srcI=10, dstI=2, fwdLanes=lanes)]
    if other_entry:
        roads.append(dict(id=300, srcI=3, dstI=10, fwdLanes=1))
    return dict(hops=2, centerIntersectionId=10, targetRoadId=100,
                simulationTime=28800, nodes=nodes, roads=roads)


def trace(counts, dt=15, *, source="abstreet", mode="measured_trace", occupancy=None,
          storage=25.0, downstream_departures=0, saturation=1.5, exit_road=200):
    bins = []
    for i, count in enumerate(counts):
        start, end = i * dt, (i + 1) * dt
        entries = [dict(edgeId="r_100_f", roadId=100, direction="fwd", entries=count, flowVph=3600 * count / dt)]
        exits = [dict(edgeId=f"r_{exit_road}_f", roadId=exit_road, direction="fwd", downstreamOccupancy=occupancy,
                      downstreamDepartures=downstream_departures, storageVehicles=storage,
                      saturationFlowVps=saturation)]
        bins.append(dict(tStart=start, tEnd=end, simTimeStart=28800 + start, simTimeEnd=28800 + end,
                         entries=entries, exits=exits))
    return dict(version=1, source=source, dt=dt, t0=28800, mapHash="fixture", scenarioId="test-milestone-a",
                centerIntersectionId=10, targetRoadId=100, hops=2, bins=bins, origins=None,
                quality=dict(mode=mode, sampleCount=len(bins) + 1, binCount=len(bins), spanSeconds=dt * len(bins),
                             historySufficient=mode != "snapshot_fallback", internalBalanceFallbackEdges=0,
                             hasDownstreamOccupancy=occupancy is not None, warnings=[]))


class MilestoneATraceTest(unittest.TestCase):
    def solve(self, raw, *, subnetwork=None, duration=60, overrides=None, strict=False, strategy="reroute"):
        return solver.solve(dict(scenarioId="test-milestone-a", subnetwork=subnetwork or network(), trace=raw,
                                 strictTraceOnly=strict, autoGuessSignals=False,
                                 params=dict(scope=dict(durationSeconds=duration, stepLength=0.5),
                                             demand=dict(vehicleMix=dict(car=1), flowScale=1,
                                                         entryOverridesVph=overrides or {}),
                                             mitigation=dict(strategy=strategy))))

    def record_routes(self, raw, **kwargs):
        real_start = solver.libsumo.start
        recorded = []

        def start(args):
            root = ET.parse(args[args.index("-r") + 1]).getroot()
            recorded.append([(float(v.get("depart")), v.find("route").get("edges").split()[0], v.get("id"))
                             for v in root.iter("vehicle")])
            real_start(args)

        with patch.object(solver.libsumo, "start", side_effect=start):
            result = self.solve(raw, **kwargs)
        self.assertEqual(recorded[0], recorded[1])
        return result, recorded[0]

    def test_exact_bin_counts_and_tiling_replace_steady_flow(self):
        counts = [2, 8, 1, 6]
        result, trips = self.record_routes(trace(counts), duration=120)
        for i, expected in enumerate(counts * 2):
            actual = [trip for trip in trips if 15 * i <= trip[0] < 15 * (i + 1)]
            self.assertEqual(len(actual), expected)
            self.assertEqual(3600 * len(actual) / 15, 3600 * expected / 15)
        self.assertEqual(len(trips), 2 * sum(counts))
        self.assertTrue(all(edge == "r_100_f" and vid.startswith("trace_") for _, edge, vid in trips))
        self.assertEqual(result["subnetworkStats"]["plannedTrips"], len(trips))
        self.assertTrue(result["coupling"]["tiled"])
        self.assertEqual(result["coupling"]["coveredEntryEdges"], ["r_100_f"])

    def test_partial_coverage_strict_mode_and_road_override(self):
        raw = trace([0, 0, 0, 0], mode="partial_trace")
        _, trips = self.record_routes(raw, subnetwork=network(other_entry=True))
        self.assertTrue(trips)
        self.assertEqual({edge for _, edge, _ in trips}, {"r_300_f"})
        raw["strictTraceOnly"] = True
        _, trips = self.record_routes(raw, subnetwork=network(other_entry=True))
        self.assertEqual(trips, [])
        _, trips = self.record_routes(raw, subnetwork=network(other_entry=True), strict=True, overrides={"100": 360})
        self.assertEqual(len(trips), 6)
        self.assertTrue(all(edge == "r_100_f" and vid.startswith("entry_100_") for _, edge, vid in trips))

    def test_gps_timestamps_are_exact_and_not_tiled(self):
        raw = trace([2], source="gps")
        raw["bins"][0]["entries"][0]["departTimes"] = [4.567, 1.234, 15]
        result, trips = self.record_routes(raw, duration=60)
        self.assertEqual([t for t, _, _ in trips], [1.234, 4.567])
        self.assertFalse(result["coupling"]["tiled"])
        self.assertEqual(result["coupling"]["traceSource"], "gps")

    def test_route_weights_and_origins_prior_preserve_total(self):
        raw = trace([200])
        routes = [(["r_100_f", "r_200_f"], 1), (["r_100_f", "r_300_f"], 2)]
        params = normalize_params({}, {})
        trips, _ = build_trace_trips(normalize_trace(raw), routes, params, 15, 5)
        preferred = sum(path[-1] == "r_200_f" for _, _, path in trips)
        self.assertLess(preferred, 100)
        raw["origins"] = {"sources": [dict(roadId=200, direction="Fwd", share=1.0)]}
        trips, _ = build_trace_trips(normalize_trace(raw), routes, params, 15, 5)
        self.assertEqual(len(trips), 200)
        self.assertGreater(sum(path[-1] == "r_200_f" for _, _, path in trips), preferred)

    def test_normalize_preserves_unknown_occupancy_and_rejects_bad_windows(self):
        raw = trace([-5, 1, 1], occupancy=2)
        raw["bins"][1]["exits"][0]["downstreamOccupancy"] = -0.5
        del raw["bins"][2]["exits"][0]["downstreamOccupancy"]
        bins = normalize_trace(raw)["bins"]
        self.assertEqual(bins[0]["entries"][0]["entries"], 0)
        self.assertEqual([b["exits"][0]["downstreamOccupancy"] for b in bins], [1, 0, None])
        raw["bins"][0]["tEnd"] = 0
        self.assertIsNone(normalize_trace(raw))
        self.assertIsNone(normalize_trace({"version": 2}))

    def test_snapshot_zero_discharge_physically_spills_back_in_both_rounds(self):
        raw = trace([0], 10, mode="snapshot_fallback", occupancy=1.0)
        raw["quality"]["spanSeconds"] = 0
        result = self.solve(raw, overrides={"100": 1440})
        coupling = result["coupling"]
        self.assertEqual(coupling["traceMode"], "snapshot_fallback")
        self.assertEqual(coupling["constrainedExitEdges"], ["r_200_f"])
        for side in ("baseline", "candidate"):
            metrics = coupling[side + "Metrics"]
            self.assertEqual(metrics["exitTotalQuota"], 0)
            self.assertEqual(metrics["exitActualDepartures"], 0)
            self.assertEqual(metrics["arrivedTrips"], 0)
            self.assertGreater(metrics["exitHeldVehicleSeconds"], 0)
            self.assertGreater(metrics["exitBlockedCount"], 0)
            self.assertGreater(metrics["internalWaitingVehicleSeconds"], 0)
            final = result["playback"][side + "Frames"][-1]
            self.assertTrue(any(v[5] == 200 and v[3] < 0.1 for v in final["v"]))
            self.assertTrue(any(v[5] == 100 and v[3] < 0.1 and v[8] > 0.75 for v in final["v"]))

    def test_partial_occupancy_throttles_shared_multilane_quota_and_releases(self):
        metrics = {}
        for occupancy in (0.0, 0.9):
            raw = trace([14, 14, 14, 14], occupancy=occupancy, storage=26, downstream_departures=1,
                        saturation=2.0)
            real_step = solver.libsumo.simulationStep
            arrivals_by_bin = [0] * 8
            steps = 0

            def step():
                nonlocal steps
                real_step()
                arrivals_by_bin[steps // 30] += solver.libsumo.simulation.getArrivedNumber()
                steps += 1

            with patch.object(solver.libsumo, "simulationStep", side_effect=step):
                result = self.solve(raw, subnetwork=network(lanes=2))
            quota = math.floor(min(2 * 15, 26 * (1 - occupancy) + 1))
            self.assertTrue(all(n <= quota for n in arrivals_by_bin))
            for side in ("baselineMetrics", "candidateMetrics"):
                actual = result["coupling"][side]
                self.assertEqual(actual["exitTotalQuota"], 4 * quota)
                self.assertLessEqual(actual["exitActualDepartures"], actual["exitTotalQuota"])
                self.assertEqual(actual["exitActualDepartures"], actual["arrivedTrips"])
            metrics[occupancy] = result["coupling"]["baselineMetrics"]
        self.assertGreater(metrics[0.0]["exitActualDepartures"], metrics[0.9]["exitActualDepartures"])
        self.assertEqual(metrics[0.9]["exitActualDepartures"], metrics[0.9]["exitTotalQuota"])
        self.assertGreater(metrics[0.9]["exitHeldVehicleSeconds"], metrics[0.0]["exitHeldVehicleSeconds"])

    def test_short_exit_cannot_be_skipped_between_steps(self):
        subnetwork = network(lanes=2)
        subnetwork["nodes"][2]["x"] = 107  # Two metres, shorter than one step of travel.
        result = self.solve(trace([18] * 4, occupancy=1.0), subnetwork=subnetwork)
        for side in ("baselineMetrics", "candidateMetrics"):
            metrics = result["coupling"][side]
            self.assertEqual(metrics["arrivedTrips"], 0)
            self.assertEqual(metrics["exitActualDepartures"], 0)
            self.assertGreater(metrics["exitHeldVehicleSeconds"], 0)

    def test_missing_occupancy_releases_and_missing_capacity_uses_lane_defaults(self):
        raw = trace([14] * 4, occupancy=1.0, storage=None, saturation=None)
        raw["bins"][1]["exits"][0]["downstreamOccupancy"] = None
        raw["bins"][2]["exits"][0]["downstreamOccupancy"] = 0.0
        result = self.solve(raw)
        for side in ("baselineMetrics", "candidateMetrics"):
            metrics = result["coupling"][side]
            self.assertEqual(metrics["exitTotalQuota"], math.floor(min(0.48 * 15, 48 / 7.5)))
            self.assertGreater(metrics["arrivedTrips"], metrics["exitActualDepartures"])

    def test_exit_gate_takes_priority_over_metering_on_same_vehicle(self):
        raw = trace([18] * 4, occupancy=1.0, exit_road=100)
        coupled = self.solve(raw, strategy="entrance_metering")["coupling"]
        self.assertEqual(coupled["candidateMetrics"]["exitActualDepartures"], 0)
        self.assertGreater(coupled["candidateMetrics"]["exitHeldVehicleSeconds"], 0)

    def test_insertion_backlog_recommends_wider_subnetwork(self):
        result = self.solve(trace([100] * 4, occupancy=1.0))
        coupling = result["coupling"]
        metrics = coupling["baselineMetrics"]
        self.assertGreater(metrics["insertionBacklogPeak"], 0.25 * metrics["plannedTrips"])
        self.assertGreater(metrics["insertionBacklogEnd"], 0)
        self.assertEqual(metrics["unfinishedTrips"], metrics["plannedTrips"])
        self.assertEqual(coupling["fidelity"]["status"], "widen_recommended")
        self.assertEqual(coupling["fidelity"]["recommendedHops"], 3)
        self.assertIn("insertion boundary", coupling["fidelity"]["reasons"][0])

    def test_fidelity_checks_quality_and_severe_queue_mismatch(self):
        raw = trace([1])
        metrics = dict(plannedTrips=1, insertionBacklogPeak=0)
        summary = [dict(roadId=100, maxQueue=0)]
        self.assertEqual(evaluate_baseline_fidelity(normalize_trace(raw), metrics, summary, network(), 2)["status"], "aligned")
        raw["quality"]["internalBalanceFallbackEdges"] = 1
        self.assertEqual(evaluate_baseline_fidelity(normalize_trace(raw), metrics, summary, network(), 2)["status"], "caution")
        raw["bins"][0]["entries"][0]["queueVehicles"] = 20
        self.assertEqual(evaluate_baseline_fidelity(normalize_trace(raw), metrics, summary, network(), 2)["status"],
                         "widen_recommended")
