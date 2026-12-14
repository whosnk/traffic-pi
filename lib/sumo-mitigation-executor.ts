import { screenCongestion } from "./congestion";
import type { CongestionResult } from "./congestion-executor";
import { computeCriticalMoment, runLocalSumoSolve, type LocalSumoResult, type LocalSumoSubnetwork, type SubnetworkIntersectionOverlay } from "./local-sumo";
import type { MitigationContext, Observation, SignalCandidate, SumoCriticalMoment, SumoMitigationMeta } from "./mitigation";
import { mitigationStore, type MitigationTask } from "./mitigation-store";
import type { LocalSumoCouplingSummary, SubnetworkTrace } from "./subnetwork-trace";
import type { SumoTuningParams } from "./sumo-params";

type SolveInput = Parameters<typeof runLocalSumoSolve>[0];
type ScreenInput = Omit<SolveInput, "strategy" | "candidateSignalDurations">;
type ScreenResult = Pick<SumoMitigationMeta, "hops" | "runCount" | "equivalentSimSeconds" | "subnetworkStats" | "attribution" | "models" | "matrix"> & {
  ok: true; engine: "sumo-libsumo-screener"; elapsedMs: number; baselineContext: MitigationContext;
  baselineSamples: Observation[]; coupling?: LocalSumoCouplingSummary; candidates: SignalCandidate[];
  subnetworkIntersections?: SubnetworkIntersectionOverlay[];
};
type Snapshot = { subnetwork: LocalSumoSubnetwork; trace?: SubnetworkTrace };
type Host = {
  raw(action: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  exportSubnetwork(target: { roadId: number; hops: 1 | 2 | 3 }, signal: AbortSignal): Promise<Snapshot>;
  settings(): Pick<SolveInput, "autoGuessSignals" | "signalOverrides"> & { params: SumoTuningParams };
  screenSubnetwork?: (input: ScreenInput) => Promise<ScreenResult>;
  solveSubnetwork?: typeof runLocalSumoSolve;
  onSpotlightSubnetwork(subnetwork: LocalSumoSubnetwork | null, signal?: AbortSignal): void | Promise<void>;
  onScreenedIntersections(intersections: SubnetworkIntersectionOverlay[] | undefined): void;
  onPlaybackReady(solved: LocalSumoResult, subnetwork: LocalSumoSubnetwork, criticalMoment: SumoCriticalMoment): void;
  onFinalize(choice: "keep" | "restore", context: { task: MitigationTask; solved: LocalSumoResult; subnetwork: LocalSumoSubnetwork; params: SumoTuningParams }): Promise<void>;
};

async function screenSubnetwork({ signal, ...body }: ScreenInput): Promise<ScreenResult> {
  const response = await fetch("/api/local-sumo/screen", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
  const data = await response.json() as ScreenResult | { ok?: false; error?: string };
  if (!response.ok || !data.ok) throw new Error(("error" in data && data.error) || "SUMO 反事实快筛失败");
  return data;
}

export class SumoMitigationExecutor {
  private trial?: { sessionId: string; taskId: string; input?: ScreenInput; solved?: LocalSumoResult; appliedParams?: SumoTuningParams };
  private approval?: { token: string; choice: string; version: number };
  private controller?: AbortController;
  private finalizing = false;

  constructor(private host: Host) {}

  isActiveFor(sessionId: string, taskId?: string) {
    const task = mitigationStore.get(sessionId);
    return !!task && this.trial?.sessionId === sessionId && task.id === this.trial.taskId &&
      (taskId === undefined || task.id === taskId) && ["running", "awaiting_selection", "awaiting_decision"].includes(task.status);
  }

  approve(sessionId: string, choice: string) {
    const task = mitigationStore.get(sessionId);
    if (!task || !this.isActiveFor(sessionId) || this.controller) throw new Error("治理任务已过期或正在执行。");
    const valid = task.status === "awaiting_selection"
      ? task.candidates.some(c => c.id === choice && c.solvePatch && c.verdict !== "fragile_intercepted")
      : task.status === "awaiting_decision" && (choice === "keep" || choice === "restore");
    if (!valid) throw new Error("当前阶段不接受此选择，请从右侧方案面板选择。");
    const token = crypto.randomUUID(), version = task.approvalVersion + 1;
    this.approval = { token, choice, version };
    mitigationStore.update(sessionId, task.id, { approvalVersion: version });
    return { taskId: task.id, approvalToken: token, version };
  }

  async execute(action: string, params: Record<string, unknown>, sessionId: string, callId: string, signal: AbortSignal, sourceDetection?: CongestionResult) {
    signal.throwIfAborted();
    if (this.controller) throw new Error("已有 SUMO 治理操作正在执行。");
    const analyze = action === "analyze_congestion_cause";
    const evaluate = action === "evaluate_mitigation_plan" || action === "evaluate_signal_plan";
    const finalize = action === "finalize_mitigation_trial" || action === "finalize_signal_trial";
    let task = mitigationStore.get(sessionId);
    let candidate: SignalCandidate | undefined;
    let choice: string | undefined;
    if (analyze) {
      if (task?.id !== callId && !mitigationStore.start(sessionId, callId, action)) throw new Error("已有其他治理任务，请先完成或取消。");
      task = mitigationStore.get(sessionId)!;
      if (task.status !== "running" || this.isActiveFor(sessionId)) throw new Error("该诊断任务已开始或已结束。");
      this.trial = { sessionId, taskId: callId };
      this.approval = undefined;
    } else {
      const approval = this.approval;
      if (!task || typeof params.taskId !== "string" || !this.isActiveFor(sessionId, params.taskId) || !approval ||
        approval.token !== params.approvalToken || approval.version !== params.version || task.approvalVersion !== approval.version ||
        !(evaluate && task.status === "awaiting_selection" || finalize && task.status === "awaiting_decision")) {
        throw new Error("缺少本次用户选择授权，或方案已过期。请在方案面板重新选择。");
      }
      choice = approval.choice;
      const selectedId = evaluate ? choice : task.selectedId;
      candidate = task.candidates.find(c => c.id === selectedId);
      if ((action === "evaluate_signal_plan" || action === "finalize_signal_trial") && (candidate?.kind ?? "signal_timing") !== "signal_timing") {
        throw new Error(action === "evaluate_signal_plan" ? "此任务使用路径诱导或入口控流，请调用 evaluate_mitigation_plan。" : "此任务使用路径诱导或入口控流，请调用 finalize_mitigation_trial。");
      }
      this.approval = undefined;
    }
    const trial = this.trial!;
    const id = trial.taskId;
    const controller = new AbortController();
    this.controller = controller;
    const requestSignal = AbortSignal.any([signal, controller.signal]);
    const traceAt = Date.now();
    const update = (patch: Partial<MitigationTask>) => mitigationStore.update(sessionId, id, patch);
    const stage = (index: number, message: string) => mitigationStore.stage(sessionId, id, index, message);
    const record = (error?: string) => mitigationStore.trace(sessionId, id, action, "mcp", traceAt, Date.now(), error);
    try {
      if (analyze) {
        mitigationStore.scope(sessionId, id);
        update({ engineMode: "sumo", panelOpen: true, planApplied: false });
        const initialState = await this.host.raw("get_simulation_state", {}, requestSignal) as Record<string, unknown>;
        if (!initialState.paused) await this.host.raw("pause", {}, requestSignal);
        const state = initialState.paused ? initialState : await this.host.raw("get_simulation_state", {}, requestSignal) as Record<string, unknown>;
        let roadId = params.roadId;
        if (roadId === undefined) roadId = screenCongestion(await this.host.raw("get_road_metrics", {}, requestSignal)).roads[0]?.roadId;
        if (typeof roadId !== "number" || !Number.isInteger(roadId) || roadId < 0) throw new Error("当前没有可自动选定的拥堵点，请先检测，或从道路卡片指定目标。");
        update({ targetRoadId: roadId });
        if (sourceDetection?.roads.some(road => road.roadId === roadId)) mitigationStore.attachSource(sessionId, id, sourceDetection);
        const initialMetrics = await this.host.raw("get_road_metrics", { roadIds: [roadId] }, requestSignal);
        const collectedAt = new Date().toISOString();
        const settings = this.host.settings();
        const configuredHops = params.hops ?? settings.params.scope.hops;
        let hops: 1 | 2 | 3 = configuredHops === 1 || configuredHops === 3 ? configuredHops : 2;
        const initialHops = hops;
        const screen = async () => {
          const snapshot = await this.host.exportSubnetwork({ roadId, hops }, requestSignal);
          requestSignal.throwIfAborted();
          const input: ScreenInput = {
            ...settings, ...snapshot, scenarioId: "abstreet-chongqing", durationSeconds: 300,
            params: { ...settings.params, scope: { ...settings.params.scope, hops, durationSeconds: 300 } },
          };
          trial.input = input;
          await this.host.raw("highlight_roads", { roads: [{ roadId, level: "critical" }] }, requestSignal);
          await this.host.onSpotlightSubnetwork(snapshot.subnetwork, requestSignal);
          const screened = await (this.host.screenSubnetwork ?? screenSubnetwork)({ ...input, signal: requestSignal });
          requestSignal.throwIfAborted();
          this.host.onScreenedIntersections(screened.subnetworkIntersections);
          return screened;
        };
        stage(1, "全城态势已冻结 · 正在由 libsumo 执行反事实病因剥离与 Krauss×IDM 鲁棒性快筛…");
        let screened = await screen();
        let screenElapsedMs = screened.elapsedMs, runCount = screened.runCount, equivalentSimSeconds = screened.equivalentSimSeconds;
        const fidelity = screened.coupling?.fidelity;
        if (fidelity?.status === "widen_recommended" && fidelity.recommendedHops > hops && hops < 3) {
          stage(1, `检测到边界积压回溢，自动由 ${hops} 跳扩展至 ${fidelity.recommendedHops} 跳重新快筛…`);
          hops = fidelity.recommendedHops;
          screened = await screen();
          screenElapsedMs += screened.elapsedMs;
          runCount += screened.runCount;
          equivalentSimSeconds += screened.equivalentSimSeconds;
        }
        requestSignal.throwIfAborted();
        const { baselineContext: context, baselineSamples, attribution, models, matrix, subnetworkStats, coupling } = screened;
        const candidates = screened.candidates.filter(c => c.verdict !== "fragile_intercepted");
        const autoWidenedFromHops = hops === initialHops ? undefined : initialHops;
        const freezeSimTime = trial.input!.subnetwork.simulationTime;
        const sumoMeta = { hops, autoWidenedFromHops, freezeSimTime, screenElapsedMs, runCount, equivalentSimSeconds, subnetworkStats, traceMode: coupling?.traceMode ?? "snapshot_fallback", constrainedExitCount: coupling?.constrainedExitEdges.length ?? 0, attribution, models, matrix };
        update({ diagnosisStart: { collectedAt, context, metrics: initialMetrics, state: { ...state, paused: true, simulationTime: freezeSimTime } }, context, originalPlan: context.signal, observations: baselineSamples, diagnosisObservations: baselineSamples, candidates, evidence: attribution.summary, sumoMeta });
        record();
        const status = candidates.length ? "awaiting_selection" : "completed";
        if (status === "awaiting_selection") {
          stage(2, "SUMO 反事实溯源与双模鲁棒快筛完成，请在右侧面板选择方案验证。");
          update({ status });
        } else {
          update({ outcome: "advice_only" });
          mitigationStore.end(sessionId, id, status, attribution.summary);
        }
        return { type: "traffic-pi-mitigation", taskId: id, engine: "sumo-libsumo", engineMode: "sumo", frozenCitySimulationTime: freezeSimTime, simulationTime: freezeSimTime, sourceDetectionId: mitigationStore.get(sessionId)?.sourceDetection?.detectionId, roadId, context, evidence: attribution.summary, ...sumoMeta, sumoMeta, candidates, message: mitigationStore.get(sessionId)?.message ?? attribution.summary, status, outcome: status === "completed" ? "advice_only" : undefined };
      }
      if (evaluate) {
        const patch = candidate?.solvePatch;
        if (!candidate || !patch || !trial.input?.params) throw new Error("筛选方案缺少精算参数，请重新诊断。");
        const input = trial.input;
        const base = input.params!;
        const overrides = patch.params as { [K in keyof SumoTuningParams]?: Partial<SumoTuningParams[K]> } | undefined;
        const trialParams: SumoTuningParams = {
          ...base,
          scope: { ...base.scope, ...overrides?.scope, hops: base.scope.hops, durationSeconds: 300 },
          demand: { ...base.demand, ...overrides?.demand },
          driver: { ...base.driver, ...overrides?.driver },
          mitigation: { ...base.mitigation, ...overrides?.mitigation, strategy: patch.strategy },
        };
        update({ status: "running", selectedId: candidate.id, kind: candidate.kind ?? "signal_timing" });
        const message = "正在由 libsumo 同起点精算 300 秒原状态与候选方案（61 点采样 + 60FPS 车道轨迹）…";
        stage(3, message);
        stage(4, message);
        const solved = await (this.host.solveSubnetwork ?? runLocalSumoSolve)({ ...input, params: trialParams, durationSeconds: 300, strategy: patch.strategy, candidateSignalDurations: patch.candidateSignalDurations ?? undefined, signal: requestSignal });
        requestSignal.throwIfAborted();
        const criticalMoment = solved.criticalMoment ?? computeCriticalMoment(solved);
        this.host.onPlaybackReady(solved, input.subnetwork, criticalMoment);
        trial.solved = solved;
        trial.appliedParams = solved.appliedParams ?? trialParams;
        const comparison = { ...solved.comparison, selected: candidate };
        const sumoMeta = { ...task.sumoMeta!, solveElapsedMs: solved.elapsedMs, criticalMoment };
        record();
        stage(5, comparison.message);
        update({ status: "awaiting_decision", baselineSamples: comparison.baselineSamples, candidateSamples: comparison.candidateSamples, liveSignal: solved.candidateSignalPlan ?? task.originalPlan, comparison, sumoMeta, panelOpen: true });
        const replayTime = Math.round(criticalMoment.tSec);
        return { type: "traffic-pi-mitigation", taskId: id, engine: "sumo-libsumo", engineMode: "sumo", status: "awaiting_decision", kind: candidate.kind ?? "signal_timing", selectedId: candidate.id, roadId: task.targetRoadId, simulationTime: sumoMeta.freezeSimTime, sourceDetectionId: task.sourceDetection?.detectionId, sumoMeta, candidates: task.candidates, context: task.context, evidence: task.evidence, originalPlan: task.originalPlan, message: comparison.message, comparison, criticalMoment, coupling: solved.coupling, candidateReplayLink: `#sumo-replay:t=${replayTime}&round=candidate`, baselineReplayLink: `#sumo-replay:t=${replayTime}&round=baseline` };
      }
      if (!trial.solved || !trial.input || !trial.appliedParams || (choice !== "keep" && choice !== "restore")) throw new Error("精算结果已失效，请重新诊断。");
      this.finalizing = true;
      await this.host.onFinalize(choice, { task, solved: trial.solved, subnetwork: trial.input.subnetwork, params: trial.appliedParams });
      update({ planApplied: choice === "keep", decision: choice });
      const message = choice === "keep"
        ? "已采纳方案，仅保存到本地 SUMO 配置，未修改 A/B Street 全城仿真。"
        : "已放弃方案，未保存到本地 SUMO 配置，未修改 A/B Street 全城仿真。";
      record();
      mitigationStore.end(sessionId, id, "completed", message);
      return { type: "traffic-pi-mitigation", taskId: id, engine: "sumo-libsumo", engineMode: "sumo", status: "completed", decision: choice, planApplied: choice === "keep", roadId: task.targetRoadId, simulationTime: task.sumoMeta?.freezeSimTime, sourceDetectionId: task.sourceDetection?.detectionId, sumoMeta: task.sumoMeta, candidates: task.candidates, selectedId: task.selectedId, kind: task.kind, context: task.context, evidence: task.evidence, originalPlan: task.originalPlan, comparison: task.comparison, message };
    } catch (error) {
      record(String(error));
      if (requestSignal.aborted && !this.finalizing) await this.cancel("SUMO 治理任务已取消，全城仿真仍停在原快照时刻。");
      else if (analyze) {
        mitigationStore.end(sessionId, id, "failed", String(error));
        await this.host.onSpotlightSubnetwork(null);
      } else if (evaluate) {
        stage(2, `精算失败，请重新选择方案：${String(error)}`);
        update({ status: "awaiting_selection", selectedId: undefined });
      }
      throw error;
    } finally {
      this.finalizing = false;
      this.controller = undefined;
    }
  }

  async cancel(reason = "SUMO 治理任务已取消，全城仿真仍停在原快照时刻。") {
    const trial = this.trial;
    if (!trial || this.finalizing || !this.isActiveFor(trial.sessionId, trial.taskId)) return;
    this.controller?.abort(new Error(reason));
    this.approval = undefined;
    mitigationStore.end(trial.sessionId, trial.taskId, "cancelled", reason);
    if (!trial.solved) await this.host.onSpotlightSubnetwork(null);
  }
}
