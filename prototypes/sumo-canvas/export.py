"""Run from the repository root with the traffic-sumo interpreter."""
import gzip
import json
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

import sumolib
import libsumo as sim

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
from integrations.local_sumo.geometry import _building_features

SCENE = ROOT / 'integrations/simtrend/simtrend_scenarios/nanjing_south_ride_hailing'
FOCUS = 'cluster_1363368858_2000213678_3219300627_3219300630_#3more'


def geometry(net):
    buildings = {}
    for source in (gzip.decompress((SCENE / 'raw/nanjing_south_buildings.osm.xml.gz').read_bytes()),
                   (SCENE / 'raw/nanjing_south.osm.xml').read_bytes()):
        for _, feature in _building_features(ET.fromstring(source)):
            ring = feature['geometry']['coordinates'][0]
            buildings[feature['properties']['id']] = [[round(x, 2), round(y, 2)] for x, y in
                                                     (net.convertLonLat2XY(*p) for p in ring)]
    osm = ET.parse(SCENE / 'raw/nanjing_south.osm.xml')
    names = {w.get('id'): w.find('tag[@k="name"]').get('v') for w in osm.findall('way[tag]')
             if w.find('tag[@k="name"]') is not None}
    crossings = [net.convertLonLat2XY(float(n.get('lon')), float(n.get('lat'))) for n in osm.findall('node')
                 if n.find('tag[@k="highway"][@v="crossing"]') is not None]
    links = {}
    turns = []
    for edge in net.getEdges(withInternal=False):
        for lane in edge.getLanes():
            for link in lane.getOutgoing():
                if link.getTLSID():
                    links.setdefault(lane.getID(), set()).add((link.getTLSID(), link.getTLLinkIndex(), link.getDirection()))
                    via = link.getViaLaneID()
                    shape = []
                    while via:
                        inner = net.getLane(via)
                        shape.extend(inner.getShape())
                        via = next((c.getViaLaneID() for c in inner.getOutgoing() if c.getToLane() == link.getToLane()), '')
                    if shape:
                        turns.append(dict(shape=shape, tls=link.getTLSID(), index=link.getTLLinkIndex()))
    edges = []
    for edge in net.getEdges(withInternal=False):
        lanes = [dict(id=l.getID(), width=l.getWidth(), shape=l.getShape(),
                      links=sorted(links.get(l.getID(), []))) for l in edge.getLanes() if l.allows('passenger')]
        if lanes:
            way = edge.getID().lstrip('-').split('#')[0]
            edges.append(dict(id=edge.getID(), lanes=lanes, shape=edge.getShape(), name=names.get(way, '')))
    return dict(edges=edges, crossings=crossings, turns=turns, buildings=list(buildings.values()), focus=net.getNode(FOCUS).getCoord(), tls=FOCUS,
                junctions=[n.getShape() for n in net.getNodes() if len(n.getShape()) >= 3],
                bounds=net.getBoundary())


def replay(data):
    sim.start(['sumo', '-c', str(SCENE / 'cfg/intersection.sumocfg'), '--seed', '42', '--no-warnings'])
    frames = []
    try:
        edges = sim.edge.getIDList()
        visible = {e['id'] for e in data['edges']}
        for second in range(480, 601):
            sim.simulationStep(second)
            lights = {i: sim.trafficlight.getRedYellowGreenState(i) for i in sim.trafficlight.getIDList()}
            cars = []
            for v in sim.vehicle.getIDList():
                car = sim.vehicle
                x, y = car.getPosition(v)
                cars.append(dict(id=v, edge=car.getRoadID(v), lane=car.getLaneID(v), x=round(x, 2), y=round(y, 2),
                                 angle=round(car.getAngle(v), 2), speed=round(car.getSpeed(v), 3),
                                 length=car.getLength(v), width=car.getWidth(v)))
            counts = Counter(c['edge'] for c in cars)
            assert all(e.startswith(':') or e in visible for e in counts)
            assert counts == Counter({e: sim.edge.getLastStepVehicleNumber(e) for e in edges})
            assert all(0 <= k < len(lights[i]) for e in data['edges'] for l in e['lanes'] for i, k, _ in l['links'])
            frames.append(dict(time=sim.simulation.getTime(), cars=cars, lights=lights,
                               phase=sim.trafficlight.getPhase(FOCUS)))
    finally:
        sim.close()
    return frames


if __name__ == '__main__':
    scene = geometry(sumolib.net.readNet(str(SCENE / 'network/intersection.net.xml'), withInternal=True))
    scene['frames'] = replay(scene)
    output = ROOT / '.traffic-pi/cache/canvas-lab/index.html'
    output.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(scene, separators=(',', ':'), allow_nan=False).replace('<', r'\u003c')
    html = (HERE / 'preview.html').read_text(encoding='utf8')
    html = html.replace('/* landscape */', (HERE / 'landscape.js').read_text(encoding='utf8'))
    output.write_text(html.replace('"__SUMO_SCENE__"', payload), encoding='utf8')
    print(output, len(scene['frames']), 'frames;', len(scene['edges']), 'passenger edges')


