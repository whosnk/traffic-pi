import json
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import patch

from integrations.local_sumo import solver
from integrations.local_sumo.params import DEFAULT_PARAMS, load_params_store, normalize_params
from test_abstreet_stage1 import two_hop_network


class Stage3ParamsTest(unittest.TestCase):
    def setUp(self):
        self.network = two_hop_network()
        self.sumo = solver.libsumo

    def solve(self, **params):
        return solver.solve(dict(subnetwork=self.network, params=params))

    def test_normalization_and_store_precedence(self):
        self.assertEqual(normalize_params(None, {}), DEFAULT_PARAMS)
        raw = dict(scope=dict(hops=9, durationSeconds=59, stepLength=0.25),
                   demand=dict(flowScale=8, entryOverridesVph={'21': 4000, '22': -1, 'bad': 10},
                               vehicleMix=dict(car=6, bus=3, truck=-1)),
                   driver=dict(carFollowModel='invalid', minGap=float('nan'), tau=9),
                   mitigation=dict(meteringHighOcc=0.4, meteringLowOcc=0.9, rerouteRatio=-1))
        params = normalize_params(raw, {'seed': 0})
        self.assertEqual(params['scope'], dict(hops=3, durationSeconds=60, stepLength=0.5, seed=0))
        self.assertEqual(params['demand'], dict(flowScale=2.0, entryOverridesVph={'21': 3600, '22': 0},
                                                vehicleMix=dict(car=2/3, bus=1/3, truck=0)))
        self.assertEqual((params['driver']['carFollowModel'], params['driver']['minGap'], params['driver']['tau']),
                         ('Krauss', 2.2, 3.0))
        self.assertAlmostEqual(params['mitigation']['meteringLowOcc'], 0.35)
        self.assertEqual(params['mitigation']['rerouteRatio'], 0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / '.traffic-pi' / 'params' / 'my_scenario.json'
            path.parent.mkdir(parents=True)
            stored = dict(scope=dict(durationSeconds=120, seed=99), demand=dict(flowScale=0.5, vehicleMix=dict(car=1)),
                          mitigation=dict(strategy='reroute'))
            path.write_text(json.dumps(dict(schemaVersion=1, params=stored)), encoding='utf-8')
            self.assertEqual(load_params_store('my/scenario', root), stored)
            self.assertIsNone(load_params_store('missing', root))
            path.write_text('{broken', encoding='utf-8')
            self.assertIsNone(load_params_store('my/scenario', root))

        legacy = dict(subnetwork=self.network, durationSeconds=60, seed=0, vehicleMix=dict(bus=1),
                      strategy='entrance_metering')
        with patch.object(solver, 'load_params_store', return_value=stored) as load:
            result = solver.solve(legacy)
            explicit = solver.solve(dict(legacy, params=dict(scope=dict(durationSeconds=65, seed=8))))
        load.assert_called_once()
        self.assertEqual(result['appliedParams']['scope'], dict(hops=2, durationSeconds=60, stepLength=1.0, seed=0))
        self.assertEqual(result['appliedParams']['demand']['vehicleMix'], dict(car=0, bus=1, truck=0))
        self.assertEqual(result['appliedParams']['demand']['flowScale'], 0.5)
        self.assertEqual(result['strategy'], 'entrance_metering')
        self.assertEqual(explicit['appliedParams']['scope']['seed'], 8)
        self.assertEqual(explicit['playback']['durationSeconds'], 65)
        self.assertEqual(explicit['appliedParams']['demand']['flowScale'], 1.0)

    def test_half_second_steps_sample_and_render_whole_seconds(self):
        with patch.object(self.sumo, 'simulationStep', wraps=self.sumo.simulationStep) as step:
            result = self.solve(scope=dict(stepLength=0.5))
        self.assertEqual(step.call_count, 2 * 600)
        for name in ('baseline', 'candidate'):
            samples = result['comparison'][name + 'Samples']
            frames = result['playback'][name + 'Frames']
            self.assertEqual([s['simulationTime'] for s in samples], list(range(28800, 29101, 5)))
            self.assertEqual(len(samples), 61)
            self.assertEqual([f['t'] for f in frames], list(range(301)))
            self.assertTrue(any(f['v'] and f['tls'] for f in frames))

    def test_scope_can_narrow_the_supplied_network(self):
        result = self.solve(scope=dict(hops=1, durationSeconds=60))
        self.assertEqual((result['hops'], result['appliedParams']['scope']['hops']), (1, 1))
        self.assertEqual(result['subnetworkStats']['nodeCount'], 5)

    def test_demand_scale_and_grouped_entry_override(self):
        low = self.solve(demand=dict(flowScale=0.6))
        high = self.solve(demand=dict(flowScale=1.5))
        self.assertGreater(high['subnetworkStats']['plannedTrips'], low['subnetworkStats']['plannedTrips'])
        for metric in ('meanQueue', 'passedVehicles'):
            self.assertGreater(sum(a[metric] for a in high['comparison']['baseline']),
                               sum(a[metric] for a in low['comparison']['baseline']))
        self.assertEqual(high['entryRoads'], low['entryRoads'])
        entry = high['entryRoads'][0]
        rid = entry['roadId']
        self.assertGreater(entry['baseFlowVph'], 0)
        self.assertTrue(any(road['id'] == rid and road['name'] == entry['name'] for road in self.network['roads']))

        starts = []
        real_start = self.sumo.start

        def read_entry_trips(args):
            root = ET.parse(args[args.index('-r') + 1])
            starts.append([vehicle.attrib['id'] for vehicle in root.iter('vehicle')
                           if vehicle.find('route').attrib['edges'].split()[0].split('_')[1] == str(rid)])
            return real_start(args)

        with patch.object(self.sumo, 'start', side_effect=read_entry_trips):
            self.solve(demand=dict(entryOverridesVph={str(rid): 0}))
            self.solve(demand=dict(flowScale=0.6, entryOverridesVph={str(rid): 720}))
        self.assertEqual(starts[:2], [[], []])
        self.assertEqual(len(starts[2]), 60)  # 720 veh/h over 300 seconds, across all starts on the road.
        self.assertEqual(starts[2], starts[3])

    def test_all_driver_models_load_without_warnings(self):
        road = next(r for r in self.network['roads'] if r['isTarget'])
        self.network.update(roads=[dict(road, centerPoints=[[0, 0], [1000, 0]], fwdQueue=0, backQueue=0,
                                        fwdActive=0, backActive=0)],
                            nodes=[dict(id=road['srcI'], x=0, y=0, hop=1, boundary=True),
                                   dict(id=road['dstI'], x=1000, y=0, hop=0, boundary=False)])
        real_start = self.sumo.start
        with tempfile.TemporaryDirectory() as tmp:
            for model in ('Krauss', 'IDM', 'Wiedemann'):
                with self.subTest(model=model):
                    logs = []

                    def start_with_diagnostics(args):
                        root = ET.parse(args[args.index('-r') + 1])
                        for vtype in root.iter('vType'):
                            self.assertEqual(vtype.get('carFollowModel'), model)
                            self.assertEqual('sigma' in vtype.attrib, model == 'Krauss')
                            self.assertEqual((vtype.get('lcStrategic'), vtype.get('lcCooperative'), vtype.get('lcSpeedGain')),
                                             ('1.5', '0.7', '1.4'))
                        log = Path(tmp) / f'{model}-{len(logs)}.log'
                        logs.append(log)
                        args[args.index('--no-warnings') + 1] = 'false'
                        real_start([*args, '--error-log', str(log)])
                        self.assertEqual(self.sumo.vehicletype.getTau('car'), 1.4)
                        self.assertEqual(self.sumo.vehicletype.getMinGap('car'), 2.8)
                        self.assertEqual(self.sumo.vehicletype.getAccel('car'), 3.0)
                        self.assertEqual(self.sumo.vehicletype.getDecel('car'), 5.0)
                        self.assertLess(self.sumo.vehicletype.getAccel('bus'), 3.0)

                    driver = dict(carFollowModel=model, minGap=2.8, tau=1.4, accel=3, decel=5, sigma=0.2,
                                  lcStrategic=1.5, lcCooperative=0.7, lcSpeedGain=1.4)
                    with patch.object(self.sumo, 'start', side_effect=start_with_diagnostics):
                        result = self.solve(scope=dict(durationSeconds=60, stepLength=0.5),
                                            demand=dict(flowScale=0.5), driver=driver)
                    self.assertEqual(result['appliedParams']['driver'], driver)
                    self.assertTrue(any(f['v'] for f in result['playback']['candidateFrames']))
                    self.assertEqual([log.read_text(encoding='utf-8') for log in logs], ['', ''])

    def test_signal_delta_and_cycle_lock(self):
        for lock_cycle in (False, True):
            with self.subTest(lock_cycle=lock_cycle):
                result = self.solve(scope=dict(durationSeconds=60), mitigation=dict(
                    strategy='signal_timing', signalGreenDeltaSec=12, minGreenSec=8, lockCycle=lock_cycle))
                baseline = [s['durationSeconds'] for s in result['signalPlan']['stages']]
                candidate = [s['durationSeconds'] for s in result['candidateSignalPlan']['stages']]
                self.assertEqual(sum(candidate) - sum(baseline), 0 if lock_cycle else 12)
                self.assertEqual(sum(max(0, after - before) for before, after in zip(baseline, candidate)), 12)
                self.assertTrue(all(after >= 8 for before, after in zip(baseline, candidate) if after < before))

    def test_metering_interval_and_occupancy_hysteresis(self):
        releases, holds = [], []
        real_set_speed = self.sumo.vehicle.setSpeed

        def occupancy(_):
            now = self.sumo.simulation.getTime()
            return 0.50 if now >= 180 else 0.65 if now >= 120 else 0.75 if now >= 60 else 0

        def set_speed(vid, speed):
            now = self.sumo.simulation.getTime()
            lane = self.sumo.vehicle.getLaneID(vid)
            if speed == 0:
                holds.append(now)
            elif (now < 60 or now >= 180) and self.sumo.vehicle.getLanePosition(vid) > max(5, self.sumo.lane.getLength(lane) - 18):
                releases.append(now)
            return real_set_speed(vid, speed)

        with patch.object(self.sumo.edge, 'getLastStepOccupancy', side_effect=occupancy), \
             patch.object(self.sumo.vehicle, 'setSpeed', side_effect=set_speed):
            result = self.solve(mitigation=dict(strategy='entrance_metering', meteringIntervalSec=4,
                                                meteringHighOcc=0.75, meteringLowOcc=0.50))
        self.assertEqual(result['strategy'], 'entrance_metering')
        self.assertGreater(len(releases), 2)
        self.assertTrue(all(b - a >= 4 for a, b in zip(releases, releases[1:])))
        self.assertTrue(any(now < 60 for now in holds))
        self.assertTrue(all(now < 60 or now >= 180 for now in holds))
        self.assertTrue(any(now >= 180 for now in holds))

    def test_reroute_preserves_od_and_marks_deterministic_subset(self):
        files = []
        real_start = self.sumo.start

        def read_routes(args):
            tree = ET.parse(args[args.index('-r') + 1])
            files.append({v.get('id'): v.find('route').get('edges').split() for v in tree.iter('vehicle')})
            return real_start(args)

        with patch.object(self.sumo, 'start', side_effect=read_routes):
            result = self.solve(mitigation=dict(strategy='reroute', rerouteRatio=0.6))
            self.solve(mitigation=dict(strategy='reroute', rerouteRatio=0.6))
            all_alternatives = self.solve(mitigation=dict(strategy='reroute', rerouteRatio=1))
        baseline, candidate = files[:2]
        self.assertEqual(files[:2], files[2:4])
        self.assertEqual(baseline.keys(), candidate.keys())
        changed = {vid for vid, route in candidate.items() if route != baseline[vid]}
        all_changed = {vid for vid, route in files[5].items() if route != files[4][vid]}
        self.assertEqual(len(changed), round(0.6 * len(all_changed)))
        self.assertTrue(changed <= all_changed)
        target = f"r_{self.network['targetRoadId']}_f"
        for vid in changed:
            self.assertIn(target, baseline[vid])
            self.assertNotIn(target, candidate[vid])
            self.assertEqual((baseline[vid][0], baseline[vid][-1]), (candidate[vid][0], candidate[vid][-1]))
        visible = {v[9] for f in result['playback']['candidateFrames'] for v in f['v'] if v[4] == 'rerouted'}
        self.assertTrue(visible and visible <= changed)
        self.assertTrue(all(v[4] == 'normal' for f in all_alternatives['playback']['baselineFrames'] for v in f['v']))

    def test_closure_only_changes_candidate_at_requested_times(self):
        events = []
        real_set_disallowed = self.sumo.lane.setDisallowed

        def set_disallowed(lane, classes):
            real_set_disallowed(lane, classes)
            events.append((self.sumo.simulation.getTime(), lane, classes, set(self.sumo.lane.getDisallowed(lane))))

        with patch.object(self.sumo.lane, 'setDisallowed', side_effect=set_disallowed):
            result = self.solve(scope=dict(durationSeconds=60, stepLength=0.5), mitigation=dict(
                strategy='incident_closure', closure=dict(laneIndex=5, startSec=20, endSec=45)))
        self.assertEqual(result['strategy'], 'incident_closure')
        lane = f"r_{self.network['targetRoadId']}_f_1"
        classes = ['passenger', 'bus', 'truck']
        self.assertEqual(events, [(20, lane, classes, set(classes)), (45, lane, [], set())])
        self.assertNotEqual(result['playback']['baselineFrames'], result['playback']['candidateFrames'])


if __name__ == '__main__':
    unittest.main()
