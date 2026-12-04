import json
import math
import re
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

import sumolib


def load_signal_store(scenario_id: str, project_root: Path) -> dict:
    defaults = {"schemaVersion": 1, "scenarioId": scenario_id, "autoGuessEnabled": True, "junctions": {}}
    filename = re.sub(r"[^a-zA-Z0-9_-]", "_", scenario_id.strip()).strip("_")[:64] or "abstreet-chongqing"
    path = project_root / ".traffic-pi" / "signals" / f"{filename}.json"
    try:
        if not path.is_file():
            return defaults
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return defaults
    if isinstance(data, dict) and data.get("schemaVersion") == 1:
        if isinstance(data.get("autoGuessEnabled"), bool):
            defaults["autoGuessEnabled"] = data["autoGuessEnabled"]
        if isinstance(data.get("junctions"), dict):
            defaults["junctions"] = data["junctions"]
    return defaults


def resolve_junction_signal_types(subnetwork: dict, signal_store: dict, auto_guess: bool) -> dict[int, dict]:
    touching = defaultdict(set)
    incoming = defaultdict(dict)
    outgoing = defaultdict(int)
    max_speed = defaultdict(float)
    has_two_way = defaultdict(bool)
    if auto_guess:
        for road in subnetwork["roads"]:
            rid = int(road["id"])
            src, dst = int(road["srcI"]), int(road["dstI"])
            fwd, back = int(road.get("fwdLanes") or 0), int(road.get("backLanes") or 0)
            spd = float(road.get("speedLimitMps") or 13.89)
            if src == dst or max(fwd, back) <= 0:
                continue
            touching[src].add(rid)
            touching[dst].add(rid)
            max_speed[src] = max(max_speed[src], spd)
            max_speed[dst] = max(max_speed[dst], spd)
            if fwd > 0 and back > 0:
                has_two_way[src] = True
                has_two_way[dst] = True
            if fwd > 0:
                incoming[dst][rid] = fwd
                outgoing[src] += 1
            if back > 0:
                incoming[src][rid] = back
                outgoing[dst] += 1

    junctions = signal_store.get("junctions", {})
    resolved = {}
    for node in subnetwork["nodes"]:
        nid = int(node["id"])
        override = junctions.get(str(nid), junctions.get(nid))
        enabled, source = False, "none"
        if not node.get("boundary"):
            if isinstance(override, dict) and isinstance(override.get("enabled"), bool):
                enabled, source = override["enabled"], "user_override"
            elif node.get("signalized"):
                enabled, source = True, "osm"
            elif auto_guess:
                # Exclude highway/expressway slip-ramps (>= 19.5 m/s ~ 70 km/h) and pure 1-way merges/splits
                urban_speed = max_speed[nid] < 19.5
                genuine_conflict = (
                    len(touching[nid]) >= 3
                    and len(incoming[nid]) >= 2
                    and outgoing[nid] >= 1
                    and (has_two_way[nid] or len(incoming[nid]) >= 3)
                )
                if urban_speed and genuine_conflict:
                    enabled, source = True, "auto_guessed"
        resolved[nid] = {"enabled": enabled, "source": source}
        if enabled and source == "user_override":
            resolved[nid]["override"] = override
    return resolved


def _movements(connections, edge_meta):
    movements = {}
    links = defaultdict(set)
    for in_lane, out_lane, index in connections:
        src = edge_meta.get(in_lane.getEdge().getID())
        dst = edge_meta.get(out_lane.getEdge().getID())
        if src is None or dst is None:
            continue
        key = f"{src['roadId']}->{dst['roadId']}"
        movements[key] = {"key": key, "fromRoadId": src["roadId"], "toRoadId": dst["roadId"],
                          "fromName": src["name"], "toName": dst["name"]}
        if index >= 0:
            links[index].add(key)
    return movements, links


def _seconds(value, default, low, high):
    try:
        value = float(value)
    except (TypeError, ValueError, OverflowError):
        value = default
    return max(low, min(high, value if math.isfinite(value) else default))


def _green_indices(phases):
    return [i for i, phase in enumerate(phases) if any(c in phase.state for c in "Gg") and "y" not in phase.state.lower()]


