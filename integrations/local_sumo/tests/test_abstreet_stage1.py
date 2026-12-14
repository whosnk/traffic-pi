import json
import math
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from integrations.local_sumo.geometry import GeoProjector, extract_micro_geometry, generate_context_buildings
from integrations.local_sumo.solver import (_build_local_network, _extract_signal_bars, _extract_subnetwork_intersections,
                                           libsumo, solve, sumolib)


def two_hop_network():
    # Five signalized city intersections, with two-lane arterials and smaller cross streets.
    grid = [(x, y) for x in range(-2, 3) for y in range(-2, 3) if abs(x) + abs(y) <= 2]
    ids = {point: i + 10 for i, point in enumerate(grid)}
    nodes = [dict(id=ids[x, y], x=320 + 140*x, y=320 + 110*y, hop=abs(x) + abs(y),
                  signalized=abs(x) + abs(y) < 2, boundary=abs(x) + abs(y) == 2) for x, y in grid]
    coords = {n['id']: [n['x'], n['y']] for n in nodes}
    roads = []
    for x, y in grid:
        for dx, dy in ((1, 0), (0, 1)):
            if (x + dx, y + dy) not in ids:
                continue
            src, dst = ids[x, y], ids[x + dx, y + dy]
            major = bool(dx)
            roads.append(dict(id=len(roads) + 101, srcI=src, dstI=dst, name=f'Road {len(roads) + 101}',
                              speedLimitMps=13.9 if major else 11.1, fwdLanes=2 if major else 1,
                              backLanes=2 if major else 1, centerPoints=[coords[src], coords[dst]],
                              fwdQueue=10 if major else 2, backQueue=3, fwdActive=12 if major else 5,
                              fwdFlowPerHour=630 if major else 290, backFlowPerHour=260,
                              isTarget=(x, y, dx) == (-1, 0, 1)))
    target = next(r for r in roads if r['isTarget'])
    return dict(hops=2, centerIntersectionId=ids[0, 0], targetRoadId=target['id'], targetRoadName=target['name'],
                simulationTime=28800, randomSeed=42, subnetworkRoadIds=[r['id'] for r in roads], nodes=nodes, roads=roads)


