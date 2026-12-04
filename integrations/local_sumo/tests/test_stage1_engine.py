import json
import subprocess
import sys
import tempfile
import time
import unittest
from collections import defaultdict
from pathlib import Path
from unittest.mock import patch

from integrations.local_sumo import subnetwork
from integrations.local_sumo.canvas_runner import solve
from integrations.local_sumo.geometry import GeoProjector, load_macro_network
from integrations.local_sumo.solver import solve as legacy_solve


NANJING = {'kind': 'sumo_scenario', 'scenarioId': 'nanjing_south_ride_hailing'}
FOUR = {'kind': 'sumo_scenario', 'scenarioId': 'four_intersections'}
SCRIPT_DIR = Path(__file__).resolve().parents[1]


def abstreet_network():
    coords = [(200, 200), (80, 200), (320, 200), (200, 80), (200, 320), (0, 200)]
    pairs = [(1, 0), (0, 2), (3, 0), (0, 4), (5, 1)]
    return {
        'centerIntersectionId': 10,
        'targetRoadId': 101,
        'targetRoadName': 'Yuzhong approach',
        'hops': 2,
        'simulationTime': 28800,
        'randomSeed': 42,
        'subnetworkRoadIds': list(range(101, 106)),
        'bounds': [0, 80, 320, 320],
        'nodes': [dict(id=i + 10, x=x, y=y, signalized=i == 0, boundary=i not in (0, 1))
                  for i, (x, y) in enumerate(coords)],
        'roads': [dict(id=i + 101, name=f'Yuzhong road {i + 1}', srcI=a + 10, dstI=b + 10, lengthMeters=120,
                       speedLimitMps=13.9, fwdLanes=2, backLanes=2, centerPoints=[coords[a], coords[b]],
                       fwdFlowPerHour=520, backFlowPerHour=350, isTarget=i == 0)
                  for i, (a, b) in enumerate(pairs)],
    }


