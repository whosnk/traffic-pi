"use client";

import { useEffect, useRef, useState } from "react";
import {
  Activity, ArrowRight, ArrowUp, ArrowUpRight, BookOpen, CarFront, ChevronDown, FileChartColumn, FlaskConical,
  GitCompareArrows, History, Layers, MapPin, Moon, Pi, Radar, Route, ScanSearch,
  Settings, SlidersHorizontal, Sun, X,
} from "lucide-react";
import { PORTAL_APPS, PORTAL_EXAMPLES, PORTAL_ROADMAP, PORTAL_SCENES, type PortalScene, type PortalTarget } from "@/lib/traffic-portal";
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

const groups = ["全部", ...new Set(PORTAL_APPS.map(item => item.group))];
const icons = {
  urban: Radar, cause: ScanSearch, signal: SlidersHorizontal, compare: GitCompareArrows,
  highway: CarFront, "smart-canvas": Layers, "activity-chain": Route, "sumo-lab": FlaskConical, "gis-reports": FileChartColumn,
};
const topics = { urban: [Activity, SlidersHorizontal, GitCompareArrows, FileChartColumn], highway: [Activity, Route] };

export function TrafficPortal({ canResumeSession, light, onResumeSession, onOpenHistory, onToggleTheme, onOpenSettings, onEnterTarget }: Props) {
  const [ready, setReady] = useState(false);
  const [scene, setScene] = useState<PortalScene>("urban");
  const [drafts, setDrafts] = useState({ urban: "", highway: "" });
  const [group, setGroup] = useState(groups[0]);
  const [active, setActive] = useState("首页");
  const prompt = useRef<HTMLTextAreaElement>(null);
  const roadmap = useRef<HTMLDialogElement>(null);
  const home = useRef<HTMLDivElement>(null);
  const apps = useRef<HTMLElement>(null);
  const examples = useRef<HTMLElement>(null);
  const current = PORTAL_SCENES[scene];
  const question = drafts[scene].trim();
  const themeLabel = light ? "切换到深色主题" : "切换到浅色主题";

  useEffect(() => { setReady(true); }, []);

  function setQuestion(value: string) {
    setDrafts(previous => ({ ...previous, [scene]: value }));
  }

  function navigate(section: string) {
    setActive(section);
    if (section === "首页") home.current?.scrollTo({ top: 0 });
    else (section === "智能应用" ? apps : examples).current?.scrollIntoView({ block: "start" });
  }

  return <div ref={home} className={styles.portal} data-light={light}
    onScroll={event => {
      const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
      const appsTop = apps.current?.getBoundingClientRect().top ?? 0;
      if (scrollTop < 2) setActive("首页");
      else if (scrollTop + clientHeight >= scrollHeight - 1) {
        if (appsTop < 0 || active !== "智能应用") setActive("推演示例");
      } else setActive(appsTop < clientHeight / 3 ? "智能应用" : "首页");
    }}>
    <header className={styles.header}>
      <div className={styles.bar}>
        <button className={styles.brand} onClick={() => navigate("首页")} aria-label="Traffic Pi 首页">
          <Pi size={30} strokeWidth={3} />Traffic Pi
        </button>
        <nav className={styles.nav} aria-label="首页导航">
          {["首页", "智能应用", "推演示例"].map(item => <button key={item} aria-current={active === item ? "location" : undefined}
            onClick={() => navigate(item)}>{item}</button>)}
          <button aria-haspopup="dialog" onClick={() => roadmap.current?.showModal()}>研发路线</button>
        </nav>
        <div className={styles.utilities}>
          <button title="历史会话" aria-label="历史会话" onClick={onOpenHistory}><History /><span>历史会话</span></button>
          <button title={themeLabel} aria-label={themeLabel} onClick={onToggleTheme}>{light ? <Moon /> : <Sun />}</button>
          <button title="设置" aria-label="设置" onClick={onOpenSettings}><Settings /></button>
          <button className={styles.enter} onClick={canResumeSession ? onResumeSession : () => onEnterTarget(current.target)}>
            {canResumeSession ? "继续上次会话" : "进入工作台"}<ArrowUpRight />
          </button>
        </div>
      </div>
    </header>

    <main>
      <section className={styles.hero} aria-labelledby="portal-title">
        <h1 id="portal-title">Traffic <span>Pi</span></h1>
        <p>城市交通智能推演与决策平台</p>
        <form className={styles.composer} onSubmit={event => {
          event.preventDefault();
          if (question) onEnterTarget({ ...current.target, prefillPrompt: question });
        }}>
          <textarea ref={prompt} disabled={!ready} rows={2} aria-label="交通问题" value={drafts[scene]} onChange={event => setQuestion(event.target.value)}
            placeholder={scene === "urban" ? "今天，你想解决什么交通问题？" : "想观察哪一段高速车流？"}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }} />
          <div className={styles.controls}>
            <label className={styles.scene}><MapPin size={16} />
              <select value={scene} disabled={!ready} aria-label="推演场景" onChange={event => setScene(event.target.value as PortalScene)}>
                {Object.entries(PORTAL_SCENES).map(([key, item]) => <option key={key} value={key}>{item.title}</option>)}
              </select><ChevronDown size={15} />
            </label>
            <button className={styles.submit} type="submit" disabled={!question} title="带着问题进入工作台" aria-label="带着问题进入工作台"><ArrowUp size={21} strokeWidth={2.4} /></button>
          </div>
        </form>
        <div className={styles.quick}>
          {current.suggestions.map(([label, text], index) => {
            const Icon = topics[scene][index];
            return <button key={label} title={text} onClick={() => { setQuestion(text); prompt.current?.focus(); }}><Icon size={15} />{label}</button>;
          })}
        </div>
        <div className={styles.mapKey}>
          渝中路网示意 · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
        </div>
      </section>

      <div className={styles.content}>
        <section ref={apps} aria-labelledby="portal-apps">
          <div className={styles.sectionBar}>
            <h2 id="portal-apps">智能应用</h2>
            <div className={styles.filters} role="group" aria-label="应用类别">{groups.map(item =>
              <button key={item} aria-pressed={item === group} onClick={() => setGroup(item)}>{item}</button>)}
            </div>
          </div>
          <div className={styles.grid}>
            {PORTAL_APPS.filter(item => group === "全部" || item.group === group).map(item => {
              const Icon = icons[item.id];
              return <button key={item.id} className={styles.app} onClick={() => onEnterTarget(item.target)}
                title={"prefillPrompt" in item.target ? item.target.prefillPrompt.replace(/^\S+ /, "") : item.title}>
                <span className={styles.cover} style={{ backgroundImage: `url(/traffic-portal/${item.id}.webp)` }} />
                <span className={styles.caption}><Icon size={19} /><strong>{item.title}</strong><ArrowUpRight size={17} /></span>
                <span className={styles.detail}>{item.detail}</span>
              </button>;
            })}
          </div>
        </section>

        <section ref={examples} aria-labelledby="portal-examples">
          <div className={styles.sectionBar}><h2 id="portal-examples">推演示例</h2></div>
          <div className={styles.examples}>
            {PORTAL_EXAMPLES.map(item => <button key={item.title} onClick={() => onEnterTarget({ ...PORTAL_SCENES[item.scene].target, prefillPrompt: item.prompt })}>
              <span><BookOpen size={15} />{PORTAL_SCENES[item.scene].title}</span>
              <strong>{item.title}</strong><ArrowRight size={18} />
            </button>)}
          </div>
        </section>
        <footer className={styles.footer}>
          <span>Traffic Pi</span>
          <button onClick={onOpenHistory}><History size={16} />历史会话</button>
          <button onClick={() => roadmap.current?.showModal()} aria-haspopup="dialog">研发路线<ArrowUpRight size={16} /></button>
        </footer>
      </div>
    </main>
    <dialog ref={roadmap} className={styles.roadmap} aria-labelledby="portal-roadmap" onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
      <div className={styles.sectionBar}>
        <h2 id="portal-roadmap">研发路线 · 规划中</h2>
        <form method="dialog"><button type="submit" aria-label="关闭路线图" title="关闭"><X size={18} /></button></form>
      </div>
      <ul className={styles.roadmapList}>{PORTAL_ROADMAP.map(agent => <li key={agent.title}>
        <h3>{agent.title}</h3>
        <p>{agent.description}</p>
        <ul className={styles.tags} aria-label="能力标签">{agent.tags.map(tag => <li key={tag}>{tag}</li>)}</ul>
      </li>)}</ul>
    </dialog>
  </div>;
}
