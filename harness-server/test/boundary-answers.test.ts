import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { resolveIdentity } from "../src/config.js";
import type { ChatContext } from "../src/harness.js";
import type { Evidence } from "../src/types.js";

process.env.HARNESS_MODEL_MODE = "extractive";
const { runChat } = await import("../src/harness.js");
const { decideRoute } = await import("../src/router.js");

function routeApi(t: TestContext, chunks: Evidence[] = [], probeBody: object = {}, catalogue: object = {}) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: JSON.parse(String(init.body)) });
    if (path === "/kb/route-profiles") return Response.json({ candidates: [] });
    if (path === "/kb/public-title-matches") return Response.json(catalogue);
    if (path === "/kb/search") return Response.json({ chunks, expanded_docs: [], has_sufficient_evidence: chunks.length > 0 });
    assert.equal(path, "/kb/blind-acl-probe");
    return Response.json(probeBody);
  });
  return calls;
}

function chat(query: string, role = "general_ops") {
  const identity = resolveIdentity(role);
  assert(identity);
  const context: ChatContext = { setPending: () => {}, setRecent: () => {} };
  return runChat(query, identity, "test-session", context);
}

test("social and general questions bypass knowledge tools at every role", async t => {
  const calls = routeApi(t);
  for (const [query, expected] of [
    ["你好", /^你好！我是好有效/],
    ["你能帮我做什么？", /查巨量广告/],
    ["ROI 怎么算？", /产出除以投入/],
    ["全域投放超成本了，先查哪些指标？", /展示成本、点击率和转化率/],
  ] as const) {
    const result = await chat(query, "local_ads_ops");
    assert.equal(result.action, "direct_answer");
    assert.match(result.answer, expected);
    assert.deepEqual(result.citations, []);
    assert.deepEqual(result.trace.map(event => event.event), ["routing_started", "general_conversation"]);
  }
  assert.deepEqual(calls, []);
});

test("a greeting does not clear a pending business choice", async t => {
  const calls = routeApi(t);
  const route = await decideRoute("全域投放超成本了，单日要满多少单才有成本保障？");
  assert(route.options?.length);
  const identity = resolveIdentity("general_ops");
  assert(identity);
  const pending = { query: route.query, options: route.options };
  await runChat("谢谢！", identity, "test-session", {
    pending,
    setPending: () => assert.fail("general chat should preserve the pending choice"),
    setRecent: () => assert.fail("general chat should preserve the recent project"),
  });
  assert(calls.every(({ path }) => path === "/kb/route-profiles"));
  const followUp = await decideRoute("巨量本地推", pending);
  assert.equal(followUp.continued, true);
  assert.deepEqual(followUp.projects, ["local_ads"]);
});

test("clarification explains candidate differences without fetching knowledge", async t => {
  const calls = routeApi(t);
  const result = await chat("投流素材被说是撞审，怎么核对送审记录与违规等级？");
  assert.equal(result.action, "clarify_project");
  assert.match(result.answer, /巨量千川.*计划送审量/);
  assert.match(result.answer, /巨量本地推.*素材送审量/);
  assert.deepEqual(result.citations, []);
  assert(calls.every(({ path }) => path === "/kb/route-profiles"));
});

test("clarification asks a second dimension and preserves it on selection", async t => {
  routeApi(t);
  const query = "新建标准投放计划的保障期和转化门槛怎么区分？";
  const route = await decideRoute(query);
  const result = await chat(query);
  assert.match(result.answer, /转化成本出价还是 ROI 出价.*通投还是搜索/);
  assert(route.options);
  const followUp = "第一个，普通转化成本出价，搜索场景";
  const resumed = await decideRoute(followUp, { query, options: route.options });
  assert.deepEqual(resumed.projects, ["ocean_ad"]);
  assert(resumed.query.includes(query) && resumed.query.includes(followUp));
});

test("named policies in a clarification surface only current candidate catalogue metadata", async t => {
  const hidden = "PRIVATE-METADATA-SENTINEL";
  const term = "培训消分";
  const publicDoc = {
    doc_id: "qianchuan:111", project_id: "qianchuan", title: "平台服务积分培训消分指引", status: "active",
    effective_date: "2026-04-17", updated_at: "2026-05-09T12:00:00", text: hidden, owner: hidden,
  };
  const calls = routeApi(t, [], {}, { matches: [{ term, documents: [publicDoc,
    { ...publicDoc, doc_id: "ocean_ad:111", project_id: "ocean_ad", title: hidden },
    { ...publicDoc, doc_id: "qianchuan:110", status: "deprecated", title: hidden },
  ] }] });
  const result = await chat(`服务积分扣分后，如果参加“${term}”会恢复吗？`);
  assert.equal(result.action, "clarify_project");
  assert.match(result.answer, /只有 巨量千川.*qianchuan.*匹配「培训消分」/);
  assert.match(result.answer, /平台服务积分培训消分指引.*qianchuan.*active.*2026-04-17.*2026-05-09.*qianchuan:111/);
  assert.deepEqual(result.citations, []);
  assert(!JSON.stringify(result).includes(hidden));
  const catalogues = calls.filter(({ path }) => path === "/kb/public-title-matches");
  assert.deepEqual(catalogues.map(({ body }) => body), [{
    terms: [term], allowed_projects: ["global", "qianchuan", "local_ads"], user_role: "general_ops",
  }]);
  assert(calls.every(({ path }) => path !== "/kb/search"));
  assert(result.trace.some(event => event.event === "public_title_catalogue"));
});

