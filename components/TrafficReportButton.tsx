"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { congestionStore } from "@/lib/congestion-store";
import { mitigationStore } from "@/lib/mitigation-store";
import { trafficResultStore } from "@/lib/traffic-results";
import { createTrafficReport, trafficReportText, type TrafficReport } from "@/lib/traffic-report";
import type { TrafficScenario } from "@/lib/traffic-scenarios";
import styles from "./TrafficReportButton.module.css";

export function TrafficReportButton({ sessionId, scenario, runId, active }: { sessionId: string | null; scenario: TrafficScenario; runId: string; active: boolean }) {
  const [opened, setOpened] = useState(false);
  const [report, setReport] = useState<TrafficReport | null>(null);
  const [notice, setNotice] = useState("");
  const [downloading, setDownloading] = useState(false);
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
    <div className={styles.entry}><button type="button" className={styles.generate} onClick={generate} aria-haspopup="dialog"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M8 12h8M8 16h8"/></svg>生成分析报告</button><small>汇总检测、治理与对比结果</small></div>
    {opened && active && createPortal(<dialog ref={dialog} className={styles.dialog} aria-labelledby="traffic-report-title" onCancel={() => setOpened(false)} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpened(false); } }}>
      <div className={styles.layout}>
        <header className={styles.header}><div><small>TRAFFIC PI · 当前轮次报告</small><h2 id="traffic-report-title">交通分析报告</h2></div><button type="button" onClick={() => setOpened(false)} aria-label="关闭报告预览">×</button></header>
        <div className={styles.body}>
          {report ? <article className={styles.paper}><h1>{report.title}</h1><p className={styles.meta}>当前场景 · 当前批次 · 最近一轮分析<br/>生成后为独立快照，不影响正在运行的仿真</p>{report.sections.map((section, index) => <section key={section.title} className={index === 0 ? styles.summary : undefined}><h2>{index + 1}. {section.title}</h2>{section.paragraphs.map((paragraph, i) => <p key={i}>{paragraph}</p>)}{section.tables?.map((table, i) => <div key={i} className={styles.tableScroll} tabIndex={0} role="region" aria-label={`${section.title}数据表 ${i + 1}`}><table><thead><tr>{table.headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead><tbody>{table.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}>{cell}</td>)}</tr>)}</tbody></table></div>)}</section>)}</article> : <div className={styles.empty}><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M6 3h9l4 4v14H5V3h1M8 11h8M8 15h6"/></svg><h3>先完成一次拥堵检测，即可生成报告</h3><p>报告会整理当前会话、当前场景和本次运行批次的最近检测，以及明确关联的治理记录。</p><p>{scenario.category === "highway" ? "当前高速场景提供车辆运行演示，尚无可用于本报告的城市拥堵检测。请切换城市交通并开展检测。" : "关闭预览，在对话中输入“检测当前拥堵点”，或从交通技能中开始分析。已有其他场景或旧批次结果不会混入本报告。"}</p><small>无需完成全部治理流程；检测完成后即可生成现状报告。</small></div>}
        </div>
        <footer className={styles.footer}><span role="status">{notice || (report ? "按已有结构化结果整理 · 缺失环节如实说明" : "尚无本轮成功检测结果")}</span><div><button type="button" disabled={!report || downloading} onClick={async () => { if (!report) return; try { await navigator.clipboard.writeText(trafficReportText(report)); setNotice("报告正文已复制。"); } catch { setNotice("复制失败，请允许剪贴板访问后重试；也可下载 Word。"); } }}>复制正文</button><button type="button" className={styles.download} disabled={!report || downloading} onClick={() => void download()}>{downloading ? "正在生成 Word…" : "下载 Word"}</button></div></footer>
      </div>
    </dialog>, document.body)}
  </>;
}