class AbstreetStage1Test(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.network = two_hop_network()
        start = time.perf_counter()
        cls.result = solve(dict(subnetwork=cls.network, scenarioId="test-abstreet-stage1"))
        cls.elapsed = time.perf_counter() - start

    def test_legacy_keys_and_default_intervals(self):
        result = self.result
        self.assertTrue(result['ok'])
        self.assertEqual(result['engine'], 'sumo-libsumo')
        self.assertTrue(result['abstreetLiveReady'])
        self.assertNotIn('schemaVersion', result)
        self.assertLessEqual(set('ok engine elapsedMs hops centerIntersectionId targetRoadId targetRoadName '
                                 'subnetworkRoadIds strategy strategyTitle strategyDescription availableStrategies '
                                 'subnetworkStats signalBars comparison playback'.split()), result.keys())
        self.assertLessEqual(set('nodeCount roadCount compiledEdgeCount signalizedJunctions plannedTrips'.split()),
                             result['subnetworkStats'].keys())
        self.assertTrue(all(len(bar) == 4 for bar in result['signalBars']))
        comparison, playback = result['comparison'], result['playback']
        self.assertLessEqual(set('baseline candidate baselineSamples candidateSamples startTime duration selected message'.split()),
                             comparison.keys())
        self.assertLessEqual(set('id title kind intersectionId durations reason impact'.split()), comparison['selected'].keys())
        self.assertEqual((comparison['duration'], playback['durationSeconds'], playback['frameStepSeconds']), (300, 300, 1))
        self.assertLess(self.elapsed, 3.0)
        print(f'A/B Street 300s paired solve: {self.elapsed:.3f}s')
        for name in ('baseline', 'candidate'):
            self.assertLessEqual(set('roadId name meanQueue maxQueue waitingVehicleSeconds passedVehicles endQueue'.split()),
                                 comparison[name][0].keys())
            samples, frames = comparison[name + 'Samples'], playback[name + 'Frames']
            self.assertEqual([s['simulationTime'] for s in samples], list(range(28800, 29101, 5)))
            self.assertLessEqual({'simulationTime', 'approaches', 'currentStage'}, samples[0].keys())
            self.assertLessEqual(set('roadId name toIntersectionId queueVehicles currentWaitingSeconds waitingAtIntersection '
                                     'occupancy downstreamOccupancy passedVehicles'.split()), samples[0]['approaches'][0].keys())
            self.assertEqual([f['t'] for f in frames], list(range(301)))
            self.assertTrue(all({'t', 'v', 's', 'q'} <= f.keys() for f in frames))

    def test_multiclass_tuples(self):
        classes_by_round = []
        for name in ('baseline', 'candidate'):
            classes = {}
            braking = set()
            for frame in self.result['playback'][name + 'Frames']:
                for x, y, angle, speed, role, rid, direction, lane, frac, vid, kind, brake in frame['v']:
                    self.assertTrue(all(math.isfinite(n) for n in (x, y, angle, speed)))
                    self.assertEqual(role, 'normal')
                    self.assertIn(direction, ('f', 'b') if rid is not None else ('',))
                    self.assertIs(type(lane), int)
                    self.assertTrue(0 <= frac <= 1)
                    self.assertTrue(vid)
                    self.assertEqual(classes.setdefault(vid, kind), kind)
                    braking.add(brake)
            self.assertEqual(set(classes.values()), {0, 1, 2})
            self.assertEqual(braking, {0, 1})
            classes_by_round.append(classes)
        baseline, candidate = classes_by_round
        self.assertTrue(baseline.keys() & candidate.keys())
        self.assertTrue(all(baseline[vid] == candidate[vid] for vid in baseline.keys() & candidate.keys()))

    def test_upper_duration_and_unsignalized_subnetwork(self):
        network = dict(self.network, nodes=[dict(node, signalized=False) for node in self.network['nodes']])
        result = solve(dict(subnetwork=network, durationSeconds=601, sampleStepSeconds=7, frameStepSeconds=4,
                            autoGuessSignals=False))
        self.assertEqual(result['strategy'], 'entrance_metering')
        self.assertIsNone(result['signalPlan'])
        self.assertIsNone(result['candidateSignalPlan'])
        self.assertEqual(result['signalMeta'], [])
        self.assertEqual(result['signalBars'], [])
        self.assertEqual(result['comparison']['selected']['durations'], [])
        self.assertEqual(result['playback']['durationSeconds'], 600)
        incident = {node['id']: sum(node['id'] in (road['srcI'], road['dstI']) for road in network['roads'])
                    for node in network['nodes']}
        self.assertIn(2, incident.values())
        self.assertEqual({item['id'] for item in result['subnetworkIntersections']},
                         {nid for nid, degree in incident.items() if degree >= 3} | {network['centerIntersectionId']})
        for name in ('baseline', 'candidate'):
            frames = result['playback'][name + 'Frames']
            self.assertEqual([f['t'] for f in frames], list(range(0, 601, 4)))
            self.assertTrue(all(f['tls'] == [] for f in frames))
            samples = result['comparison'][name + 'Samples']
            self.assertEqual([s['simulationTime'] for s in samples], [*range(28800, 29400, 7), 29400])

    def test_twin_geometry_shares_projection_and_lane_ids(self):
        result = self.result
        micro = result['canvasMicroGeometry']
        self.assertEqual(result['canvasCenter'], micro['center'])
        for key in ('lanes', 'junctionPolygons', 'stopLines', 'turnArcs', 'centerMedians', 'crosswalks', 'roadLabels'):
            self.assertTrue(micro[key], key)
        medians = micro['centerMedians']
        self.assertEqual(len({eid for median in medians for eid in median['edgeIds']}), len(medians) * 2)
        self.assertTrue(all(len(median['coords']) >= 2 for median in medians))
        self.assertTrue(all(c['depthM'] == 3.2 and c['p1'] != c['p2'] and math.hypot(c['dirX'], c['dirY']) > 0
                            for c in micro['crosswalks']))
        names = [label['name'] for label in micro['roadLabels']]
        self.assertEqual(len(names), len(set(names)))
        self.assertTrue(set(names) & {r['name'] for r in self.network['roads']})
        self.assertTrue(all(not name.startswith('r_') and name != '???' for name in names))
        self.assertTrue(all(meta['phases'] for meta in result['canvasSignalsMeta']))
        self.assertTrue(result['canvasSignalsMeta'])
        self.assertEqual(len(result['canvasStopLineStateIndices']), len(micro['stopLines']))
        self.assertTrue(all(0 <= i < len(result['signalBars']) for i in result['canvasStopLineStateIndices']))
        p = result['canvasProjection']
        center = next(node for node in self.network['nodes'] if node['id'] == self.network['centerIntersectionId'])
        junction = next(j for j in micro['junctionPolygons'] if j['id'] == f"n_{center['id']}")
        self.assertAlmostEqual(junction['lon'], p['lon'] + (center['x'] - p['x0']) * p['dx'], places=7)
        self.assertAlmostEqual(junction['lat'], p['lat'] + (p['y0'] - center['y']) * p['dy'], places=7)
        lengths = {lane['id']: lane['length'] for lane in micro['lanes']}
        tracked = [(f'r_{rid}_{direction}_{index}', fraction)
                   for frame in result['playback']['baselineFrames']
                   for _, _, _, _, _, rid, direction, index, fraction, *_ in frame['v'] if rid is not None]
        self.assertTrue(tracked)
        for lane_id, fraction in tracked:
            self.assertGreater(lengths[lane_id], 0)
            self.assertTrue(0 <= fraction <= 1)

    def test_center_median_resamples_unequal_lane_shapes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, edge_meta = _build_local_network(self.network, Path(tmp))
            net = sumolib.net.readNet(str(path), withInternal=True)
        projector = GeoProjector(net, subnetwork=self.network)
        ids = {eid: meta['roadId'] for eid, meta in edge_meta.items()}
        rid = self.network['targetRoadId']
        forward, backward = f'r_{rid}_f', f'r_{rid}_b'
        names = {forward: '新华路', backward: '???'}
        before = extract_micro_geometry(net, projector, ids, names)
        lane = net.getEdge(backward).getLanes()[-1]
        a, b, *rest = lane.getShape3D()
        lane.setShape([a, tuple((x + y) / 2 for x, y in zip(a, b)), b, *rest])
        after = extract_micro_geometry(net, projector, ids, names)
        self.assertEqual(after['centerMedians'], before['centerMedians'])
        self.assertEqual([label['name'] for label in after['roadLabels']].count('新华路'), 1)

    def test_overlay_skips_bidirectional_straight_split_unless_selected(self):
        first, *roads = self.network['roads']
        start, end = first['centerPoints']
        x, y = ((a + b) / 2 for a, b in zip(start, end))
        split_id = 999
        network = dict(self.network, nodes=[*self.network['nodes'], dict(id=split_id, x=x, y=y, signalized=False)],
                       roads=[*roads, dict(first, dstI=split_id, centerPoints=[start, [x, y]]),
                              dict(first, id=9999, srcI=split_id, centerPoints=[[x, y], end])])
        with tempfile.TemporaryDirectory() as tmp:
            path, edge_meta = _build_local_network(network, Path(tmp))
            net = sumolib.net.readNet(str(path), withInternal=True)
        tls_ids = {tls.getID() for tls in net.getTrafficLights()}
        regular = _extract_subnetwork_intersections(net, network, network['centerIntersectionId'], tls_ids, edge_meta)
        self.assertNotIn(split_id, {item['id'] for item in regular})
        selected = _extract_subnetwork_intersections(net, network, split_id, tls_ids, edge_meta)
        self.assertEqual(next(item for item in selected if item['isCenter'])['id'], split_id)

    def test_context_buildings_clear_roads_and_junctions(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, _ = _build_local_network(self.network, Path(tmp))
            net = sumolib.net.readNet(str(path), withInternal=True)
        projector = GeoProjector(net, subnetwork=self.network)
        buildings = generate_context_buildings(net, projector)
        self.assertEqual(buildings, generate_context_buildings(net, projector))
        self.assertEqual(buildings, self.result['canvasBuildings'])
        self.assertTrue(35 <= len(buildings['features']) <= 90)
        p = projector.abstreet_projection
        roads = [(lane.getShape(), 18 + lane.getWidth() / 2) for edge in net.getEdges() for lane in edge.getLanes()]
        roads.extend((node.getShape(), 18) for node in net.getNodes())
        for feature in buildings['features']:
            self.assertTrue(14 <= feature['properties']['height'] <= 52)
            points = [((lon - p['lon']) / p['dx'] + p['x0'], (lat - p['lat']) / p['dy'] - p['y0'])
                      for lon, lat in feature['geometry']['coordinates'][0]]
            for shape, clearance in roads:
                for start, end in zip(shape, shape[1:]):
                    for point in points:
                        self.assertGreater(sumolib.geomhelper.distancePointToLine(point, start, end), clearance)

    def test_vehicle_center_and_mix_override(self):
        vehicle = libsumo.vehicle
        get_position = vehicle.getPosition
        poses = {}

        def capture_position(vid):
            x, y = get_position(vid)
            road = vehicle.getRoadID(vid)
            frac = vehicle.getLanePosition(vid) / libsumo.lane.getLength(vehicle.getLaneID(vid)) if road.startswith('r_') else 0
            poses.setdefault((libsumo.simulation.getTime(), vid), (x, y, vehicle.getAngle(vid), frac))
            return x, y

        with patch.object(vehicle, 'getPosition', side_effect=capture_position):
            result = solve(dict(subnetwork=self.network, durationSeconds=30, seed=0, vehicleMix=dict(bus=1)))
        self.assertEqual(result['playback']['durationSeconds'], 60)
        angles = set()
        for frame in result['playback']['baselineFrames']:
            for x, y, heading, _, _, _, _, _, frac, vid, kind, _ in frame['v']:
                self.assertEqual(kind, 1)
                front_x, front_y, angle, lane_frac = poses[frame['t'], vid]
                # The center-to-bumper vector points forward and spans 5.6 m for a bus.
                dx, dy = front_x - x, -front_y - y
                rad = math.radians(angle)
                self.assertAlmostEqual(dx * math.sin(rad) - dy * math.cos(rad), 5.6, delta=0.008)
                self.assertAlmostEqual(dx * math.cos(rad) + dy * math.sin(rad), 0, delta=0.008)
                self.assertEqual((heading, frac), (round(angle - 90, 1), round(max(0, min(1, lane_frac)), 4)))
                angles.add(round(angle, 1))
        self.assertGreater(len(angles), 4)

    def test_signal_plans_and_countdowns(self):
        result = self.result
        self.assertEqual(result['strategy'], 'signal_timing')
        meta = {m['intersectionId']: m for m in result['signalMeta']}
        self.assertEqual(len(meta), 5)
        durations = []
        for name, plan_key in (('baseline', 'signalPlan'), ('candidate', 'candidateSignalPlan')):
            plan = result[plan_key]
            self.assertEqual(set(plan), {'intersectionId', 'offsetSeconds', 'currentStage', 'stageRemainingSeconds',
                                         'simulationTime', 'stages'})
            self.assertEqual(plan['intersectionId'], self.network['centerIntersectionId'])
            self.assertEqual(plan['simulationTime'], 28800)
            for i, stage in enumerate(plan['stages']):
                self.assertEqual(set(stage), {'index', 'durationSeconds', 'minimumSeconds', 'fixed', 'movements'})
                self.assertEqual(stage['index'], i)
                self.assertTrue(stage['fixed'])
                self.assertTrue(0 < stage['minimumSeconds'] <= stage['durationSeconds'])
                for move in stage['movements']:
                    self.assertEqual(set(move), {'fromRoadId', 'toRoadId', 'crosswalk', 'protected'})
                    self.assertIn(move['fromRoadId'], self.network['subnetworkRoadIds'])
                    self.assertIn(move['toRoadId'], self.network['subnetworkRoadIds'])
                    self.assertIs(move['crosswalk'], False)
                    self.assertIsInstance(move['protected'], bool)
            self.assertTrue(any(stage['movements'] for stage in plan['stages']))
            durations.append([stage['durationSeconds'] for stage in plan['stages']])
            frames = result['playback'][name + 'Frames']
            initial = next(row for row in frames[0]['tls'] if row[0] == plan['intersectionId'])
            self.assertEqual(initial[1:3], [plan['currentStage'], plan['stageRemainingSeconds']])
            self.assertEqual(initial[2], durations[-1][initial[1]])
            for frame in frames:
                self.assertEqual(len(frame['s']), len(result['signalBars']))
                self.assertEqual({row[0] for row in frame['tls']}, meta.keys())
                for intersection, phase, remaining, cycle in frame['tls']:
                    self.assertEqual(meta[intersection]['tlsId'], f'n_{intersection}')
                    self.assertEqual(cycle, meta[intersection]['cycleSeconds'])
                    self.assertTrue(0 <= phase < meta[intersection]['phaseCount'])
                    self.assertTrue(0 <= remaining <= cycle)
        self.assertNotEqual(*durations)
        self.assertEqual(sum(durations[0]), sum(durations[1]))
        self.assertEqual(result['comparison']['selected']['durations'], durations[1])

    def test_all_tls_link_stop_bars_are_kept(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, _ = _build_local_network(self.network, Path(tmp))
            net = sumolib.net.readNet(str(path))
        bars, links = _extract_signal_bars(net)
        expected = {(tls.getID(), index) for tls in net.getTrafficLights() for _, _, index in tls.getConnections()}
        self.assertEqual(set(links), expected)
        self.assertEqual(links, [(b['tlsId'], b['linkIndex']) for b in bars])
        self.assertTrue(all(b['y1'] > 0 and b['y2'] > 0 for b in bars))
        counts = {}
        for tls in net.getTrafficLights():
            by_lane = {}
            for lane, _, index in tls.getConnections():
                by_lane.setdefault(lane.getID(), set()).add(index)
            for lane_links in by_lane.values():
                counts.update({(tls.getID(), index): len(lane_links) for index in lane_links})
        self.assertGreater(max(counts.values()), 1)
        for bar, link in zip(bars, links):
            width = math.hypot(bar['x2'] - bar['x1'], bar['y2'] - bar['y1'])
            self.assertAlmostEqual(width, 2.7 / counts[link], delta=0.02)
        self.assertEqual(len({tuple(b[k] for k in ('x1', 'y1', 'x2', 'y2')) for b in bars}), len(bars))

    def test_t_junction_sanitizes_right_turn_on_red(self):
        t_sub = {
            'hops': 1, 'centerIntersectionId': 10, 'targetRoadId': 101, 'targetRoadName': 'Target',
            'simulationTime': 28800, 'map': 'cq', 'scene': 'w', 'randomSeed': 42,
            'subnetworkRoadIds': [100, 101, 102],
            'nodes': [
                {'id': 1, 'x': 0, 'y': 150, 'hop': 1, 'signalized': False, 'boundary': True},
                {'id': 10, 'x': 120, 'y': 100, 'hop': 0, 'signalized': False, 'boundary': False},
                {'id': 2, 'x': 240, 'y': 50, 'hop': 1, 'signalized': False, 'boundary': True},
                {'id': 3, 'x': 160, 'y': 220, 'hop': 1, 'signalized': False, 'boundary': True},
            ],
            'roads': [
                {'id': 100, 'name': 'W_in', 'srcI': 1, 'dstI': 10, 'lengthMeters': 130, 'speedLimitMps': 13.89,
                 'fwdLanes': 3, 'backLanes': 0, 'centerPoints': [[0, 150], [120, 100]],
                 'fwdQueue': 4, 'backQueue': 0, 'fwdActive': 6, 'backActive': 0,
                 'fwdFlowPerHour': 900, 'backFlowPerHour': 0, 'isTarget': False},
                {'id': 101, 'name': 'E_out', 'srcI': 10, 'dstI': 2, 'lengthMeters': 130, 'speedLimitMps': 13.89,
                 'fwdLanes': 3, 'backLanes': 0, 'centerPoints': [[120, 100], [240, 50]],
                 'fwdQueue': 2, 'backQueue': 0, 'fwdActive': 4, 'backActive': 0,
                 'fwdFlowPerHour': 700, 'backFlowPerHour': 0, 'isTarget': True},
                {'id': 102, 'name': 'S_2way', 'srcI': 3, 'dstI': 10, 'lengthMeters': 126, 'speedLimitMps': 11.11,
                 'fwdLanes': 1, 'backLanes': 1, 'centerPoints': [[160, 220], [120, 100]],
                 'fwdQueue': 2, 'backQueue': 0, 'fwdActive': 3, 'backActive': 2,
                 'fwdFlowPerHour': 450, 'backFlowPerHour': 300, 'isTarget': False},
            ],
            'bounds': [0, 50, 240, 220],
        }
        res = solve({'subnetwork': t_sub, 'durationSeconds': 100, 'autoGuessSignals': True})
        unique_states = {f['s'] for f in res['playback']['baselineFrames']}
        self.assertEqual(unique_states, {'GGGGr', 'rrrrG', 'rrrry', 'yyyyr'})

    def test_live_worker_abstreet_coordinates(self):
        worker = Path(__file__).resolve().parents[1] / 'live_worker.py'
        commands = [dict(cmd='init', source=dict(kind='abstreet_subnetwork', subnetwork=self.network),
                         coordSpace='abstreet', params=dict(scope=dict(durationSeconds=5))),
                    dict(cmd='step', steps=5), dict(cmd='stop')]
        process = subprocess.run([sys.executable, '-B', str(worker)], capture_output=True, text=True, encoding='utf-8',
                                 input=''.join(json.dumps(cmd) + '\n' for cmd in commands), timeout=15)
        self.assertEqual(process.returncode, 0, process.stdout + process.stderr)
        ready, step, stopped = map(json.loads, process.stdout.splitlines())
        self.assertEqual(ready['type'], 'ready')
        self.assertEqual(ready['coordSpace'], 'abstreet')
        node = next(j for j in ready['microGeometry']['junctionPolygons'] if j['id'] == f"n_{self.network['centerIntersectionId']}")
        self.assertEqual((node['lon'], node['lat']), (320, 320))
        self.assertTrue(step['done'])
        self.assertEqual(step['frame']['t'], 5)
        self.assertTrue(step['frame']['v'])
        self.assertTrue(all(0 < x < 650 and 0 < y < 650 for _, x, y, *_ in step['frame']['v']))
        self.assertEqual(stopped, {'type': 'stopped'})


if __name__ == '__main__':
    unittest.main()
