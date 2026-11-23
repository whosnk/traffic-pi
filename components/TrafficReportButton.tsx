"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { congestionStore } from "@/lib/congestion-store";
import { mitigationStore } from "@/lib/mitigation-store";
import { trafficResultStore } from "@/lib/traffic-results";
import { createTrafficReport, trafficReportText, type TrafficReport } from "@/lib/traffic-report";
import type { TrafficScenario } from "@/lib/traffic-scenarios";
import { loadGovernanceReports, saveGovernanceReport, useGovernanceReports } from "@/lib/governance-reports";
import styles from "./TrafficReportButton.module.css";

export function TrafficReportButton({ sessionId, scenario, runId, active }: { sessionId: string | null; scenario: TrafficScenario; runId: string; active: boolean }) {
  const [opened, setOpened] = useState(false);
  const [report, setReport] = useState<TrafficReport | null>(null);
  const [notice, setNotice] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [tab,setTab] = useState<"analysis"|"completed">("analysis");
  const [historyError,setHistoryError]=useState("");
  const completed=useGovernanceReports(sessionId);
  const newest=completed[0];
  useEffect(()=>{setHistoryError("");if(sessionId)void loadGovernanceReports(sessionId).catch(error=>setHistoryError(String(error)));},[sessionId]);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!opened || !active) return;
    const element = dialog.current!;
    const previous = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => { element.close(); previous?.focus(); };
  }, [opened, active]);
  const generate = () => {
    setNotice("");
    setReport(createTrafficReport({ sessionId, scenarioId: scenario.id, scenarioName: scenario.name, runId, results: trafficResultStore.get(sessionId).results, detection: congestionStore.get(sessionId), mitigation: mitigationStore.get(sessionId) }));
    setOpened(true);
    setTab("analysis");
  };
  const download = async () => {
    if (!report) return;
    setNotice(""); setDownloading(true);
    try {
      const { trafficReportDocx } = await import("@/lib/traffic-report-docx");
      const bytes = await trafficReportDocx(report);
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
      const link = document.createElement("a");
      link.href = url; link.download = `${report.title}-${report.generatedAt.slice(0, 10)}-${report.runId.slice(0, 8)}.docx`;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setNotice("Word 文件已生成。");
    } catch (error) { setNotice(`Word 下载失败，请重试：${error instanceof Error ? error.message : String(error)}`); }
    finally { setDownloading(false); }
  };
  return <>
    <div className={styles.entry}><button type="button" className={styles.generate} onClick={()=>{if(newest){setReport(newest.report);setTab("completed");setOpened(true);}else generate();}} aria-haspopup="dialog"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M8 12h8M8 16h8"/></svg>{newest?"查看治理总报告":"生成分析报告"}</button><small role="status">{newest ? newest.status==="saved"?newest.report.outcome==="advice_only"?"诊断与建议报告已保存 · 未执行验证":"治理总报告已生成 · 已保存":newest.status==="saving"?"报告已形成 · 正在保存":"报告保存失败，可重试" : historyError?"历史报告读取失败，请打开重试":"汇总检测、治理与对比结果"}</small></div>
    {opened && active && createPortal(<dialog ref={dialog} className={styles.dialog} aria-labelledby="traffic-report-title" onCancel={() => setOpened(false)} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpened(false); } }}>
      <div className={styles.layout}>
        <header className={styles.header}><div><small>TRAFFIC PI · {tab==="completed"?"已完成报告":"当前分析"}</small><h2 id="traffic-report-title">交通分析报告</h2></div><button type="button" onClick={() => setOpened(false)} aria-label="关闭报告预览">×</button></header>
        <nav className={styles.tabs} aria-label="报告类型"><button type="button" aria-pressed={tab==="analysis"} onClick={generate}>当前分析</button><button type="button" aria-pressed={tab==="completed"} onClick={()=>{setTab("completed");setReport(newest?.report??null);}}>已完成报告 · {completed.length}</button></nav>
        <div className={styles.body}>
          {historyError&&<p role="alert">历史报告读取失败：{historyError}<button type="button" onClick={()=>{if(sessionId)void loadGovernanceReports(sessionId).then(()=>setHistoryError("")).catch(error=>setHistoryError(String(error)));}}>重试读取</button></p>}
          {tab==="completed" && <section aria-label="已完成报告"><p>历史报告仅供查看和导出，不控制当前地图。</p>{completed.map(item=><div key={item.report.taskId} className={styles.history}><button type="button" onClick={()=>setReport(item.report)}>{item.report.title} · {new Date(item.report.generatedAt).toLocaleString()} · 批次 {item.report.runId.slice(0,8)}</button><small>{item.status==="saved"?"已保存":item.status==="saving"?"正在保存":item.error}</small>{item.status==="failed" && <button type="button" onClick={()=>void saveGovernanceReport(item.report)}>重试保存</button>}</div>)}</section>}
          {report ? <article className={styles.paper}><h1>{report.title}</h1><p className={styles.meta}>{report.scenarioId} · 批次 {report.runId.slice(0,8)}<br/>生成后为独立快照，不影响正在运行的仿真</p>{report.sections.map((section, index) => <section key={section.title} className={index === 0 ? styles.summary : undefined}><h2>{index + 1}. {section.title}</h2>{section.paragraphs.map((paragraph, i) => <p key={i}>{paragraph}</p>)}{section.tables?.map((table, i) => <div key={i} className={styles.tableScroll} tabIndex={0} role="region" aria-label={`${section.title}数据表 ${i + 1}`}><table><thead><tr>{table.headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead><tbody>{table.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}>{cell}</td>)}</tr>)}</tbody></table></div>)}</section>)}</article> : <div className={styles.empty}><h3>{tab==="completed"?"暂无已完成治理报告":"先完成一次拥堵检测，即可生成报告"}</h3><p>{tab==="completed"?"用户确认保留或恢复后自动形成总报告；没有合法措施时形成诊断与建议报告。":"在对话中输入“检测当前拥堵点”，或从交通技能中开始分析。"}</p></div>}
        </div>
        <footer className={styles.footer}><span role="status">{notice || (report ? "按已有结构化结果整理 · 缺失环节如实说明" : "尚无本轮成功检测结果")}</span><div><button type="button" disabled={!report || downloading} onClick={async () => { if (!report) return; try { await navigator.clipboard.writeText(trafficReportText(report)); setNotice("报告正文已复制。"); } catch { setNotice("复制失败，请允许剪贴板访问后重试；也可下载 Word。"); } }}>复制正文</button><button type="button" className={styles.download} disabled={!report || downloading} onClick={() => void download()}>{downloading ? "正在生成 Word…" : "下载 Word"}</button></div></footer>
      </div>
    </dialog>, document.body)}
  </>;
}
