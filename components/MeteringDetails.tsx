import type { MeteringStatus, TrialComparison } from "@/lib/mitigation";

export function MeteringDetails({status,error,comparison}:{status?:MeteringStatus|null;error?:string;comparison?:TrialComparison}) {
  return <section aria-label="入口控流状态与代价">
    <h3>入口控流 · 真实计量放行</h3>
    <p>占用口径为车道已占用及预留长度／可用长度。80%／60%是本版仿真保护默认值。</p>
    {error ? <p role="alert">{error}</p> : status ? <>
      <p role="status">{status.state} · 实际放行 {status.admittedVehicles} 辆 · 豁免 {status.exemptVehicles} 辆 · 上游排队 {status.upstreamQueue} 辆</p>
      <p>引擎读数：距下一次允许尝试 {status.remainingSeconds.toFixed(1)} 秒 · 仿真时刻 {status.simulationTime.toFixed(1)} 秒。允许尝试仍须满足原有信号、冲突和下游空间条件。</p>
      <p>受控车道占用 {status.occupancy.map(v=>`${(v*100).toFixed(0)}%`).join(" / ")} · 保护 {status.protection?"开启":"关闭"} · {status.protectionCount} 次／{status.protectionSeconds.toFixed(1)} 秒</p><small>{status.protectionReason}</small>
    </> : <p>尚未启用控流，预览不改变通行条件。</p>}
    {comparison && <><h3>放行与保护代价</h3><table><thead><tr><th>指标</th><th>原规则</th><th>入口控流</th></tr></thead><tbody>{([
      ["admittedVehicles","实际放行（辆）"],["exemptVehicles","豁免放行（辆）"],["upstreamQueue","入口结束排队（辆）"],["protectionCount","保护触发（次）"],["protectionSeconds","保护时长（秒）"],
    ] as const).map(([key,label])=><tr key={key}><td>{label}</td>{[comparison.baselineSamples,comparison.candidateSamples].map((samples,index)=><td key={index}>{samples.at(-1)?.metering?.[key].toFixed(1)??"未提供"}</td>)}</tr>)}</tbody></table>
      <h3>本轮观察区域合计</h3><p>道路方向与下表一致，各道路只计一次；不代表全路网。</p>
      <table><thead><tr><th>指标</th><th>原规则</th><th>入口控流</th></tr></thead><tbody>{([["waitingVehicleSeconds","等待（车辆秒）"],["passedVehicles","道路通过计数合计（辆次）"],["endQueue","结束排队（辆）"]] as const).map(([key,label])=><tr key={key}><td>{label}</td>{[comparison.baseline,comparison.candidate].map((roads,index)=><td key={index}>{roads.reduce((sum,r)=>sum+r[key],0).toFixed(1)}</td>)}</tr>)}</tbody></table><small>道路通过合计为辆次，同一车辆可能经过多条道路；上游增加的等待和其他方向恶化一并保留。</small>
    </>}
  </section>;
}
