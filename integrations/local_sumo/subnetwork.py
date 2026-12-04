from __future__ import annotations

import json
import math
import random
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

import sumolib

if __package__:
    from .geometry import CACHE, GeoProjector, bounds_center, bounds_of, default_center, fingerprint, nearest_node, read_scenario, road_edges, stable_ids
    from .solver import _build_local_network, _netconvert_bin
else:
    from geometry import CACHE, GeoProjector, bounds_center, bounds_of, default_center, fingerprint, nearest_node, read_scenario, road_edges, stable_ids
    from solver import _build_local_network, _netconvert_bin


NET_CACHE = CACHE / 'nets'


@dataclass
class PreparedSubnetwork:
    net_path: Path
    net: sumolib.net.Net
    projector: GeoProjector
    scenario_id: str
    network_fingerprint: str
    hops: int
    center_junction_id: str
    target_edge_id: str | None
    edge_id_to_road_id: dict
    edge_meta: dict
    cache_hit: bool


def _read_net(path):
    return sumolib.net.readNet(str(path), withInternal=True, withPrograms=True)


def _cached_net(key, compile_net):
    path = NET_CACHE / f'{key}.net.xml'
    if path.exists():
        return path, True
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        compile_net(Path(tmp)).replace(path)
    return path, False


def _intersects(shape, bbox):
    for (x0, y0), (x1, y1) in zip(shape, shape[1:]):
        start, end = 0.0, 1.0
        for low, high, a, b in ((bbox[0], bbox[2], x0, x1), (bbox[1], bbox[3], y0, y1)):
            delta = b - a
            if not delta:
                if not low <= a <= high:
                    break
                continue
            t0, t1 = sorted(((low - a) / delta, (high - a) / delta))
            start, end = max(start, t0), min(end, t1)
            if start > end:
                break
        else:
            return True
    return False


def _adjacent(nodes):
    return {e for n in nodes for e in n.getIncoming() + n.getOutgoing() if not e.isSpecial()}


def _ends(edges):
    return {n for e in edges for n in (e.getFromNode(), e.getToNode())}


def _slice_net(full_path, edges, workdir):
    keep = workdir / 'keep.txt'
    keep.write_text('\n'.join(edges) + '\n', encoding='utf-8')
    output = workdir / 'slice.net.xml'
    proc = subprocess.run([_netconvert_bin(), '--sumo-net-file', str(full_path), '--keep-edges.input-file', str(keep),
                           '--output-file', str(output), '--offset.disable-normalization', 'true', '--no-warnings', 'true'],
                          capture_output=True, encoding='utf-8', errors='replace', timeout=30)
    if proc.returncode or not output.is_file():
        raise RuntimeError(f'netconvert could not slice SUMO network: {(proc.stderr or proc.stdout).strip()[:400]}')
    return output


