"use client";

import { useRef, useState } from "react";
import {
  ArrowRight,
  FileBarChart2,
  GitCompareArrows,
  Layers,
  Map as MapIcon,
  Radar,
  Send,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { countPromptSlots, parsePromptSegments } from "@/lib/activity-chain-workbench";
import {
  SIMULATION_CATEGORIES,
  SIMULATION_SCENES,
  SIMULATION_SKILLS,
  SIMULATION_TAGS,
  filterSimulationSkills,
  type SimulationFilter,
  type SimulationSceneKey,
  type SimulationSkill,
} from "@/lib/simulation-workbench";
import styles from "./ActivityChainWorkbench.module.css";

const SKILL_ICONS: Record<string, typeof Radar> = {
  "sim-congestion-detect": Radar,
  "sim-sumo-mitigation": GitCompareArrows,
  "sim-signal-opt": SlidersHorizontal,
  "sim-compare-report": FileBarChart2,
};

function HighlightedPrompt({ text }: { text: string }) {
  const segments = parsePromptSegments(text);
  return (
    <>
      {segments.map((segment, index) =>
        segment.isSlot ? (
          <span key={index} className={styles.slot}>
            {segment.text}
          </span>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export function SimulationWorkbench({
  scene,
  onSceneChange,
  onEnterConversation,
  onOpenCanvas,
}: {
  scene: SimulationSceneKey;
  onSceneChange: (scene: SimulationSceneKey) => void;
  onEnterConversation: (prompt: string, scenarioId: string) => void;
  onOpenCanvas: () => void;
}) {
  const [category, setCategory] = useState<SimulationFilter>("全部技能");
  const [activeSkill, setActiveSkill] = useState<SimulationSkill>(SIMULATION_SKILLS[0]);
  const [draft, setDraft] = useState<string>(SIMULATION_SKILLS[0].prompts[0]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);

  const visibleSkills = filterSimulationSkills(category, scene);
  const totalPrompts = visibleSkills.reduce((sum, item) => sum + item.prompts.length, 0);
  const remainingSlots = countPromptSlots(draft);
  const canSubmit = draft.trim().length > 0;
  const activeSceneMeta = SIMULATION_SCENES[scene];

  function selectPrompt(skill: SimulationSkill, prompt: string) {
    setActiveSkill(skill);
    setDraft(prompt);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const firstSlot = prompt.indexOf("【");
      if (firstSlot >= 0) {
        const endSlot = prompt.indexOf("】", firstSlot);
        if (endSlot > firstSlot) {
          el.setSelectionRange(firstSlot, endSlot + 1);
          return;
        }
      }
      el.setSelectionRange(prompt.length, prompt.length);
    });
  }

  function submit() {
    const trimmed = draft.trim();
    if (!trimmed) return;
    const withSkill = trimmed.startsWith("/skill:")
      ? trimmed
      : `${activeSkill.skillPrefix} ${trimmed}`;
    onEnterConversation(withSkill, activeSceneMeta.scenarioId);
  }

  return (
    <div className={styles.workbench} aria-label="城市仿真专题工作台">
      <div className={styles.inner}>
        <section className={styles.hero} aria-labelledby="simulation-workbench-title">
          <div className={styles.heroCopy}>
            <div className={styles.eyebrow}>
              <Layers size={14} aria-hidden="true" />
              <span>专题工作台 · 城市仿真与治理</span>
            </div>
            <h1 id="simulation-workbench-title">城市仿真工作台</h1>
            <p>
              当前场景：{activeSceneMeta.label}（{activeSceneMeta.subtitle}）。以问题驱动仿真，覆盖拥堵体检 →
              SUMO 2跳归因溯源 → 信控与入口控流 → 同起点对照验证，仿真画布按需展开不占视野。
            </p>
            <div className={styles.tags}>
              {SIMULATION_TAGS.map((tag) => (
                <span key={tag} className={styles.tag}>
                  {tag}
                </span>
              ))}
            </div>
          </div>

          <div className={styles.heroRightCol}>
            <div className={styles.sceneActionBar}>
              <div role="tablist" aria-label="仿真场景切换" className={styles.sceneSwitch}>
                {(["urban", "highway"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    onClick={() => {
                      onSceneChange(key);
                      setCategory("全部技能");
                    }}
                    className={styles.sceneTab}
                    aria-selected={scene === key}
                  >
                    {key === "urban" ? "重庆渝中半岛" : "新联高速"}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={styles.directCanvasBtn}
                onClick={onOpenCanvas}
              >
                <MapIcon size={14} aria-hidden="true" />
                <span>直达仿真画布</span>
              </button>
            </div>
            <div className={styles.heroVisual} aria-hidden="true">
              <svg viewBox="0 0 220 92" fill="none">
                <path d="M14 26 H206 M14 66 H206 M66 8 V84 M154 8 V84" stroke="currentColor" strokeOpacity="0.18" strokeWidth="6" strokeLinecap="round" />
                <path d="M14 26 H154 V66 H206" stroke="currentColor" strokeWidth="2.4" strokeDasharray="5 5" strokeLinecap="round" />
                <circle cx="66" cy="26" r="5.5" fill="currentColor" />
                <circle cx="154" cy="26" r="6.5" fill="#ef4444" fillOpacity="0.88" />
                <circle cx="154" cy="66" r="5.5" fill="#10b981" fillOpacity="0.88" />
              </svg>
            </div>
          </div>
        </section>

        <div className={styles.columns}>
          <section className={styles.skillsPanel} aria-label="仿真技能与预置问题">
            <header className={styles.panelHeader}>
              <div>
                <h2>技能与预置问题</h2>
                <p>点击示例问题填入右侧，蓝色文字为可修改参数槽，编辑后点击「进入对话」。</p>
              </div>
              <span className={styles.countMeta}>
                {visibleSkills.length} 项技能 · {totalPrompts} 个问题
              </span>
            </header>

            <div className={styles.filters} role="tablist" aria-label="仿真技能分类">
              {SIMULATION_CATEGORIES.map((item) => (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={category === item}
                  className={styles.filterBtn}
                  onClick={() => setCategory(item)}
                >
                  {item}
                </button>
              ))}
            </div>

            <div className={styles.skillGrid}>
              {visibleSkills.map((skill) => {
                const Icon = SKILL_ICONS[skill.id] ?? Radar;
                const isSelected = activeSkill.id === skill.id;
                return (
                  <article
                    key={skill.id}
                    className={styles.skillCard}
                    data-active={isSelected}
                  >
                    <div className={styles.skillTop}>
                      <span className={styles.skillIcon} data-category={skill.category} aria-hidden="true">
                        <Icon size={16} />
                      </span>
                      <div className={styles.skillMeta}>
                        <div className={styles.skillTitleRow}>
                          <strong>{skill.name}</strong>
                          <span className={styles.skillBadge} data-category={skill.category}>
                            {skill.badge}
                          </span>
                        </div>
                        <p>{skill.description}</p>
                        <code className={styles.skillId}>{skill.skillPrefix}</code>
                      </div>
                    </div>

                    <div className={styles.promptList}>
                      {skill.prompts.map((prompt, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className={styles.promptItem}
                          data-selected={draft === prompt}
                          onClick={() => selectPrompt(skill, prompt)}
                        >
                          <span className={styles.promptText}>
                            <HighlightedPrompt text={prompt} />
                          </span>
                          <ArrowRight size={14} className={styles.promptArrow} aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <aside className={styles.editorPanel} aria-label="仿真问题编辑区">
            <header className={styles.editorHeader}>
              <div className={styles.editorTitle}>
                <Sparkles size={15} aria-hidden="true" />
                <div>
                  <strong>仿真助手</strong>
                  <span>{activeSceneMeta.label} · 问题编辑区</span>
                </div>
              </div>
              <span className={styles.modeChip}>引擎就绪</span>
            </header>

            <p className={styles.editorLead}>
              从一个交通问题开始。想查哪里堵、为什么堵、改配时或控流有没有效，确认后进入对话执行分析。
            </p>

            <div className={styles.editorBox}>
              <div ref={mirrorRef} className={styles.queryMirror} aria-hidden="true">
                {draft ? (
                  <>
                    <HighlightedPrompt text={draft} />
                    {draft.endsWith("\n") ? " " : ""}
                  </>
                ) : (
                  <span className={styles.placeholder}>
                    点击左侧预置问题，或直接输入你的拥堵检测 / 信控优化 / SUMO 仿真需求…
                  </span>
                )}
              </div>
              <textarea
                ref={textareaRef}
                className={styles.textarea}
                aria-label="编辑仿真问题"
                value={draft}
                rows={7}
                onChange={(event) => setDraft(event.target.value)}
                onScroll={(event) => {
                  if (mirrorRef.current) {
                    mirrorRef.current.scrollTop = event.currentTarget.scrollTop;
                  }
                }}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                    event.preventDefault();
                    submit();
                  }
                }}
              />
            </div>

            <div className={styles.editorHintRow}>
              <span>
                蓝色文字为可修改待填项
                {remainingSlots > 0 ? `（当前含 ${remainingSlots} 处）` : "（已全部自定义）"}
              </span>
              {draft && (
                <button type="button" className={styles.clearBtn} onClick={() => setDraft("")}>
                  清空
                </button>
              )}
            </div>

            <div className={styles.editorActions}>
              <span className={styles.activeSkillChip} title={activeSkill.id}>
                {activeSkill.category} · {activeSkill.name.replace(" Skill", "")}
              </span>
              <button
                type="button"
                className={styles.enterBtn}
                disabled={!canSubmit}
                onClick={submit}
              >
                <Send size={14} aria-hidden="true" />
                进入对话
              </button>
            </div>

            <div className={styles.guide}>
              <strong>怎么开始</strong>
              <ol>
                <li>
                  <i>1</i>选场景与问题
                </li>
                <li aria-hidden="true" className={styles.guideSep}>
                  ›
                </li>
                <li>
                  <i>2</i>修改蓝色参数
                </li>
                <li aria-hidden="true" className={styles.guideSep}>
                  ›
                </li>
                <li>
                  <i>3</i>进入对话
                </li>
              </ol>
              <small>A/B Street 引擎已在后台静默就绪；对话触发检测或点击「定位路段」时自动滑出画布。</small>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
