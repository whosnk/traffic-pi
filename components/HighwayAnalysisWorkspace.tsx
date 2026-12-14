"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { HighwayCauseAnalysis, HighwayCongestionTracing, HighwayEventDetection, HighwayHome, type HighwayHomeProps } from "./HighwayAnalysisPages";
import styles from "./HighwayAnalysisWorkspace.module.css";

const pages = [
  { label: "主页", Content: HighwayHome },
  { label: "拥堵事件检测", Content: HighwayEventDetection },
  { label: "拥堵溯源分析", Content: HighwayCongestionTracing },
  { label: "拥堵成因分析", Content: HighwayCauseAnalysis },
];

const panels = {
  assistant: { button: "智能研判助手", title: "智能研判助手" },
  report: { button: "生成研判报告", title: "研判报告生成" },
};
type Panel = keyof typeof panels;

function HighwayActionPanel({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeButton.current?.focus(); }, [title]);

  return (
    <aside id={id} className={styles.drawer} role="dialog" aria-labelledby={`${id}-title`}>
      <header className={styles.drawerHeader}>
        <h3 id={`${id}-title`}>{title}</h3>
        <button ref={closeButton} type="button" onClick={onClose}>关闭</button>
      </header>
      <div className={styles.drawerBody} />
    </aside>
  );
}

export function HighwayAnalysisWorkspace({ notice, home }: { notice: ReactNode; home?: HighwayHomeProps }) {
  const [page, setPage] = useState(0);
  const [panel, setPanel] = useState<Panel | null>(null);
  const id = useId();
  const drawerId = `${id}-drawer`;
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const viewport = useRef<HTMLDivElement>(null);
  const panelTrigger = useRef<HTMLButtonElement | null>(null);
  const { Content } = pages[page];

  function selectPage(index: number) {
    setPage(index);
    viewport.current?.scrollTo({ top: 0 });
  }

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = pages.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = index === 0 ? last : index - 1; break;
      case "ArrowRight": next = index === last ? 0 : index + 1; break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      default: return;
    }
    event.preventDefault();
    selectPage(next);
    tabs.current[next]?.focus();
  }

  function closePanel() {
    setPanel(null);
    panelTrigger.current?.focus();
  }

  return (
    <section
      className={styles.workspace}
      aria-labelledby="highway-analysis-title"
      onKeyDown={event => {
        if (event.key !== "Escape" || !panel) return;
        event.stopPropagation();
        closePanel();
      }}
    >
      <div className={styles.content}>
        <header className={styles.header}>
          <h2 id="highway-analysis-title">高速公路拥堵研判智能体</h2>
          <div className={styles.actions}>
            {(["assistant", "report"] as const).map(action => (
              <button
                key={action}
                type="button"
                aria-haspopup="dialog"
                aria-expanded={panel === action}
                aria-controls={panel === action ? drawerId : undefined}
                onClick={event => {
                  panelTrigger.current = event.currentTarget;
                  setPanel(action);
                }}
              >
                {panels[action].button}
              </button>
            ))}
          </div>
        </header>
        <div className={styles.tabs} role="tablist" aria-label="高速公路业务导航">
          {pages.map(({ label }, index) => (
            <button
              key={label}
              ref={node => { tabs.current[index] = node; }}
              id={`${id}-tab-${index}`}
              type="button"
              role="tab"
              tabIndex={page === index ? 0 : -1}
              aria-selected={page === index}
              aria-controls={page === index ? `${id}-page` : undefined}
              onClick={() => selectPage(index)}
              onKeyDown={event => handleTabKey(event, index)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className={styles.pageFrame}>
          <div ref={viewport} className={styles.page} id={`${id}-page`} role="tabpanel" aria-labelledby={`${id}-tab-${page}`} tabIndex={0}>
            {Content === HighwayHome ? <Content {...home} /> : <Content />}
          </div>
          {panel && <HighwayActionPanel id={drawerId} title={panels[panel].title} onClose={closePanel} />}
        </div>
      </div>
      {notice}
    </section>
  );
}