def prepare_subnetwork(source: dict, hops: int = 2) -> PreparedSubnetwork:
    hops = max(1, min(3, int(hops)))
    kind = source['kind']
    target_id = source.get('targetEdgeId')
    center_id = source.get('centerJunctionId')
    if kind == 'sumo_scenario':
        scenario_id = source['scenarioId']
        config, full_path, full_net, projector, key = read_scenario(scenario_id)
        if target_id and (not full_net.hasEdge(target_id) or full_net.getEdge(target_id).isSpecial()):
            raise ValueError(f'Unknown target edge: {target_id}')
        bbox = source.get('bbox')
        if bbox is not None:
            if len(bbox) != 4 or not all(math.isfinite(x) for x in bbox) or not (-180 <= bbox[0] < bbox[2] <= 180 and -90 <= bbox[1] < bbox[3] <= 90):
                raise ValueError('bbox must be [west, south, east, north]')
        if center_id:
            center = full_net.getNode(center_id)
        elif target_id:
            center = full_net.getEdge(target_id).getToNode()
        elif bbox is not None:
            center = nearest_node(full_net.getNodes(), projector, bounds_center(bbox))
        else:
            center = default_center(full_net, projector, config['map']['center'][::-1])
        full_edges = road_edges(full_net)
        if bbox is not None:
            hits = {e for e in full_edges if _intersects(projector.shape(e.getShape(includeJunctions=True)), bbox)}
            if not hits:
                raise ValueError('No road intersects bbox')
            edges = hits | _adjacent(_ends(hits))
        else:
            nodes = {center}
            for _ in range(hops):
                nodes |= _ends(_adjacent(nodes))
            edges = {e for e in _adjacent(nodes) if e.getFromNode() in nodes and e.getToNode() in nodes}
        if target_id:
            edges.add(full_net.getEdge(target_id))
        if len(edges) < 3:
            edges |= _adjacent(_ends(edges))
        selected = sorted(e.getID() for e in edges)
        if not selected:
            raise ValueError('Selected junction has no roads')
        cache_key = fingerprint(f'slice-v1\0{key}\0'.encode() + '\n'.join(selected).encode())
        path, hit = _cached_net(cache_key, lambda tmp: _slice_net(full_path, selected, tmp))
        center_coord = projector(*center.getCoord())
        net = _read_net(path)
        projector = GeoProjector(net, config['map'])
        # A bbox can clip a nearby junction even when it crosses the middle of a long edge.
        if center.getID() not in {n.getID() for n in net.getNodes()}:
            center = nearest_node((n for n in net.getNodes() if not n.getID().startswith(':')), projector, center_coord)
        ids = stable_ids(e.getID() for e in full_edges)
        edge_meta = {}
    elif kind == 'abstreet_subnetwork':
        scenario_id = 'abstreet_chongqing'
        network = source.get('abstreetSubnetwork') or source.get('subnetwork')
        if not network or not network.get('nodes') or not network.get('roads'):
            raise ValueError('A/B Street subnetwork requires nodes and roads')
        topology = [
            [{k: n.get(k) for k in ('id', 'x', 'y', 'signalized', 'boundary')} for n in network['nodes']],
            [{k: r.get(k) for k in ('id', 'srcI', 'dstI', 'fwdLanes', 'backLanes', 'speedLimitMps', 'centerPoints')}
             for r in network['roads']],
        ]
        cache_key = fingerprint(json.dumps(['abstreet-net-v1', topology], sort_keys=True, allow_nan=False).encode())
        key = fingerprint(json.dumps([cache_key, network.get('gpsBounds'), network.get('bounds')], allow_nan=False).encode())
        path, hit = _cached_net(cache_key, lambda tmp: _build_local_network(network, tmp)[0])
        net = _read_net(path)
        projector = GeoProjector(net, subnetwork=network)
        edges = road_edges(net)
        if not edges:
            raise ValueError('A/B Street subnetwork has no drivable roads')
        center_id = center_id or f"n_{network.get('centerIntersectionId')}"
        center = next((n for n in net.getNodes() if n.getID() == center_id), None)
        if center is None:
            center = default_center(net, projector, bounds_center(bounds_of(projector(*n.getCoord()) for n in net.getNodes())))
        roads = {int(r['id']): r for r in network['roads']}
        ids, edge_meta = {}, {}
        for edge in edges:
            eid = edge.getID()
            _, road_id, direction = eid.split('_')
            rid = ids[eid] = int(road_id)
            road = roads[rid]
            prefix = 'fwd' if direction == 'f' else 'back'
            edge_meta[eid] = dict(name=road.get('name') or eid, flowPerHour=road.get(prefix + 'FlowPerHour') or 0)
        target_road = network.get('targetRoadId')
        if target_id and target_id not in ids:
            raise ValueError(f'Unknown target edge: {target_id}')
        if not target_id and target_road is not None:
            matches = [e for e in edges if ids[e.getID()] == int(target_road)]
            if matches:
                target_id = max(matches, key=lambda e: (e.getToNode() == center, edge_meta[e.getID()]['flowPerHour'])).getID()
    else:
        raise ValueError(f'Unsupported subnetwork source: {kind}')
    return PreparedSubnetwork(path, net, projector, scenario_id, key, hops, center.getID(), target_id,
                              {e.getID(): ids[e.getID()] for e in road_edges(net)}, edge_meta, hit)


VEHICLE_CLASSES = {'car': 'passenger', 'bus': 'bus', 'truck': 'truck'}


