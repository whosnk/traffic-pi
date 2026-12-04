import type { CongestionResult } from "./congestion-executor";
import type { DetectionTask } from "./congestion-store";
import type { MitigationTask } from "./mitigation-store";
import type { TrafficResult } from "./traffic-results";
import type { SimulationScope } from "./abstreet-runtime";
import { congestionCategory, congestionRule } from "./congestion";

export type ReportTable = { headers: string[]; rows: string[][] };
export type TrafficReport = { version?: 1; taskId?: string; sessionId?: string; decision?: "keep"|"restore"; outcome?: "validated" | "advice_only"; source?: "detection" | "diagnosis"; title: string; generatedAt: string; scenarioId: string; runId: string; detectionId: string; sections: { title: string; paragraphs: string[]; tables?: ReportTable[] }[] };
type Governance = Partial<MitigationTask> & { taskId?: string; sourceDetectionId?: string; roadId?: number };
const kinds = { signal_timing: "信号配时", reroute: "路径诱导", entrance_metering: "入口控流", departure_delay: "需求延后" };
const states = { running: "执行中", awaiting_selection: "等待选择方案", awaiting_decision: "等待保留或恢复决策", restoring: "正在恢复", completed: "已结束", failed: "执行失败", cancelled: "已取消" };
const number = (value: unknown, digits = 1) => typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits) : "未提供";
const roadName = (id: number, name?: string) => `${name && name !== "???" ? name : "道路"}（${id}）`;
const timestamp = (value: string | number | undefined) => value !== undefined && Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }) + "（北京时间）" : "未提供";
const scoped = (value: SimulationScope, scope: SimulationScope) => !!scope.runId && value.scenarioId === scope.scenarioId && value.runId === scope.runId;

