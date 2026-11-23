import { diagnose, summarizeObservations, meteringCandidates, type MeteringPreparation, type MeteringStatus, type MitigationContext, type Observation, type SignalPlan, type SignalCandidate, type DemandPreparation, type DemandStatus } from "./mitigation";
import { mitigationStore } from "./mitigation-store";
import { screenCongestion } from "./congestion";
import type { CongestionResult } from "./congestion-executor";

type Request = (action: string, params?: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
export class MitigationExecutor {
  private sessionId = "";
  private taskId = "";
  private controller: AbortController | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private locked = false;
  private cancelling: Promise<void> | null = null;
  private approval: { token: string; choice: string; version: number } | null = null;
  private running = false;
  constructor(private raw: Request, private show: (roadIds: number[], signal: AbortSignal) => Promise<void>, private displaySpeed = 5) {}

  approve(sessionId: string, choice: string) {
    const task = mitigationStore.get(sessionId);
    if (!task || task.id !== this.taskId || task.sessionId !== this.sessionId || this.running) throw new Error("任务尚未准备好或正在执行。");
    if (task.status === "awaiting_selection" ? !task.candidates.some(c=>c.id===choice) : task.status !== "awaiting_decision" || !["keep","restore"].includes(choice)) throw new Error("该选择不适用于当前任务。");
    const token = crypto.randomUUID(), version = task.approvalVersion + 1;
    this.approval = {token,choice,version};
    mitigationStore.update(sessionId,task.id,{approvalVersion:version,selectedId:task.status==="awaiting_selection"?choice:task.selectedId,decision:task.status==="awaiting_decision"?choice as "keep"|"restore":undefined});
    return {taskId:task.id,approvalToken:token,version};
  }

  async selectEntry(sessionId:string, entryId:string) {
    const task=mitigationStore.get(sessionId);
    if(!task || task.id!==this.taskId || sessionId!==this.sessionId || task.status!=="awaiting_selection" || this.running)throw new Error("当前不能改选入口。");
    this.running=true;this.approval=null;
    mitigationStore.update(sessionId,task.id,{selectedId:undefined,approvalVersion:task.approvalVersion+1,demandPreviewId:undefined});
    try {
      await this.request("mitigation_demand_preview",{});
      const prepared=await this.request("mitigation_prepare_metering",{entryId}) as MeteringPreparation;
      if(mitigationStore.get(sessionId)?.status!=="awaiting_selection")throw new Error("任务已取消。");
      mitigationStore.update(sessionId,task.id,{entryId,meteringEntries:prepared.entries,candidates:[...task.candidates.filter(c=>c.kind!=="entrance_metering"),...meteringCandidates(prepared)],message:"入口已更换，旧预览与授权已作废；请重新选择方案。"});
    } finally {this.running=false;}
  }

  private async request(action: string, params: Record<string, unknown> = {}, signal = this.controller?.signal) {
    signal?.throwIfAborted();
    const at = Date.now();
    mitigationStore.trace(this.sessionId,this.taskId,action,"internal",at);
    try {
      const value = await this.raw(action,{...params,leaseId:this.taskId},signal);
      signal?.throwIfAborted();
      mitigationStore.trace(this.sessionId,this.taskId,action,"internal",at,Date.now());
      if(action==="mitigation_demand_status" && value) {
        const summary={...value as DemandStatus & {records?:unknown}};
        delete summary.records;
        return summary;
      }
      return value;
    } catch(error) { mitigationStore.trace(this.sessionId,this.taskId,action,"internal",at,Date.now(),String(error)); throw error; }
  }

  private stage(stage: number, message: string) { mitigationStore.stage(this.sessionId,this.taskId,stage,message); }
  private context(roadId: number, intersectionId?: number) {
    const task=mitigationStore.get(this.sessionId);
    const related=task?.candidates.find(c=>c.id===task.selectedId)?.affectedRoadIds;
    return this.request("mitigation_context",{roadId,...(intersectionId===undefined?{}:{intersectionId}),...(task?.kind && task.kind!=="signal_timing" && related?{observedRoadIds:related}:{}),...(task?.kind==="entrance_metering" && task.entryId?{entryId:task.entryId}:{})}) as Promise<MitigationContext>;
  }
  private snapshot(context: MitigationContext): Observation { return {simulationTime:context.simulationTime,approaches:context.approaches,currentStage:context.signal?.currentStage ?? null}; }
  private fingerprint(context: MitigationContext) { return JSON.stringify({map:context.map,scene:context.scene,seed:context.randomSeed,road:context.roadId,intersection:context.intersectionId,stages:context.signal?.stages,offset:context.signal?.offsetSeconds}); }

  private async observe(context: MitigationContext, duration: number, round: string) {
    const deadline=Date.now()+600000;
    const samples = [this.snapshot(await this.context(context.roadId,context.intersectionId))];
    const kind=mitigationStore.get(this.sessionId)?.kind;
    const metering=kind==="entrance_metering", demand=kind==="reroute" || kind==="departure_delay";
    if(demand)samples[0].demand=await this.request("mitigation_demand_status") as DemandStatus;
    if(metering)samples[0].metering=await this.request("mitigation_metering_status") as MeteringStatus;
    const start = samples[0].simulationTime;
    const sampleKey = round === "基准验证" ? "baselineSamples" : round === "方案验证" ? "candidateSamples" : "diagnosisObservations";
    mitigationStore.update(this.sessionId,this.taskId,{round,roundDeadline:deadline,advancedSeconds:0,[sampleKey]:[...samples]});
    while (true) {
      this.controller!.signal.throwIfAborted();
      if(Date.now()>deadline)throw new Error(`${round}超过 10 分钟，正在恢复任务起点。`);
      if (mitigationStore.get(this.sessionId)?.pauseRequested) {
        mitigationStore.update(this.sessionId,this.taskId,{observationPaused:true,message:`${round} · 已暂停观察，仿真停在最近采样点；执行时限继续计时。`});
        await new Promise<void>((resolve,reject)=>{
          const signal=this.controller!.signal;
          const abort=()=>{clearTimeout(timer);reject(signal.reason);};
          const timer=setTimeout(()=>{signal.removeEventListener("abort",abort);resolve();},150);
          signal.addEventListener("abort",abort,{once:true});
        });
        continue;
      }
      mitigationStore.update(this.sessionId,this.taskId,{observationPaused:false});
      if(samples.at(-1)!.simulationTime >= start + duration - .001)break;
      await this.request("run_for",{durationSeconds:Math.min(5,start+duration-samples.at(-1)!.simulationTime),displaySpeed:this.displaySpeed});
      const current = await this.context(context.roadId,context.intersectionId);
      if (current.simulationTime <= samples.at(-1)!.simulationTime) throw new Error("仿真没有推进，验证已停止。");
      samples.push(this.snapshot(current));
      if(demand)samples.at(-1)!.demand=await this.request("mitigation_demand_status") as DemandStatus;
      if(metering)samples.at(-1)!.metering=await this.request("mitigation_metering_status") as MeteringStatus;
      mitigationStore.update(this.sessionId,this.taskId,{round,context:current,demandStatus:samples.at(-1)?.demand,meteringStatus:samples.at(-1)?.metering,advancedSeconds:current.simulationTime-start,observations:[...samples],[sampleKey]:[...samples],message:`${metering?"入口控流 · ":""}${round} · 已推进 ${(current.simulationTime-start).toFixed(0)} / ${duration} 秒仿真时间 · ${this.displaySpeed}×`});
    }
    mitigationStore.update(this.sessionId,this.taskId,{roundDeadline:undefined,observationPaused:false,pauseRequested:false});
    return samples;
  }

  async execute(action: string, params: Record<string,unknown>, sessionId: string, callId: string, signal: AbortSignal, sourceDetection?: CongestionResult) {
    signal.throwIfAborted();
    if (this.running || this.cancelling) throw new Error("已有治理任务正在执行或恢复。");
    if (action === "analyze_congestion_cause") {
      if (this.locked) throw new Error("已有治理任务等待选择或决策，请先完成或取消当前任务。");
      // The browser command may arrive before the SSE tool-start notification.
      const task=mitigationStore.get(sessionId);
      if (task?.id !== callId && !mitigationStore.start(sessionId,callId,action)) throw new Error("已有其他治理任务，请先完成或取消。");
      if (mitigationStore.get(sessionId)?.status !== "running") throw new Error("本次任务已结束或取消，请重新发起分析。");
      mitigationStore.scope(sessionId, callId);
      if(sourceDetection)mitigationStore.attachSource(sessionId,callId,sourceDetection);
      this.sessionId=sessionId;this.taskId=callId;
    }
    if (action !== "analyze_congestion_cause") {
      const task = mitigationStore.get(sessionId), approval=this.approval;
      if (!task || task.id !== params.taskId || task.id !== this.taskId || sessionId !== this.sessionId || !approval || approval.token !== params.approvalToken || approval.version !== params.version) throw new Error("缺少本次用户选择授权，或方案已过期。请在方案面板重新选择。");
      if (["evaluate_signal_plan","evaluate_mitigation_plan"].includes(action) && task.status !== "awaiting_selection" || ["finalize_signal_trial","finalize_mitigation_trial"].includes(action) && task.status !== "awaiting_decision") throw new Error("当前任务阶段不允许此操作。");
      if (["evaluate_signal_plan","finalize_signal_trial"].includes(action) && (task.candidates.find(c=>c.id===approval.choice)?.kind ?? task.kind ?? "signal_timing")!=="signal_timing") throw new Error("此任务使用路径诱导或需求管控，请调用通用治理工具。");
    }
    this.running = true;
    this.controller = new AbortController();
    const abort=()=>this.controller?.abort(signal.reason);
    signal.addEventListener("abort",abort,{once:true});
    if(signal.aborted) abort();
    const timeout=setTimeout(()=>this.controller?.abort(new Error("治理任务执行超时。")),action==="analyze_congestion_cause"?600000:1250000);
    const traceAt=Date.now(); mitigationStore.trace(sessionId,this.taskId,action,"mcp",traceAt);
    try {
      if (action === "analyze_congestion_cause") {
        const state = await this.raw("get_simulation_state") as {capabilities?:string[]; [key:string]:unknown};
        if(!state.capabilities?.includes("traffic-pi-mitigation-v1")) throw new Error("仿真包尚未提供治理验证控制桥，请更新并重新打开仿真。");
        if(!state.capabilities.includes("traffic-pi-signal-visual-v1") && !state.capabilities.includes("traffic-pi-demand-management-v1")) throw new Error("当前仿真包缺少真实信号可视化或需求治理能力，请更新并重新加载场景。");
        let roadId=params.roadId as number|undefined;
        if(roadId===undefined) { const detected=screenCongestion(await this.raw("get_road_metrics")); roadId=detected.roads[0]?.roadId; }
        if(!Number.isInteger(roadId) || roadId! < 0) throw new Error("当前没有可自动选定的拥堵点，请先检测，或从道路卡片指定目标。");
        if(sourceDetection && !sourceDetection.roads.some(r=>r.roadId===roadId))mitigationStore.update(sessionId,this.taskId,{sourceDetection:undefined});
        await this.request("mitigation_begin"); this.locked=true;
        this.heartbeat=setInterval(()=>{void this.raw("mitigation_heartbeat",{leaseId:this.taskId}).catch(()=>{void this.cancel("仿真连接丢失，任务已中止。");});},4000);
        const context=await this.context(roadId!);
        const initialMetrics=await this.raw("get_road_metrics",{roadIds:[roadId!]});
        mitigationStore.update(sessionId,this.taskId,{diagnosisStart:{collectedAt:new Date().toISOString(),context:structuredClone(context),metrics:structuredClone(initialMetrics),state:structuredClone(state)}});
        mitigationStore.update(sessionId,this.taskId,{context,originalPlan:structuredClone(context.signal),targetRoadId:roadId,panelOpen:true,planApplied:false});
        if(context.signal && state.capabilities.includes("traffic-pi-signal-visual-v1")) await this.request("set_signal_visualization",{enabled:true,intersectionId:context.intersectionId});
        await this.show([roadId!],this.controller.signal);
        this.stage(1,"正在关联目标道路、信号相位与下游车道…");
        const related=[...new Set([roadId!,...context.approaches.map(a=>a.roadId),...(context.signal?.stages.flatMap(s=>s.movements.filter(m=>!m.crosswalk && m.fromRoadId===roadId).map(m=>m.toRoadId))??[])])];
        await this.request("highlight_roads",{roads:related.map(id=>({roadId:id,level:id===roadId?"severe":"warning"}))});
        await this.show(related,this.controller.signal);
        const cycle=context.signal?.stages.reduce((sum,s)=>sum+s.durationSeconds,0) ?? 0;
        let samples=context.signal && cycle>0 && context.signal.stages.every(s=>s.fixed)?await this.observe(context,Math.min(300,2*cycle),"溯源观察"):[this.snapshot(context)];
        const diagnosis=diagnose(context,samples);
        const candidates:SignalCandidate[]=[];
        const validationErrors:string[]=[];
        for(const candidate of diagnosis.candidates) {
          if(!state.capabilities.includes("traffic-pi-signal-visual-v1")) {validationErrors.push("缺少真实信号可视化能力");continue;}
          try {await this.request("mitigation_validate_plan",{intersectionId:context.intersectionId,stageDurationsSeconds:candidate.durations});candidates.push(candidate);} catch(error) {if(this.controller.signal.aborted)throw error;validationErrors.push(String(error));}
        }
        let evidence=validationErrors.length && !candidates.length?`${diagnosis.reason} 控制桥未通过候选配时校验：${validationErrors.join("；")}`:diagnosis.reason;
        let metering:MeteringPreparation|undefined;
        if(!candidates.length) {
          if(state.capabilities.includes("traffic-pi-entrance-metering-v1")) {
            this.stage(1,"正在以正常规则观察上游入口60秒 · 5×，未启用控流…");
            await this.request("mitigation_metering_observe",{roadId,intersectionId:context.intersectionId});
            const entrySamples=await this.observe(context,60,"入口正常通行观测");
            samples=[...samples,...entrySamples.filter(s=>s.simulationTime>samples.at(-1)!.simulationTime)];
            metering=await this.request("mitigation_prepare_metering") as MeteringPreparation;
            evidence+=` 入口正常通行观察60秒：${metering.entries.map(e=>`道路${e.roadId}：${e.observedVehicles}辆，${e.reason}`).join("；") || "没有直接进入目标方向的道路"}。`;
          } else evidence+=" 当前包缺少 traffic-pi-entrance-metering-v1，无法准备真实入口控流。";
          if(state.capabilities.includes("traffic-pi-demand-management-v1")) {
            this.stage(1,"正在检查合法路径诱导与后续出行需求…");
            const prepared=await this.request("mitigation_prepare_demand",{roadId,intersectionId:context.intersectionId}) as DemandPreparation;
            evidence+=` ${prepared.reason}`;
            const available=prepared.candidates.filter(plan=>plan.kind==="reroute" || !metering?.candidates.length);
            for(const plan of available) candidates.push({...plan,intersectionId:context.intersectionId,durations:[],title:plan.kind==="reroute"?`${plan.percentage}% 路径诱导`:`${plan.percentage}% 出行延后 ${plan.delaySeconds} 秒`,reason:`预计可作用 ${plan.eligibleCount} 辆，本方案选择 ${plan.selectedCount} 辆；${prepared.reason}`,impact:plan.kind==="reroute"?"绕行可能增加距离及替代道路排队，实际改道需满足安全条件。":"车辆保留原行程，出发等待计入代价；观察结束仍等待的车辆单独列出。"});
          } else evidence+=" 当前包缺少 traffic-pi-demand-management-v1，无法执行路径诱导或需求延后。";
          if(metering)candidates.push(...meteringCandidates(metering));
        }
        const alternativeTargets=[];
        if(!candidates.length) for(const road of mitigationStore.get(sessionId)?.sourceDetection?.roads ?? []) {
          if(road.roadId===roadId)continue;
          try {
            const other=await this.context(road.roadId);
            const approach=other.approaches.find(a=>a.roadId===road.roadId);
            const reason=!other.signal?"没有信号控制":other.signal.stages.some(s=>!s.fixed)?"包含自适应相位":!other.targetStages.length?"无目标保护放行相位":!approach || !Number.isFinite(approach.downstreamOccupancy)?"缺少目标方向数据":approach.downstreamOccupancy>=.85?"下游阻塞，暂不适合增加放行":"可进一步溯源；初筛通过不代表已有合法方案";
            alternativeTargets.push({roadId:road.roadId,name:road.name,eligible:reason.startsWith("可进一步"),reason});
          } catch(error) {
            this.controller.signal.throwIfAborted();
            alternativeTargets.push({roadId:road.roadId,name:road.name,eligible:false,reason:`条件读取失败：${String(error)}`});
          }
        }
        await this.request("mitigation_checkpoint",{name:"validation"});
        const readyContext=await this.context(context.roadId,context.intersectionId);
        const kinds=new Set(candidates.map(c=>c.kind??"signal_timing"));
        const kind=kinds.size===1?candidates[0]?.kind??"signal_timing":undefined;
        mitigationStore.update(sessionId,this.taskId,{context:readyContext,evidence,observations:samples,diagnosisObservations:samples,candidates,panelOpen:true,alternativeTargets,kind,meteringEntries:metering?.entries,entryId:metering?.candidates[0]?.entry.id,round:undefined,advancedSeconds:undefined,outcome:candidates.length?undefined:"advice_only",definition:{kind:"mitigation",title:kind==="reroute"?"拥堵溯源与路径诱导":kind==="departure_delay"?"拥堵溯源与需求管控":"拥堵溯源与治理验证",steps:mitigationStore.get(sessionId)!.definition.steps}});
        if(kind!=="signal_timing" && state.capabilities.includes("traffic-pi-signal-visual-v1")) await this.request("set_signal_visualization",{enabled:false});
        this.stage(candidates.length?2:1,candidates.length?"已暂停，等待你选择治理方案。":"建议已形成，未执行验证；请查看诊断与建议。");
        if(candidates.length) mitigationStore.update(sessionId,this.taskId,{status:"awaiting_selection"});
        else {await this.rollback(); mitigationStore.end(sessionId,this.taskId,"completed",evidence);}
      } else if(action === "evaluate_signal_plan" || action === "evaluate_mitigation_plan") {
        const task=mitigationStore.get(sessionId)!;
        const candidate=task.candidates.find(c=>c.id===this.approval!.choice);
        if(!candidate || !task.context) throw new Error("选中的治理方案已失效。");
        this.approval=null;
        const context=await this.context(task.context.roadId,task.context.intersectionId);
        if(this.fingerprint(context)!==this.fingerprint(task.context) || Math.abs(context.simulationTime-task.context.simulationTime)>.01) throw new Error("场景或原配时发生变化，请重新分析。");
        mitigationStore.update(sessionId,this.taskId,{status:"running",panelOpen:true,selectedId:candidate.id,baselineSamples:[],candidateSamples:[],planApplied:false,previewStage:undefined,demandPreviewId:undefined});
        const kind=candidate.kind??"signal_timing", metering=kind==="entrance_metering", demand=kind==="reroute" || kind==="departure_delay";
        mitigationStore.update(sessionId,this.taskId,{kind,entryId:candidate.entry?.id,meteringStatus:null,meteringError:undefined,definition:{...task.definition,title:kind==="entrance_metering"?"拥堵溯源与入口控流":task.definition.title}});
        if(!demand && !metering)await this.request("set_signal_visualization",{enabled:true,intersectionId:context.intersectionId});
        else {await this.request(metering?"mitigation_metering_preview":"mitigation_demand_preview",{});}
        this.stage(3,"正在从共同起点验证原状态…");
        await this.request("mitigation_restore",{name:"validation"});
        if(demand || metering)await this.request(metering?"mitigation_apply_metering":"mitigation_apply_demand",{candidateId:candidate.id,baseline:true});
        const baselineSamples=await this.observe(context,300,"基准验证");
        await this.request("mitigation_checkpoint",{name:"baseline_end"});
        this.stage(4,"回到共同起点，开始新方案验证…");
        await this.request("mitigation_restore",{name:"validation"});
        if(demand || metering) {
          const applied=await this.request(metering?"mitigation_apply_metering":"mitigation_apply_demand",{candidateId:candidate.id,baseline:false}) as {candidateId:string;baseline:boolean};
          if(applied.candidateId!==candidate.id || applied.baseline)throw new Error("治理策略应用核对失败，正在恢复。");
          if(metering) {
            const status=await this.request("mitigation_metering_status") as MeteringStatus;
            if(!status || status.entryId!==candidate.entry?.id || status.baseline || status.intervalSeconds!==candidate.intervalSeconds || Math.abs(status.simulationTime-context.simulationTime)>.001)throw new Error("入口控流状态读取核对失败，正在恢复。");
          } else {
            const status=await this.request("mitigation_demand_status") as DemandStatus;
            if(!status || status.kind!==kind || status.selectedVehicles!==candidate.selectedCount || Math.abs(status.simulationTime-context.simulationTime)>.001)throw new Error("治理策略状态读取核对失败，正在恢复。");
          }
          mitigationStore.update(sessionId,this.taskId,{planApplied:true,message:"治理策略已生效，开始300秒验证；实际执行量随引擎采样更新。"});
          await this.show(candidate.affectedRoadIds??[context.roadId],this.controller.signal);
        } else {
        await this.request("mitigation_validate_plan",{intersectionId:context.intersectionId,stageDurationsSeconds:candidate.durations});
        await this.request("apply_signal_plan",{intersectionId:context.intersectionId,stageDurationsSeconds:candidate.durations});
        const applied=await this.request("get_signal_plan",{intersectionId:context.intersectionId}) as SignalPlan;
        if(applied.stages.length!==candidate.durations.length || applied.stages.some((s,i)=>Math.abs(s.durationSeconds-candidate.durations[i])>.001) || applied.offsetSeconds!==task.originalPlan?.offsetSeconds) throw new Error("新配时读取核对失败，未确认方案生效，正在恢复。");
        mitigationStore.update(sessionId,this.taskId,{planApplied:true,liveSignal:applied,message:"新方案已生效 · 配时已读取核对，开始 300 秒验证。"});
        }
        const candidateSamples=await this.observe(context,300,"方案验证");
        await this.request("mitigation_checkpoint",{name:"candidate_end"});
        if(baselineSamples.length!==candidateSamples.length || baselineSamples.some((sample,index)=>Math.abs(sample.simulationTime-candidateSamples[index].simulationTime)>.001)) throw new Error("两轮起点或采样时刻不一致，不能作公平比较，正在恢复。");
        const baseline=summarizeObservations(baselineSamples),treatment=summarizeObservations(candidateSamples);
        const before=baseline.find(a=>a.roadId===context.roadId)!,after=treatment.find(a=>a.roadId===context.roadId)!;
        const message=(after.waitingVehicleSeconds<before.waitingVehicleSeconds?"本轮目标方向等待减少；请同时检查其他道路及受控车辆的代价。":"本轮未观察到目标方向等待减少，建议恢复原状态。")+(metering?" 请检查上游新增等待、区域合计与排队保护代价。":demand?" 绕行未完成与出发等待仍计入本轮结果，不能只凭局部排队判断整体改善。":"");
        this.stage(5,message);
        mitigationStore.update(sessionId,this.taskId,{status:"awaiting_decision",panelOpen:true,comparison:{baseline,candidate:treatment,baselineSamples,candidateSamples,startTime:context.simulationTime,duration:300,selected:candidate,message}});
      } else if(action === "finalize_signal_trial" || action === "finalize_mitigation_trial") {
        const choice=this.approval!.choice;this.approval=null;
        await this.request("mitigation_finish",{name:choice==="keep"?"candidate_end":"baseline_end"});
        this.locked=false;this.stopHeartbeat();
        mitigationStore.update(sessionId,this.taskId,{planApplied:choice==="keep" && mitigationStore.get(sessionId)?.kind!=="entrance_metering"});
        const demand=mitigationStore.get(sessionId)?.kind!=="signal_timing";
        const metering=mitigationStore.get(sessionId)?.kind==="entrance_metering";
        mitigationStore.end(sessionId,this.taskId,"completed",metering?`已${choice==="keep"?"保留候选":"恢复基准"}轮结束状态，控流到此结束；已恢复原暂停和速度。`:choice==="keep"?demand?"已保留治理方案与候选轮结束状态，停止新增受控车辆；已有改道与延后行程继续完成。":"已保留新配时与候选轮结束状态，并恢复原时间控制。":demand?"已恢复基准轮结束状态与原时间控制，治理策略已撤回。":"已恢复原配时与基准轮结束状态，并恢复原时间控制。");
      } else throw new Error("未知治理任务操作。");
      const task=mitigationStore.get(sessionId)!;
      mitigationStore.trace(sessionId,this.taskId,action,"mcp",traceAt,Date.now());
      // Per-road curves stay in the task; the tool transports summaries and timed control counters.
      const toolSamples=(samples:Observation[])=>samples.map(({simulationTime,currentStage,demand,metering})=>({simulationTime,currentStage,demand,metering,approaches:[]}));
      const comparison=task.comparison?{...task.comparison,baselineSamples:toolSamples(task.comparison.baselineSamples),candidateSamples:toolSamples(task.comparison.candidateSamples),samplingNote:"逐道路采样曲线保留于当前治理任务；工具返回全部道路汇总、采样时刻和受控车辆指标。"}:undefined;
      return {type:"traffic-pi-mitigation",taskId:this.taskId,sourceDetectionId:task.sourceDetection?.detectionId,startedAt:task.startedAt,endedAt:task.endedAt,selectedId:task.selectedId,decision:task.decision,originalPlan:task.originalPlan,status:task.status,kind:task.kind,meteringEntries:task.meteringEntries,meteringStatus:task.meteringStatus,outcome:task.outcome,demandStatus:task.demandStatus,roadId:task.targetRoadId,context:task.context,evidence:task.evidence,candidates:task.candidates,comparison,message:task.message,simulationTime:(await this.raw("get_simulation_state") as {simulationTime:number}).simulationTime};
    } catch(error) {
      this.controller?.abort();
      if(this.cancelling) {await this.cancelling;throw error;}
      try {await this.rollback();mitigationStore.end(sessionId,this.taskId,signal.aborted?"cancelled":"failed",String(error));}
      catch(restoreError) {mitigationStore.end(sessionId,this.taskId,"failed",`${String(error)}；恢复失败：${String(restoreError)}，请手动核查仿真。`);}
      throw error;
    } finally {clearTimeout(timeout);signal.removeEventListener("abort",abort);this.running=false;}
  }
  private stopHeartbeat() {if(this.heartbeat)clearInterval(this.heartbeat);this.heartbeat=null;}
  private async rollback() {
    try {
      if(this.locked) {await this.raw("mitigation_cancel",{leaseId:this.taskId});this.locked=false;}
    } finally {this.stopHeartbeat();this.approval=null;}
  }
  async cancel(message="任务已取消，已恢复本轮开始状态。") {
    if(this.cancelling)return this.cancelling;
    this.controller?.abort(new Error(message));
    this.cancelling=(async()=>{try {await this.rollback();mitigationStore.restored(this.sessionId,this.taskId);mitigationStore.end(this.sessionId,this.taskId,"cancelled",message);}catch(error){mitigationStore.end(this.sessionId,this.taskId,"failed",`恢复失败：${String(error)}，请手动核查仿真。`);}})();
    try {await this.cancelling;} finally {this.cancelling=null;}
  }
}
