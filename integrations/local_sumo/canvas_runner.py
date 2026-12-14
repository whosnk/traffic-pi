from __future__ import annotations

import json
import math
import os
import sys
import tempfile
import time
from contextlib import contextmanager

os.environ.setdefault('LIBSUMO_AS_TRACI', 'quiet')

if __package__:
    from .geometry import extract_micro_geometry, extract_signals_meta, load_macro_network, stable_ids
    from .solver import _summarize
    from .subnetwork import generate_subnetwork_routes, prepare_subnetwork
else:
    from geometry import extract_micro_geometry, extract_signals_meta, load_macro_network, stable_ids
    from solver import _summarize
    from subnetwork import generate_subnetwork_routes, prepare_subnetwork

import libsumo


STRATEGY_TITLES = {'signal_timing': 'SUMO 局部信号配时优化', 'entrance_metering': 'SUMO 局部入口控流'}
CLASS_CODES = {'car': 0, 'bus': 1, 'truck': 2}


def _number(options, name, default, lo, hi):
    value = options.get(name, default)
    if type(value) not in (float, int) or not math.isfinite(value) or not lo <= value <= hi:
        raise ValueError(f'{name} must be between {lo} and {hi}')
    return value


def _green(phase):
    return any(c in 'Gg' for c in phase.state) and not any(c in 'Yy' for c in phase.state)


def _retime(phases, links):
    green = [i for i, phase in enumerate(phases) if _green(phase)]
    if not green:
        return []
    served = {i: sum(j in links and state in 'Gg' for j, state in enumerate(phases[i].state)) for i in green}
    target = max(green, key=served.get)
    if not served[target]:
        return []
    durations = [float(p.duration) for p in phases]
    remaining = 8.0
    for i in green:
        if served[i]:
            continue
        take = min(remaining, max(0, durations[i] - max(10, phases[i].minDur)))
        durations[i] -= take
        durations[target] += take
        remaining -= take
    return durations if remaining < 8.0 else []


class CanvasSimulation:
    def __init__(self, source, params, workdir):
        scope = params.get('scope') or {}
        demand = params.get('demand') or {}
        self.duration = _number(scope, 'durationSeconds', 300, 1, 900)
        self.step_length = _number(scope, 'stepLength', 1, 0.1, 1)
        self.sample_step = _number(scope, 'sampleStepSeconds', 5, self.step_length, 900)
        self.frame_step = _number(scope, 'frameStepSeconds', 1, self.step_length, 900)
        self.seed = int(_number(scope, 'seed', 42, 0, 2147483647))
        for name, value in [('durationSeconds', self.duration), ('sampleStepSeconds', self.sample_step), ('frameStepSeconds', self.frame_step)]:
            if not math.isclose(value / self.step_length, round(value / self.step_length), abs_tol=1e-8):
                raise ValueError(f'{name} must be a multiple of stepLength')
        hops = _number(scope, 'hops', 2, 1, 3)
        self.prepared = prepared = prepare_subnetwork(source, hops)
        net = prepared.net
        self.geometry = extract_micro_geometry(net, prepared.projector, prepared.edge_id_to_road_id,
                                               {eid: meta['name'] for eid, meta in prepared.edge_meta.items()})
        self.signals = extract_signals_meta(net)
        self.edge_ids = self.geometry['subnetworkEdgeIds']
        node = net.getNode(prepared.center_junction_id)
        junction_ids = [n.getID() for n in net.getNodes() if not n.getID().startswith(':')]
        self.node_ids = ({nid: int(nid[2:]) for nid in junction_ids} if prepared.scenario_id == 'abstreet_chongqing'
                         else stable_ids(junction_ids))
        approaches = sorted((e for e in node.getIncoming() if not e.isSpecial()), key=lambda e: e.getID())
        target = next((e for e in approaches if e.getID() == prepared.target_edge_id), None)
        traffic_approaches = [e for e in approaches if e.allows('passenger') or e.allows('bus') or e.allows('truck')]
        focus = target if prepared.target_edge_id else max(traffic_approaches, key=lambda e: (
            prepared.edge_meta.get(e.getID(), {}).get('flowPerHour', 0), e.getLaneNumber()), default=None)
        focus_id = prepared.target_edge_id or (focus.getID() if focus else None)
        links = {}
        for tls in net.getTrafficLights():
            if tls.getPrograms():
                connected = [(a, b, i) for a, b, i in tls.getConnections() if a.getEdge().getToNode() == node and i >= 0]
                if connected:
                    links[tls.getID()] = connected
        self.center_tls = next(iter(links), None)
        self.programs = net.getTLS(self.center_tls).getPrograms() if self.center_tls is not None else {}
        self.center_links = links.get(self.center_tls, [])
        self.focus_links = {i for a, _, i in self.center_links if a.getEdge() == focus}
        # Some center approaches are pedestrian-only or have no usable green stage.
        available = ['entrance_metering']
        if any(program.getType() == 'static' and _retime(program.getPhases(), self.focus_links) for program in self.programs.values()):
            available.insert(0, 'signal_timing')
        requested = (params.get('mitigation') or {}).get('strategy', 'auto')
        if requested not in ('auto', *STRATEGY_TITLES):
            raise ValueError(f'Unknown strategy: {requested}')
        self.available = available
        self.strategy = requested if requested in available else available[0]
        if focus_id is None:
            focus_id = max(self.edge_ids, key=lambda eid: net.getEdge(eid).getLaneNumber())
        self.focus_edge_id = focus_id
        self.route_path, trips = generate_subnetwork_routes(net, workdir, self.duration, self.seed,
            _number(demand, 'flowScale', 1, 0, 10), demand.get('vehicleMix'), prepared.edge_meta, focus_id,
            [e.getID() for e in traffic_approaches])
        self.stats = dict(nodeCount=len(self.node_ids), edgeCount=len(self.edge_ids),
                          signalizedJunctions=sum(p['signalized'] for p in self.geometry['junctionPolygons']),
                          plannedTrips=trips, cacheHit=prepared.cache_hit)
        self.meter = net.getEdge(focus_id)
        self.monitored = {}
        for edge in dict.fromkeys([*approaches, self.meter]):
            eid = edge.getID()
            rid = prepared.edge_id_to_road_id[eid]
            self.monitored.setdefault(rid, []).append(eid)
        self.sample_edge_ids = [eid for eids in self.monitored.values() for eid in eids]
        self.target_name = self.edge_name(focus_id)

    def edge_name(self, eid):
        return self.prepared.edge_meta.get(eid, {}).get('name') or self.prepared.net.getEdge(eid).getName() or eid

    @contextmanager
    def run(self, candidate):
        try:
            libsumo.start(['sumo', '-n', str(self.prepared.net_path), '-r', str(self.route_path), '--seed', str(self.seed),
                           '--step-length', str(self.step_length), '--no-step-log', 'true', '--no-warnings', 'true',
                           '--duration-log.disable', 'true', '--time-to-teleport', '120'])
            yield SimulationRound(self, candidate)
        finally:
            if libsumo.isLoaded():
                libsumo.close()


