import assert from "node:assert/strict";
import { test } from "node:test";
import { eligibleEvidence, evidenceForModel, extractiveAnswer, recoverGroundedAnswer, selectExcerpts, validateModelAnswer, withCitationDetails } from "../src/evidence.js";
import type { Evidence, Route } from "../src/types.js";

const evidence: Evidence = {
  doc_id: "qianchuan:1",
  title: "现行保障条件",
  text: "规则要求转化订单数达到10单。审核期为7个自然日。",
  project_id: "qianchuan",
  status: "active",
  authority_level: "L1_official_doc",
};

const route: Route = {
  query: "我以为要到 90 单，九十天才能审核完成，对吗？",
  categories: ["CAT_COMMERCIAL_ADS"],
  intent: "single",
  projects: ["qianchuan"],
  explicit: ["qianchuan"],
  candidates: [],
};

test("factual numeric claims must be present in cited evidence, including common Chinese counts", () => {
  assert.equal(validateModelAnswer("必须达到90单。[qianchuan:1]", [evidence], route, "direct_answer"), undefined);
  assert.equal(validateModelAnswer("审核需要九十天。[qianchuan:1]", [evidence], route, "direct_answer"), undefined);
  const accepted = validateModelAnswer("须达到十单。审核期为7个自然日。[qianchuan:1]", [evidence], route, "direct_answer");
  assert.equal(accepted?.citations[0].doc_id, "qianchuan:1");
  assert(evidence.text.includes(accepted?.citations[0].quote ?? "<missing>"));
});

test("post-check requires known citations and all projects in a comparison", () => {
  assert.equal(validateModelAnswer("至少10单。[qianchuan:99]", [evidence], route, "direct_answer"), undefined);
  assert.equal(validateModelAnswer("至少10单。[qianchuan:1](https://unrelated.invalid)", [evidence], route, "direct_answer"), undefined);
  assert.equal(validateModelAnswer("至少10单。[qianchuan:1]", [evidence], {
    ...route, intent: "compare", projects: ["qianchuan", "local_ads"],
  }, "direct_answer"), undefined);
});

test("internal operating requirements do not activate a pending-draft answer", async () => {
  const { detectConflict } = await import("../src/evidence.js");
  const draft = {
    ...evidence, doc_id: "qianchuan:2", status: "pending_confirmation", authority_level: "L3_chat_discussion",
    related_l1_doc_ids: [evidence.doc_id], owner: "林婉",
  };
  const signals = new Set([draft.doc_id]);
  assert.equal(detectConflict([evidence, draft], signals, "按团队最新内部要求，怎么发起复核工单？"), undefined);
  assert.equal(detectConflict([evidence, draft], new Set(), "群里听说临时改了这条规则。"), undefined);
  assert.deepEqual(detectConflict([evidence, draft], signals, "群里听说要调整这条规则。")?.owners, ["林婉"]);
});

test("version review retains a quoted product's lineage and removes other historical products", async () => {
  const { scopeHistoricalEvidence } = await import("../src/evidence.js");
  const active = { ...evidence, title: "巨量千川「新组合」成本规则", supersedes: "qianchuan:2" };
  const prior = { ...evidence, doc_id: "qianchuan:2", status: "deprecated", title: "旧试行口径", superseded_by: active.doc_id };
  const unrelated = { ...evidence, doc_id: "qianchuan:3", status: "deprecated", title: "标准投放保障旧版" };
  assert.deepEqual(scopeHistoricalEvidence([active, prior, unrelated], "「新组合」对比上次更新有哪些变化？").map(doc => doc.doc_id),
    [active.doc_id, prior.doc_id]);
});

test("post-check accepts only exact allowlisted multi-segment identifiers", () => {
  const custom = {
    ...evidence, doc_id: "custom:qianchuan:0b560c6c-c557-50ad-a952-eb00bc8b026c",
    title: "调整后的审核时限", text: "本次复核单需要在24个小时内完成审核。",
  };
  const exact = validateModelAnswer("审核时限是24个小时。[" + custom.doc_id + "]", [custom], route, "direct_answer");
  assert.equal(exact?.citations[0].doc_id, custom.doc_id);
  assert.equal(exact?.citations[0].quote, custom.text);
  const mixed = "审核时限是24个小时。[" + custom.doc_id + "][custom:qianchuan:0b560c6c-c557-50ad-a952-eb00bc8b026d]";
  assert.equal(validateModelAnswer(mixed, [custom], route, "direct_answer"), undefined);
  assert.equal(validateModelAnswer("审核时限是24个小时。[" + custom.doc_id + "][custom:qianchuan:?]", [custom], route, "direct_answer"), undefined);
});

