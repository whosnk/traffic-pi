import unittest
from solver import solve


class LocalSumoSolverTest(unittest.TestCase):
    def test_two_hop_subnetwork_dual_round_solves_fast(self):
        # Synthetic 2-hop cross + downstream corridor using A/B Street-like coordinates
        subnetwork = {
            "hops": 2,
            "centerIntersectionId": 10,
            "targetRoadId": 101,
            "targetRoadName": "测试主干道",
            "simulationTime": 28800.0,
            "randomSeed": 42,
            "subnetworkRoadIds": [101, 102, 103, 104, 105],
            "nodes": [
                {"id": 10, "x": 200.0, "y": 200.0, "hop": 0, "signalized": True, "boundary": False},
                {"id": 11, "x": 80.0, "y": 200.0, "hop": 1, "signalized": False, "boundary": False},
                {"id": 12, "x": 320.0, "y": 200.0, "hop": 1, "signalized": False, "boundary": True},
                {"id": 13, "x": 200.0, "y": 80.0, "hop": 1, "signalized": False, "boundary": True},
                {"id": 14, "x": 200.0, "y": 320.0, "hop": 1, "signalized": False, "boundary": True},
                {"id": 15, "x": 0.0, "y": 200.0, "hop": 2, "signalized": False, "boundary": True},
            ],
            "roads": [
                {"id": 105, "name": "上游引道", "srcI": 15, "dstI": 11, "lengthMeters": 80, "speedLimitMps": 13.9, "fwdLanes": 2, "backLanes": 1, "centerPoints": [[0, 200], [80, 200]], "fwdQueue": 4, "backQueue": 0, "fwdActive": 6, "backActive": 2, "fwdFlowPerHour": 500, "backFlowPerHour": 200, "isTarget": False},
                {"id": 101, "name": "测试主干道", "srcI": 11, "dstI": 10, "lengthMeters": 120, "speedLimitMps": 13.9, "fwdLanes": 2, "backLanes": 2, "centerPoints": [[80, 200], [200, 200]], "fwdQueue": 14, "backQueue": 2, "fwdActive": 18, "backActive": 4, "fwdFlowPerHour": 720, "backFlowPerHour": 260, "isTarget": True},
                {"id": 102, "name": "下游东段", "srcI": 10, "dstI": 12, "lengthMeters": 120, "speedLimitMps": 13.9, "fwdLanes": 2, "backLanes": 2, "centerPoints": [[200, 200], [320, 200]], "fwdQueue": 2, "backQueue": 4, "fwdActive": 6, "backActive": 7, "fwdFlowPerHour": 450, "backFlowPerHour": 320, "isTarget": False},
                {"id": 103, "name": "北向支路", "srcI": 13, "dstI": 10, "lengthMeters": 120, "speedLimitMps": 11.1, "fwdLanes": 1, "backLanes": 1, "centerPoints": [[200, 80], [200, 200]], "fwdQueue": 3, "backQueue": 1, "fwdActive": 5, "backActive": 3, "fwdFlowPerHour": 260, "backFlowPerHour": 180, "isTarget": False},
                {"id": 104, "name": "南向支路", "srcI": 10, "dstI": 14, "lengthMeters": 120, "speedLimitMps": 11.1, "fwdLanes": 1, "backLanes": 1, "centerPoints": [[200, 200], [200, 320]], "fwdQueue": 1, "backQueue": 2, "fwdActive": 3, "backActive": 4, "fwdFlowPerHour": 220, "backFlowPerHour": 200, "isTarget": False},
            ],
        }
        result = solve({"subnetwork": subnetwork, "durationSeconds": 120, "strategy": "auto", "seed": 42})
        self.assertTrue(result["ok"])
        self.assertEqual(result["engine"], "sumo-libsumo")
        self.assertEqual(result["strategy"], "signal_timing")
        self.assertGreater(len(result["playback"]["baselineFrames"]), 100)
        self.assertEqual(
            len(result["comparison"]["baselineSamples"]),
            len(result["comparison"]["candidateSamples"]),
        )
        # Ensure real vehicles were simulated and coordinates remain near [0..320, 80..320]
        non_empty = [f for f in result["playback"]["baselineFrames"] if f["v"]]
        self.assertGreater(len(non_empty), 10)
        sample_v = non_empty[len(non_empty) // 2]["v"][0]
        self.assertGreaterEqual(sample_v[0], -20)
        self.assertLessEqual(sample_v[0], 340)
        self.assertGreaterEqual(sample_v[1], 40)
        self.assertLessEqual(sample_v[1], 360)

        # Also test entrance_metering explicitly
        meter_res = solve({"subnetwork": subnetwork, "durationSeconds": 90, "strategy": "entrance_metering", "seed": 42})
        self.assertTrue(meter_res["ok"])
        self.assertEqual(meter_res["strategy"], "entrance_metering")
        print(f"SUMO 2-hop solve elapsed: {result['elapsedMs']} ms (signal), {meter_res['elapsedMs']} ms (metering)")


if __name__ == "__main__":
    unittest.main()
