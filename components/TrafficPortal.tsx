"use client";

import { useEffect, useRef, useState } from "react";
import { CAPABILITY_CARDS, HERO_AGENT_CARDS, PORTAL_METRICS, type PortalTarget } from "@/lib/traffic-portal";
import styles from "./TrafficPortal.module.css";

type Props = {
  canResumeSession: boolean;
  light: boolean;
  onResumeSession: () => void;
  onOpenHistory: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onEnterTarget: (target: PortalTarget) => void;
};

const specs = [
  ["引擎", "SUMO libsumo"],
  ["场景", "重庆渝中 · 典型高速"],
  ["技能", "5 项交通技能"],
  ["校验", "Krauss × IDM"],
] as const;

const capabilityPaths = {
  canvas: "m2 5.5 6-3 6 3-6 3-6-3ZM2 8.5l6 3 6-3M2 11.5l6 3 6-3",
  experiment: "M5 2h6M6 2v4l-4 6.5a1 1 0 0 0 .85 1.5h10.3a1 1 0 0 0 .85-1.5L10 6V2M4 10h8",
  gis: "m2 4 4-2 4 2 4-2v10l-4 2-4-2-4 2V4ZM6 2v10m4-8v10",
  roadmap: "M3 3h3v3H3zM10 10h3v3h-3zM4.5 6v5.5H10M6 4.5h7",
};

function AgentSchematic({ kind }: { kind: typeof HERO_AGENT_CARDS[number]["icon"] }) {
  return <svg className={styles.schematic} viewBox="0 0 216 120" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
    {kind === "urban" ? <>
      <path className={styles.guide} d="M43 31V17h39m60 0h33v14m0 58v14h-33m-60 0H43V89" strokeDasharray="3 3" />
      <text x="64" y="13" textAnchor="middle">2-HOP</text>
      <path d="M8 42h71q11 0 11-11V5m44 0v26q0 11 11 11h63M8 78h71q11 0 11 11v26m44 0V89q0-11 11-11h63" />
      <path className={styles.guide} d="M97 5v29m30-29v29M97 86v29m30-29v29M8 48h73M8 72h73m62-24h65m-65 24h65" />
      <path d="M8 60h68m72 0h60M112 5v27m0 56v27" strokeDasharray="6 4" />
      <path d="M101 35v5m5-5v5m6-5v5m6-5v5m5-5v5m-22 40v5m5-5v5m6-5v5m6-5v5m5-5v5M83 51h6m-6 5h6m-6 5h6m-6 5h6m-6 5h6m46-20h6m-6 5h6m-6 5h6m-6 5h6m-6 5h6" />
      <path className={styles.signalGo} d="M79 62v9" strokeWidth="2" />
      <path className={styles.signalStop} d="M114 29h10" strokeWidth="2" />
    </> : <>
      <path className={styles.guide} d="M8 35h200M8 102h48m77 0h75M28 31v8m42-8v8m42-8v8m42-8v8m42-8v8" />
      <path d="M8 46h200M8 66h200M8 71h200M8 91h107m93 0h-57c-34 0-42 11-67 23m-12 0c22-11 37-31 73-30" />
      <path className={styles.guide} d="M8 68.5h200M101 98.5c-9 7-17 11-24 16M151 95h57" />
      <path d="M8 53h200M8 59h200M8 78h200M8 84h91m46 0h63" strokeDasharray="6 5" />
      <path className={styles.signalGo} d="M67 50H54m4-2-4 2 4 2m95 29h13m-4-2 4 2-4 2" />
      <path d="M28 43v7m0 37v7m168-51v7m0 37v7" />
      <text x="8" y="24">3 + 3 LANES</text>
      <text x="8" y="115">MERGE</text>
    </>}
  </svg>;
}

