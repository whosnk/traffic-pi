"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

export type SelectedSimulationObject = { kind: "road"|"intersection"; id: number; name?: string; lengthMeters?: number; lanes?: number; intersections?: number[]; signalized?: boolean; roads?: {id:number;name:string}[]; metrics?: {queueVehicles:number;meanVehicleSpeedKph:number}[]; simulationTime: number };
type Origins = {totalPassages:number;windowStart:number;simulationTime:number;complete:boolean;truncated:boolean;countDefinition:string;sources:{roadId:number;direction:string;count:number;share:number;upstreamIntersectionId:number}[]};
export function SimulationObjectPanel({object,request,onClose,onSelect}:{object:SelectedSimulationObject;request:(action:string,params?:Record<string,unknown>,signal?:AbortSignal)=>Promise<unknown>;onClose:()=>void;onSelect:(kind:"road"|"intersection",id:number)=>void}) {
  const [host,setHost]=useState<HTMLElement|null>(null);
  const [windowSeconds,setWindowSeconds]=useState<number|null>(300);
  const [layer,setLayer]=useState(false);
  const [origins,setOrigins]=useState<Origins|null>(null);
  const [error,setError]=useState("");
  useEffect(()=>{setHost(document.getElementById("traffic-object-host"));},[]);
  useEffect(()=>{
    if(object.kind!=="intersection")return;
    let stopped=false;let timer:ReturnType<typeof setTimeout>;
    const controller=new AbortController();
    async function read(){
      if(!document.hidden)try {
        const value=await request(layer?"set_intersection_origin_visualization":"get_intersection_origins",{intersectionId:object.id,windowSeconds,...(layer?{enabled:true}:{})},controller.signal) as Origins;
        if(!stopped){setOrigins(value);setError("");}
      } catch(error){if(!stopped)setError(String(error));}
      if(!stopped)timer=setTimeout(()=>void read(),2000);
    }
    void read();
    return()=>{stopped=true;controller.abort();clearTimeout(timer);void request("set_intersection_origin_visualization",{enabled:false}).catch(()=>{});};
  },[object.kind,object.id,windowSeconds,layer,request]);
  if(!host)return null;
  return createPortal(<section className="traffic-object-panel" aria-label="仿真对象详情"><header><strong>{object.kind==="road"?object.name&&object.name!=="???"?object.name:"道路":"交叉口"} · {object.id}</strong><button type="button" onClick={onClose}>关闭详情</button></header>
    <p>采集时刻 {object.simulationTime.toFixed(1)} 秒 · 只读详情</p>
    {object.kind==="road"?<><p>长度 {object.lengthMeters?.toFixed(0)??"未提供"} 米 · {object.lanes??"未提供"} 车道</p><p>采集排队 {object.metrics?.[0]?.queueVehicles??"未提供"} 辆 · 历史行程平均车速 {object.metrics?.[0]?.meanVehicleSpeedKph?.toFixed(1)??"未提供"} km/h（非瞬时测速）</p><h3>关联交叉口</h3>{object.intersections?.map(id=><button type="button" key={id} onClick={()=>onSelect("intersection",id)}>查看交叉口 {id}</button>)}</>:<><p>{object.signalized?"信号控制路口":"非信号控制路口"}</p><h3>关联道路</h3>{object.roads?.map(r=><button type="button" key={r.id} onClick={()=>onSelect("road",r.id)}>{r.name!=="???"?r.name:"道路"}（{r.id}）</button>)}<h3>车辆来源</h3><div role="group" aria-label="来源统计窗口">{[300,900,null].map(value=><button key={String(value)} type="button" aria-pressed={windowSeconds===value} onClick={()=>setWindowSeconds(value)}>{value===null?"累计":`${value/60}分钟`}</button>)}</div><label><input type="checkbox" checked={layer} onChange={e=>setLayer(e.target.checked)}/>显示来源图层</label>{origins&&<><p>实际驶入 {origins.totalPassages} 辆次 · {origins.windowStart.toFixed(0)}—{origins.simulationTime.toFixed(0)} 秒</p><small>{origins.countDefinition}。{!origins.complete?"记录尚未覆盖完整窗口。":""}{origins.truncated?"部分历史已截断。":""}</small><ul>{origins.sources.map(s=><li key={`${s.roadId}:${s.direction}`}><button type="button" onClick={()=>onSelect("road",s.roadId)}>道路 {s.roadId} · {s.direction}</button>：{s.count} 辆次（{(s.share*100).toFixed(1)}%）</li>)}</ul>{!origins.sources.length&&<p>此统计窗口尚无实际驶入记录。</p>}</>}</>}
    {error&&<p role="alert">{error}</p>}
  </section>,host);
}