def _paths(edges, focus, vclass, rng):
    outgoing, incoming = defaultdict(list), defaultdict(list)
    for edge in edges:
        if not edge.allows(vclass):
            continue
        for next_edge, connections in edge.getAllowedOutgoing(vclass).items():
            if not next_edge.isSpecial() and any(c.allows(vclass) for c in connections):
                outgoing[edge].append(next_edge)
                incoming[next_edge].append(edge)
    routes = set()
    for edge in focus:
        if not edge.allows(vclass):
            continue
        for _ in range(12):
            route = [edge]
            for direction in (incoming, outgoing):
                for _ in range(rng.randint(1, 3)):
                    endpoint = route[0] if direction is incoming else route[-1]
                    choices = [e for e in direction[endpoint] if e not in route]
                    if not choices:
                        break
                    next_edge = rng.choice(choices)
                    if direction is incoming:
                        route.insert(0, next_edge)
                    else:
                        route.append(next_edge)
            routes.add(tuple(e.getID() for e in route))
    connected = sorted(r for r in routes if len(r) > 1)
    return connected or sorted(routes)


def generate_subnetwork_routes(net, workdir, duration, seed, flow_scale=1.0, vehicle_mix=None, edge_meta=None, target_edge_id=None, center_edge_ids=None):
    rng = random.Random(seed)
    edges = road_edges(net)
    focus_ids = list(dict.fromkeys(([target_edge_id] if target_edge_id else []) + (center_edge_ids or [])))
    focus = [net.getEdge(eid) for eid in focus_ids] if focus_ids else edges
    edge_meta = edge_meta or {}
    mix = vehicle_mix if vehicle_mix is not None else dict(car=85, bus=8, truck=7)
    if not math.isfinite(flow_scale) or not 0 <= flow_scale <= 10:
        raise ValueError('flowScale must be between 0 and 10')
    if any(not math.isfinite(v) or v < 0 for v in mix.values()) or not any(mix.get(name, 0) for name in VEHICLE_CLASSES):
        raise ValueError('vehicleMix must give at least one class a positive weight')
    paths = {kind: _paths(edges, focus, vclass, rng) for kind, vclass in VEHICLE_CLASSES.items() if mix.get(kind, 0)}
    kinds = [kind for kind in paths if paths[kind]]
    if not kinds:
        raise ValueError('Selected roads do not permit any requested vehicle class')
    root = ET.Element('routes')
    ET.SubElement(root, 'vType', id='car', vClass='passenger', length='4.5', width='1.85')
    ET.SubElement(root, 'vType', id='bus', vClass='bus', length='11.5', width='2.5', maxSpeed='13.9', accel='1.4', decel='3.5')
    ET.SubElement(root, 'vType', id='truck', vClass='truck', length='8.0', width='2.35', maxSpeed='14.5', accel='1.6', decel='3.8')
    for index, route in enumerate(sorted({r for kind in kinds for r in paths[kind]})):
        ET.SubElement(root, 'route', id=f'p{index}', edges=' '.join(route))
    route_ids = {tuple(r.get('edges').split()): r.get('id') for r in root.findall('route')}
    approach_flow = sum(float(edge_meta.get(e.getID(), {}).get('flowPerHour', 0)) for e in focus)
    # Synthesize peak-hour demand when the source only supplies topology.
    trips = round(duration * flow_scale * (min(2400, max(900, approach_flow)) if approach_flow else 2100) / 3600)
    warmup = min(trips, 16)
    departures = [i * min(15, duration / 3) / max(1, warmup) for i in range(warmup)]
    departures += sorted(rng.uniform(min(15, duration / 3), duration) for _ in range(trips - warmup))
    weights = [mix[kind] for kind in kinds]
    route_weights = {kind: [max(1, float(edge_meta.get(r[0], {}).get('flowPerHour', 0) or 100))
                            for r in paths[kind]] for kind in kinds}
    for i, (depart, kind) in enumerate(zip(departures, rng.choices(kinds, weights, k=trips))):
        route = rng.choices(paths[kind], route_weights[kind])[0]
        ET.SubElement(root, 'vehicle', id=f'v{i}', type=kind, route=route_ids[route], depart=f'{depart:.3f}', departLane='best', departSpeed='max')
    path = Path(workdir) / 'canvas.rou.xml'
    ET.ElementTree(root).write(path, encoding='utf-8', xml_declaration=True)
    return path, trips
