from __future__ import annotations

import gzip
import hashlib
import json
import math
import re
import tempfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
from random import Random
from zlib import crc32

import sumolib

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / '.traffic-pi' / 'cache'
SCENARIOS = ROOT / 'integrations' / 'simtrend' / 'simtrend_scenarios'
CHONGQING_AREA = ROOT / 'third-party' / 'abstreet' / 'chongqing' / 'yuzhong_core.geojson'


def fingerprint(data):
    return hashlib.sha256(data).hexdigest()[:24]


def bounds_of(points):
    x, y = zip(*points)
    return [min(x), min(y), max(x), max(y)]


def bounds_center(bounds):
    west, south, east, north = bounds
    return [(west + east) / 2, (south + north) / 2]


class GeoProjector:
    def __init__(self, net, map_config=None, subnetwork=None):
        self.abstreet_projection = None
        if subnetwork is not None:
            self.abstreet_projection = self._abstreet(subnetwork)
            p = self.abstreet_projection
            self.convert = lambda x, y: (p['lon'] + (x - p['x0']) * p['dx'], p['lat'] + (y + p['y0']) * p['dy'])
        elif (map_config or {}).get('coordinate_system') == 'sumo_xy':
            lon = map_config['origin_longitude']
            lat = map_config['origin_latitude']
            scale = map_config['meters_per_degree']
            dx, dy = net.getLocationOffset()
            self.convert = lambda x, y: (lon + (x - dx) / scale, lat + (y - dy) / scale)
        else:
            try:
                net.getGeoProj()
            except RuntimeError as exc:
                raise RuntimeError('Projected SUMO networks require pyproj in the SUMO Python environment') from exc
            self.convert = net.convertXY2LonLat

    @staticmethod
    def _abstreet(subnetwork):
        points = [(n['x'], n['y']) for n in subnetwork['nodes']]
        points.extend(p[:2] for r in subnetwork['roads'] for p in r.get('centerPoints', []))
        local = subnetwork.get('bounds') or bounds_of(points)
        x0, y0 = bounds_center(local)
        width, height = float(local[2] - local[0]), float(local[3] - local[1])
        gps = subnetwork.get('gpsBounds')
        if gps is not None:
            west, south, east, north = gps
            if not (-180 <= west < east <= 180 and -90 < south < north < 90):
                raise ValueError('gpsBounds must be [west, south, east, north]')
        else:
            area = json.loads(CHONGQING_AREA.read_text(encoding='utf-8'))
            west, south, east, north = bounds_of(area['features'][0]['geometry']['coordinates'][0])
        lon, lat = bounds_center([west, south, east, north])
        dy = 1 / 111_320
        dx = dy / math.cos(math.radians(lat))
        if gps is not None:
            dx = (east - west) / width if width > 0 else dx
            dy = (north - south) / height if height > 0 else dy
        else:
            # Local exports have no city-wide XY origin. Center them without stretching the road grid.
            scale = min(1, (east - west) / max(width * dx, 1e-12), (north - south) / max(height * dy, 1e-12))
            dx, dy = dx * scale, dy * scale
        # netconvert uses the same Y reflection as the legacy A/B Street adapter.
        return dict(x0=x0, y0=y0, lon=lon, lat=lat, dx=dx, dy=dy)

    def __call__(self, x, y):
        lon, lat = self.convert(x, y)
        digits = 8 if self.abstreet_projection else 6
        return [round(lon, digits), round(lat, digits)]

    def shape(self, coords):
        return [self(x, y) for x, y in coords]


def stable_ids(strings):
    ids, used = {}, set()
    for text in sorted(strings):
        number = crc32(text.encode('utf-8')) & 0x7fffffff
        while number in used:
            number = (number + 1) & 0x7fffffff
        ids[text] = number
        used.add(number)
    return ids


def scenario_file(scenario_id):
    if scenario_id not in ('nanjing_south_ride_hailing', 'four_intersections'):
        raise ValueError(f'Unsupported SUMO scenario: {scenario_id}')
    return SCENARIOS / scenario_id / 'scenario.json'


@lru_cache(maxsize=4)
def _read_scenario(path, config_stamp, net_stamp):
    config = json.loads(path.read_text(encoding='utf-8'))
    net_path = path.parent / config['map']['net_file']
    net = sumolib.net.readNet(str(net_path))
    return config, net_path, net, GeoProjector(net, config['map']), fingerprint(net_path.read_bytes())