export function createTrafficReport(input: { sessionId: string | null; scenarioId: string; runId: string; scenarioName: string; results: TrafficResult[]; detection: DetectionTask | null; mitigation: MitigationTask | null; now?: string; taskReport?: boolean }): TrafficReport | null {
  if (!input.sessionId || !input.runId) return null;
  const results = input.results.filter(result => scoped(result, input));
  const detections = results.filter(result => result.type === "detect_congestion").map(result => ({ id: result.id, at: result.receivedAt, data: result.data as CongestionResult }));
  const current = input.detection;
  if (current?.sessionId === input.sessionId && scoped(current, input) && current.status === "completed" && current.result) {
    detections.push({ id: current.id, at: current.endedAt ?? current.startedAt, data: current.result });
  }
  detections.sort((a, b) => (Date.parse(b.data.metricsCollectedAt) - Date.parse(a.data.metricsCollectedAt)) || b.at - a.at);
  const pinned = input.taskReport ? input.mitigation?.sourceDetection : undefined;
  const start = input.taskReport ? input.mitigation?.diagnosisStart : undefined;
  const diagnosis = start ? { type:"traffic-pi-congestion", roads:(start.metrics as {roads?:CongestionResult["roads"]})?.roads ?? [], sampledRoadCount:1, simulationTime:start.context.simulationTime, metricsCollectedAt:start.collectedAt, rule:congestionRule, samplingNote:"直接指定目标道路；本报告引用诊断开始时的道路指标，未执行独立拥堵检测。", state:start.state } as CongestionResult : undefined;
  const latest = input.taskReport ? pinned ? {id:pinned.detectionId ?? `source:${input.mitigation!.id}`, data:pinned} : diagnosis ? {id:`diagnosis:${input.mitigation!.id}`,data:diagnosis} : undefined : detections[0];
  if (!latest) return null;
  const detection = latest.data;
  const linked = (task: Governance) => task.sourceDetectionId === latest.id || task.sourceDetection?.detectionId === latest.id;
  const saved = results.filter(result => result.type !== "detect_congestion" && (result.data as Governance).taskId && linked(result.data as Governance))
    .sort((a, b) => b.receivedAt - a.receivedAt)[0];
  const live = input.mitigation;
  const task: Governance | undefined = live?.sessionId === input.sessionId && scoped(live, input) && (input.taskReport || linked(live)) ? live : saved?.data as Governance | undefined;
  const sections: TrafficReport["sections"] = [];
  const add = (title: string, paragraphs: string[], tables?: ReportTable[]) => sections.push({ title, paragraphs, ...(tables?.length ? { tables } : {}) });
  const status = task?.status ? states[task.status] : "尚未开展关联治理";
  const sumo = task?.engineMode === "sumo" ? task.sumoMeta : undefined;
  const provenance = sumo ? `A/B Street 提供全城静帧与 ${sumo.hops} 跳子网（冻结时刻 ${number(sumo.freezeSimTime)} 秒，未推进全城）；Eclipse SUMO (libsumo) 执行反事实病因剥离、${sumo.models.join(" × ")} 多跟驰鲁棒快筛${task?.comparison ? `和同起点每轮 ${task.comparison.duration} 秒配对验证` : "，本报告未包含配对验证"}。边界以 ${sumo.traceMode} 重建，含下游出口回溢门控（${sumo.constrainedExitCount} 个受约束出口）；结果为本地模拟，不代表现场实测。` : undefined;
  add("结论概览", [
    input.taskReport ? `本报告固定记录治理任务 ${task?.id}，引用其${pinned?"承接的检测":"诊断起始"}快照；后续检测不改写本报告。${task?.outcome==="advice_only"?"建议已形成，未执行验证。":"用户已确认本轮最终决策。"}` : `本报告汇总${input.scenarioName}当前运行批次最近一轮拥堵检测及明确关联的治理记录，供本次分析汇报使用。`,
    detection.roads.length ? `本次记录 ${detection.roads.length} 条道路。首位为${roadName(detection.roads[0].roadId, detection.roads[0].name)}，采集排队 ${number(detection.roads[0].queueVehicles, 0)} 辆。` : "本次未发现符合筛选条件的排队道路；该结论仅限接口返回的道路样本。",
    `治理状态：${status}。${provenance ?? (task?.preset ? "关联治理采用预设参数推演，未作为实际 A/B Street 治理验证。" : "数据来自本地 A/B Street 合成交通仿真，不代表现场实测。")}`,
  ]);
  add("拥堵现状", [`道路指标采集于 ${timestamp(detection.metricsCollectedAt)}，采集仿真时刻为 ${number(detection.simulationTime)} 秒。`], detection.roads.length ? [{
    headers: ["排名", "道路名称及 ID", "排队（辆）", "历史平均车速（km/h）", "平均累计延误（秒）"],
    rows: detection.roads.map((road, index) => [String(index + 1), roadName(road.roadId, road.name)+(diagnosis && !pinned?" · 诊断目标":` · ${congestionCategory(road)}`), number(road.queueVehicles, 0), number(road.meanVehicleSpeedKph), number(road.meanVehicleDelaySeconds)]),
  }] : undefined);
  const target = task?.targetRoadId ?? task?.roadId;
  add("可能原因与证据", task ? [
    `治理目标：${target === undefined ? "未提供" : roadName(target, task.context?.roadName)}；关联路口：${task.context?.intersectionId ?? "未提供"}。`,
    task.evidence || "溯源证据尚未形成，暂不能确定拥堵原因。",
    ...(sumo ? [`反事实病因拆解：下游出口回溢阻滞 ${number(sumo.attribution.downstreamSpillbackPct)}%；本路口绿信比缺口 ${number(sumo.attribution.signalBottleneckPct)}%；交织冲突与边界脉冲 ${number(sumo.attribution.weavingDemandPct)}%。${sumo.autoWidenedFromHops ? `边界自检后从 ${sumo.autoWidenedFromHops} 跳扩至 ${sumo.hops} 跳。` : ""}`] : []),
    "以上为本轮观察支持的可能原因，未排除需求变化、转向冲突等其他因素。",
  ] : ["本轮尚无明确关联的溯源记录，不能仅凭排队和历史平均车速确定原因。"]);
  const selected = task?.candidates?.find(candidate => candidate.id === task.selectedId) ?? task?.comparison?.selected;
  add("治理方案", task ? [
    task.kind ? `本轮措施：${kinds[task.kind]}。` : "措施尚未确定；候选不等于已应用。",
    selected ? `所选方案：${selected.title}。${selected.reason} 可能影响：${selected.impact}` : "尚未选择并确认执行方案。",
    ...(task.candidates ?? []).filter(candidate => candidate.id !== selected?.id).map(candidate => `备选：${candidate.title}。${candidate.reason} 可能影响：${candidate.impact}`),
    ...(selected && (!selected.kind || selected.kind === "signal_timing") ? [`候选各相位时长：${selected.durations.map(value => `${number(value)}秒`).join("、")}；原配时：${task.originalPlan?.stages.map(stage => `${number(stage.durationSeconds)}秒`).join("、") ?? "未提供"}。`] : []),
  ] : ["尚未生成关联治理方案，报告未补写未执行措施。"], sumo?.matrix.length ? [{
    headers: ["候选策略", ...sumo.models.map(model => `${model} 目标等待变化`), "下游回溢门控", "沙盒评级", "评级依据"],
    rows: sumo.matrix.map(row => [row.title, ...sumo.models.map(model => {
      const delta = row.evaluations[model]?.waitingDeltaPct;
      return delta === undefined ? "未提供" : `${delta > 0 ? "+" : ""}${number(delta)}%`;
    }), Object.values(row.evaluations).some(evaluation => evaluation.spillbackTriggered) ? "触发回溢" : Object.keys(row.evaluations).length ? "队列受控" : "未提供", row.verdictLabel, row.verdictReason]),
  }] : undefined);
  const comparison = task?.comparison;
  const tables: ReportTable[] = [];
  const effect = [task?.message || "尚未开展治理验证，暂无前后对比数据。"];
  if (comparison) {
    const complete = comparison.baselineSamples.length > 1 && comparison.baselineSamples.length === comparison.candidateSamples.length
      && comparison.baselineSamples.every((sample, i) => Number.isFinite(sample.simulationTime) && Math.abs(sample.simulationTime - comparison.candidateSamples[i].simulationTime) < .001)
      && Math.abs(comparison.baselineSamples[0].simulationTime - comparison.startTime) < .001
      && Math.abs(comparison.baselineSamples.at(-1)!.simulationTime - comparison.startTime - comparison.duration) < .001;
    effect.push(`${task?.preset ? "预设推演" : "仿真验证"}：共同起点 ${number(comparison.startTime)} 秒，每轮 ${number(comparison.duration, 0)} 秒，原状态 ${comparison.baselineSamples.length} 点、治理方案 ${comparison.candidateSamples.length} 点。`);
    if (!complete) effect.push("样本不完整或时刻不一致，不能据此确认治理效果。以下保留已有汇总供核查。");
    const before = comparison.baseline.find(road => road.roadId === target);
    const after = comparison.candidate.find(road => road.roadId === target);
    if (complete && before && after && [before.waitingVehicleSeconds, after.waitingVehicleSeconds].every(Number.isFinite)) {
      effect.push(after.waitingVehicleSeconds < before.waitingVehicleSeconds ? "本轮目标方向等待减少，仍需同时检查上游及其他道路代价，不能据局部变化断言整体改善。" : after.waitingVehicleSeconds > before.waitingVehicleSeconds ? "本轮目标方向等待增加，未达到缓解目标，建议检查其他道路代价并考虑恢复原状态。" : "本轮目标方向等待未减少，未观察到该指标改善。");
    }
    if (comparison.candidate.some(after => {
      const before = comparison.baseline.find(road => road.roadId === after.roadId);
      return after.roadId !== target && before && after.waitingVehicleSeconds > before.waitingVehicleSeconds;
    })) effect.push("其他受影响道路存在等待增加，不能只报告目标道路收益。");
    tables.push({ headers: ["道路及范围", "指标", "原状态", "治理方案"], rows: [...new Set([...comparison.baseline, ...comparison.candidate].map(road => road.roadId))].flatMap(id => {
      const before = comparison.baseline.find(road => road.roadId === id), after = comparison.candidate.find(road => road.roadId === id);
      const road = before ?? after;
      const name = roadName(id, road?.name) + (road?.scope === "entry-direction" ? " · 入口方向" : road?.scope === "road-both-directions" ? " · 双向" : " · 进口方向");
      return ([["meanQueue", "平均排队（辆）"], ["maxQueue", "最大排队（辆）"], ["waitingVehicleSeconds", "等待（车辆秒）"], ["passedVehicles", "通过（辆次）"], ["endQueue", "结束排队（辆）"]] as const).map(([key, label]) => [name, label, number(before?.[key]), number(after?.[key])]);
    }) });
    const last = [comparison.baselineSamples.at(-1), comparison.candidateSamples.at(-1)];
    if (task?.kind === "entrance_metering") tables.push({ headers: ["入口控流指标", "原状态", "治理方案"], rows: ([["admittedVehicles", "实际放行（辆）"], ["exemptVehicles", "豁免（辆）"], ["upstreamQueue", "上游结束排队（辆）"], ["protectionCount", "保护触发（次）"], ["protectionSeconds", "保护时长（秒）"]] as const).map(([key, label]) => [label, ...last.map(sample => number(sample?.metering?.[key]))]) });
    if (task?.kind === "reroute" || task?.kind === "departure_delay") tables.push({ headers: ["受控车辆收益与代价", "原状态", "治理方案"], rows: ([["reroutedVehicles", "实际改道（辆）"], ["postponedVehicles", "实际延后（辆）"], ["pendingVehicles", "仍等待释放（辆）"], ["unfinishedTrips", "未完成行程（辆）"], ["extraDistanceMeters", "计划新增路线距离（米）"], ["departureWaitingVehicleSeconds", "新增出发等待（车辆秒）"]] as const).map(([key, label]) => [label, ...last.map(sample => number(sample?.demand?.[key]))]) });
  } else if (task) effect.push(`完整对比尚未形成；原状态已采样 ${task.baselineSamples?.length ?? 0} 点，治理方案已采样 ${task.candidateSamples?.length ?? 0} 点。`);
  effect.push(sumo && task?.status === "completed" && task.decision ? `最终选择：${task.decision === "keep" ? "采纳并保存本地 SUMO 治理配置" : "放弃候选并卸下局部回放叠加层"}。未将候选配时或策略写入全城底座。` : task?.status === "completed" && task.decision ? `最终选择：${task.decision === "keep" ? "保留方案轮结束状态" : "恢复原状态轮结束状态"}。具体恢复与策略处置以本轮执行反馈为准。` : task?.status === "awaiting_decision" ? "最终决策尚未确认，报告不代表已保留或已恢复。" : "未形成已确认的保留／恢复决策。");
  add("验证效果与决策", effect, tables);
  add("后续建议", [!task ? "如需形成可验证治理方案，请对本轮检测中的目标道路开展拥堵溯源，查看候选后再授权验证。" : task.status === "awaiting_selection" ? "请查看候选的适用范围和可能代价，由用户选择后再开始验证。" : task.status === "awaiting_decision" ? "请同时检查目标、入口及其他受影响道路的等待变化，完成保留或恢复决策。" : task.status === "failed" || task.status === "restoring" ? "请先核查任务错误及恢复状态；本报告不能代替恢复成功确认。" : "本报告只覆盖已采集的观察窗口；再次分析需重新检测，并以新一轮样本验证，不将本轮结果外推为持续效果。"]);
  add("数据来源与技术口径", [
    ...(provenance ? [provenance] : []),
    `需求配置：${String(detection.state?.demandProfile ?? start?.state.demandProfile ?? "未记录") }；实际人员 ${number(detection.state?.population ?? start?.state.population,0)}；采集时运行车辆（不含停车及未出发车辆） ${JSON.stringify(detection.state?.vehicles ?? start?.state.vehicles ?? "未提供")}；种子 ${number(detection.state?.randomSeed ?? start?.context.randomSeed,0)}。`,
    `场景：${input.scenarioName}（${input.scenarioId}）；运行批次：${input.runId}；检测标识：${latest.id}；治理标识：${task?.id ?? task?.taskId ?? "无明确关联记录"}。`,
    `报告生成于 ${timestamp(input.now ?? new Date().toISOString())}。这是生成时快照，后续结果不会自动改写本报告。`,
    detection.rule || "筛选规则未提供。", detection.samplingNote || "采样范围说明未提供，不能据此推断全路网。",
    "未提供的数据记为“未提供”。报告按结构化执行记录整理，不解析聊天文字，不触发仿真、工具执行或授权。",
    "等待车辆秒为每5秒排队采样的梯形积分估计；各道路通过量是辆次，不能相加视为全网独立车辆数。新增绕行距离为计划路线距离，包含尚未完成部分；尚未释放需求与出发等待不得视为消失。",
    ...(current && current.id !== latest.id && scoped(current, input) ? [`另一次检测状态为${states[current.status]}；本报告仍使用上述最近成功检测，未把进行中或失败结果当作完成结果。`] : []),
  ]);
  return { title: `${input.scenarioName}交通分析报告`, generatedAt: input.now ?? new Date().toISOString(), scenarioId: input.scenarioId, runId: input.runId, detectionId: latest.id, sections };
}