export function TrafficPortal({ canResumeSession, light, onResumeSession, onOpenHistory, onToggleTheme, onOpenSettings, onEnterTarget }: Props) {
  const [roadmap, setRoadmap] = useState<Extract<typeof CAPABILITY_CARDS[number], { status: "planned" }> | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (roadmap && !dialog.current?.open) dialog.current?.showModal();
  }, [roadmap]);

  return <div className={styles.portal} data-light={light}>
    <header className={styles.header}>
      <div className={styles.topBar}>
        <div className={styles.brand}><span aria-hidden="true">TP</span>Traffic Pi</div>
        <nav className={styles.utilities} aria-label="平台工具">
          {canResumeSession && <button type="button" className={styles.outline} onClick={onResumeSession}>继续上次会话</button>}
          <button type="button" onClick={onOpenHistory}>历史会话</button>
          <button type="button" onClick={onToggleTheme} aria-label={light ? "切换到深色主题" : "切换到浅色主题"}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
              {light ? <path d="M13.9 9.55A6 6 0 0 1 6.45 2.1a6 6 0 1 0 7.45 7.45Z" /> : <>
                <circle cx="8" cy="8" r="3" /><path d="M8 1v1m0 12v1M1 8h1m12 0h1M3 3l.75.75m8.5 8.5L13 13M3 13l.75-.75m8.5-8.5L13 3" />
              </>}
            </svg>
            {light ? "深色" : "浅色"}
          </button>
          <button type="button" onClick={onOpenSettings}>设置</button>
        </nav>
      </div>
    </header>

    <main className={styles.content}>
      <section className={styles.hero} aria-labelledby="portal-title">
        <div>
          <h1 id="portal-title">交通推演与治理工作台</h1>
          <p>选择下方推演智能体或专题工作台，直接进入路网仿真、拥堵溯源与方案验证。</p>
        </div>
        <dl className={styles.specs} aria-label="平台规格">{specs.map(([label, value], index) => <div key={label} title={PORTAL_METRICS[index]}>
          <dt>{label}</dt><dd>{value}</dd>
        </div>)}</dl>
      </section>

      <section aria-labelledby="portal-core">
        <h2 id="portal-core" className={styles.sectionTitle}><span aria-hidden="true">01</span>核心推演智能体</h2>
        <div className={styles.agents}>
          {HERO_AGENT_CARDS.map((card, index) => <article key={card.id} className={styles.agent}>
            <div className={styles.cardHeader}>
              <span className={styles.domain}><span aria-hidden="true">0{index + 1} / </span>{card.domain}</span>
              <span className={styles.status} data-status={card.status}>{card.statusLabel}</span>
            </div>
            <div className={styles.agentBody}>
              <div>
                <h3>{card.title}</h3>
                <p>{card.tagline}</p>
              </div>
              <AgentSchematic kind={card.icon} />
            </div>
            <ul className={styles.highlights}>{card.highlights.map(highlight => <li key={highlight}>{highlight}</li>)}</ul>
            <div className={styles.actions}>
              <button type="button" className={styles.primary} onClick={() => onEnterTarget(card.primaryAction.target)}>{card.primaryAction.label} <span aria-hidden="true">→</span></button>
              <button type="button" className={styles.outline} onClick={() => onEnterTarget(card.quickAction.target)}>{card.quickAction.label}</button>
            </div>
          </article>)}
        </div>
      </section>

      <section aria-labelledby="portal-capabilities">
        <h2 id="portal-capabilities" className={styles.sectionTitle}><span aria-hidden="true">02</span>专题工作台与扩展模块</h2>
        <div className={styles.capabilities}>
          {CAPABILITY_CARDS.map(card => <button key={card.id} type="button" className={styles.capability}
            aria-haspopup={card.status === "planned" ? "dialog" : undefined}
            onClick={() => card.status === "planned" ? setRoadmap(card) : onEnterTarget(card.target)}>
            <span className={styles.capHeader}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={capabilityPaths[card.icon]} />
              </svg>
              <span className={styles.status} data-status={card.status}>{card.statusLabel}</span>
              <span className={styles.arrow} aria-hidden="true">→</span>
            </span>
            <strong>{card.title}</strong>
            <span className={styles.summary}>{card.summary}</span>
          </button>)}
        </div>
      </section>
    </main>

    {roadmap && <dialog ref={dialog} className={styles.roadmap} aria-labelledby="portal-roadmap" onClose={() => setRoadmap(null)}
      onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
      <div className={styles.cardHeader}>
        <span className={styles.domain}>平台路线图</span>
        <form method="dialog"><button className={styles.outline} type="submit" aria-label="关闭路线图">关闭</button></form>
      </div>
      <h2 id="portal-roadmap">{roadmap.title}</h2>
      <p>计划中的智能体将复用 SUMO 仿真底座，并通过技能和 MCP 接入领域流程与数据。</p>
      <ul className={styles.roadmapList}>{roadmap.roadmap.map(agent => <li key={agent.title}>
        <h3>{agent.title}</h3>
        <p>{agent.description}</p>
        <ul className={styles.tags} aria-label="能力标签">{agent.tags.map(tag => <li key={tag}>{tag}</li>)}</ul>
      </li>)}</ul>
    </dialog>}
  </div>;
}