test("separate conclusions citing the same document expose distinct literal excerpts and source metadata", () => {
  const first = {
    ...evidence, owner: "陈老师", effective_date: "2026-10-30", section_path: "第二节 / 保证条件",
    text: "成本保障需满足转化订单数量达到10单。",
  };
  const second = {
    ...first, section_path: "第四节 / 提交申诉",
    text: "收到审核结果后，申诉时限为7个自然日。",
  };
  const result = validateModelAnswer("保障门槛是10单。[qianchuan:1]\n收到审核结果后，7个自然日内申诉。[qianchuan:1]",
    [first, second], route, "direct_answer");
  const citation = result?.citations[0];
  assert.equal(citation?.owner, "陈老师");
  assert.equal(citation?.authority_level, "L1_official_doc");
  assert.equal(citation?.effective_date, "2026-10-30");
  assert.deepEqual(citation?.excerpts, [
    { section_path: first.section_path, quote: first.text },
    { section_path: second.section_path, quote: second.text },
  ]);
});

test("short linked versions remain complete and version excerpts do not authorize claims of absence", async () => {
  const revised = { ...evidence, complete_document: true, supersedes: "qianchuan:2",
    title: "调价与申诉规则", text: "新增条款：调整幅度不超过9倍，出价低于1元时不超过3倍。\n\n两版申诉时限均为7个自然日。" };
  const original = { ...evidence, doc_id: "qianchuan:2", status: "deprecated", complete_document: true, superseded_by: revised.doc_id,
    title: "调价与申诉规则旧版", text: "调整时遵循合理经营原则。\n\n两版申诉时限均为7个自然日。" };
  const question = "比较《调价与申诉规则》新旧版有哪些相同条款？";
  const packet = evidenceForModel([revised, original], question, true);
  assert.deepEqual(packet.map(doc => [doc.coverage, doc.text]), [["full", revised.text], ["full", original.text]]);
  const report = "历史版原文未见调整幅度要求。[qianchuan:2]\n现行版分别以9倍和3倍为限。[qianchuan:1]";
  const review = { ...route, query: question, intent: "version_trace" as const };
  assert(validateModelAnswer(report, [revised, original], review, "answer_with_version_trace"));
  assert.equal(validateModelAnswer(report, [revised, { ...original, complete_document: false }], review, "answer_with_version_trace"), undefined);
});

test("comparison evidence preserves each project's complete lead document and original rule sections", () => {
  const terms = "平台按投放方式统计消耗与转化订单；需要申请复核时，应提交实际消费记录。";
  const left = { ...evidence, complete_document: true, text: "# 现行保障条件\n\n## 受理与申诉\n\n" + terms };
  const right: Evidence = { ...left, doc_id: "local_ads:1", project_id: "local_ads", text: "# 节点通知\n\n【规则名称】示例治理规范\n\n【执行时间】2026年9月30日" };
  const background = Array.from({ length: 39 }, (_, n) => ({ ...evidence, text: "其他条款内容。" + n }));
  const eligible = eligibleEvidence([...background, left, right], "direct_answer");
  const packet = evidenceForModel(eligible, "对比两个项目的受理与申诉、规范执行时间。");
  assert.deepEqual(packet.filter(doc => doc.coverage === "full").map(doc => [doc.doc_id, doc.text]), [
    [left.doc_id, left.text], [right.doc_id, right.text],
  ]);
  const excerpt = selectExcerpts([left], "申请复核应提交什么？", 1)[0];
  assert.equal(excerpt.quote, terms);
  assert.equal(excerpt.item.section_path, "现行保障条件 / 受理与申诉");
});

test("long table rows preserve the last scenario values for synthesis and quotation", () => {
  const row = "【表格行：统计周期】" + "通投广告：根据确认的匹配条件统计。".repeat(60) + "；搜索广告：生效后8个自然日。";
  const table = { ...evidence, text: row };
  const packet = evidenceForModel([table], "通投和搜索广告的统计周期？");
  assert(packet[0].text.endsWith("搜索广告：生效后8个自然日。"));
  assert.equal(selectExcerpts([table], "搜索广告的统计周期？", 1)[0].quote, row);
});

test("equivalent written monetary thresholds are verified and citation details keep exact document references", () => {
  const threshold = { ...evidence, text: "近30天累计套取金额≥500000元为严重违规。", effective_date: "2026-08-15" };
  const valid = validateModelAnswer("近30天累计达到50万元时按严重违规处理。[qianchuan:1]", [threshold], route, "direct_answer");
  assert(valid);
  assert.match(withCitationDetails(valid).answer, /\[qianchuan:1\] 项目 qianchuan · 权威度 L1_official_doc · 状态 active · 生效日期索引 2026-08-15/);
  assert.equal(validateModelAnswer("金额达到5万元即按严重违规处理。[qianchuan:1]", [threshold], route, "direct_answer"), undefined);
});

