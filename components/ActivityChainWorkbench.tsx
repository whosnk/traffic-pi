"use client";

import { useRef, useState } from "react";
import { ArrowRight, CalendarClock, LayoutGrid, Layers, Send, Sparkles, Users } from "lucide-react";
import {
  ACTIVITY_CHAIN_CATEGORIES,
  ACTIVITY_CHAIN_SKILLS,
  ACTIVITY_CHAIN_TAGS,
  countPromptSlots,
  filterActivityChainSkills,
  parsePromptSegments,
  type ActivityChainFilter,
  type ActivityChainSkill,
} from "@/lib/activity-chain-workbench";
import styles from "./ActivityChainWorkbench.module.css";

const SKILL_ICONS: Record<string, typeof CalendarClock> = {
  "activity-chain-personal": CalendarClock,
  "activity-chain-population": Users,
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

export function ActivityChainWorkbench({
  onEnterConversation,
}: {
  onEnterConversation: (prompt: string, skillId?: string) => void;
}) {
  const [category, setCategory] = useState<ActivityChainFilter>("全部技能");
  const [activeSkill, setActiveSkill] = useState<ActivityChainSkill>(ACTIVITY_CHAIN_SKILLS[0]);
  const [draft, setDraft] = useState<string>(ACTIVITY_CHAIN_SKILLS[0].prompts[0]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);

  const visibleSkills = filterActivityChainSkills(category);
  const totalPrompts = visibleSkills.reduce((sum, item) => sum + item.prompts.length, 0);
  const remainingSlots = countPromptSlots(draft);
  const canSubmit = draft.trim().length > 0;

  function selectPrompt(skill: ActivityChainSkill, prompt: string) {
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
    const withSkill = trimmed.startsWith("/skill:") ? trimmed : `/skill:activity-chain ${trimmed}`;
    onEnterConversation(withSkill, activeSkill.id);
  }

  return (
    <div className={styles.workbench} aria-label="活动出行链专题工作台">
      <div className={styles.inner}>
        <section className={styles.hero} aria-labelledby="activity-chain-workbench-title">
          <div className={styles.heroCopy}>
            <div className={styles.eyebrow}>
              <Layers size={14} aria-hidden="true" />
              <span>交通智能体 · 智能行程推演工作台</span>
            </div>
            <h1 id="activity-chain-workbench-title">智能行程推演工作台</h1>
            <p>
              以「活动与时间窗」为主线，融合个人行程约束重排与群体错峰仿真对照，覆盖约束诊断 → 延误重排 →
              群体活动链画像 → 错峰与配时联合验证，回答“还来得及吗、改期代价是什么、一批人一起调整会不会更堵”。
            </p>
            <div className={styles.tags}>
              {ACTIVITY_CHAIN_TAGS.map(tag => (
                <span key={tag} className={styles.tag}>
                  {tag}
                </span>
              ))}
            </div>
          </div>
          <div className={styles.heroVisual} aria-hidden="true">
            <svg viewBox="0 0 220 110" fill="none">
              <path d="M18 82 H202" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.5" />
              <path
                d="M28 74 C60 74, 72 34, 110 34 C148 34, 158 64, 192 52"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <circle cx="28" cy="74" r="6" fill="currentColor" />
              <circle cx="110" cy="34" r="6" fill="currentColor" fillOpacity="0.82" />
              <circle cx="192" cy="52" r="6" fill="currentColor" fillOpacity="0.65" />
              <rect x="44" y="88" width="42" height="8" rx="4" fill="currentColor" fillOpacity="0.22" />
              <rect x="94" y="88" width="54" height="8" rx="4" fill="currentColor" fillOpacity="0.4" />
              <rect x="156" y="88" width="38" height="8" rx="4" fill="currentColor" fillOpacity="0.22" />
            </svg>
          </div>
        </section>

        <div className={styles.columns}>
          <section className={styles.skillsPanel} aria-label="技能与预置问题">
            <header className={styles.panelHeader}>
              <div className={styles.panelHeaderLeft}>
                <span className={styles.panelIcon} aria-hidden="true">
                  <LayoutGrid size={16} />
                </span>
                <div>
                  <h2>技能与预置问题</h2>
                  <p>点击示例问题填入右侧，高亮参数槽可直接修改，编辑后点击「进入对话」。</p>
                </div>
              </div>
              <span className={styles.countMeta}>
                {visibleSkills.length} 项技能 · {totalPrompts} 个问题
              </span>
            </header>

            {ACTIVITY_CHAIN_SKILLS.length > 1 && (
              <div className={styles.filters} role="tablist" aria-label="活动链技能分类">
                {ACTIVITY_CHAIN_CATEGORIES.map(item => (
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
            )}

            <div className={`${styles.skillGrid} ${visibleSkills.length === 1 ? styles.skillGridSingle : ""}`}>
              {visibleSkills.map(skill => {
                const Icon = SKILL_ICONS[skill.id] ?? CalendarClock;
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
                          <strong>{skill.title.replace(" Skill", "")}</strong>
                          <span className={styles.skillBadge} data-category={skill.category}>
                            {skill.badge}
                          </span>
                        </div>
                        <p>{skill.summary}</p>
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

          <aside className={styles.editorPanel} aria-label="活动链问题编辑区">
            <header className={styles.editorHeader}>
              <div className={styles.editorTitle}>
                <Sparkles size={15} aria-hidden="true" />
                <div>
                  <strong>交通智能体</strong>
                  <span>行程推演技能 · 问题编辑区</span>
                </div>
              </div>
              <span className={styles.modeChip}>对话优先</span>
            </header>

            <p className={styles.editorLead}>
              从一个问题开始。描述时间窗、活动约束或错峰情景，确认后进入对话执行分析。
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
                    点击左侧预置问题，或直接输入你的活动出行链问题…
                  </span>
                )}
              </div>
              <textarea
                ref={textareaRef}
                className={styles.textarea}
                aria-label="编辑活动出行链问题"
                value={draft}
                rows={7}
                onChange={event => setDraft(event.target.value)}
                onScroll={event => {
                  if (mirrorRef.current) {
                    mirrorRef.current.scrollTop = event.currentTarget.scrollTop;
                  }
                }}
                onKeyDown={event => {
                  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                    event.preventDefault();
                    submit();
                  }
                }}
              />
            </div>

            <div className={styles.editorHintRow}>
              <span>
                高亮参数槽可直接修改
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
                {activeSkill.category} · {activeSkill.title.replace(" Skill", "")}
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
                  <i>1</i>选问题
                </li>
                <li aria-hidden="true" className={styles.guideSep}>
                  ›
                </li>
                <li>
                  <i>2</i>填写并编辑
                </li>
                <li aria-hidden="true" className={styles.guideSep}>
                  ›
                </li>
                <li>
                  <i>3</i>进入对话
                </li>
              </ol>
              <small>进入对话后默认全宽阅读；地图选区与结果画布将在需要时按需唤出。</small>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