def validate_and_compile_tll_xml(net: sumolib.net.Net, edge_meta: dict, resolved_signals: dict[int, dict],
                                 workdir: Path) -> tuple[Path | None, dict[str, dict]]:
    root = ET.Element("additional")
    applied = {}
    for tls in net.getTrafficLights():
        tls_id = tls.getID()
        signal = resolved_signals.get(int(tls_id[2:]), {})
        override = signal.get("override", {})
        phases = override.get("phases")
        if not signal.get("enabled") or not isinstance(phases, list) or not phases:
            continue
        connections = tls.getConnections()
        link_count = max((index for _, _, index in connections), default=-1) + 1
        if not link_count:
            continue
        _, links = _movements(connections, edge_meta)
        default_program = next(iter(tls.getPrograms().values()), None)
        default_phases = default_program.getPhases() if default_program else []
        fallback = _green_indices(default_phases)

        actuated = override.get("mode") == "actuated"
        program_id = "pi_actuated" if actuated else "pi_fixed"
        offset = _seconds(override.get("offsetSec"), 0, 0, 300)
        logic = ET.Element("tlLogic", id=tls_id, programID=program_id,
                           type="actuated" if actuated else "static", offset=str(offset))
        for i, phase in enumerate(phases):
            if not isinstance(phase, dict):
                break
            allowed = phase.get("allowedMovements", [])
            if not isinstance(allowed, list) or not all(isinstance(key, str) for key in allowed):
                break
            if allowed:
                selected = set(allowed)
                state = "".join("G" if index in links and links[index] <= selected else "r" for index in range(link_count))
            elif fallback:
                default_state = default_phases[fallback[i % len(fallback)]].state
                state = "".join(c if c in "Gg" else "r" for c in default_state)
            else:
                break
            if not any(c in state for c in "Gg"):
                # An override from a different subnetwork may reference only missing movements.
                break
            green = _seconds(phase.get("greenSec"), 30, 5, 180)
            yellow = _seconds(phase.get("yellowSec"), 3, 2, 6)
            all_red = _seconds(phase.get("allRedSec"), 0, 0, 5)
            attrs = {}
            if isinstance(phase.get("name"), str):
                attrs["name"] = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "", phase["name"])
            if actuated:
                attrs.update(minDur=str(_seconds(phase.get("minDurSec"), 5, 5, green)),
                             maxDur=str(_seconds(phase.get("maxDurSec"), green, green, 180)))
            ET.SubElement(logic, "phase", duration=str(green), state=state, **attrs)
            ET.SubElement(logic, "phase", duration=str(yellow), state="".join("y" if c in "Gg" else "r" for c in state))
            if all_red:
                ET.SubElement(logic, "phase", duration=str(all_red), state="r" * link_count)
        else:
            root.append(logic)
            applied[tls_id] = {"programId": program_id, "offsetSec": offset}

    if not applied:
        return None, applied
    path = workdir / "custom.tll.xml"
    ET.ElementTree(root).write(path, encoding="utf-8", xml_declaration=True)
    return path, applied


def extract_junction_signal_configs(net: sumolib.net.Net, edge_meta: dict, resolved_signals: dict[int, dict],
                                     subnetwork: dict) -> list[dict]:
    configs = []
    traffic_lights = {tls.getID(): tls for tls in net.getTrafficLights()}
    for node in subnetwork["nodes"]:
        if node.get("boundary"):
            continue
        nid = int(node["id"])
        tls_id = f"n_{nid}"
        tls = traffic_lights.get(tls_id)
        program_id, program = "0", None
        if tls:
            connections = tls.getConnections()
            programs = tls.getPrograms()
            if programs:
                program_id = next(reversed(programs))
                program = programs[program_id]
        else:
            connections = [(lane, conn.getToLane(), -1) for edge in net.getNode(tls_id).getIncoming()
                           for lane in edge.getLanes() for conn in lane.getOutgoing()]
        movements, links = _movements(connections, edge_meta)
        actual = program.getPhases() if program else []
        phases = []
        greens = _green_indices(actual)
        for i, start in enumerate(greens):
            end = greens[i + 1] if i + 1 < len(greens) else greens[0] + len(actual)
            phase = actual[start]
            transitions = [actual[j % len(actual)] for j in range(start + 1, end)]
            phases.append({
                "id": f"p{i}", "name": phase.name or f"相位 {i + 1}", "greenSec": phase.duration,
                "yellowSec": sum(p.duration for p in transitions if "y" in p.state.lower()),
                "allRedSec": sum(p.duration for p in transitions if set(p.state) <= {"r", "R"}),
                "minDurSec": phase.minDur if phase.minDur >= 0 else min(10, phase.duration),
                "maxDurSec": phase.maxDur if phase.maxDur >= 0 else min(180, max(55, phase.duration + 20)),
                "allowedMovements": sorted({key for index, keys in links.items()
                                            if phase.state[index] in "Gg" for key in keys}),
            })
        configs.append({"intersectionId": nid, "tlsId": tls_id, "enabled": tls is not None,
                        "source": resolved_signals[nid]["source"],
                        "mode": "actuated" if program and program.getType() == "actuated" else "fixed",
                        "programId": program_id, "offsetSec": program.getOffset() if program else 0,
                        "cycleSec": sum(p.duration for p in actual), "availableMovements": list(movements.values()),
                        "phases": phases})
    return configs