test("list markers are ignored, while unsupported integers and decimals at the start of a claim fail", () => {
  const valid = "### **1. 申请条件**\n- **（2）** 达到10单。[qianchuan:1]";
  assert(validateModelAnswer(valid, [evidence], route, "direct_answer"));
  for (const draft of ["9.10单起可以申请。", "90单起可以申请。", "12:10截止申请。"]) {
    assert.equal(validateModelAnswer(draft + "[qianchuan:1]", [evidence], route, "direct_answer"), undefined);
  }
  const invalid = "需要达到10单。[qianchuan:1]\n\n- 申诉规则\n  -";
  let reason: string | undefined;
  assert.equal(validateModelAnswer(invalid, [evidence], route, "direct_answer", undefined, failure => { reason = failure; }), undefined);
  assert.equal(reason, "response_format");
});

test("a labeled rule or announcement keeps the matching execution fields in the same literal excerpt", () => {
  const holiday = "【公告名称】节日审核规则\n\n【适用范围】节日投放活动\n\n【执行时间】2027年2月2日";
  const rules = { ...evidence, complete_document: true, text: "### 治理公告\n\n" + holiday
    + "\n\n【公告名称】订单争议处理\n\n【执行时间】2027年3月1日" };
  const excerpt = selectExcerpts([rules], "节日审核规则何时执行？", 1)[0];
  assert.equal(excerpt.quote, holiday);
});

test("captions keep same-named qualification rows associated with their own scenes", () => {
  const special = "【表格行】受理条件 | 资格要求：开票时需同时提交书面凭证。";
  const rules = { ...evidence, complete_document: true, text: "表一：现有客户\n\n【表格行】受理条件 | 资格要求：发生消耗便可申请。\n\n表二：首次申请\n\n" + special };
  const excerpt = selectExcerpts([rules], "首次申请有哪些资格要求？", 1)[0];
  assert.equal(excerpt.quote, special);
  assert.equal(excerpt.item.section_path, "表二：首次申请");
});

test("a cited article title wins over other passages in the same document", () => {
  const hint = "本规则于2021年6月1日首次生效。历史版本和现行版本的名称不同。";
  const desired = "第十二条 【违规情形】客户不得利用保障机制套取不合理利益。";
  const doc = { ...evidence, text: hint + "\n\n" + desired };
  const result = validateModelAnswer('2021年6月1日首次生效；条文含“第十二条 违规情形”。[qianchuan:1]',
    [doc], route, "direct_answer");
  assert(result?.citations[0].excerpts?.some(excerpt => excerpt.quote === desired));
});

test("version recovery preserves independent cited clauses without claims of complete-text absence", () => {
  const current = { ...evidence, text: "最新公告明确审核期统一按收到结果后的7个自然日计算。" };
  const old = { ...evidence, doc_id: "qianchuan:2", status: "deprecated", text: "旧版要求收到结果后的5个自然日内申请复核。" };
  const compare = { ...route, intent: "version_trace" as const };
  const answer = "- 当前公告明确审核期是7个自然日。[qianchuan:1]\n- 当前原文未提到其他规则。[qianchuan:1]\n- 历史版审核期是5个自然日，已失效。[qianchuan:2]";
  assert.equal(validateModelAnswer(answer, [current, old], compare, "answer_with_version_trace"), undefined);
  const recovered = recoverGroundedAnswer(answer, [current, old], compare, "answer_with_version_trace");
  assert(recovered?.answer.includes("7个自然日"));
  assert(recovered?.answer.includes("5个自然日"));
  assert(!recovered?.answer.includes("原文未提"));
});

test("recovery removes unsupported or unreferenced numeric blocks before rebuilding the answer", () => {
  const draft = "- 规定转化订单需要10单。[qianchuan:1]\n- 审核期是7个自然日。[qianchuan:1]\n- 复核须等90个自然日。[qianchuan:1]\n- 返还99元。";
  const recovered = recoverGroundedAnswer(draft, [evidence], route, "direct_answer");
  assert.equal(recovered?.citations[0].doc_id, evidence.doc_id);
  assert.match(recovered?.answer ?? "", /10单.*\n\n.*7个自然日/);
  assert(!recovered?.answer.match(/90|99/));
});

test("a dated digest fallback quotes only the named collection and pairs individual records with their dates", () => {
  const digest = { ...evidence, title: "营销公告合集-春季", complete_document: true,
    text: "### 最新公告\n\n【公告名称】节日审核规则\n\n【执行时间】2027年2月2日\n\n【公告名称】订单争议处理\n\n【执行时间】2027年3月1日" };
  const related = { ...evidence, title: "旧实施公告", doc_id: "qianchuan:2", text: "2026年1月12日执行此前的审核政策。" };
  const result = extractiveAnswer({ ...route, query: "请汇总《营销公告合集》的各公告执行时间" }, [digest, related], "direct_answer");
  assert.deepEqual(result.citations.map(citation => citation.doc_id), [digest.doc_id]);
  assert.match(result.answer, /节日审核规则 · 2027年2月2日/);
  assert.match(result.answer, /订单争议处理 · 2027年3月1日/);
});