def read_scenario(scenario_id):
    path = scenario_file(scenario_id)
    config = json.loads(path.read_text(encoding='utf-8'))
    net_path = path.parent / config['map']['net_file']
    return _read_scenario(path, path.stat().st_mtime_ns, net_path.stat().st_mtime_ns)


def road_edges(net):
    return [e for e in net.getEdges() if not e.isSpecial()]


def signalized(node):
    return node.getType().startswith('traffic_light')


def nearest_node(nodes, projector, center):
    lon, lat = center
    scale = math.cos(math.radians(lat))
    coords = [(projector(*node.getCoord()), node) for node in nodes]
    return min(coords, key=lambda item: (((item[0][0] - lon) * scale) ** 2 + (item[0][1] - lat) ** 2, item[1].getID()))[1]


def default_center(net, projector, center):
    nodes = [n for n in net.getNodes() if n.getIncoming() and n.getOutgoing()]
    controlled = {lane.getEdge().getToNode() for tls in net.getTrafficLights() for lane, _, _ in tls.getConnections()}
    return nearest_node([n for n in nodes if n in controlled] or nodes, projector, center)


def _feature(geometry, coords, **props):
    return {'type': 'Feature', 'properties': props, 'geometry': {'type': geometry, 'coordinates': coords}}


def _collection(features):
    return {'type': 'FeatureCollection', 'features': features}


def _building_features(osm):
    nodes = {n.get('id'): [float(n.get('lon')), float(n.get('lat'))] for n in osm.findall('node')}
    buildings = []
    for way in osm.findall('way'):
        tags = {tag.get('k'): tag.get('v') for tag in way.findall('tag')}
        refs = [nd.get('ref') for nd in way.findall('nd')]
        if tags.get('building') in (None, 'no') or len(refs) < 4 or refs[0] != refs[-1] or not all(ref in nodes for ref in refs):
            continue
        ring = [nodes[ref] for ref in refs]
        lon, lat = ring[0]
        area = sum((x1 - lon) * (y2 - lat) - (x2 - lon) * (y1 - lat)
                   for (x1, y1), (x2, y2) in zip(ring, ring[1:]))
        if not area:
            continue
        bid = way.get('id')
        height = 12 + crc32(bid.encode()) % 37
        for tag, multiplier in (('height', 1), ('building:levels', 3.5)):
            try:
                value = float(tags.get(tag, '').strip().removesuffix('m')) * multiplier
            except ValueError:
                continue
            if math.isfinite(value) and value > 0:
                height = value
                break
        buildings.append((abs(area), _feature('Polygon', [ring if area > 0 else ring[::-1]], id=bid, height=height)))
    return buildings


def _nanjing_buildings(scenario_dir):
    raw = scenario_dir / 'raw'
    source = (raw / 'nanjing_south.osm.xml').read_bytes()
    supplement = raw / 'nanjing_south_buildings.osm.xml.gz'
    extra = supplement.read_bytes() if supplement.exists() else b''
    key = fingerprint(b'buildings-v1\0' + source + extra)
    path = CACHE / 'macro' / f'{key}.json'
    if path.exists():
        return json.loads(path.read_text(encoding='utf-8'))
    buildings = {f['properties']['id']: (a, f) for a, f in _building_features(ET.fromstring(gzip.decompress(extra)))} if extra else {}
    buildings.update({f['properties']['id']: (a, f) for a, f in _building_features(ET.fromstring(source))})
    result = _collection([f for _, f in sorted(buildings.values(), key=lambda b: -b[0])[:900]])
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode='w', encoding='utf-8') as out:
        json.dump(result, out, separators=(',', ':'))
    try:
        Path(out.name).replace(path)
    finally:
        Path(out.name).unlink(missing_ok=True)
    return result


def _synthetic_buildings(net, projector):
    buildings = []
    for node in (n for n in net.getNodes() if signalized(n)):
        x, y = node.getCoord()
        for i, (dx, dy) in enumerate(((33, 33), (-84, 33), (-84, -84), (33, -84))):
            x1, y1 = x + dx, y + dy
            ring = [(x1, y1), (x1 + 51, y1), (x1 + 51, y1 + 51), (x1, y1 + 51), (x1, y1)]
            bid = f'{node.getID()}-{i}'
            buildings.append(_feature('Polygon', [projector.shape(ring)], id=bid, height=16 + crc32(bid.encode()) % 21))
    return _collection(buildings)