class SimulationRound:
    def __init__(self, config, candidate):
        self.config = config
        self.t = 0
        self.tick = 0
        self.tls_ids = libsumo.trafficlight.getIDList()
        self.center_tls = config.center_tls if config.center_tls in self.tls_ids else None
        self.durations = []
        self.metering = candidate and config.strategy == 'entrance_metering'
        self.held = set()
        self.released = set()
        self.last_release = -math.inf
        self.protection = False
        self.passed = dict.fromkeys(config.sample_edge_ids, 0)
        self.previous = {eid: set() for eid in config.sample_edge_ids}
        self.signal_plan = self._signal_plan()
        self.signals = config.signals
        if candidate and config.strategy == 'signal_timing' and self.signal_plan:
            tls = libsumo.trafficlight
            program = next(p for p in tls.getAllProgramLogics(self.center_tls) if p.programID == tls.getProgram(self.center_tls))
            if self.signal_plan['stages'][0]['fixed']:
                self.durations = _retime(config.programs[program.programID].getPhases(), config.focus_links)
            if self.durations:
                active_phase = self.signal_plan['currentStage']
                elapsed = self.signal_plan['stages'][active_phase]['durationSeconds'] - self.signal_plan['stageRemainingSeconds']
                phases = program.phases
                for phase, duration in zip(phases, self.durations):
                    phase.duration = duration
                program.phases = phases
                program.currentPhaseIndex = active_phase
                tls.setProgramLogic(self.center_tls, program)
                tls.setPhaseDuration(self.center_tls, max(config.step_length, self.durations[active_phase] - elapsed))
                self.signals = [dict(meta, phases=[dict(p, durationSec=d, minDurSec=d, maxDurSec=d)
                                for p, d in zip(meta['phases'], self.durations)])
                                if meta['tlsId'] == self.center_tls and meta['programId'] == program.programID else meta
                                for meta in self.signals]

    def _signal_plan(self):
        if self.center_tls is None:
            return None
        c = self.config
        tls = libsumo.trafficlight
        program_id = tls.getProgram(self.center_tls)
        program = c.programs.get(program_id)
        if program is None:
            return None
        fixed = program.getType() == 'static'
        stages = []
        ids = c.prepared.edge_id_to_road_id
        for index, phase in enumerate(program.getPhases()):
            movements = {}
            for a, b, link in c.center_links:
                src, dst = a.getEdge().getID(), b.getEdge().getID()
                state = phase.state[link] if link < len(phase.state) else 'r'
                if src not in ids or dst not in ids or state not in 'Gg':
                    continue
                movement = (ids[src], ids[dst])
                movements[movement] = movements.get(movement, False) or state == 'G'
            stages.append(dict(index=index, durationSeconds=phase.duration,
                               minimumSeconds=max(0, phase.minDur) if phase.minDur >= 0 else min(phase.duration, 10), fixed=fixed,
                               movements=[dict(fromRoadId=a, toRoadId=b, crosswalk=False, protected=protected)
                                          for (a, b), protected in movements.items()]))
        return dict(intersectionId=c.node_ids[c.prepared.center_junction_id], offsetSeconds=program.getOffset(),
                    currentStage=tls.getPhase(self.center_tls), stageRemainingSeconds=tls.getNextSwitch(self.center_tls),
                    simulationTime=0, stages=stages)

    def _meter(self):
        vehicle, edge = libsumo.vehicle, libsumo.edge
        eid = self.config.focus_edge_id
        occupancy = edge.getLastStepOccupancy(eid)
        if occupancy >= 0.80:
            self.protection = True
        elif occupancy <= 0.60:
            self.protection = False
        active = set(edge.getLastStepVehicleIDs(eid))
        self.released.intersection_update(active)
        waiting = []
        if not self.protection:
            for vid in active:
                if vid in self.released:
                    continue
                lane = self.config.prepared.net.getLane(vehicle.getLaneID(vid))
                remaining = lane.getLength() - vehicle.getLanePosition(vid)
                if remaining <= 20:
                    waiting.append((remaining, vid))
        if waiting and self.t - self.last_release >= 2.8:
            self.released.add(min(waiting)[1])
            self.last_release = self.t
        held = {vid for _, vid in waiting if vid not in self.released}
        for vid in held:
            vehicle.setSpeed(vid, 0)
        released = self.held - held
        if released:
            for vid in released.intersection(vehicle.getIDList()):
                vehicle.setSpeed(vid, -1)
        self.held = held

    def step(self, count=1, track_passed=False):
        for _ in range(count):
            if self.t >= self.config.duration:
                break
            if self.metering:
                self._meter()
            libsumo.simulationStep()
            self.tick += 1
            self.t = round(libsumo.simulation.getTime(), 6)
            if track_passed:
                for eid in self.config.sample_edge_ids:
                    active = set(libsumo.edge.getLastStepVehicleIDs(eid))
                    self.passed[eid] += len(self.previous[eid] - active)
                    self.previous[eid] = active

    def frame(self):
        vehicle, tls, edge = libsumo.vehicle, libsumo.trafficlight, libsumo.edge
        project = self.config.prepared.projector
        vehicles = []
        for vid in vehicle.getIDList():
            lon, lat = project(*vehicle.getPosition(vid))
            speed = vehicle.getSpeed(vid)
            flags = int(speed < 0.4 or vehicle.getAcceleration(vid) < -0.6) | (2 if vid in self.held else 0)
            vehicles.append([vid, lon, lat, round(vehicle.getAngle(vid) % 360, 1) % 360, round(speed, 2),
                             CLASS_CODES[vehicle.getTypeID(vid)], flags, vehicle.getLaneID(vid), round(vehicle.getLanePosition(vid), 2)])
        states = {tid: tls.getRedYellowGreenState(tid) for tid in self.tls_ids}
        s = ''.join(states[line['tlsId']][line['linkIndex']] for line in self.config.geometry['stopLines'])
        countdown = [[tid, tls.getPhase(tid), round(max(0, tls.getNextSwitch(tid) - self.t), 3)] for tid in self.tls_ids]
        edges = [[eid, edge.getLastStepHaltingNumber(eid), round(edge.getLastStepMeanSpeed(eid), 2)] for eid in self.config.edge_ids]
        return dict(t=self.t, v=vehicles, s=s, tlsCountdown=countdown, e=edges)

    def sample(self):
        c = self.config
        edge = libsumo.edge
        approaches = []
        for rid, eids in c.monitored.items():
            eid = eids[0]
            node = c.prepared.net.getEdge(eid).getToNode()
            queue = sum(edge.getLastStepHaltingNumber(item) for item in eids)
            downstream = [e.getID() for item in eids for e in c.prepared.net.getEdge(item).getOutgoing() if not e.isSpecial()]
            approaches.append(dict(roadId=rid, name=c.edge_name(eid), toIntersectionId=c.node_ids[node.getID()], queueVehicles=queue,
                                   currentWaitingSeconds=round(sum(edge.getWaitingTime(item) for item in eids), 1),
                                   waitingAtIntersection=queue,
                                   occupancy=round(max(edge.getLastStepOccupancy(item) for item in eids), 3),
                                   downstreamOccupancy=round(max((edge.getLastStepOccupancy(item) for item in downstream), default=0), 3),
                                   passedVehicles=sum(self.passed[item] for item in eids), scope='entry-direction'))
        return dict(simulationTime=self.t, approaches=approaches,
                    currentStage=libsumo.trafficlight.getPhase(self.center_tls) if self.center_tls else None)