class Stage1EngineTest(unittest.TestCase):
    def assert_point(self, point, bbox):
        lon, lat = point
        self.assertTrue(bbox[0] <= lon <= bbox[2] and bbox[1] <= lat <= bbox[3], point)

    def assert_playback(self, result, bbox):
        self.assertTrue(result['ok'])
        self.assertEqual(result['schemaVersion'], 2)
        geometry = result['microGeometry']
        self.assertTrue(geometry['lanes'])
        self.assertTrue(geometry['junctionPolygons'])
        self.assertTrue(geometry['turnArcs'])
        self.assertTrue(geometry['stopLines'])
        self.assertTrue(all(p['ring'][0] == p['ring'][-1] for p in geometry['junctionPolygons']))
        links_by_lane = defaultdict(set)
        for stop in geometry['stopLines']:
            links_by_lane[stop['laneId']].add((stop['tlsId'], stop['linkIndex']))
        self.assertTrue(any(len(links) > 1 for links in links_by_lane.values()))
        lane_ids = {lane['id'] for lane in geometry['lanes']} | {arc['viaLaneId'] for arc in geometry['turnArcs']}
        for key in ('baselineFrames', 'candidateFrames'):
            frames = result['playback'][key]
            self.assertEqual(frames[0]['t'], 0)
            self.assertEqual(frames[-1]['t'], result['playback']['durationSeconds'])
            self.assertTrue(any(f['v'] for f in frames if f['t'] <= 5))
            self.assertTrue(all(f['tlsCountdown'] for f in frames))
            self.assertTrue(all(len(f['s']) == len(geometry['stopLines']) for f in frames))
            classes = set()
            for frame in frames:
                self.assertEqual(len(frame['e']), len(geometry['subnetworkEdgeIds']))
                for vid, lon, lat, heading, speed, vehicle_class, flags, lane_id, pos in frame['v']:
                    self.assertTrue(vid)
                    self.assert_point((lon, lat), bbox)
                    self.assertTrue(0 <= heading < 360)
                    self.assertGreaterEqual(speed, 0)
                    self.assertGreaterEqual(pos, 0)
                    self.assertIn(lane_id, lane_ids)
                    self.assertEqual(flags & ~3, 0)
                    classes.add(vehicle_class)
            self.assertEqual(classes, {0, 1, 2})

    def test_nanjing_macro_network(self):
        macro = load_macro_network(NANJING['scenarioId'])
        self.assertFalse(macro['synthetic'])
        self.assertEqual(macro['crs'], 'WGS84')
        self.assertGreater(len(macro['junctions']), 500)
        center = next(j for j in macro['junctions'] if j['id'] == macro['defaultCenterJunctionId'])
        self.assertTrue(center['signalized'])
        self.assert_point((center['lon'], center['lat']), [118.7773, 31.9508, 118.8197, 31.9868])
        for road in macro['roads']['features']:
            self.assertIsInstance(road['properties']['roadId'], int)
            for point in road['geometry']['coordinates']:
                self.assert_point(point, [118.75, 31.90, 118.84, 32.01])
        buildings = macro['buildings']['features']
        self.assertGreater(len(buildings), 100)
        self.assertLessEqual(len(buildings), 900)
        for building in buildings:
            self.assertGreater(building['properties']['height'], 0)
            ring = building['geometry']['coordinates'][0]
            self.assertEqual(ring[0], ring[-1])
            for point in ring:
                self.assert_point(point, [118.77, 31.94, 118.83, 31.99])

    def test_nanjing_two_hop_paired_solve(self):
        cache_root = subnetwork.NET_CACHE
        cache_root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache_root) as tmp, patch.object(subnetwork, 'NET_CACHE', Path(tmp)):
            measured = []
            for hit, limit in ((False, 8), (True, 5)):
                start = time.perf_counter()
                result = solve({'source': NANJING, 'params': {'scope': {'hops': 2, 'durationSeconds': 300}}})
                seconds = time.perf_counter() - start
                measured.append(seconds)
                self.assertLess(seconds, limit)
                self.assertEqual(result['subnetworkStats']['cacheHit'], hit)
            self.assertEqual(len(list(Path(tmp).rglob('*.net.xml'))), 1)
        print(f'\nNanjing 300s paired solve: cold {measured[0]:.3f}s, warm {measured[1]:.3f}s')
        self.assert_playback(result, [118.77, 31.95, 118.82, 31.99])
        comparison = result['comparison']
        for key in ('baselineSamples', 'candidateSamples'):
            self.assertEqual([s['simulationTime'] for s in comparison[key]], list(range(0, 301, 5)))
        self.assertEqual(result['strategy'], 'signal_timing')
        plan = result['signalPlan']
        selected = comparison['selected']
        self.assertEqual(plan['intersectionId'], selected['intersectionId'])
        original = [p['durationSeconds'] for p in plan['stages']]
        self.assertNotEqual(original, selected['durations'])
        self.assertEqual(sum(original), sum(selected['durations']))
        self.assertNotEqual(result['playback']['baselineFrames'], result['playback']['candidateFrames'])
        macro = load_macro_network(NANJING['scenarioId'])
        macro_ids = {f['properties']['edgeId']: f['properties']['roadId'] for f in macro['roads']['features']}
        center_id = result['centerJunctionId']
        macro_center = next(j for j in macro['junctions'] if j['id'] == center_id)
        micro_center = next(j for j in result['microGeometry']['junctionPolygons'] if j['id'] == center_id)
        self.assertEqual((macro_center['lon'], macro_center['lat']), (micro_center['lon'], micro_center['lat']))
        frame = result['playback']['baselineFrames'][0]
        phases = {tid: phase for tid, phase, _ in frame['tlsCountdown']}
        tls = {meta['tlsId']: meta for meta in result['signalsMeta']}
        self.assertEqual(frame['s'], ''.join(tls[stop['tlsId']]['phases'][phases[stop['tlsId']]]['state'][stop['linkIndex']]
                                             for stop in result['microGeometry']['stopLines']))
        self.assertEqual(result['targetRoadId'], macro_ids[result['targetEdgeId']])
        for lane in result['microGeometry']['lanes']:
            self.assertEqual(lane['roadId'], macro_ids[lane['edgeId']])

    def test_four_intersections_macro_and_solve(self):
        macro = load_macro_network(FOUR['scenarioId'])
        self.assertTrue(macro['synthetic'])
        self.assertEqual(len([j for j in macro['junctions'] if j['signalized']]), 4)
        self.assertEqual(len(macro['buildings']['features']), 16)
        for building in macro['buildings']['features']:
            self.assertTrue(16 <= building['properties']['height'] <= 36)
        result = solve({'source': FOUR, 'params': {'scope': {'hops': 2, 'durationSeconds': 120},
                                                   'mitigation': {'strategy': 'entrance_metering'}}})
        self.assert_playback(result, [117.99, 30.99, 118.01, 31.01])
        self.assertEqual(result['strategy'], 'entrance_metering')
        self.assertTrue(any(v[6] & 2 for f in result['playback']['candidateFrames'] for v in f['v']))
        self.assertFalse(any(v[6] & 2 for f in result['playback']['baselineFrames'] for v in f['v']))
        center = next(j for j in macro['junctions'] if j['id'] == result['centerJunctionId'])
        junction = next(j for j in result['microGeometry']['junctionPolygons'] if j['id'] == center['id'])
        self.assertEqual((center['lon'], center['lat']), (junction['lon'], junction['lat']))

    def test_bbox_slice_includes_boundary_and_accepts_fractional_steps(self):
        source = dict(FOUR, bbox=[117.9999, 31.0017, 118.0001, 31.0019])
        result = solve({'source': source, 'params': {'scope': {'durationSeconds': 10.5, 'stepLength': 0.5,
                                                               'frameStepSeconds': 2.5}}})
        self.assertEqual(result['centerJunctionId'], 'c00')
        self.assertLess(result['subnetworkStats']['edgeCount'], 24)
        self.assertEqual([f['t'] for f in result['playback']['baselineFrames']], [0, 2.5, 5, 7.5, 10, 10.5])
        self.assertEqual([s['simulationTime'] for s in result['comparison']['baselineSamples']], [0, 5, 10, 10.5])

    def test_abstreet_projection_and_solve(self):
        abstreet = abstreet_network()
        source = dict(kind='abstreet_subnetwork', abstreetSubnetwork=abstreet)
        result = solve({'source': source, 'params': {'scope': {'durationSeconds': 120}}})
        chongqing = [106.51, 29.53, 106.60, 29.59]
        self.assert_playback(result, chongqing)
        self.assertEqual(result['targetEdgeId'], 'r_101_f')
        self.assertEqual(result['targetRoadId'], 101)
        self.assertEqual(result['signalPlan']['intersectionId'], 10)
        self.assertTrue(all(l['roadId'] in abstreet['subnetworkRoadIds'] for l in result['microGeometry']['lanes']))
        for p in result['microGeometry']['junctionPolygons']:
            self.assert_point((p['lon'], p['lat']), chongqing)
        projected = GeoProjector(None, subnetwork={**abstreet, 'gpsBounds': [106.52, 29.54, 106.53, 29.55]})
        self.assertEqual(projected(0, -80), [106.52, 29.55])
        self.assertEqual(projected(320, -320), [106.53, 29.54])

    def test_live_worker_matches_candidate_frames_and_stops(self):
        params = {'scope': {'hops': 2, 'durationSeconds': 4}}
        commands = [dict(cmd='init', source=FOUR, params=params, round='candidate'),
                    dict(cmd='step'), dict(cmd='step', steps=1), dict(cmd='step', steps=100), dict(cmd='stop')]
        process = subprocess.run([sys.executable, '-B', str(SCRIPT_DIR / 'live_worker.py')], cwd=SCRIPT_DIR,
                                 input=''.join(json.dumps(c) + '\n' for c in commands), text=True,
                                 encoding='utf-8', capture_output=True, timeout=15)
        self.assertEqual(process.returncode, 0, process.stdout + process.stderr)
        events = [json.loads(line) for line in process.stdout.splitlines()]
        ready, *frames, stopped = events
        expected = solve({'source': FOUR, 'params': params})
        self.assertEqual(ready['type'], 'ready')
        self.assertEqual(ready['frame'], expected['playback']['candidateFrames'][0])
        self.assertEqual(ready['microGeometry'], expected['microGeometry'])
        self.assertTrue(ready['signalsMeta'])
        signal = next(s for s in ready['signalsMeta'] if s['tlsId'] == expected['centerJunctionId'])
        self.assertEqual([p['durationSec'] for p in signal['phases']], expected['comparison']['selected']['durations'])
        for event, tick in zip(frames, (1, 2, 4), strict=True):
            self.assertEqual(event['type'], 'frame')
            self.assertEqual(event['frame'], expected['playback']['candidateFrames'][tick])
            self.assertEqual(event['done'], tick == 4)
        self.assertEqual(stopped, {'type': 'stopped'})

    def test_canvas_cli_and_legacy_payload(self):
        process = subprocess.run([sys.executable, '-B', str(SCRIPT_DIR / 'canvas_runner.py')], cwd=SCRIPT_DIR,
                                 input=json.dumps(dict(action='macro_network', scenarioId=FOUR['scenarioId'])),
                                 text=True, encoding='utf-8', capture_output=True, timeout=15)
        self.assertEqual(process.returncode, 0, process.stdout + process.stderr)
        self.assertEqual(json.loads(process.stdout)['scenarioId'], FOUR['scenarioId'])
        result = legacy_solve({'subnetwork': abstreet_network(), 'durationSeconds': 90, 'strategy': 'auto', 'seed': 42})
        self.assertTrue(result['ok'])
        self.assertNotIn('schemaVersion', result)
        self.assertEqual(result['centerIntersectionId'], 10)
        self.assertTrue(result['signalBars'])
        self.assertTrue(result['comparison']['baselineSamples'])
        first_vehicle = next(f['v'][0] for f in result['playback']['baselineFrames'] if f['v'])
        self.assertIsInstance(first_vehicle[0], (float, int))  # Legacy tuple starts with local X, not a vehicle ID.


if __name__ == '__main__':
    unittest.main()
