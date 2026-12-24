import assert from "node:assert/strict";
import test from "node:test";
import {
  ACTIVITY_CHAIN_CATEGORIES,
  ACTIVITY_CHAIN_SKILLS,
  countPromptSlots,
  filterActivityChainSkills,
  parsePromptSegments,
} from "./activity-chain-workbench.ts";

test("activity chain workbench exposes personal and population skills with preset prompts", () => {
  assert.deepEqual(ACTIVITY_CHAIN_CATEGORIES, ["全部技能", "个人行程", "群体仿真"]);
  assert.equal(ACTIVITY_CHAIN_SKILLS.length, 4);
  assert.equal(filterActivityChainSkills("全部技能").length, 4);
  assert.equal(filterActivityChainSkills("个人行程").length, 2);
  assert.equal(filterActivityChainSkills("群体仿真").length, 2);
  for (const skill of ACTIVITY_CHAIN_SKILLS) {
    assert.ok(skill.id && skill.title && skill.summary);
    assert.ok(skill.prompts.length >= 2);
    for (const prompt of skill.prompts) {
      assert.ok(countPromptSlots(prompt) >= 1, `Expected editable slot in ${skill.id}`);
    }
  }
});

test("parsePromptSegments isolates bracketed editable parameter slots cleanly", () => {
  const segments = parsePromptSegments("从【公司】出发，【18:15】前到达。");
  assert.deepEqual(segments, [
    { text: "从", isSlot: false },
    { text: "【公司】", isSlot: true },
    { text: "出发，", isSlot: false },
    { text: "【18:15】", isSlot: true },
    { text: "前到达。", isSlot: false },
  ]);
  assert.equal(countPromptSlots("无参数槽文本"), 0);
  assert.deepEqual(parsePromptSegments(""), []);
});
