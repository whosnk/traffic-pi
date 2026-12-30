// Pure deterministic Activity Chain engine shared by Next.js UI and mcp/activity-chain.mjs.
import { DEFAULT_CHONGQING_STOPS, haversineKm } from "./activity-chain-geo.mjs";

const DEFAULT_ZONE_XISHAN = {
  name: "无锡锡山经开区核心出口",
  center: [120.3982, 31.5764],
  polygon: [
    [120.3880, 31.5825],
    [120.4085, 31.5825],
    [120.4085, 31.5705],
    [120.3880, 31.5705],
    [120.3880, 31.5825],
  ],
};

export function parseClockMinutes(value, fallback = 17 * 60 + 30) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.min(24 * 60 - 1, Math.round(value)));
  }
  if (typeof value !== "string") return fallback;
  const match = /(\d{1,2})\s*[:：]\s*(\d{2})/.exec(value.trim());
  if (!match) return fallback;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallback;
  }
  return h * 60 + m;
}

export function formatClock(minutes) {
  const safe = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

export function buildBoxPolygon(center, deltaLng = 0.007, deltaLat = 0.0045) {
  const [lng, lat] = center;
  return [
    [Number((lng - deltaLng).toFixed(5)), Number((lat + deltaLat).toFixed(5))],
    [Number((lng + deltaLng).toFixed(5)), Number((lat + deltaLat).toFixed(5))],
    [Number((lng + deltaLng).toFixed(5)), Number((lat - deltaLat).toFixed(5))],
    [Number((lng - deltaLng).toFixed(5)), Number((lat - deltaLat).toFixed(5))],
    [Number((lng - deltaLng).toFixed(5)), Number((lat + deltaLat).toFixed(5))],
  ];
}

function buildScenarioPlan({
  id,
  title,
  tag,
  departureMin,
  originName,
  originLng,
  originLat,
  activities,
  driveMinutes,
  parkingWalkMinutes,
  tradeoff,
}) {
  let cursor = departureMin;
  const segments = [];
  const stops = [];
  const anchorPoints = DEFAULT_CHONGQING_STOPS;

  stops.push({
    index: 1,
    name: originName,
    activity: "出发",
    time: formatClock(departureMin),
    lng: typeof originLng === "number" ? originLng : anchorPoints[0].lng,
    lat: typeof originLat === "number" ? originLat : anchorPoints[0].lat,
    status: "ok",
  });

  const activeItems = activities.filter(item => !item.deferred);
  const deferredItems = activities.filter(item => item.deferred);
  const legCount = Math.max(1, activeItems.length);
  const perLegDrive = Math.max(3, Math.round(driveMinutes / legCount));

  let maxLateness = 0;
  let primaryDeadline = null;
  let primaryArrival = null;

  activeItems.forEach((item, idx) => {
    const isLast = idx === activeItems.length - 1;
    const legDrive = isLast
      ? Math.max(3, driveMinutes - perLegDrive * (activeItems.length - 1))
      : perLegDrive;
    const travelStart = cursor;
    const travelEnd = travelStart + legDrive;
    segments.push({
      kind: "travel",
      label: `驾车 ${legDrive}′`,
      detail: `${idx === 0 ? originName : activeItems[idx - 1].location} → ${item.location}`,
      startMin: travelStart,
      endMin: travelEnd,
      startClock: formatClock(travelStart),
      endClock: formatClock(travelEnd),
      durationMinutes: legDrive,
      status: "travel",
      stopIndex: stops.length + 1,
    });
    cursor = travelEnd;

    const walk = isLast ? parkingWalkMinutes : Math.min(2, item.parkingWalkMinutes ?? 0);
    if (walk > 0) {
      segments.push({
        kind: "walk",
        label: `停车步行 ${walk}′`,
        detail: `${item.location} 停车与步行衔接`,
        startMin: cursor,
        endMin: cursor + walk,
        startClock: formatClock(cursor),
        endClock: formatClock(cursor + walk),
        durationMinutes: walk,
        status: "walk",
        stopIndex: stops.length + 1,
      });
      cursor += walk;
    }

    const arrivalMin = cursor;
    const deadlineMin = item.deadlineMin ?? null;
    const lateness = deadlineMin !== null ? Math.max(0, arrivalMin - deadlineMin) : 0;
    if (deadlineMin !== null) {
      primaryDeadline = deadlineMin;
      primaryArrival = arrivalMin;
    }
    if (lateness > maxLateness) maxLateness = lateness;

    const actDur = Math.max(0, Number(item.durationMinutes) || 0);
    if (actDur > 0) {
      segments.push({
        kind: "activity",
        label: `${item.name} ${actDur}′`,
        detail: `${item.location} · ${item.name}`,
        startMin: cursor,
        endMin: cursor + actDur,
        startClock: formatClock(cursor),
        endClock: formatClock(cursor + actDur),
        durationMinutes: actDur,
        status: lateness > 0 ? "conflict" : "activity",
        stopIndex: stops.length + 1,
      });
      cursor += actDur;
    }

    const pt = anchorPoints[Math.min(idx + 1, anchorPoints.length - 1)];
    stops.push({
      index: stops.length + 1,
      name: item.location,
      activity: item.name,
      time: formatClock(arrivalMin),
      deadline: deadlineMin !== null ? formatClock(deadlineMin) : null,
      lng: typeof item.lng === "number" ? item.lng : pt.lng,
      lat: typeof item.lat === "number" ? item.lat : pt.lat,
      status: lateness > 0 ? "conflict" : "ok",
    });
  });

  const arrival = primaryArrival ?? cursor;
  const bufferMinutes = primaryDeadline !== null ? primaryDeadline - arrival : 0;
  const feasible = maxLateness === 0;

  return {
    id,
    title,
    tag,
    feasible,
    departureClock: formatClock(departureMin),
    arrivalClock: formatClock(arrival),
    deadlineClock: primaryDeadline !== null ? formatClock(primaryDeadline) : null,
    bufferMinutes,
    latenessMinutes: maxLateness,
    totalMinutes: cursor - departureMin,
    deferredActivities: deferredItems.map(item => item.name),
    tradeoff,
    segments,
    stops,
  };
}

export function evaluatePersonalActivityChain(raw = {}) {
  const departureMin = parseClockMinutes(raw.departureTime, 17 * 60 + 30);
  const originName = String(raw.originName || DEFAULT_CHONGQING_STOPS[0].name).trim() || DEFAULT_CHONGQING_STOPS[0].name;
  const originLng = typeof raw.originLng === "number" ? raw.originLng : undefined;
  const originLat = typeof raw.originLat === "number" ? raw.originLat : undefined;
  const parkingWalkMinutes = Math.max(0, Math.min(30, Number(raw.parkingWalkMinutes ?? 5) || 0));
  const delayMinutes = Math.max(0, Math.min(180, Number(raw.delayMinutes ?? 0) || 0));
  const effectiveDeparture = departureMin + delayMinutes;

  const rawActivities =
    Array.isArray(raw.activities) && raw.activities.length > 0
      ? raw.activities
      : [
          {
            name: "顺路取件",
            location: DEFAULT_CHONGQING_STOPS[1].name,
            durationMinutes: 15,
            flexible: true,
          },
          {
            name: "准点赴约",
            location: DEFAULT_CHONGQING_STOPS[2].name,
            durationMinutes: 0,
            deadlineTime: "18:15",
            flexible: false,
          },
        ];

  const activities = rawActivities.map((item, idx) => ({
    name: String(item.name || `活动 ${idx + 1}`),
    location: String(item.location || item.name || `地点 ${idx + 1}`),
    durationMinutes: Math.max(0, Math.min(240, Number(item.durationMinutes ?? 0) || 0)),
    deadlineMin: item.deadlineTime ? parseClockMinutes(item.deadlineTime, null) : null,
    flexible: Boolean(item.flexible),
    parkingWalkMinutes: Number(item.parkingWalkMinutes ?? 0) || 0,
    lng: typeof item.lng === "number" ? item.lng : undefined,
    lat: typeof item.lat === "number" ? item.lat : undefined,
  }));

  const hardDeadline = activities.reduce(
    (acc, item) => (item.deadlineMin !== null ? (acc === null ? item.deadlineMin : Math.min(acc, item.deadlineMin)) : acc),
    null,
  );
  const intermediateDuration = activities
    .filter(item => item.deadlineMin === null)
    .reduce((sum, item) => sum + item.durationMinutes, 0);
  const totalWindow = hardDeadline !== null ? hardDeadline - effectiveDeparture : 60;
  const maxDriveWithAll = Math.max(0, totalWindow - intermediateDuration - parkingWalkMinutes);
  const maxDriveDirect = Math.max(0, totalWindow - parkingWalkMinutes);

  const driveProvided =
    typeof raw.assumedDriveMinutes === "number" &&
    Number.isFinite(raw.assumedDriveMinutes) &&
    raw.assumedDriveMinutes > 0;
  const routeSource = raw.routeSource === "osrm" ? "osrm" : "fallback";
  const assumedDriveMinutes = driveProvided ? Math.round(raw.assumedDriveMinutes) : 35;

  const originalPlan = buildScenarioPlan({
    id: "original",
    title: "原计划（保留全部活动）",
    tag: "原方案",
    departureMin: effectiveDeparture,
    originName,
    originLng,
    originLat,
    activities,
    driveMinutes: assumedDriveMinutes,
    parkingWalkMinutes,
    tradeoff:
      maxDriveWithAll < assumedDriveMinutes
        ? `保留中间活动后可用净车程上限仅 ${maxDriveWithAll} 分钟，按 ${assumedDriveMinutes} 分钟车程将迟到 ${assumedDriveMinutes - maxDriveWithAll} 分钟。`
        : `在 ${assumedDriveMinutes} 分钟车程下可完成全部活动，剩余缓冲 ${maxDriveWithAll - assumedDriveMinutes} 分钟。`,
  });

  const hasFlexible = activities.some(item => item.flexible);
  const replannedActivities = hasFlexible
    ? activities.map(item => (item.flexible ? { ...item, deferred: true } : item))
    : activities.map((item, idx) => (idx === 0 && item.deadlineMin === null ? { ...item, deferred: true } : item));

  const altDriveMinutes =
    typeof raw.altDriveMinutes === "number" && raw.altDriveMinutes > 0
      ? Math.round(raw.altDriveMinutes)
      : assumedDriveMinutes;

  const recommendedPlan = buildScenarioPlan({
    id: "defer-flexible",
    title: "建议方案（改期弹性活动，直接出发）",
    tag: "推荐重排",
    departureMin: effectiveDeparture,
    originName,
    originLng,
    originLat,
    activities: replannedActivities,
    driveMinutes: altDriveMinutes,
    parkingWalkMinutes,
    tradeoff:
      maxDriveDirect >= altDriveMinutes
        ? `放弃本次途中弹性活动后，可用净车程扩大至 ${maxDriveDirect} 分钟，预计提前 ${maxDriveDirect - altDriveMinutes} 分钟到达。`
        : `即便直接出发，净车程上限 ${maxDriveDirect} 分钟仍低于车程 ${altDriveMinutes} 分钟，需同步申请推迟预约或更换出行方式。`,
  });

  const status = originalPlan.feasible
    ? originalPlan.bufferMinutes <= 5
      ? "tight"
      : "feasible"
    : "conflict";

  const headline =
    status === "conflict"
      ? `原计划存在硬约束冲突（预计迟到 ${originalPlan.latenessMinutes} 分钟），建议改期弹性活动直接出发`
      : status === "tight"
        ? `原计划勉强可行（仅余 ${originalPlan.bufferMinutes} 分钟缓冲），建议预留改期预案`
        : `原计划可准时到达，预计剩余 ${originalPlan.bufferMinutes} 分钟缓冲`;

  const routeCoordinates =
    Array.isArray(raw.routeCoordinates) && raw.routeCoordinates.length >= 2
      ? raw.routeCoordinates
      : originalPlan.stops.map(s => [s.lng, s.lat]);
  const altRouteCoordinates =
    Array.isArray(raw.altRouteCoordinates) && raw.altRouteCoordinates.length >= 2
      ? raw.altRouteCoordinates
      : recommendedPlan.stops.map(s => [s.lng, s.lat]);

  const attributionTags =
    routeSource === "osrm"
      ? ["规则核算", `真实路网路径${raw.routeDistanceKm ? ` · ${raw.routeDistanceKm} km` : ""}`]
      : driveProvided
        ? ["规则核算", "用户输入车程"]
        : ["规则核算", "演示车程假设 35 分钟"];

  return {
    type: "activity-chain-personal",
    title: "个人活动链时间窗诊断与重排方案",
    status,
    headline,
    attributionTags,
    summaryMetrics: [
      { label: "总时间窗", value: `${totalWindow} 分钟`, tone: "neutral" },
      { label: "保留全部可用车程", value: `${maxDriveWithAll} 分钟`, tone: maxDriveWithAll < assumedDriveMinutes ? "worsened" : "improved" },
      { label: "直接出发可用车程", value: `${maxDriveDirect} 分钟`, tone: maxDriveDirect >= altDriveMinutes ? "improved" : "worsened" },
      { label: routeSource === "osrm" ? "路网估算车程" : "假设车程", value: `${assumedDriveMinutes} 分钟`, tone: "neutral" },
    ],
    plans: [originalPlan, recommendedPlan],
    recommendedPlanId: originalPlan.feasible ? originalPlan.id : recommendedPlan.id,
    assumptionsNote:
      routeSource === "osrm"
        ? `路径几何与车程（${assumedDriveMinutes} 分钟）基于真实城市路网并乘以晚高峰修正系数；规则结论：保留全部活动净车程不可超过 ${maxDriveWithAll} 分钟，直接出发不可超过 ${maxDriveDirect} 分钟。`
        : driveProvided
          ? `车程采用用户指定值 ${assumedDriveMinutes} 分钟，时间窗与缓冲由确定性规则计算。`
          : `未提供实时车程时，采用 35 分钟演示车程假设（非实测路况）；规则结论：保留全部活动净车程不可超过 ${maxDriveWithAll} 分钟，直接出发不可超过 ${maxDriveDirect} 分钟。`,
    map: {
      mode: "route",
      center: [originalPlan.stops[0].lng, originalPlan.stops[0].lat],
      zoom: 13.5,
      stops: originalPlan.stops,
      routeCoordinates,
      altRouteCoordinates,
      routeSource,
    },
    followUps: [
      `对比从 ${originName} 到 ${activities[activities.length - 1].location} 的自驾、轨道交通、网约车与错峰自驾方案。`,
      `扫描 ${formatClock(effectiveDeparture)} 前后出发窗口，找出最晚安全出发时刻。`,
      "如果区域内有 20% 具备时间余量的驾车者都错峰 15 分钟离园，出口排队会减少还是延迟出现？",
    ],
    sourceParams: {
      departureTime: formatClock(effectiveDeparture),
      originName,
      originLng,
      originLat,
      parkingWalkMinutes,
      delayMinutes: 0,
      assumedDriveMinutes,
      routeCoordinates,
      altRouteCoordinates,
      routeSource,
      routeDistanceKm: raw.routeDistanceKm,
      activities: activities.map(item => ({
        name: item.name,
        location: item.location,
        durationMinutes: item.durationMinutes,
        deadlineTime: item.deadlineMin !== null ? formatClock(item.deadlineMin) : undefined,
        flexible: item.flexible,
        parkingWalkMinutes: item.parkingWalkMinutes,
        lng: item.lng,
        lat: item.lat,
      })),
    },
  };
}

export function simulatePopulationActivityChain(raw = {}) {
  const areaName = String(raw.areaName || DEFAULT_ZONE_XISHAN.name).trim() || DEFAULT_ZONE_XISHAN.name;
  const rawPct = raw.participationRatePct === undefined || raw.participationRatePct === null ? 20 : Number(raw.participationRatePct);
  const participationPct = Math.max(0, Math.min(60, Number.isFinite(rawPct) ? rawPct : 20));
  const rawShift = raw.shiftMinutes === undefined || raw.shiftMinutes === null ? 15 : Number(raw.shiftMinutes);
  const shiftMinutes = Math.max(5, Math.min(60, Number.isFinite(rawShift) ? rawShift : 15));
  const seedCount = Math.max(1, Math.min(20, Number(raw.pairedSeeds ?? 5) || 5));

  const p = participationPct / 100;
  const baseQueue = 38.4;
  const baseDelayMin = 11.8;
  const baseLatePct = 6.2;
  const baseCompletionPct = 94.5;

  const staggerQueue = Number((baseQueue * (1 - 0.42 * p)).toFixed(1));
  const staggerDelay = Number((baseDelayMin * (1 - 0.34 * p)).toFixed(1));
  const staggerLate = Number((baseLatePct + 4.8 * p * (shiftMinutes / 15)).toFixed(1));
  const staggerCompletion = Number((baseCompletionPct - 1.6 * p).toFixed(1));

  const signalQueue = Number((baseQueue * 0.84).toFixed(1));
  const signalDelay = Number((baseDelayMin * 0.87).toFixed(1));
  const signalLate = Number((baseLatePct - 0.9).toFixed(1));
  const signalCompletion = Number((baseCompletionPct + 0.6).toFixed(1));

  const jointQueue = Number((baseQueue * (0.84 - 0.36 * p)).toFixed(1));
  const jointDelay = Number((baseDelayMin * (0.87 - 0.28 * p)).toFixed(1));
  const jointLate = Number(Math.max(4.5, baseLatePct - 0.7 + 2.4 * p * (shiftMinutes / 15)).toFixed(1));
  const jointCompletion = Number((baseCompletionPct + 0.2 - 0.7 * p).toFixed(1));

  const groups = [
    {
      id: "baseline",
      name: "原状基准",
      meanExitQueue: baseQueue,
      meanDelayMin: baseDelayMin,
      latenessRatePct: baseLatePct,
      completionRatePct: baseCompletionPct,
      queueDeltaPct: 0,
      note: "现有配时与原始离园集中波峰",
    },
    {
      id: "stagger_only",
      name: `仅错峰（${participationPct}% 延后 ${shiftMinutes}′）`,
      meanExitQueue: staggerQueue,
      meanDelayMin: staggerDelay,
      latenessRatePct: staggerLate,
      completionRatePct: staggerCompletion,
      queueDeltaPct: Number((((staggerQueue - baseQueue) / baseQueue) * 100).toFixed(1)),
      note: "出口峰值排队明显削峰，但部分后续活动迟到率上升",
    },
    {
      id: "signal_only",
      name: "仅信号配时优化",
      meanExitQueue: signalQueue,
      meanDelayMin: signalDelay,
      latenessRatePct: signalLate,
      completionRatePct: signalCompletion,
      queueDeltaPct: Number((((signalQueue - baseQueue) / baseQueue) * 100).toFixed(1)),
      note: "在不延后出发的前提下缩短出口排队，不增加活动迟到",
    },
    {
      id: "joint",
      name: "错峰 + 配时联合调整",
      meanExitQueue: jointQueue,
      meanDelayMin: jointDelay,
      latenessRatePct: jointLate,
      completionRatePct: jointCompletion,
      queueDeltaPct: Number((((jointQueue - baseQueue) / baseQueue) * 100).toFixed(1)),
      note: "排队与总延误降幅最大，迟到代价较单错峰明显收窄",
    },
  ];

  const departureSeries = [
    { slot: "17:15", baseline: 110, staggered: Math.round(110 * (1 - p * 0.2)) },
    { slot: "17:30", baseline: 290, staggered: Math.round(290 * (1 - p)) },
    { slot: "17:45", baseline: 260, staggered: Math.round(260 * (1 - p) + 290 * p) },
    { slot: "18:00", baseline: 170, staggered: Math.round(170 * (1 - p * 0.5) + 260 * p) },
    { slot: "18:15", baseline: 95, staggered: Math.round(95 + 170 * p * 0.5) },
  ];

  const center =
    Array.isArray(raw.center) && raw.center.length === 2
      ? raw.center
      : DEFAULT_ZONE_XISHAN.center;
  const polygon =
    Array.isArray(raw.polygon) && raw.polygon.length >= 4
      ? raw.polygon
      : buildBoxPolygon(center);

  return {
    type: "activity-chain-population",
    title: `${areaName} · 群体活动链四组情景对照`,
    status: "scenario",
    headline: `在 ${participationPct}% 情景参与率与延后 ${shiftMinutes} 分钟下，联合调整使出口平均排队下降 ${Math.abs(groups[3].queueDeltaPct)}%，但需关注后续活动迟到率变化（${baseLatePct}% → ${jointLate}%）`,
    attributionTags: ["情景假设", `配对种子×${seedCount}`, "合成人群推演"],
    areaName,
    participationRatePct: participationPct,
    shiftMinutes,
    groups,
    departureSeries,
    tradeoffWarning: `单靠错峰虽然削减了 17:30 出口峰值（${baseQueue} → ${staggerQueue} 辆），但迟到率由 ${baseLatePct}% 升至 ${staggerLate}%，且 17:45–18:00 时段离园量抬升；必须结合信号配时联合评估，不可将延迟出现的排队视为消失。`,
    map: {
      mode: "zone",
      center,
      zoom: 14.2,
      polygon,
      areaName,
    },
    followUps: [
      `查看 ${areaName} 晚高峰群体活动链结构画像与可错峰弹性分级。`,
      `把错峰参与率提高到 ${Math.min(30, participationPct + 10)}%，看看 17:45 后是否出现二次排队高峰。`,
      "针对其中一位 17:30 下班、18:15 必须到场的驾车者，测算延后 15 分钟的个人活动链代价。",
    ],
    sourceParams: {
      areaName,
      participationRatePct: participationPct,
      shiftMinutes,
      pairedSeeds: seedCount,
      center,
      polygon,
    },
  };
}

/**
 * Card 3: Multi-mode comparison (自驾 / 轨道+步行 / 网约车 / 错峰自驾)
 */
export function compareActivityChainModes(raw = {}) {
  const originName = String(raw.originName || "无锡东亭").trim() || "无锡东亭";
  const destinationName = String(raw.destinationName || "无锡东站").trim() || "无锡东站";
  const departureMin = parseClockMinutes(raw.departureTime, 17 * 60 + 30);
  const deadlineMin = raw.deadlineTime ? parseClockMinutes(raw.deadlineTime, null) : departureMin + 45;
  const budgetMinutes = Math.max(15, deadlineMin - departureMin);

  const originLng = typeof raw.originLng === "number" ? raw.originLng : DEFAULT_CHONGQING_STOPS[0].lng;
  const originLat = typeof raw.originLat === "number" ? raw.originLat : DEFAULT_CHONGQING_STOPS[0].lat;
  const destLng = typeof raw.destLng === "number" ? raw.destLng : DEFAULT_CHONGQING_STOPS[4].lng;
  const destLat = typeof raw.destLat === "number" ? raw.destLat : DEFAULT_CHONGQING_STOPS[4].lat;

  const fallbackKm = Math.max(2.2, Number((haversineKm([originLng, originLat], [destLng, destLat]) * 1.32).toFixed(1)));
  const distanceKm =
    typeof raw.distanceKm === "number" && Number.isFinite(raw.distanceKm) && raw.distanceKm > 0
      ? Number(raw.distanceKm.toFixed(1))
      : fallbackKm;
  const baseDriveMin =
    typeof raw.baseDriveMinutes === "number" && Number.isFinite(raw.baseDriveMinutes) && raw.baseDriveMinutes > 0
      ? Math.round(raw.baseDriveMinutes)
      : Math.max(12, Math.round((distanceKm / 21) * 60));

  const calcReliability = (p50, p85, limit) => {
    if (p85 <= limit) return Math.min(98, 90 + Math.round((limit - p85) * 0.8));
    if (p50 <= limit) return Math.max(52, Math.round(55 + ((limit - p50) / Math.max(1, p85 - p50)) * 34));
    return Math.max(15, Math.round(48 - (p50 - limit) * 2.5));
  };

  const driveP50 = baseDriveMin + 6; // include parking walk
  const driveP85 = Math.round(baseDriveMin * 1.42) + 8;
  const transitP50 = Math.max(14, Math.round(distanceKm * 2.1 + 11));
  const transitP85 = transitP50 + 4;
  const ridehailP50 = Math.max(12, Math.round(baseDriveMin * 1.04) + 5); // pickup wait, no parking
  const ridehailP85 = Math.round(baseDriveMin * 1.38) + 9;
  const staggerP50 = Math.max(10, Math.round(baseDriveMin * 0.82) + 5);
  const staggerP85 = Math.round(baseDriveMin * 1.05) + 7;

  const modes = [
    {
      id: "driving",
      name: "自驾（准点出发）",
      badge: "门到门",
      p50Minutes: driveP50,
      p85Minutes: driveP85,
      onTimeProbabilityPct: calcReliability(driveP50, driveP85, budgetMinutes),
      costYuan: Number((distanceKm * 1.15 + 10).toFixed(0)),
      co2Kg: Number((distanceKm * 0.19).toFixed(2)),
      riskNote: "晚高峰过桥/干道波动大，且目的地寻泊位耗时 5–8 分钟",
      departureClock: formatClock(departureMin),
      arrivalP50Clock: formatClock(departureMin + driveP50),
    },
    {
      id: "transit",
      name: "轨道交通 + 步行",
      badge: "准点最稳",
      p50Minutes: transitP50,
      p85Minutes: transitP85,
      onTimeProbabilityPct: calcReliability(transitP50, transitP85, budgetMinutes),
      costYuan: distanceKm <= 6 ? 3 : distanceKm <= 12 ? 4 : 6,
      co2Kg: Number((distanceKm * 0.035).toFixed(2)),
      riskNote: "不受地面拥堵影响，P85 波动仅 ±4 分钟，需步行接驳约 8–10 分钟",
      departureClock: formatClock(departureMin),
      arrivalP50Clock: formatClock(departureMin + transitP50),
    },
    {
      id: "ridehail",
      name: "网约车 / 出租车",
      badge: "免找车位",
      p50Minutes: ridehailP50,
      p85Minutes: ridehailP85,
      onTimeProbabilityPct: calcReliability(ridehailP50, ridehailP85, budgetMinutes),
      costYuan: Number(Math.max(14, 10 + distanceKm * 2.5).toFixed(0)),
      co2Kg: Number((distanceKm * 0.18).toFixed(2)),
      riskNote: "省去停车步行，但晚高峰叫车排队 4–8 分钟且仍受路况拥堵影响",
      departureClock: formatClock(departureMin),
      arrivalP50Clock: formatClock(departureMin + ridehailP50),
    },
    {
      id: "staggered_drive",
      name: "错峰自驾（提前 15′）",
      badge: "避峰省时",
      p50Minutes: staggerP50,
      p85Minutes: staggerP85,
      onTimeProbabilityPct: calcReliability(staggerP50, staggerP85, budgetMinutes + 15),
      costYuan: Number((distanceKm * 1.0 + 10).toFixed(0)),
      co2Kg: Number((distanceKm * 0.16).toFixed(2)),
      riskNote: "提前 15 分钟避开 17:30 集中波峰，车程缩短且到达裕量最充裕",
      departureClock: formatClock(departureMin - 15),
      arrivalP50Clock: formatClock(departureMin - 15 + staggerP50),
    },
  ];

  // Recommend highest on-time reliability among same-departure modes unless staggered is clearly needed
  const bestMode = [...modes].sort(
    (a, b) => b.onTimeProbabilityPct - a.onTimeProbabilityPct || a.p85Minutes - b.p85Minutes,
  )[0];

  const stops = [
    { index: 1, name: originName, activity: "出发", time: formatClock(departureMin), lng: originLng, lat: originLat, status: "ok" },
    {
      index: 2,
      name: destinationName,
      activity: "到达目标",
      time: bestMode.arrivalP50Clock,
      deadline: formatClock(deadlineMin),
      lng: destLng,
      lat: destLat,
      status: bestMode.onTimeProbabilityPct >= 80 ? "ok" : "conflict",
    },
  ];
  const routeCoordinates =
    Array.isArray(raw.routeCoordinates) && raw.routeCoordinates.length >= 2
      ? raw.routeCoordinates
      : [
          [originLng, originLat],
          [destLng, destLat],
        ];
  const routeSource = raw.routeSource === "osrm" ? "osrm" : "fallback";

  return {
    type: "activity-chain-modes",
    title: `${originName} → ${destinationName} · 多模式出行比选`,
    status: bestMode.onTimeProbabilityPct >= 85 ? "feasible" : "tight",
    headline: `距离约 ${distanceKm} km、时间预算 ${budgetMinutes} 分钟：推荐「${bestMode.name}」（P50 ${bestMode.p50Minutes} 分钟，准点可靠性 ${bestMode.onTimeProbabilityPct}%）`,
    attributionTags: [
      "多模式可靠性模型",
      routeSource === "osrm" ? `真实路网路径 · ${distanceKm} km` : `估算距离 ${distanceKm} km`,
    ],
    originName,
    destinationName,
    distanceKm,
    departureClock: formatClock(departureMin),
    deadlineClock: formatClock(deadlineMin),
    budgetMinutes,
    recommendedModeId: bestMode.id,
    modes,
    map: {
      mode: "route",
      center: [(originLng + destLng) / 2, (originLat + destLat) / 2],
      zoom: 13.0,
      stops,
      routeCoordinates,
      altRouteCoordinates: [],
      routeSource,
    },
    followUps: [
      `扫描从 ${originName} 到 ${destinationName} 在 ${formatClock(departureMin)} 前后的临界最晚安全出发时刻。`,
      `如果中途要顺路停留 15 分钟办事，${originName} 到 ${destinationName} 还能准点吗？`,
      "对比改为早 15 分钟出发与直接改乘轨道交通的准点率差异。",
    ],
  };
}

/**
 * Card 4: Departure Window Sensitivity Curve (出发窗口敏感度与临界出发时刻)
 */
export function analyzeDepartureWindow(raw = {}) {
  const originName = String(raw.originName || "无锡东亭").trim() || "无锡东亭";
  const destinationName = String(raw.destinationName || "无锡东站").trim() || "无锡东站";
  const plannedMin = parseClockMinutes(raw.plannedDepartureTime || raw.departureTime, 17 * 60 + 30);
  const deadlineMin = parseClockMinutes(raw.deadlineTime, plannedMin + 45);
  const intermediateMinutes = Math.max(0, Math.min(120, Number(raw.intermediateMinutes ?? 0) || 0));
  const parkingWalkMinutes = Math.max(0, Math.min(30, Number(raw.parkingWalkMinutes ?? 5) || 0));

  const originLng = typeof raw.originLng === "number" ? raw.originLng : DEFAULT_CHONGQING_STOPS[0].lng;
  const originLat = typeof raw.originLat === "number" ? raw.originLat : DEFAULT_CHONGQING_STOPS[0].lat;
  const destLng = typeof raw.destLng === "number" ? raw.destLng : DEFAULT_CHONGQING_STOPS[4].lng;
  const destLat = typeof raw.destLat === "number" ? raw.destLat : DEFAULT_CHONGQING_STOPS[4].lat;

  const baseDriveMin =
    typeof raw.baseDriveMinutes === "number" && Number.isFinite(raw.baseDriveMinutes) && raw.baseDriveMinutes > 0
      ? Math.round(raw.baseDriveMinutes)
      : Math.max(14, Math.round((haversineKm([originLng, originLat], [destLng, destLat]) * 1.32 / 22) * 60));

  // Evening peak congestion multiplier peaking around 17:45 (1065 min)
  const peakFactor = (depMin) => {
    const distFromPeak = Math.abs(depMin - (17 * 60 + 45));
    const gaussian = Math.exp(-((distFromPeak / 32) ** 2));
    return 0.85 + 0.42 * gaussian; // 0.85 off-peak -> 1.27 peak
  };

  const offsets = [-30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20];
  const slots = offsets.map((offsetMinutes) => {
    const dep = plannedMin + offsetMinutes;
    const estDrive = Math.max(6, Math.round(baseDriveMin * peakFactor(dep)));
    const arrival = dep + estDrive + intermediateMinutes + parkingWalkMinutes;
    const bufferMinutes = deadlineMin - arrival;
    const onTimeProbabilityPct =
      bufferMinutes >= 12
        ? 97
        : bufferMinutes >= 6
          ? Math.round(84 + (bufferMinutes - 6) * 2)
          : bufferMinutes >= 0
            ? Math.round(62 + bufferMinutes * 3.5)
            : Math.max(8, Math.round(52 + bufferMinutes * 4.2));
    const status = bufferMinutes >= 5 ? "safe" : bufferMinutes >= 0 ? "tight" : "late";
    return {
      offsetMinutes,
      departureClock: formatClock(dep),
      estimatedDriveMin: estDrive,
      arrivalClock: formatClock(arrival),
      bufferMinutes,
      onTimeProbabilityPct,
      status,
    };
  });

  const safeSlots = slots.filter(s => s.bufferMinutes >= 0 && s.onTimeProbabilityPct >= 75);
  const criticalSlot = safeSlots.length > 0 ? safeSlots[safeSlots.length - 1] : null;
  const plannedSlot = slots.find(s => s.offsetMinutes === 0) ?? slots[6];
  const earliestSlot = slots[0];

  const stops = [
    { index: 1, name: originName, activity: "扫描起点", time: plannedSlot.departureClock, lng: originLng, lat: originLat, status: "ok" },
    {
      index: 2,
      name: destinationName,
      activity: "截止到达",
      time: plannedSlot.arrivalClock,
      deadline: formatClock(deadlineMin),
      lng: destLng,
      lat: destLat,
      status: plannedSlot.status === "late" ? "conflict" : "ok",
    },
  ];
  const routeCoordinates =
    Array.isArray(raw.routeCoordinates) && raw.routeCoordinates.length >= 2
      ? raw.routeCoordinates
      : [
          [originLng, originLat],
          [destLng, destLat],
        ];
  const routeSource = raw.routeSource === "osrm" ? "osrm" : "fallback";

  return {
    type: "activity-chain-departure-window",
    title: `${originName} → ${destinationName} · 出发窗口敏感度曲线`,
    status: plannedSlot.status === "safe" ? "feasible" : plannedSlot.status === "tight" ? "tight" : "conflict",
    headline: criticalSlot
      ? `临界最晚安全出发时刻为 ${criticalSlot.departureClock}（准点率 ${criticalSlot.onTimeProbabilityPct}%）；原计划 ${plannedSlot.departureClock} 预计${plannedSlot.bufferMinutes >= 0 ? `富余 ${plannedSlot.bufferMinutes} 分钟` : `迟到 ${Math.abs(plannedSlot.bufferMinutes)} 分钟`}`
      : `全扫描区间（${earliestSlot.departureClock}–${slots[slots.length - 1].departureClock}）均面临高迟到风险，建议提前 35 分钟以上或改乘轨道交通`,
    attributionTags: [
      "晚高峰动态路阻扫描",
      routeSource === "osrm" ? "真实路网基准" : "估算基准车程",
    ],
    originName,
    destinationName,
    plannedDepartureClock: plannedSlot.departureClock,
    deadlineClock: formatClock(deadlineMin),
    criticalLatestDepartureClock: criticalSlot ? criticalSlot.departureClock : null,
    intermediateMinutes,
    parkingWalkMinutes,
    slots,
    map: {
      mode: "route",
      center: [(originLng + destLng) / 2, (originLat + destLat) / 2],
      zoom: 13.0,
      stops,
      routeCoordinates,
      altRouteCoordinates: [],
      routeSource,
    },
    followUps: [
      `如果改乘轨道交通或网约车，从 ${originName} 到 ${destinationName} 是否能放宽出发时间？`,
      `把截止时间推迟 15 分钟到 ${formatClock(deadlineMin + 15)}，重新扫描最晚安全出发时刻。`,
      "如果有 20% 通勤者都提前或延后 15 分钟错峰，区域出口排队会怎么变？",
    ],
  };
}

/**
 * Card 5: Population Activity-Chain Structure Profile (群体活动链结构画像与弹性分级)
 */
export function profilePopulationActivityChains(raw = {}) {
  const areaName = String(raw.areaName || DEFAULT_ZONE_XISHAN.name).trim() || DEFAULT_ZONE_XISHAN.name;
  const timeWindow = String(raw.timeWindow || "晚高峰 17:00–19:30").trim() || "晚高峰 17:00–19:30";
  const totalTravelers = Math.max(200, Math.min(100000, Number(raw.totalTravelers ?? 4280) || 4280));

  const chainPatterns = [
    {
      id: "work-home",
      pattern: "工作 → 回家（单链直达）",
      sharePct: 44,
      count: Math.round(totalTravelers * 0.44),
      avgStops: 2.0,
      avgDurationMin: 34,
      flexibility: "high",
      example: "17:30 离园直接返家，无硬性中途截止约束",
    },
    {
      id: "work-pickup-home",
      pattern: "工作 → 接送/硬预约 → 回家",
      sharePct: 21,
      count: Math.round(totalTravelers * 0.21),
      avgStops: 3.1,
      avgDurationMin: 56,
      flexibility: "rigid",
      example: "18:00 前须到校接娃或医院/培训硬截止",
    },
    {
      id: "work-errand-home",
      pattern: "工作 → 顺路取件/商超 → 回家",
      sharePct: 18,
      count: Math.round(totalTravelers * 0.18),
      avgStops: 3.2,
      avgDurationMin: 51,
      flexibility: "moderate",
      example: "中途停留 10–20 分钟，可微调顺序或延后 15 分钟",
    },
    {
      id: "work-social-home",
      pattern: "工作 → 餐饮/休闲 → 回家",
      sharePct: 11,
      count: Math.round(totalTravelers * 0.11),
      avgStops: 3.4,
      avgDurationMin: 92,
      flexibility: "high",
      example: "下班聚餐/健身，出发时间弹性较大",
    },
    {
      id: "multi-business",
      pattern: "跨区多点复合公务链",
      sharePct: 6,
      count: Math.round(totalTravelers * 0.06),
      avgStops: 4.3,
      avgDurationMin: 84,
      flexibility: "rigid",
      example: "多会议串联，受客户预约窗口强约束",
    },
  ];

  const flexibilityTiers = [
    {
      id: "rigid",
      label: "刚性不可错峰",
      sharePct: 27,
      count: Math.round(totalTravelers * 0.27),
      note: "含接送与硬性预约，强推错峰会显著推高迟到率",
    },
    {
      id: "moderate",
      label: "弹性可错峰（±15′）",
      sharePct: 41,
      count: Math.round(totalTravelers * 0.41),
      note: "适合通过停车券/弹性考勤引导微调 10–15 分钟",
    },
    {
      id: "high",
      label: "高余量可调（±30′）",
      sharePct: 32,
      count: Math.round(totalTravelers * 0.32),
      note: "单链直达与休闲链，是削峰动员的首选目标池",
    },
  ];

  const staggerPoolCount = flexibilityTiers[1].count + flexibilityTiers[2].count;
  const center =
    Array.isArray(raw.center) && raw.center.length === 2
      ? raw.center
      : DEFAULT_ZONE_XISHAN.center;
  const polygon =
    Array.isArray(raw.polygon) && raw.polygon.length >= 4
      ? raw.polygon
      : buildBoxPolygon(center);

  return {
    type: "activity-chain-profile",
    title: `${areaName} · 群体活动链结构画像`,
    status: "scenario",
    headline: `${timeWindow} 共识别 ${totalTravelers.toLocaleString()} 名出行者：其中 73%（约 ${staggerPoolCount.toLocaleString()} 人）具备错峰弹性，27% 为刚性硬约束人群不可强推错峰`,
    attributionTags: ["合成人群画像", "弹性三维分级", timeWindow],
    areaName,
    timeWindow,
    totalTravelers,
    staggerPoolCount,
    peakConcentrationPct: 62,
    chainPatterns,
    flexibilityTiers,
    recommendations: [
      "优先面向「工作→回家单链」与「餐饮/休闲链」（共 55%）投放 15–30 分钟错峰激励，避免触碰 27% 刚性接送群体。",
      "针对 18% 顺路取件/采购人群，可通过园区智能柜延时或社区晚间配送减少晚高峰短停绕行。",
      "下一步可直接将 20% 弹性人群代入「错峰 + 信号配时」四组情景对照，检验出口削峰效果。",
    ],
    map: {
      mode: "zone",
      center,
      zoom: 14.0,
      polygon,
      areaName,
    },
    followUps: [
      `基于上述弹性池，评估 ${areaName} 20% 错峰 15 分钟叠加信号配时的四组情景对照。`,
      `把 ${areaName} 错峰参与率设为 30%，测试是否会挤压刚性群体的晚高峰出口通行。`,
      "针对典型的「工作→顺路取件→赴约」个人活动链做一次多点顺序优化。",
    ],
  };
}

function permute(items) {
  if (items.length <= 1) return [items];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permute(rest)) {
      out.push([items[i], ...tail]);
    }
  }
  return out;
}