export function createGovernanceReport(task: MitigationTask, scenarioName: string): TrafficReport | null {
  if(task.status!=="completed" || task.preset || (!task.decision && task.outcome!=="advice_only") || !task.scenarioId || !task.runId)return null;
  if(task.outcome!=="advice_only") {
    const c=task.comparison;
    if(!c || c.duration!==300 || !Number.isFinite(c.startTime) || c.baselineSamples.length<2 || c.baselineSamples.length!==c.candidateSamples.length || c.baselineSamples.some((s,i)=>!Number.isFinite(s.simulationTime) || !Number.isFinite(c.candidateSamples[i].simulationTime) || Math.abs(s.simulationTime-c.candidateSamples[i].simulationTime)>.001 || (i>0 && s.simulationTime<=c.baselineSamples[i-1].simulationTime)) || Math.abs(c.baselineSamples[0].simulationTime-c.startTime)>.001 || Math.abs(c.baselineSamples.at(-1)!.simulationTime-c.startTime-c.duration)>.001)return null;
  }
  const report=createTrafficReport({sessionId:task.sessionId,scenarioId:task.scenarioId,runId:task.runId,scenarioName,results:[],detection:null,mitigation:task,taskReport:true,now:new Date(task.endedAt ?? Date.now()).toISOString()});
  return report ? {...report,version:1,taskId:task.id,sessionId:task.sessionId,...(task.decision?{decision:task.decision}:{}),source:task.sourceDetection?"detection":"diagnosis",outcome:task.outcome??"validated",title:`${scenarioName}${task.outcome==="advice_only"?"诊断与建议报告":"拥堵治理总报告"}`} : null;
}

export function trafficReportText(report: TrafficReport) {
  return [report.title, ...report.sections.flatMap(section => [section.title, ...section.paragraphs, ...(section.tables ?? []).map(table => [table.headers.join("\t"), ...table.rows.map(row => row.join("\t"))].join("\n"))])].join("\n\n");
}
