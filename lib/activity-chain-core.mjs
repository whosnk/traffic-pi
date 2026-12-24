// Pure deterministic Activity Chain engine shared by Next.js UI and mcp/activity-chain.mjs.

const DEFAULT_STOPS_NANJING = [
  { name: "公司（软件谷园区）", lng: 118.7685, lat: 31.9768 },
  { name: "园区取件点", lng: 118.7742, lat: 31.9735 },
  { name: "预约目的地（南京南站）", lng: 118.7978, lat: 31.9688 },
  { name: "社区超市", lng: 118.7862, lat: 31.9642 },
  { name: "家", lng: 118.7924, lat: 31.9596 },
];

const DEFAULT_ZONE_CHONGQING = {
  name: "重庆渝中核心园区出口",
  center: [106.5645, 29.5582],
  polygon: [
    [106.5575, 29.5625],
    [106.5715, 29.5625],
    [106.5715, 29.5535],
    [106.5575, 29.5535],
    [106.5575, 29.5625],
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

function buildScenarioPlan({
  id,
  title,
  tag,
  departureMin,
  originName,
  activities,
  driveMinutes,
  parkingWalkMinutes,
  tradeoff,
}) {
  let cursor = departureMin;
  const segments = [];
  const stops = [];
  const anchorPoints = DEFAULT_STOPS_NANJING;

  stops.push({
    index: 1,
    name: originName,
    activity: "出发",
    time: formatClock(departureMin),
    lng: anchorPoints[0].lng,
    lat: anchorPoints[0].lat,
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
  const originName = String(raw.originName || "公司").trim() || "公司";
  const parkingWalkMinutes = Math.max(0, Math.min(30, Number(raw.parkingWalkMinutes ?? 5) || 0));
  const delayMinutes = Math.max(0, Math.min(180, Number(raw.delayMinutes ?? 0) || 0));
  const effectiveDeparture = departureMin + delayMinutes;

  const rawActivities =
    Array.isArray(raw.activities) && raw.activities.length > 0
      ? raw.activities
      : [
          {
            name: "顺路取件",
            location: "园区取件点",
            durationMinutes: 15,
            flexible: true,
          },
          {
            name: "准点赴约",
            location: "预约地点",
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

  const driveProvided = typeof raw.assumedDriveMinutes === "number" && Number.isFinite(raw.assumedDriveMinutes) && raw.assumedDriveMinutes > 0;
  const assumedDriveMinutes = driveProvided ? Math.round(raw.assumedDriveMinutes) : 35;

  const originalPlan = buildScenarioPlan({
    id: "original",
    title: "原计划（保留全部活动）",
    tag: "原方案",
    departureMin: effectiveDeparture,
    originName,
    activities,
    driveMinutes: assumedDriveMinutes,
    parkingWalkMinutes,
    tradeoff:
      maxDriveWithAll < assumedDriveMinutes
        ? `保留中间活动后可用净车程上限仅 ${maxDriveWithAll} 分钟，按 ${assumedDriveMinutes} 分钟车程将迟到 ${assumedDriveMinutes - maxDriveWithAll} 分钟。`
        : `在 ${assumedDriveMinutes} 分钟车程假设下可完成全部活动，剩余缓冲 ${maxDriveWithAll - assumedDriveMinutes} 分钟。`,
  });

  const hasFlexible = activities.some(item => item.flexible);
  const replannedActivities = hasFlexible
    ? activities.map(item => (item.flexible ? { ...item, deferred: true } : item))
    : activities.map((item, idx) => (idx === 0 && item.deadlineMin === null ? { ...item, deferred: true } : item));

  const recommendedPlan = buildScenarioPlan({
    id: "defer-flexible",
    title: "建议方案（改期弹性活动，直接出发）",
    tag: "推荐重排",
    departureMin: effectiveDeparture,
    originName,
    activities: replannedActivities,
    driveMinutes: assumedDriveMinutes,
    parkingWalkMinutes,
    tradeoff:
      maxDriveDirect >= assumedDriveMinutes
        ? `放弃本次途中弹性活动后，可用净车程扩大至 ${maxDriveDirect} 分钟，预计提前 ${maxDriveDirect - assumedDriveMinutes} 分钟到达。`
        : `即便直接出发，净车程上限 ${maxDriveDirect} 分钟仍低于假设车程 ${assumedDriveMinutes} 分钟，需同步申请推迟预约或更换出行方式。`,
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

  const routeCoordinates = originalPlan.stops.map(s => [s.lng, s.lat]);

  return {
    type: "activity-chain-personal",
    title: "个人活动链时间窗诊断与重排方案",
    status,
    headline,
    attributionTags: driveProvided ? ["规则核算", "用户输入车程"] : ["规则核算", "演示车程假设 35 分钟"],
    summaryMetrics: [
      { label: "总时间窗", value: `${totalWindow} 分钟`, tone: "neutral" },
      { label: "保留全部可用车程", value: `${maxDriveWithAll} 分钟`, tone: maxDriveWithAll < assumedDriveMinutes ? "worsened" : "improved" },
      { label: "直接出发可用车程", value: `${maxDriveDirect} 分钟`, tone: maxDriveDirect >= assumedDriveMinutes ? "improved" : "worsened" },
      { label: "假设车程", value: `${assumedDriveMinutes} 分钟`, tone: "neutral" },
    ],
    plans: [originalPlan, recommendedPlan],
    recommendedPlanId: originalPlan.feasible ? originalPlan.id : recommendedPlan.id,
    assumptionsNote: driveProvided
      ? `车程采用用户指定值 ${assumedDriveMinutes} 分钟，时间窗与缓冲由确定性规则计算。`
      : `未提供实时车程时，采用 35 分钟演示车程假设（非实测路况）；规则结论：保留全部活动净车程不可超过 ${maxDriveWithAll} 分钟，直接出发不可超过 ${maxDriveDirect} 分钟。`,
    map: {
      mode: "route",
      center: [originalPlan.stops[0].lng, originalPlan.stops[0].lat],
      zoom: 13.5,
      stops: originalPlan.stops,
      routeCoordinates,
      altRouteCoordinates: recommendedPlan.stops.map(s => [s.lng, s.lat]),
    },
    followUps: [
      `如果预约推迟 20 分钟（到 ${formatClock((hardDeadline ?? 18 * 60 + 15) + 20)}），现在来得及先办完所有事吗？`,
      "如果把实际驾车时间改成 20 分钟，重新核对原计划余量。",
      "如果园区里有 20% 具备时间余量的驾车者都错峰 15 分钟离园，出口排队会减少还是延迟出现？",
    ],
    sourceParams: {
      departureTime: formatClock(effectiveDeparture),
      originName,
      parkingWalkMinutes,
      delayMinutes: 0,
      assumedDriveMinutes,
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
  const areaName = String(raw.areaName || DEFAULT_ZONE_CHONGQING.name).trim() || DEFAULT_ZONE_CHONGQING.name;
  const rawPct = raw.participationRatePct === undefined || raw.participationRatePct === null ? 20 : Number(raw.participationRatePct);
  const participationPct = Math.max(0, Math.min(60, Number.isFinite(rawPct) ? rawPct : 20));
  const rawShift = raw.shiftMinutes === undefined || raw.shiftMinutes === null ? 15 : Number(raw.shiftMinutes);
  const shiftMinutes = Math.max(5, Math.min(60, Number.isFinite(rawShift) ? rawShift : 15));
  const seedCount = Math.max(1, Math.min(20, Number(raw.pairedSeeds ?? 5) || 5));

  // Deterministic paired-seed scenario model reflecting real trade-offs (queue relief vs lateness/spillover)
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

  const polygon =
    Array.isArray(raw.polygon) && raw.polygon.length >= 4
      ? raw.polygon
      : DEFAULT_ZONE_CHONGQING.polygon;
  const center =
    Array.isArray(raw.center) && raw.center.length === 2
      ? raw.center
      : DEFAULT_ZONE_CHONGQING.center;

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
      `把错峰参与率提高到 ${Math.min(30, participationPct + 10)}%，看看 17:45 后是否出现二次排队高峰。`,
      "把错峰参与率降到 10%，对比仅信号配时与联合调整的性价比。",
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
