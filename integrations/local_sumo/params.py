import json
import math
import re
from pathlib import Path


DEFAULT_PARAMS = {
    "schemaVersion": 1,
    "scope": {"hops": 2, "durationSeconds": 300, "stepLength": 1.0, "seed": 42},
    "demand": {"flowScale": 1.0, "entryOverridesVph": {}, "vehicleMix": {"car": 0.86, "bus": 0.07, "truck": 0.07}},
    "driver": {"carFollowModel": "Krauss", "minGap": 2.2, "tau": 1.0, "accel": 2.6, "decel": 4.5,
               "sigma": 0.35, "lcStrategic": 1.0, "lcCooperative": 1.0, "lcSpeedGain": 1.0},
    "mitigation": {
        "strategy": "auto", "signalGreenDeltaSec": 8.0, "minGreenSec": 10.0, "lockCycle": True,
        "meteringIntervalSec": 2.8, "meteringHighOcc": 0.80, "meteringLowOcc": 0.60, "rerouteRatio": 0.40,
        "closure": {"enabled": False, "roadId": None, "laneIndex": 0, "startSec": 60, "endSec": 240},
    },
}


def _number(value, default):
    if isinstance(value, bool):
        return default
    try:
        n = float(value)
        return n if math.isfinite(n) else default
    except (TypeError, ValueError, OverflowError):
        return default


def _clamp(value, low, high):
    return max(low, min(high, value))


def _object(value):
    return value if isinstance(value, dict) else {}


def normalize_params(raw_params: dict | None, legacy_payload: dict) -> dict:
    raw = _object(raw_params)
    subnetwork = _object(legacy_payload.get("subnetwork"))
    scope, demand, driver, mitigation = (_object(raw.get(key)) for key in ("scope", "demand", "driver", "mitigation"))
    defaults = DEFAULT_PARAMS

    def bounded(group, values, key, low, high):
        return _clamp(_number(values.get(key), defaults[group][key]), low, high)

    hops = _number(scope.get("hops"), _number(subnetwork.get("hops") or 2, 2))
    duration = int(_clamp(_number(scope.get("durationSeconds"), _number(legacy_payload.get("durationSeconds") or 300, 300)), 60, 600))
    step_length = bounded("scope", scope, "stepLength", 0.25, 1.0)
    seed = _number(scope.get("seed"), _number(legacy_payload.get("seed"), _number(subnetwork.get("randomSeed"), 42)))

    default_mix = defaults["demand"]["vehicleMix"]
    mix = demand.get("vehicleMix")
    if mix is None and legacy_payload.get("vehicleMix") is not None:
        mix = legacy_payload["vehicleMix"]
        if not isinstance(mix, dict) or any(
            kind not in default_mix or type(weight) not in (float, int) or _number(weight, -1) < 0
            for kind, weight in mix.items()
        ) or not any(mix.values()):
            raise ValueError("vehicleMix must give car, bus or truck nonnegative weights with at least one positive weight")
    weights = {kind: max(0.0, _number(_object(mix).get(kind), 0.0)) for kind in default_mix}
    largest = max(weights.values())
    if largest:
        weights = {kind: weight / largest for kind, weight in weights.items()}
    else:
        weights = default_mix
    total = sum(weights.values())

    model = driver.get("carFollowModel")
    strategy = mitigation.get("strategy", legacy_payload.get("strategy"))
    high_occ = bounded("mitigation", mitigation, "meteringHighOcc", 0.4, 0.98)
    closure = _object(mitigation.get("closure"))
    start = int(_clamp(_number(closure.get("startSec"), 60), 0, duration - 1))
    end = int(_clamp(_number(closure.get("endSec"), 240), start + 1, duration))
    road_id = _number(closure.get("roadId"), -1.0)
    return {
        "schemaVersion": 1,
        "scope": {"hops": int(_clamp(hops, 1, 3)), "durationSeconds": duration,
                  "stepLength": 0.5 if step_length <= 0.75 else 1.0, "seed": int(seed)},
        "demand": {
            "flowScale": bounded("demand", demand, "flowScale", 0.5, 2.0),
            "entryOverridesVph": {
                key: _clamp(n, 0.0, 3600.0)
                for key, value in _object(demand.get("entryOverridesVph")).items()
                if isinstance(key, str) and re.fullmatch(r"[0-9]+", key) and (n := _number(value, None)) is not None
            },
            "vehicleMix": {kind: weight / total for kind, weight in weights.items()},
        },
        "driver": {
            "carFollowModel": model if model in ("Krauss", "IDM", "Wiedemann") else "Krauss",
            **{key: bounded("driver", driver, key, low, high) for key, low, high in (
                ("minGap", 0.5, 6.0), ("tau", 0.5, 3.0), ("accel", 0.8, 5.0), ("decel", 1.5, 8.0),
                ("sigma", 0.0, 1.0), ("lcStrategic", 0.0, 5.0), ("lcCooperative", 0.0, 1.0), ("lcSpeedGain", 0.0, 5.0),
            )},
        },
        "mitigation": {
            "strategy": strategy if strategy in ("signal_timing", "entrance_metering", "reroute", "incident_closure") else "auto",
            "signalGreenDeltaSec": bounded("mitigation", mitigation, "signalGreenDeltaSec", 2.0, 30.0),
            "minGreenSec": bounded("mitigation", mitigation, "minGreenSec", 5.0, 30.0),
            "lockCycle": mitigation.get("lockCycle") is not False,
            "meteringIntervalSec": bounded("mitigation", mitigation, "meteringIntervalSec", 1.0, 10.0),
            "meteringHighOcc": high_occ,
            "meteringLowOcc": bounded("mitigation", mitigation, "meteringLowOcc", 0.1, high_occ - 0.05),
            "rerouteRatio": bounded("mitigation", mitigation, "rerouteRatio", 0.0, 1.0),
            "closure": {"enabled": closure.get("enabled") is True,
                        "roadId": int(road_id) if road_id >= 0 and road_id == int(road_id) else None,
                        "laneIndex": int(_clamp(_number(closure.get("laneIndex"), 0), 0, 5)),
                        "startSec": start, "endSec": end},
        },
    }


def load_params_store(scenario_id: str, project_root: Path) -> dict | None:
    filename = re.sub(r"[^a-zA-Z0-9_-]", "_", scenario_id.strip()).strip("_")[:64] or "abstreet-chongqing"
    path = project_root / ".traffic-pi" / "params" / f"{filename}.json"
    try:
        data = _object(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        return None
    if isinstance(data.get("params"), dict):
        return data["params"]
    return data if any(group in data for group in ("scope", "demand", "driver", "mitigation")) else None