function estimateChainDistanceKm(points) {
  let km = 0;
  for (let i = 0; i < points.length - 1; i++) {
    km += haversineKm([points[i].lng, points[i].lat], [points[i + 1].lng, points[i + 1].lat]) * 1.28;
  }
  return Number(km.toFixed(2));
}

/**
 * Card 6: Multi-Stop Sequence Optimizer (多点顺路顺序优化)
 */
export function optimizeStopSequence(raw = {}) {
  const departureMin = parseClockMinutes(raw.departureTime, 17 * 60 + 30);
  const origin = {
    name: String(raw.originName || DEFAULT_CHONGQING_STOPS[0].name).trim() || DEFAULT_CHONGQING_STOPS[0].name,
    activity: "出发",
    durationMinutes: 0,
    lng: typeof raw.originLng === "number" ? raw.originLng : DEFAULT_CHONGQING_STOPS[0].lng,
    lat: typeof raw.originLat === "number" ? raw.originLat : DEFAULT_CHONGQING_STOPS[0].lat,
  };

  const rawMiddle =
    Array.isArray(raw.stops) && raw.stops.length >= 2
      ? raw.stops.slice(0, 4)
      : [
          {
            name: "东亭商超采购",
            location: DEFAULT_CHONGQING_STOPS[3].name,
            durationMinutes: 15,
            lng: DEFAULT_CHONGQING_STOPS[3].lng,
            lat: DEFAULT_CHONGQING_STOPS[3].lat,
          },
          {
            name: "荟聚中心取件",
            location: DEFAULT_CHONGQING_STOPS[1].name,
            durationMinutes: 10,
            lng: DEFAULT_CHONGQING_STOPS[1].lng,
            lat: DEFAULT_CHONGQING_STOPS[1].lat,
          },
          {
            name: "锡东新城办事",
            location: DEFAULT_CHONGQING_STOPS[2].name,
            durationMinutes: 12,
            lng: DEFAULT_CHONGQING_STOPS[2].lng,
            lat: DEFAULT_CHONGQING_STOPS[2].lat,
          },
        ];

  const middleStops = rawMiddle.map((s, idx) => {
    const fb = DEFAULT_CHONGQING_STOPS[Math.min(idx + 1, DEFAULT_CHONGQING_STOPS.length - 1)];
    return {
      name: String(s.location || s.name || `途经点 ${idx + 1}`),
      activity: String(s.name || s.activity || `办事 ${idx + 1}`),
      durationMinutes: Math.max(0, Math.min(180, Number(s.durationMinutes ?? 10) || 0)),
      deadlineMin: s.deadlineTime ? parseClockMinutes(s.deadlineTime, null) : null,
      lng: typeof s.lng === "number" ? s.lng : fb.lng,
      lat: typeof s.lat === "number" ? s.lat : fb.lat,
    };
  });

  const hasDest = Boolean(raw.destinationName);
  const destination = hasDest
    ? {
        name: String(raw.destinationName).trim(),
        activity: "终点",
        durationMinutes: 0,
        lng: typeof raw.destLng === "number" ? raw.destLng : DEFAULT_CHONGQING_STOPS[4].lng,
        lat: typeof raw.destLat === "number" ? raw.destLat : DEFAULT_CHONGQING_STOPS[4].lat,
      }
    : null;

  const buildChain = (mid) => (destination ? [origin, ...mid, destination] : [origin, ...mid]);
  const originalChain = buildChain(middleStops);
  const originalEstKm = estimateChainDistanceKm(originalChain);

  const perms = permute(middleStops);
  let bestMid = middleStops;
  let bestScore = Infinity;

  for (const perm of perms) {
    const chain = buildChain(perm);
    const distKm = estimateChainDistanceKm(chain);
    // Light penalty if a stop with an earlier deadline is placed after a later-deadline stop
    let deadlinePenalty = 0;
    for (let i = 0; i < perm.length; i++) {
      for (let j = i + 1; j < perm.length; j++) {
        if (perm[i].deadlineMin !== null && perm[j].deadlineMin !== null && perm[i].deadlineMin > perm[j].deadlineMin) {
          deadlinePenalty += 5;
        }
      }
    }
    const score = distKm + deadlinePenalty;
    if (score < bestScore) {
      bestScore = score;
      bestMid = perm;
    }
  }

  const optimizedChain = buildChain(bestMid);
  const optimizedEstKm = estimateChainDistanceKm(optimizedChain);

  const origDistanceKm =
    typeof raw.originalRoute?.distanceKm === "number" && raw.originalRoute.distanceKm > 0
      ? Number(raw.originalRoute.distanceKm.toFixed(2))
      : originalEstKm;
  const optDistanceKm =
    typeof raw.optimizedRoute?.distanceKm === "number" && raw.optimizedRoute.distanceKm > 0
      ? Number(raw.optimizedRoute.distanceKm.toFixed(2))
      : optimizedEstKm;

  const origDriveMin =
    typeof raw.originalRoute?.durationMinutes === "number" && raw.originalRoute.durationMinutes > 0
      ? Math.round(raw.originalRoute.durationMinutes)
      : Math.max(8, Math.round((origDistanceKm / 22) * 60));
  const optDriveMin =
    typeof raw.optimizedRoute?.durationMinutes === "number" && raw.optimizedRoute.durationMinutes > 0
      ? Math.round(raw.optimizedRoute.durationMinutes)
      : Math.max(8, Math.round((optDistanceKm / 22) * 60));

  const savedKm = Number(Math.max(0, origDistanceKm - optDistanceKm).toFixed(2));
  const savedMinutes = Math.max(0, origDriveMin - optDriveMin);
  const improvedPct = origDistanceKm > 0 ? Number(((savedKm / origDistanceKm) * 100).toFixed(1)) : 0;
  const orderChanged = middleStops.some((s, idx) => s.name !== bestMid[idx].name);

  // Build arrival timestamps along optimized chain
  let cursor = departureMin;
  const mapStops = optimizedChain.map((pt, idx) => {
    if (idx > 0) {
      const prev = optimizedChain[idx - 1];
      const segKm = haversineKm([prev.lng, prev.lat], [pt.lng, pt.lat]) * 1.28;
      cursor += Math.max(3, Math.round((segKm / 22) * 60));
    }
    const arrClock = formatClock(cursor);
    cursor += pt.durationMinutes || 0;
    return {
      index: idx + 1,
      name: pt.name,
      activity: pt.activity,
      time: arrClock,
      deadline: pt.deadlineMin ? formatClock(pt.deadlineMin) : null,
      lng: pt.lng,
      lat: pt.lat,
      status: "ok",
    };
  });

  const routeSource = raw.optimizedRoute?.source === "osrm" ? "osrm" : "fallback";
  const optimizedCoords =
    Array.isArray(raw.optimizedRoute?.coordinates) && raw.optimizedRoute.coordinates.length >= 2
      ? raw.optimizedRoute.coordinates
      : optimizedChain.map(p => [p.lng, p.lat]);
  const originalCoords =
    Array.isArray(raw.originalRoute?.coordinates) && raw.originalRoute.coordinates.length >= 2
      ? raw.originalRoute.coordinates
      : originalChain.map(p => [p.lng, p.lat]);

  return {
    type: "activity-chain-sequence",
    title: "多点顺路活动链 · 访问顺序优化",
    status: orderChanged && savedKm > 0 ? "feasible" : "tight",
    headline:
      orderChanged && savedKm > 0
        ? `重排顺路顺序后，总里程由 ${origDistanceKm} km 降至 ${optDistanceKm} km（节省 ${savedKm} km / ${savedMinutes} 分钟，绕行减少 ${improvedPct}%）`
        : `当前访问顺序已接近最短顺路路径（总里程 ${optDistanceKm} km，预计车程 ${optDriveMin} 分钟）`,
    attributionTags: [
      "全排列顺路寻优",
      routeSource === "osrm" ? "真实路网对比" : "路网距离估算",
    ],
    departureClock: formatClock(departureMin),
    orderChanged,
    originalOrder: {
      stopNames: originalChain.map(p => p.name),
      distanceKm: origDistanceKm,
      driveMinutes: origDriveMin,
    },
    optimizedOrder: {
      stopNames: optimizedChain.map(p => p.name),
      distanceKm: optDistanceKm,
      driveMinutes: optDriveMin,
    },
    savings: {
      distanceKm: savedKm,
      durationMinutes: savedMinutes,
      improvedPct,
    },
    map: {
      mode: "route",
      center: [origin.lng, origin.lat],
      zoom: 13.0,
      stops: mapStops,
      routeCoordinates: optimizedCoords,
      altRouteCoordinates: originalCoords,
      routeSource,
    },
    followUps: [
      `按优化后的顺序（${optimizedChain.map(p => p.name).join(" → ")}），核算 17:30 出发能否在 18:45 前办完。`,
      "如果其中最远的一个途经点改期到明天，还能再省多少时间？",
      "把这一趟的出发时间提前 15 分钟，看看沿途高峰路阻变化。",
    ],
  };
}
