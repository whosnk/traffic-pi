from __future__ import annotations

import json
import sys
import tempfile
from contextlib import ExitStack

if __package__:
    from .canvas_runner import CanvasSimulation, STRATEGY_TITLES
    from .geometry import extract_micro_geometry
    from .solver import _abstreet_vehicle_center
else:
    from canvas_runner import CanvasSimulation, STRATEGY_TITLES
    from geometry import extract_micro_geometry
    from solver import _abstreet_vehicle_center

import libsumo


def emit(**payload):
    print(json.dumps(payload, separators=(',', ':'), allow_nan=False), flush=True)


def live_frame(simulation, abstreet):
    frame = simulation.frame()
    if abstreet:
        for vehicle in frame['v']:
            vid, x, y, angle = vehicle[:4]
            cx, cy = _abstreet_vehicle_center(x, -y, angle, libsumo.vehicle.getLength(vid))
            vehicle[1:3] = [round(cx, 2), round(cy, 2)]
    return frame


def main():
    try:
        with ExitStack() as resources:
            simulation = None
            for line in sys.stdin:
                request = json.loads(line)
                cmd = request.get('cmd')
                if cmd == 'init':
                    if simulation is not None:
                        raise ValueError('Live worker is already initialized')
                    round_name = request.get('round', 'candidate')
                    if round_name not in ('baseline', 'candidate'):
                        raise ValueError('round must be baseline or candidate')
                    source = request['source']
                    abstreet = request.get('coordSpace') == 'abstreet'
                    if abstreet and source.get('kind') != 'abstreet_subnetwork':
                        raise ValueError('coordSpace abstreet requires an A/B Street subnetwork')
                    workdir = resources.enter_context(tempfile.TemporaryDirectory())
                    config = CanvasSimulation(source, request.get('params') or {}, workdir)
                    if abstreet:
                        prepared = config.prepared
                        prepared.projector.convert = lambda x, y: (x, -y)
                        config.geometry = extract_micro_geometry(prepared.net, prepared.projector, prepared.edge_id_to_road_id,
                                                                 {eid: meta['name'] for eid, meta in prepared.edge_meta.items()})
                    simulation = resources.enter_context(config.run(candidate=round_name == 'candidate'))
                    emit(type='ready', microGeometry=config.geometry, signalsMeta=simulation.signals,
                         subnetworkStats=config.stats, strategy=config.strategy, strategyTitle=STRATEGY_TITLES[config.strategy],
                         frame=live_frame(simulation, abstreet), **({'coordSpace': 'abstreet'} if abstreet else {}))
                elif cmd == 'step':
                    if simulation is None:
                        raise ValueError('Initialize the live worker before stepping')
                    simulation.step(max(1, min(10, int(request.get('steps', 1)))))
                    emit(type='frame', frame=live_frame(simulation, abstreet), done=simulation.t >= simulation.config.duration)
                elif cmd == 'stop':
                    resources.close()
                    emit(type='stopped')
                    return 0
                else:
                    raise ValueError(f'Unknown live worker command: {cmd}')
    except Exception as exc:
        emit(type='error', error=str(exc))
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
