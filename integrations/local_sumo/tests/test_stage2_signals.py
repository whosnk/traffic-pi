import json
import tempfile
import unittest
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path

from integrations.local_sumo import signals
from integrations.local_sumo.solver import _build_local_network, solve, sumolib
from test_abstreet_stage1 import two_hop_network


class Stage2SignalsTest(unittest.TestCase):
    def setUp(self):
        network = two_hop_network()
        self.center = network['centerIntersectionId']
        self.network = dict(network, nodes=[dict(node, signalized=False, boundary=node['id'] != self.center)
                                           for node in network['nodes'] if node['hop'] <= 1],
                            roads=[road for road in network['roads'] if self.center in (road['srcI'], road['dstI'])])
        self.network['subnetworkRoadIds'] = [road['id'] for road in self.network['roads']]
        self.scenario = f'test-signals-{uuid.uuid4().hex}'

    def solve(self, **kwargs):
        return solve(dict(subnetwork=self.network, scenarioId=self.scenario, **kwargs))

    def test_auto_guesses_unsignalized_four_arm_junction(self):
        result = self.solve(autoGuessSignals=True)
        self.assertEqual(result['subnetworkStats']['signalizedJunctions'], 1)
        self.assertEqual(result['guessedSignalCount'], 1)
        self.assertEqual(result['strategy'], 'signal_timing')
        self.assertIn('signal_timing', result['availableStrategies'])
        self.assertTrue(result['signalBars'])
        self.assertTrue(result['playback']['baselineFrames'][0]['tls'])
        config, = result['signalConfigs']
        self.assertEqual(config['source'], 'auto_guessed')
        self.assertTrue(config['availableMovements'])
        self.assertTrue(all(p['allowedMovements'] for p in config['phases']))
        self.assertEqual(config['cycleSec'], result['signalMeta'][0]['cycleSeconds'])
        self.assertEqual(config['cycleSec'], sum(p['greenSec'] + p['yellowSec'] + p['allRedSec'] for p in config['phases']))

    def test_disabled_override_beats_osm_and_guess(self):
        for node in self.network['nodes']:
            node['signalized'] = True
        boundary = next(n['id'] for n in self.network['nodes'] if n['boundary'])
        result = self.solve(signalOverrides={self.center: {'enabled': False}, boundary: {'enabled': True}})
        self.assertEqual(result['subnetworkStats']['signalizedJunctions'], 0)
        self.assertEqual(result['strategy'], 'entrance_metering')
        config, = result['signalConfigs']
        self.assertEqual(config['source'], 'user_override')
        self.assertFalse(config['enabled'])
        self.assertTrue(config['availableMovements'])

    def test_fixed_phases_use_real_movements_in_both_rounds(self):
        original = self.solve()['signalConfigs'][0]['phases']
        phases = [dict(original[0], greenSec=25, yellowSec=3, allRedSec=1),
                  dict(original[1], greenSec=35, yellowSec=3, allRedSec=0)]
        result = self.solve(signalOverrides={self.center: dict(enabled=True, mode='fixed', offsetSec=10, phases=phases)})
        config, = result['signalConfigs']
        expected = ['pi_fixed', 67, 10]
        self.assertEqual([config[k] for k in ('programId', 'cycleSec', 'offsetSec')], expected)
        self.assertEqual([config['phases'][0][k] for k in ('greenSec', 'yellowSec', 'allRedSec', 'allowedMovements')],
                         [25, 3, 1, phases[0]['allowedMovements']])
        baseline = result['signalPlan']
        self.assertEqual([baseline[k] for k in ('programId', 'cycleSeconds', 'offsetSeconds')], expected)
        self.assertEqual([stage['durationSeconds'] for stage in baseline['stages']], [25, 3, 1, 35, 3])
        self.assertEqual((baseline['currentStage'], baseline['stageRemainingSeconds']), (3, 7))
        self.assertEqual(result['candidateSignalPlan']['programId'], 'pi_fixed')
        self.assertEqual(result['candidateSignalPlan']['cycleSeconds'], 67)
        self.assertNotEqual(result['candidateSignalPlan']['stages'], baseline['stages'])

    def test_actuated_xml_and_runtime(self):
        phase = dict(greenSec=30, yellowSec=3, minDurSec=8, maxDurSec=45, allowedMovements=[])
        overrides = {str(self.center): dict(enabled=True, mode='actuated', phases=[phase, phase])}
        resolved = signals.resolve_junction_signal_types(self.network, {'junctions': overrides}, False)
        with tempfile.TemporaryDirectory() as temp:
            workdir = Path(temp)
            net_path, meta = _build_local_network(self.network, workdir, resolved)
            net = sumolib.net.readNet(str(net_path), withPrograms=True)
            tll_path, applied = signals.validate_and_compile_tll_xml(net, meta, resolved, workdir)
            logic = ET.parse(tll_path).getroot().find('tlLogic')
            self.assertEqual(logic.attrib['type'], 'actuated')
            self.assertEqual(logic.attrib['programID'], applied[f'n_{self.center}']['programId'])
            greens = logic.findall('phase')[::2]
            self.assertEqual(len(greens), 2)
            self.assertNotEqual(greens[0].get('state'), greens[1].get('state'))
            for green in greens:
                self.assertEqual((float(green.get('minDur')), float(green.get('maxDur'))), (8, 45))
        result = self.solve(autoGuessSignals=False, signalOverrides=overrides)
        config, = result['signalConfigs']
        self.assertEqual((config['mode'], config['programId']), ('actuated', 'pi_actuated'))
        self.assertEqual((config['phases'][0]['minDurSec'], config['phases'][0]['maxDurSec']), (8, 45))
        for plan in ('signalPlan', 'candidateSignalPlan'):
            self.assertEqual(result[plan]['programId'], 'pi_actuated')
            self.assertFalse(result[plan]['stages'][0]['fixed'])
        for path in ('baselineFrames', 'candidateFrames'):
            self.assertEqual(result['playback'][path][-1]['t'], 300)

    def test_disk_autoguess_and_payload_override(self):
        root = Path(__file__).resolve().parents[3]
        directory = root / '.traffic-pi' / 'signals'
        directory.mkdir(parents=True, exist_ok=True)
        safe_id = f'{self.scenario}_disk'
        self.scenario = f'../{self.scenario}/disk'
        path = directory / f'{safe_id}.json'
        self.addCleanup(path.unlink, missing_ok=True)
        override = dict(enabled=True, mode='fixed', offsetSec=12, phases=[dict(greenSec=25, yellowSec=3)])
        path.write_text(json.dumps(dict(schemaVersion=1, scenarioId=self.scenario, autoGuessEnabled=False,
                                        junctions={self.center: override})), encoding='utf-8')
        result = self.solve(signalOverrides={self.center: {'offsetSec': 8}})
        self.assertFalse(result['autoGuessSignals'])
        self.assertEqual(result['guessedSignalCount'], 0)
        self.assertEqual(result['signalPlan']['offsetSeconds'], 8)
        self.assertEqual(result['signalPlan']['programId'], 'pi_fixed')
        self.assertEqual(self.solve()['signalPlan']['offsetSeconds'], 12)
        path.write_text('{', encoding='utf-8')
        self.assertTrue(self.solve()['autoGuessSignals'])


if __name__ == '__main__':
    unittest.main()