test("unmatched titles leave the clarification intact", async t => {
  routeApi(t, [], {}, { matches: [] });
  const result = await chat("针对『会议抽签』的服务积分要从哪个业务线查？");
  assert.equal(result.action, "clarify_project");
  assert.match(result.answer, /巨量千川.*qianchuan/);
  assert(!result.answer.includes("会议抽签"));
  assert(result.trace.every(event => event.event !== "public_title_catalogue"));
});

test("ACL denial uses authenticated scope and registered contacts without disclosing probe metadata", async t => {
  const secret = "PRIVATE-DOCUMENT-SENTINEL";
  routeApi(t, [], { blocked_by_acl: true, restricted_owner: secret, doc_id: secret, text: secret });
  const result = await chat("巨量广告重点客户内部特批赔付可以有什么额度？", "qianchuan_ops");
  assert.equal(result.action, "acl_deny_no_leak");
  assert.match(result.answer, /qianchuan_ops.*qianchuan_internal/);
  assert.match(result.answer, /巨量广告.*ocean_ad.*受限业务条款/);
  assert.match(result.answer, /陈明.*chenming@team\.internal.*权限申请/);
  assert.match(result.answer, /oCPM\/oCPC成本保障规则/);
  assert.deepEqual(result.citations, []);
  assert(!JSON.stringify(result).includes(secret));
});

test("missing in-scope evidence identifies the namespace and directs users to policy feedback", async t => {
  const calls = routeApi(t);
  const result = await chat("你好，巨量广告下一期双倍补贴活动的活动时间、技术服务费返还比例和结算周期是什么？");
  assert.equal(result.action, "insufficient_evidence_guide");
  assert.match(result.answer, /ocean_ad.*未找到.*活动时间.*返还.*结算/);
  assert.match(result.answer, /陈明.*反馈补充知识库/);
  assert.match(result.answer, /正式名称、活动周期、适用对象和门槛/);
  assert.deepEqual(result.citations, []);
  assert(calls.filter(({ path }) => path === "/kb/search").every(({ body }) => JSON.stringify(body.allowed_projects) === '["ocean_ad"]'));
});

test("known external products do not silently route to unrelated projects", async t => {
  const calls = routeApi(t);
  const result = await chat("巨量星图新签达人分成规则在哪核对？");
  assert.equal(result.action, "insufficient_evidence_guide");
  assert.match(result.answer, /global.*ocean_ad.*qianchuan.*local_ads.*尚未纳入 巨量星图/);
  assert.match(result.answer, /巨量星图 官方规则中心或帮助中心/);
  assert.deepEqual(calls, []);
});

test("a domestic product match cannot supply evidence for a named overseas market", async t => {
  const calls = routeApi(t, [{
    doc_id: "qianchuan:109", project_id: "qianchuan", title: "境内成本保障规则", status: "active",
    authority_level: "L1_official_doc", text: "境内千川投放需要 70 笔订单。",
  }]);
  const result = await chat("巨量千川和 TikTok Shop 跨境投放是否执行相同的保障订单数？", "qianchuan_ops");
  assert.equal(result.action, "insufficient_evidence_guide");
  assert.match(result.answer, /qianchuan.*未找到/);
  assert.match(result.answer, /国内巨量千川及小店随心推.*TikTok Shop/);
  assert.match(result.answer, /林婉.*linwan@team\.internal/);
  assert(!result.answer.includes("70 笔"));
  assert.deepEqual(result.citations, []);
  assert(calls.some(({ path }) => path === "/kb/search"));
});

test("authorized evidence explicitly scoped to an overseas market can answer the request", async t => {
  routeApi(t, [{
    doc_id: "qianchuan:110", project_id: "qianchuan", title: "TikTok Shop 跨境投放规则", status: "active",
    authority_level: "L1_official_doc", text: "跨境投放的结算周期为 7 天。",
  }]);
  const result = await chat("巨量千川的 TikTok Shop 跨境投放项目结算周期是什么？", "qianchuan_ops");
  assert.equal(result.action, "direct_answer");
  assert.deepEqual(result.citations.map(citation => citation.doc_id), ["qianchuan:110"]);
});

test("low-relevance non-business queries stop before project lock and avoid naming a project owner", async t => {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: JSON.parse(String(init.body)) });
    assert.equal(path, "/kb/route-profiles");
    return Response.json({
      candidates: [
        { project_id: "ocean_ad", score: 0.04535 },
        { project_id: "local_ads", score: 0.02125 },
      ],
    });
  });
  const result = await chat("现在几点了");
  assert.equal(result.action, "insufficient_evidence_guide");
  assert.match(result.answer, /不属于团队业务知识库覆盖范围/);
  assert(!result.answer.includes("陈明"));
  assert.deepEqual(result.citations, []);
  assert(calls.every(({ path }) => path === "/kb/route-profiles"));
  assert(result.trace.some(event => event.event === "scope_outside_collection" && event.details.reason === "low_route_relevance"));
});

test("identical rewritten search queries stop retrying early instead of repeating the same lookup", async t => {
  const calls = routeApi(t, [], { blocked_by_acl: false, restricted_owner: null });
  const result = await chat("巨量广告某未上线新名词");
  assert.equal(result.action, "insufficient_evidence_guide");
  const searches = calls.filter(({ path }) => path === "/kb/search");
  assert.equal(searches.length, 1);
  assert.equal(calls.filter(({ path }) => path === "/kb/blind-acl-probe").length, 1);
});