def _record(simulation):
    c = simulation.config
    frame_ticks = round(c.frame_step / c.step_length)
    sample_ticks = round(c.sample_step / c.step_length)
    frames, samples = [simulation.frame()], [simulation.sample()]
    while simulation.t < c.duration:
        simulation.step(track_passed=True)
        done = simulation.t >= c.duration
        if done or simulation.tick % frame_ticks == 0:
            frames.append(simulation.frame())
        if done or simulation.tick % sample_ticks == 0:
            samples.append(simulation.sample())
    return samples, frames


def solve(payload):
    start = time.perf_counter()
    with tempfile.TemporaryDirectory() as workdir:
        config = CanvasSimulation(payload['source'], payload.get('params') or {}, workdir)
        with config.run(candidate=False) as baseline:
            baseline_samples, baseline_frames = _record(baseline)
        with config.run(candidate=True) as candidate:
            candidate_samples, candidate_frames = _record(candidate)
    prepared = config.prepared
    elapsed = round((time.perf_counter() - start) * 1000, 1)
    strategy = config.strategy
    title = STRATEGY_TITLES[strategy]
    if strategy == 'signal_timing':
        description = '将非目标方向的部分绿灯时间移给目标方向；保留原有周期和黄灯时长。' if candidate.durations else '当前信号程序无法在保留周期的条件下调整配时。'
    else:
        description = '目标进口实行 2.8 秒计量放行；进口占用率过高时暂停控流。'
    road_id = prepared.edge_id_to_road_id[config.focus_edge_id]
    selected = dict(id=f'local-sumo-{strategy}', title=title, kind=strategy,
                    intersectionId=config.node_ids[prepared.center_junction_id], durations=candidate.durations,
                    reason=description, impact='基于相同随机种子与交通需求完成局部子网双轮验证。', affectedRoadIds=[road_id])
    if strategy == 'entrance_metering':
        selected.update(intervalSeconds=2.8, plannedVehiclesPerMinute=60 / 2.8)
    comparison = dict(baseline=_summarize(baseline_samples), candidate=_summarize(candidate_samples),
                      baselineSamples=baseline_samples, candidateSamples=candidate_samples, startTime=0,
                      duration=config.duration, selected=selected, message=f'SUMO 已完成双轮 {config.duration:g} 秒验证，耗时 {elapsed / 1000:.2f} 秒。')
    return dict(ok=True, schemaVersion=2, engine='sumo-libsumo', elapsedMs=elapsed, scenarioId=prepared.scenario_id,
                networkFingerprint=prepared.network_fingerprint, hops=prepared.hops, centerJunctionId=prepared.center_junction_id,
                targetEdgeId=config.focus_edge_id, targetRoadId=road_id, targetRoadName=config.target_name,
                strategy=strategy, strategyTitle=title, strategyDescription=description, availableStrategies=config.available,
                subnetworkStats=config.stats, microGeometry=config.geometry, signalsMeta=config.signals, signalPlan=baseline.signal_plan,
                comparison=comparison, playback=dict(durationSeconds=config.duration, frameStepSeconds=config.frame_step,
                                                    baselineFrames=baseline_frames, candidateFrames=candidate_frames))


def main():
    try:
        payload = json.load(sys.stdin)
        action = payload.get('action')
        if action == 'macro_network':
            result = load_macro_network(payload['scenarioId'])
        elif action == 'solve':
            result = solve(payload)
        else:
            raise ValueError(f'Unsupported canvas action: {action}')
    except Exception as exc:
        print(json.dumps(dict(ok=False, error=str(exc))))
        return 1
    print(json.dumps(result, separators=(',', ':'), allow_nan=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
