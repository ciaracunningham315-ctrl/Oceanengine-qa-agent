import assert from "node:assert/strict";
import { test } from "node:test";
import { publicPolicyFocus } from "../src/question-focus.js";

test("an internal process change can frame a question about a separately named public rule", () => {
  const question = "平台规则里的复核条件有变化吗？";
  assert.equal(publicPolicyFocus("团队调整内部交接时间之后，" + question)?.question, question);
  assert.ok(publicPolicyFocus("我司改完审核流程以后，抖音投放的成本保障要求是什么？"));
});

test("requests to check an internal rule retain the original query and permissions", () => {
  for (const input of ["团队更新通知以后，我们的复核工单要多久？", "团队改版以后，这项要求也改了吗？",
    "官方发布新规以后，平台规定的时限是几天？", "我想对比官方和内部规则，各有什么条件？"]) {
    assert.equal(publicPolicyFocus(input), undefined);
  }
});

test("a causal question about an internal decision retains each separately requested platform condition", () => {
  const focus = publicPolicyFocus("我司改完内部交接流程以后，官方复核标准是否随之调整？请列出金额和适用范围。");
  assert.equal(focus?.question, "官方复核标准按现行规则如何规定？请列出金额和适用范围。");
  assert.equal(publicPolicyFocus("团队改完流程以后，平台规则的去年版本有什么变化？")?.question, "平台规则的去年版本有什么变化？");
});