def generate_context_buildings(net, projector, subnetwork_bounds=None) -> dict:
    if subnetwork_bounds is None:
        (x0, y0), (x1, y1) = net.getBBoxXY()
    else:
        x0, y0, x1, y1 = subnetwork_bounds
    rng = Random(f'{x0},{y0},{x1},{y1}')
    west, south, east, north = x0 - 80, y0 - 80, x1 + 80, y1 + 80
    spacing = max(30, math.sqrt((east - west) * (north - south) / 185))
    obstacles = defaultdict(list)

    def cells(l, b, r, t):
        for i in range(math.floor(l / spacing), math.floor(r / spacing) + 1):
            for j in range(math.floor(b / spacing), math.floor(t / spacing) + 1):
                yield i, j

    def reserve(bounds, margin):
        l, b, r, t = bounds
        box = (l - margin, b - margin, r + margin, t + margin)
        for cell in cells(*box):
            obstacles[cell].append(box)

    # Conservative envelopes keep the whole footprint 18m clear, including lane width.
    for edge in net.getEdges():
        for lane in edge.getLanes():
            shape = lane.getShape()
            margin = 18.05 + lane.getWidth() / 2
            for (ax, ay), (bx, by) in zip(shape, shape[1:]):
                count = max(1, math.ceil(math.hypot(bx - ax, by - ay) / 24))
                dx, dy = (bx - ax) / count, (by - ay) / count
                for i in range(count):
                    x, y = ax + dx * i, ay + dy * i
                    reserve((x + min(0, dx), y + min(0, dy), x + max(0, dx), y + max(0, dy)), margin)
    for node in net.getNodes():
        reserve(bounds_of(node.getShape() or [node.getCoord()]), 18.05)

    sites = [(west + (i + .5) * spacing, south + (j + .5) * spacing)
             for i in range(int((east - west) // spacing)) for j in range(int((north - south) // spacing))]
    rng.shuffle(sites)
    buildings = []
    for x, y in sites:
        x, y = x + rng.uniform(-3, 3), y + rng.uniform(-3, 3)
        w, h = rng.uniform(5, 11), rng.uniform(6, 11)
        l, b, r, t = x - w, y - h, x + w, y + h
        if any(l <= right and r >= left and b <= top and t >= bottom
               for cell in cells(l, b, r, t) for left, bottom, right, top in obstacles[cell]):
            continue
        ring = projector.shape([(l, b), (r, b), (r, t), (l, t), (l, b)])
        buildings.append(_feature('Polygon', [ring], id=f'context-{len(buildings)}', height=rng.randint(14, 52)))
        if len(buildings) == 90:
            break
    return _collection(buildings)


def load_macro_network(scenario_id: str) -> dict:
    config, net_path, net, projector, key = read_scenario(scenario_id)
    map_config = config['map']
    synthetic = map_config.get('coordinate_system') == 'sumo_xy'
    center = map_config['center'][::-1]
    edges = road_edges(net)
    ids = stable_ids(e.getID() for e in edges)
    pairs = {(e.getFromNode().getID(), e.getToNode().getID()) for e in edges}
    roads = []
    for edge in edges:
        eid = edge.getID()
        src, dst = edge.getFromNode().getID(), edge.getToNode().getID()
        roads.append(_feature('LineString', projector.shape(edge.getShape(includeJunctions=True)), edgeId=eid,
                              roadId=ids[eid], name=edge.getName() or eid, lanes=edge.getLaneNumber(),
                              speedLimitMps=edge.getSpeed(), oneWay=(dst, src) not in pairs,
                              roadType=edge.getType(), lengthMeters=edge.getLength(), fromJunction=src,
                              toJunction=dst, congestion=0))
    names = {n['id']: n['name'] for n in config.get('intersections', [])}
    junctions = []
    for node in net.getNodes():
        nid = node.getID()
        lon, lat = projector(*node.getCoord())
        neighbors = {e.getFromNode() for e in node.getIncoming()} | {e.getToNode() for e in node.getOutgoing()}
        junctions.append(dict(id=nid, lon=lon, lat=lat, signalized=signalized(node), degree=len(neighbors), name=names.get(nid, nid)))
    return dict(ok=True, scenarioId=scenario_id, scenarioName=config['name'], description=config['description'],
                networkFingerprint=key, crs='WGS84', synthetic=synthetic, center=center, zoom=map_config['zoom'],
                bounds=bounds_of(p for road in roads for p in road['geometry']['coordinates']),
                defaultCenterJunctionId=default_center(net, projector, center).getID(), roads=_collection(roads),
                junctions=junctions, buildings=_synthetic_buildings(net, projector) if synthetic else _nanjing_buildings(net_path.parents[1]))


def _signal_links(net):
    links = defaultdict(list)
    for tls in net.getTrafficLights():
        for incoming, outgoing, index in tls.getConnections():
            links[tls.getID()].append((incoming, outgoing, index))
    for edge in road_edges(net):
        for lane in edge.getLanes():
            for connection in lane.getOutgoing():
                second = connection.getTLLinkIndex2()
                if second >= 0:
                    links[connection.getTLSID()].append((lane, connection.getToLane(), second))
    return links


def _road_markings(edges, projector, edge_id_to_road_id, edge_names):
    by_nodes = defaultdict(list)
    neighbors = defaultdict(set)
    names = {}
    for edge in edges:
        eid = edge.getID()
        a, b = edge.getFromNode(), edge.getToNode()
        by_nodes[a, b].append(edge)
        neighbors[a].add(b)
        neighbors[b].add(a)
        for name in (edge.getName(), edge_names.get(eid, '')):
            name = name.strip()
            if name and name != eid and not re.fullmatch(r'r_\d+_[fb]|[?？\s]+|[+-]?\d+(?:#\d+)?', name):
                names[eid] = name
                break

    geom = sumolib.geomhelper
    medians, crosswalks, labels, paired = [], [], {}, set()
    for edge in edges:
        eid = edge.getID()
        a, b = edge.getFromNode(), edge.getToNode()
        lanes = edge.getLanes()
        opposite = [e for e in by_nodes[b, a] if e != edge]
        reverse = [e for e in opposite if e.getID() not in paired]
        if eid not in paired and reverse:
            other = min(reverse, key=lambda e: (edge_id_to_road_id[e.getID()] != edge_id_to_road_id[eid], e.getID()))
            first, second = lanes[-1].getShape(), other.getLanes()[-1].getShape()[::-1]
            lengths = [geom.polyLength(shape) for shape in (first, second)]
            if min(lengths) > 0:
                count = max(len(first), len(second), math.ceil(max(lengths) / 8) + 1)
                mid = []
                for i in range(count):
                    x1, y1 = geom.positionAtShapeOffset(first, lengths[0] * i / (count - 1))
                    x2, y2 = geom.positionAtShapeOffset(second, lengths[1] * i / (count - 1))
                    mid.append(((x1 + x2) / 2, (y1 + y2) / 2))
                edge_ids = [eid, other.getID()]
                medians.append(dict(edgeIds=edge_ids, coords=projector.shape(mid)))
                paired.update(edge_ids)

        shape = lanes[0].getShape()
        for node, end, inward in ((a, 0, shape[1:]), (b, -1, shape[-2::-1])):
            if len(neighbors[node]) < 3 and not signalized(node):
                continue
            x, y = shape[end]
            inner = next((p for p in inward if p != (x, y)), None)
            if inner is None:
                continue
            dx, dy = x - inner[0], y - inner[1]
            length = math.hypot(dx, dy)
            dx, dy = dx / length, dy / length
            # The inner lane is left of traffic at both ends of the edge.
            sign = 1 if end == -1 else -1
            nx, ny = -dy * sign, dx * sign
            ix, iy = lanes[-1].getShape()[end]
            half_out, half_in = lanes[0].getWidth() / 2, lanes[-1].getWidth() / 2
            # Project the one-meter direction before quantizing the mouth coordinates.
            origin = projector.convert(x, y)
            step = projector.convert(x + dx, y + dy)
            crosswalks.append(dict(
                p1=projector(x - nx * half_out + dx * 0.6, y - ny * half_out + dy * 0.6),
                p2=projector(ix + nx * half_in + dx * 0.6, iy + ny * half_in + dy * 0.6),
                dirX=step[0] - origin[0], dirY=step[1] - origin[1], depthM=3.2))

        name = names.get(eid) or next((names[e.getID()] for e in opposite if e.getID() in names), None)
        road_id = min(edge_id_to_road_id[e.getID()] for e in [edge, *opposite])
        name = name or f'路段 {road_id}'
        length = geom.polyLength(shape)
        if length > labels.get(name, (0,))[0]:
            x, y = geom.positionAtShapeOffset(shape, length / 2)
            coords = projector(x, y)
            bx, by = projector.convert(*geom.positionAtShapeOffset(shape, max(0, length / 2 - 3)))
            ax, ay = projector.convert(*geom.positionAtShapeOffset(shape, min(length, length / 2 + 3)))
            angle = math.degrees(math.atan2(ay - by, (ax - bx) * math.cos(math.radians(coords[1]))))
            labels[name] = (length, dict(name=name, coords=coords, angleDeg=angle))
    return medians, crosswalks, [label for _, label in labels.values()]


def extract_micro_geometry(net, projector, edge_id_to_road_id, edge_names=None) -> dict:
    edges = road_edges(net)
    lanes, arcs, junctions, stops = [], {}, [], {}
    points = []
    for edge in edges:
        eid = edge.getID()
        for lane in edge.getLanes():
            coords = projector.shape(lane.getShape())
            points.extend(coords)
            arrows = set()
            for connection in lane.getOutgoing():
                direction = connection.getDirection()
                if direction in ('s', 'l', 'r', 'L', 'R', 't'):
                    arrows.add(direction)
                via_id = connection.getViaLaneID()
                while via_id and via_id not in arcs:
                    via = net.getLane(via_id)
                    arc_coords = projector.shape(via.getShape())
                    points.extend(arc_coords)
                    arcs[via_id] = dict(viaLaneId=via_id, fromLane=lane.getID(), toLane=connection.getToLane().getID(),
                                        dir=direction, coords=arc_coords)
                    via_id = next((c.getViaLaneID() for c in via.getOutgoing() if c.getToLane() == connection.getToLane()), '')
            lanes.append(dict(id=lane.getID(), edgeId=eid, roadId=edge_id_to_road_id[eid], index=lane.getIndex(),
                              width=lane.getWidth(), length=lane.getLength(), speedLimitMps=lane.getSpeed(),
                              arrows=sorted(arrows), coords=coords))
    for node in net.getNodes():
        if node.getID().startswith(':'):
            continue
        ring = projector.shape(node.getShape())
        if len(set(map(tuple, ring))) < 3:
            continue
        if ring[-1] != ring[0]:
            ring.append(ring[0])
        lon, lat = projector(*node.getCoord())
        points.extend(ring)
        junctions.append(dict(id=node.getID(), signalized=signalized(node), lon=lon, lat=lat, ring=ring))
    for tls_id, links in _signal_links(net).items():
        for lane, _, index in links:
            key = (tls_id, index, lane.getID())
            if key in stops or index < 0:
                continue
            shape = lane.getShape()
            x, y = shape[-1]
            start = next((p for p in reversed(shape[:-1]) if p != (x, y)), None)
            if start is None:
                continue
            dx, dy = x - start[0], y - start[1]
            half = lane.getWidth() * 0.425 / math.hypot(dx, dy)
            p1, p2 = projector(x - half * dy, y + half * dx), projector(x + half * dy, y - half * dx)
            points.extend((p1, p2))
            stops[key] = dict(laneId=lane.getID(), tlsId=tls_id, linkIndex=index, p1=p1, p2=p2)
    bounds = bounds_of(points)
    medians, crosswalks, labels = _road_markings(edges, projector, edge_id_to_road_id, edge_names or {})
    return dict(subnetworkEdgeIds=[e.getID() for e in edges], bounds=bounds, center=bounds_center(bounds),
                junctionPolygons=junctions, lanes=lanes, turnArcs=list(arcs.values()), stopLines=[stops[k] for k in sorted(stops)],
                centerMedians=medians, crosswalks=crosswalks, roadLabels=labels)


def extract_signals_meta(net) -> list[dict]:
    signals = []
    links = _signal_links(net)
    for tls in net.getTrafficLights():
        tls_id = tls.getID()
        for program_id, program in tls.getPrograms().items():
            phases = []
            for index, phase in enumerate(program.getPhases()):
                movements = sorted({f'{a.getEdge().getID()}->{b.getEdge().getID()}' for a, b, i in links[tls_id]
                                    if 0 <= i < len(phase.state) and phase.state[i] in 'Gg'})
                phases.append(dict(index=index, durationSec=phase.duration, minDurSec=phase.minDur if phase.minDur >= 0 else phase.duration,
                                   maxDurSec=phase.maxDur if phase.maxDur >= 0 else phase.duration, state=phase.state, movements=movements))
            signals.append(dict(tlsId=tls_id, enabled=program_id != 'off', mode='fixed' if program.getType() == 'static' else 'actuated',
                                programId=program_id, offsetSec=program.getOffset(), cycleSec=sum(p['durationSec'] for p in phases), phases=phases))
    return signals
