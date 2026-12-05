import unittest
from unittest.mock import patch

from integrations.local_sumo import screener, solver
from test_abstreet_stage1 import two_hop_network
from test_milestone_a_trace import network, trace


class SumoMitigationScreenerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.payload = dict(subnetwork=two_hop_network(), scenarioId="test-sumo-mitigation-screener", autoGuessSignals=False)
        with patch.object(solver, "_build_local_network", wraps=solver._build_local_network) as build, \
                patch.object(solver, "_write_routes", wraps=solver._write_routes) as routes, \
                patch.object(solver.libsumo, "start", wraps=solver.libsumo.start) as start, \
                patch.object(solver.libsumo.vehicle, "getPosition", side_effect=AssertionError("screen rendered a frame")):
            cls.result = screener.screen(cls.payload)
            cls.build_count, cls.route_count, cls.started_runs = build.call_count, routes.call_count, start.call_count

    def test_two_hop_screen_reuses_demand_and_compiles_once(self):
        result = self.result
        matrix = result["matrix"]
        self.assertEqual(result["models"], ["Krauss", "IDM"])
        self.assertEqual(len(matrix), 4)
        self.assertEqual(self.build_count, 1)
        self.assertEqual(self.route_count, 1)
        self.assertEqual(result["runCount"], 4 + 2 * len(matrix))
        self.assertEqual(result["runCount"], self.started_runs)
        self.assertEqual(result["equivalentSimSeconds"], result["runCount"] * 300)
        self.assertLess(result["elapsedMs"], 4000)
        print(f"Two-hop 300s screen: {result['runCount']} runs in {result['elapsedMs'] / 1000:.3f}s")
        self.assertEqual(result["baselineContext"]["approaches"], result["baselineSamples"][0]["approaches"])
        verdicts = list(screener.VERDICT_LABELS)
        self.assertEqual(matrix, sorted(matrix, key=lambda row: verdicts.index(row["verdict"])))
        for row in matrix:
            self.assertEqual(set(row["evaluations"]), {"Krauss", "IDM"})
            self.assertEqual(row["id"], row["candidateId"])
            self.assertEqual(row["evaluations"]["IDM"]["model"], "IDM")
        self.assertTrue(result["candidates"])
        self.assertEqual(result["candidates"][0]["verdict"], "recommended")
        self.assertTrue(all(row["verdict"] != "fragile_intercepted" for row in result["candidates"]))

    def test_saturated_exits_raise_attribution_and_preserve_headless_metrics(self):
        results = []
        for occupancy in (0.0, 1.0):
            raw = trace([18] * 4, occupancy=occupancy)
            payload = dict(self.payload, subnetwork=network(), trace=raw, strictTraceOnly=True, durationSeconds=60)
            result = screener.screen(payload)
            a = result["attribution"]
            percentages = [a[key] for key in ("downstreamSpillbackPct", "signalBottleneckPct", "weavingDemandPct")]
            self.assertEqual(sum(percentages), 100.0)
            self.assertTrue(all(p >= 0 and round(p, 1) == p for p in percentages))
            self.assertEqual(a["probes"][0]["pct"], a["downstreamSpillbackPct"])
            self.assertEqual(a["probes"][0]["counterfactual"]["exitHeldVehicleSeconds"], 0)
            self.assertEqual(result["runCount"], 3 + 2 * len(result["matrix"]))
            results.append(result)
        open_exit, blocked = results
        self.assertGreater(blocked["attribution"]["downstreamSpillbackPct"],
                           open_exit["attribution"]["downstreamSpillbackPct"])
        self.assertGreater(blocked["attribution"]["baselineExitHeld"], 0)
        detailed = solver.solve({**payload, **blocked["matrix"][0]["solvePatch"]})
        self.assertEqual(blocked["coupling"]["baselineMetrics"], detailed["coupling"]["baselineMetrics"])

    def test_solve_replays_screened_krauss_plan_and_critical_moment(self):
        result = self.result
        candidate = next(row for row in result["candidates"] if row["kind"] == "signal_timing")
        patch = candidate["solvePatch"]
        self.assertEqual(candidate["durations"], patch["candidateSignalDurations"])
        # The replay must use durations even when its green-delta parameter changes.
        replay = solver.solve({**self.payload, **patch, "params": {"mitigation": {
            **patch["params"]["mitigation"], "signalGreenDeltaSec": 2.0}}})
        for output in (result, replay):
            with self.subTest(engine=output["engine"]):
                center = next(node for node in output["subnetworkIntersections"]
                              if node["id"] == output["centerIntersectionId"])
                self.assertTrue(center["isCenter"])
                self.assertEqual(center["center"], [320, 320])
                self.assertGreaterEqual(len(center["polygon"]), 3)
                self.assertTrue(center["turningArcs"])
                self.assertTrue(all(len(arc) >= 2 for arc in center["turningArcs"]))
                self.assertEqual(center["control"], "signal")
        self.assertEqual(result["subnetworkIntersections"], replay["subnetworkIntersections"])
        self.assertEqual([s["durationSeconds"] for s in replay["candidateSignalPlan"]["stages"]], candidate["durations"])
        comparison = replay["comparison"]
        evaluation = candidate["evaluations"]["Krauss"]
        for side, field in (("baseline", "Before"), ("candidate", "After")):
            rows = comparison[side]
            self.assertEqual(rows[0]["waitingVehicleSeconds"], evaluation[f"targetWaiting{field}"])
            self.assertEqual(sum(r["waitingVehicleSeconds"] for r in rows), evaluation[f"networkWaiting{field}"])
            self.assertEqual(rows[0]["passedVehicles"], evaluation[f"throughput{field}"])
            self.assertEqual(replay["coupling"][side + "Metrics"]["exitHeldVehicleSeconds"], evaluation[f"exitHeld{field}"])
            self.assertEqual(len(comparison[side + "Samples"]), 61)
            self.assertTrue(replay["playback"][side + "Frames"])

        def queues(sample):
            return [row["queueVehicles"] for row in sample["approaches"]]

        before, after = max(zip(comparison["baselineSamples"][2:], comparison["candidateSamples"][2:]),
                            key=lambda p: (queues(p[0])[0] - queues(p[1])[0],
                                           sum(queues(p[0])) - sum(queues(p[1])), queues(p[0])[0]))
        critical = replay["criticalMoment"]
        self.assertEqual(critical["simulationTime"], before["simulationTime"])
        self.assertEqual(critical["tSec"], before["simulationTime"] - comparison["startTime"])
        self.assertEqual((critical["baselineQueue"], critical["candidateQueue"]), (queues(before)[0], queues(after)[0]))
        self.assertIn("排队分水岭", critical["label"])

    def test_unsignalized_network_supports_metering_reroute_and_wiedemann(self):
        net = two_hop_network()
        for node in net["nodes"]:
            node["signalized"] = False
        result = screener.screen(dict(self.payload, subnetwork=net, durationSeconds=60, models=["Wiedemann"]))
        self.assertIsNone(result["baselineContext"]["signal"])
        self.assertTrue(all(node["control"] == "priority" for node in result["subnetworkIntersections"]))
        self.assertFalse(result["attribution"]["probes"][1]["ran"])
        self.assertEqual({item["kind"] for item in result["matrix"]}, {"entrance_metering", "reroute"})
        self.assertEqual(result["runCount"], 3 + len(result["matrix"]))
        for item in result["matrix"]:
            self.assertEqual(set(item["evaluations"]), {"Wiedemann"})
            self.assertIsNone(item["solvePatch"]["candidateSignalDurations"])

    def test_empty_demand_uses_priors_and_offers_no_noop_candidate(self):
        raw = trace([0] * 4, occupancy=0.0)
        result = screener.screen(dict(self.payload, subnetwork=network(), trace=raw, strictTraceOnly=True,
                                      durationSeconds=0, models=["Krauss"]))
        self.assertEqual(result["subnetworkStats"]["plannedTrips"], 0)
        self.assertEqual(result["equivalentSimSeconds"], result["runCount"] * 60)
        self.assertEqual(result["attribution"]["weavingDemandPct"], 100.0)
        self.assertEqual(result["matrix"][0]["verdict"], "marginal")
        self.assertEqual(result["candidates"], [])

    def test_equivalent_green_plans_are_not_run_twice(self):
        center = self.payload["subnetwork"]["centerIntersectionId"]
        phase = dict(greenSec=35, yellowSec=3, allowedMovements=[])
        result = screener.screen(dict(self.payload, durationSeconds=60, models=["Krauss"],
                                      params=dict(mitigation=dict(minGreenSec=30)),
                                      signalOverrides={center: dict(enabled=True, mode="fixed", phases=[phase, phase])}))
        signal, = [row for row in result["matrix"] if row["kind"] == "signal_timing"]
        self.assertEqual(signal["id"], "sumo-signal-balanced")
        self.assertEqual(sorted(signal["durations"]), [3, 3, 30, 40])
        replay = solver.solve(dict(self.payload, durationSeconds=60,
                                   candidateSignalDurations=[37.5, 45.5]))
        self.assertEqual([s["durationSeconds"] for s in replay["candidateSignalPlan"]["stages"]], [37.5, 3, 45.5, 3])

    def test_explicit_durations_replace_actuation_only_in_candidate(self):
        center = self.payload["subnetwork"]["centerIntersectionId"]
        phase = dict(greenSec=30, yellowSec=3, minDurSec=8, maxDurSec=45, allowedMovements=[])
        payload = dict(self.payload, durationSeconds=60, models=["Krauss"],
                       signalOverrides={center: dict(enabled=True, mode="actuated", phases=[phase, phase])})
        signal = next(row for row in screener.screen(payload)["matrix"] if row["kind"] == "signal_timing")
        self.assertIsNone(signal["solvePatch"]["candidateSignalDurations"])
        result = solver.solve(dict(payload, candidateSignalDurations=[19.5, 21.5]))
        self.assertFalse(result["signalPlan"]["stages"][0]["fixed"])
        stages = result["candidateSignalPlan"]["stages"]
        self.assertTrue(all(s["fixed"] for s in stages))
        self.assertEqual([s["durationSeconds"] for s in stages], [19.5, 3, 21.5, 3])


if __name__ == "__main__":
    unittest.main()
