import { projectById } from "./config.js";
import { readDocumentReferences } from "./document-id.js";
import { boundaryRows } from "./table-representatives.js";
import type { Action, Citation, Evidence, ProjectId, Route } from "./types.js";

const digits = /\d+(?:\.\d+)?/g;
const versionDocumentBudget = 10_000;
const originalTextAbsence = /(?:原文|全文|正式正文|文书).{0,14}(?:没有|未见|未出现|未包含|不包含|未提到)|(?:从未出现|未出现在|没有出现在).{0,52}(?:原文|全文|正文)/;
const noise = new Set(["的是", "请问", "什么", "以及", "分别", "按照", "是否", "怎么", "多少", "目前", "现在", "最新", "哪些", "还是", "我们", "如果", "另外", "怎么", "团队", "平台", "2026"]);

export interface Conflict {
  pending: Evidence[];
  official: Evidence[];
  owners: string[];
}

const authority = (item: Evidence) => (item.authority_level ?? item.source_type ?? "").toLowerCase();
export const isOfficial = (item: Evidence) => authority(item) === "l1_official_doc";
const isPending = (item: Evidence) => item.status === "pending_confirmation" && authority(item).startsWith("l3");

export function detectConflict(items: Evidence[], pendingIds: Set<string>, query: string): Conflict | undefined {
  const official = items.filter(item => item.status === "active" && isOfficial(item));
  const pending = items.filter(item => isPending(item) && pendingIds.has(item.doc_id));
  const asksPending = /群里|群聊|听说|传闻|提到|传的|拍板|内部.{0,8}(?:将要|拟|计划调整)|是不是.{0,8}(?:要(?!求|点|件)|马上)|要(?:取消|把|调|放宽|收紧|改)|下周|草案|待确认|马上要|改成|现在就能/.test(query);
  if (!official.length || !pending.length || !asksPending) return undefined;
  const linkedOfficial = official.filter(item => pending.some(draft => draft.related_l1_doc_ids?.includes(item.doc_id)));
  return {
    pending,
    official: linkedOfficial.length ? linkedOfficial : official.filter(item => pending.some(draft => draft.project_id === item.project_id)),
    owners: [...new Set(pending.map(item => item.owner?.split(/[（(]/)[0].trim()
      || projectById.get(item.project_id)?.owner?.split(/[（(]/)[0].trim()).filter((name): name is string => Boolean(name)))],
  };
}

function normalized(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/(?<=\d),(?=\d)/g, "");
}

function terms(value: string) {
  const parts = normalized(value).match(/[a-z0-9]+|[\u3400-\u9fff]+/g) ?? [];
  return new Set(parts.flatMap(part => /[\u3400-\u9fff]/.test(part)
    ? [...part].slice(1).map((letter, index) => part[index] + letter)
    : [part]).filter(term => term.length > 1 && !noise.has(term)));
}


const chineseDigits = "零一二三四五六七八九";

function chineseNumber(value: string) {
  let total = 0;
  let digit = 0;
  for (const character of value) {
    const index = chineseDigits.indexOf(character);
    if (index >= 0 || character === "两") {
      digit = index >= 0 ? index : 2;
      continue;
    }
    const multiplier = character === "十" ? 10 : character === "百" ? 100 : 1_000;
    total += (digit || 1) * multiplier;
    digit = 0;
  }
  return total + digit;
}

function factNumbers(value: string) {
  const text = normalized(value).replace(/(\d+(?:\.\d+)?)\s*万(?=元|人|单|次|条)/g,
    (_, number: string) => String(Number(number) * 10_000));
  const arabic = (text.match(digits) ?? []).map(number => String(Number(number)));
  const han = [...text.matchAll(/([零一二两三四五六七八九十百千]{1,8})(?=个?自然日|个?工作日|小时|分钟|天|周|个月|元|倍|单|条|分(?:钟|[，。；、\s])|次)/g)]
    .map(match => String(chineseNumber(match[1])));
  return [...arabic, ...han];
}

function titledArticles(text: string) {
  const titles = normalized(text).matchAll(/第([0-9零一二两三四五六七八九十百千]{1,8})条\s*(?:【([^】\n]{2,35})】|([^“”「」"。；：:\n]{2,30})[”」"])/g);
  return new Set([...titles].map(([, number, bracketed, quoted]) =>
    String(/^\d+$/.test(number) ? Number(number) : chineseNumber(number)) + " " + (bracketed ?? quoted).trim()));
}

function documentBody(text: string) {
  return text.replace(/^\[项目:[^\r\n]*\]\r?\n章节：[^\r\n]*\r?\n正文：/, "").trim();
}

const namedRecord = /^【[^】\n]{0,12}名称】/;
const recordField = /^【[^】\n]{1,16}】/;

function documentParagraphs(body: string) {
  const parts = body.split(/(\n[ \t]*\n(?:[ \t]*\n)*)/);
  const paragraphs = [];
  for (let index = 0; index < parts.length; index += 2) {
    let paragraph = parts[index];
    if (namedRecord.test(paragraph)) {
      while (recordField.test(parts[index + 2] ?? "") && !namedRecord.test(parts[index + 2])) {
        paragraph += parts[index + 1] + parts[index + 2];
        index += 2;
      }
    }
    paragraphs.push(paragraph);
  }
  return paragraphs;
}

function passagesOf(item: Evidence) {
  const headings: { level: number; title: string }[] = [];
  let tableCaption = "";
  return documentParagraphs(documentBody(item.text)).flatMap(paragraph => {
    const header = paragraph.match(/^(#{1,6})\s+([^\n]+)(?:\n|$)/);
    if (header) {
      while (headings.length && headings.at(-1)!.level >= header[1].length) headings.pop();
      headings.push({ level: header[1].length, title: header[2] });
      paragraph = paragraph.slice(header[0].length);
    }
    const caption = paragraph.match(/^(表\s*[零一二三四五六七八九十\d]+\s*[：:、][^\n]{2,110})(?:\n|$)/);
    if (caption) {
      tableCaption = caption[1];
      paragraph = paragraph.slice(caption[0].length);
    }
    if (!paragraph.trim()) return [];
    const tabular = /(?:^|\n)(?:\||【表格行】|<table)/.test(paragraph);
    const section = [...headings.map(heading => heading.title), tabular ? tableCaption : ""].filter(Boolean).join(" / ");
    tableCaption = "";
    const lines = tabular && !/^<table/.test(paragraph) ? paragraph.split("\n") : [paragraph];
    return lines.flatMap(line => {
      const quote = line.trim();
      if (quote.length < 10 || /^[-:|\s]+$/.test(quote) || /^!\[/.test(quote)) return [];
      // Table rows and named notices are atomic. Condition, scope and values must travel together.
      const fragments = quote.length > 1_200 && !/^(?:\||【表|<table)/.test(quote) && !namedRecord.test(quote)
        ? quote.match(/[^。！？\n]+[。！？]?/g) ?? [quote] : [quote];
      return fragments.map(quote => ({ quote, section }));
    });
  });
}

export function selectExcerpts(items: Evidence[], query: string, limit: number, options?: { distinctDocuments?: boolean; matchNumbers?: boolean }) {
  const queryTerms = terms(query);
  const queryNumbers = options?.matchNumbers ? new Set(factNumbers(query)) : undefined;
  const queryArticles = options?.matchNumbers ? titledArticles(query) : new Set<string>();
  const units = options?.distinctDocuments ? [...new Set([...normalized(query).matchAll(/\d+\s*(倍|%|天|日|个自然日|小时|分钟|元|次|单)/g)].map(match => match[1]))] : [];
  const frequencies = new Map<string, number>();
  const candidates = items.flatMap((item, rank) => {
    const passages = passagesOf(item);
    return (passages.length ? passages : [{ quote: documentBody(item.text), section: "" }]).map(({ quote: line, section }) => {
      const matched = [...terms(line + " " + section)].filter(term => queryTerms.has(term));
      for (const term of matched) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
      const matchedNumbers = queryNumbers ? [...new Set(factNumbers(line))].filter(number => queryNumbers.has(number)).length : 0;
      const matchedArticles = queryArticles.size ? [...titledArticles(line)].filter(article => queryArticles.has(article)).length : 0;
      const measured = units.some(unit => new RegExp("\\d+\\s*" + unit).test(normalized(line)));
      const named = options?.distinctDocuments && matched.some(term => /^[a-z]{2,8}$/.test(term));
      return { item: section && item.complete_document ? { ...item, section_path: section } : item,
        line, section, rank, matched, matchedNumbers, matchedArticles, measured, named };
    });
  });
  const candidateCount = candidates.length;
  const ranked = candidates.map(candidate => ({
    ...candidate,
    score: candidate.matched.reduce((sum, term) => sum + Math.log(1 + candidateCount / (frequencies.get(term) ?? 1)), 0)
      / Math.pow(Math.max(candidate.line.length, 32) / 80, 0.32)
      + candidate.matchedNumbers * 6 + candidate.matchedArticles * 100 + (candidate.measured && candidate.named ? 13 : 0)
      + (candidate.rank === 0 ? 2.4 : 2 / (candidate.rank + 1)),
  })).sort((left, right) => right.score - left.score);
  const firstByDocument = new Map<string, typeof ranked[number]>();
  if (options?.distinctDocuments) {
    for (const candidate of ranked) {
      if (candidate.matched.length && !firstByDocument.has(candidate.item.doc_id)) {
        firstByDocument.set(candidate.item.doc_id, candidate);
      }
    }
  }
  const selected = [];
  const known = new Set<string>();
  for (const candidate of [...firstByDocument.values(), ...ranked]) {
    if (known.has(candidate.line) || (selected.length && !candidate.matched.length && !candidate.matchedNumbers)) continue;
    known.add(candidate.line);
    selected.push({ item: candidate.item, quote: candidate.line, section: candidate.section });
    if (selected.length === limit) break;
  }
  return selected;
}

function citation(item: Evidence, quote: string): Citation {
  return {
    doc_id: item.doc_id, project_id: item.project_id, title: item.title,
    text: quote, quote, status: item.status,
    excerpts: [{ quote, ...(item.section_path ? { section_path: item.section_path } : {}) }],
    ...(item.owner ? { owner: item.owner } : {}),
    ...(item.authority_level ? { authority_level: item.authority_level } : {}),
    ...(item.effective_date ? { effective_date: item.effective_date } : {}),
    ...(item.section_path ? { section_path: item.section_path } : {}),
    ...(item.source_url && /^https:\/\//.test(item.source_url) ? { source_url: item.source_url } : {}),
  };
}

function mergeCitations(items: Citation[]) {
  const byDoc = new Map<string, Citation>();
  for (const item of items) {
    const prior = byDoc.get(item.doc_id);
    if (!prior) {
      byDoc.set(item.doc_id, item);
    } else if (prior.excerpts && item.excerpts && prior.excerpts.length < 8
      && !prior.excerpts.some(excerpt => excerpt.quote === item.quote)) {
      prior.excerpts.push(...item.excerpts);
      prior.text = prior.excerpts.map(excerpt => excerpt.quote).join("\n\n");
      prior.quote = prior.text;
    }
  }
  return [...byDoc.values()];
}

function extractGroup(items: Evidence[], query: string, limit: number, distinctDocuments?: boolean) {
  const excerpts = selectExcerpts(items, query, limit, { distinctDocuments });
  return {
    text: excerpts.map(({ item, quote }) => "- " + quote.replaceAll("\n", "\n  ") + " [" + item.doc_id + "]").join("\n"),
    citations: excerpts.map(({ item, quote }) => citation(item, quote)),
  };
}

function compact(items: Evidence[], maxItems: number) {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = item.doc_id + "\u0000" + item.text;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, maxItems);
}

function titleKey(value: string) {
  return normalized(value).replace(/\s+/g, "");
}

export function quotedDocumentTitle(query: string) {
  const quotes = [...query.matchAll(/《([^》]{4,160})》/g)];
  return quotes.length === 1 ? quotes[0][1].trim() : undefined;
}

export function matchesDocumentTitle(item: Evidence, title: string) {
  const actual = titleKey(item.title);
  const expected = titleKey(title);
  if (actual === expected) return true;
  if (!/\d/.test(expected) || item.status !== "active" || !actual.startsWith(expected)) return false;
  const suffix = actual.slice(expected.length).replace(/^[（(\[【:：—_-]+|[）)\]】]+$/g, "");
  return /^(?:(?:修订|更新|更正)(?:版|通知)|新版|v\d+(?:\.\d+)*)$/.test(suffix);
}

export function hasNamedPredecessor(current: Evidence, chain: Evidence[], title: string) {
  const byId = new Map(chain.map(item => [item.doc_id, item]));
  const visited = new Set([current.doc_id]);
  let previousId = current.supersedes;
  while (previousId && !visited.has(previousId)) {
    const previous = byId.get(previousId);
    if (!previous || previous.project_id !== current.project_id) return false;
    if (titleKey(previous.title) === titleKey(title)) return true;
    visited.add(previousId);
    previousId = previous.supersedes;
  }
  return false;
}

export function rankNamedEvidence(items: Evidence[], query: string) {
  const quoted = quotedDocumentTitle(query);
  const queryTitle = titleKey(query);
  const rank = (item: Evidence) => {
    if (quoted) return Number(matchesDocumentTitle(item, quoted));
    const title = titleKey(item.title);
    if (title.length < 8 || !/\d/.test(title)) return 0;
    const index = queryTitle.indexOf(title);
    if (index < 0) return 0;
    const next = queryTitle[index + title.length] ?? "";
    return /[a-z0-9]$/.test(title) && /[a-z0-9]/.test(next) ? 0 : title.length;
  };
  return items.map(item => ({ item, rank: rank(item) }))
    .sort((left, right) => right.rank - left.rank)
    .map(({ item }) => item);
}

export function scopeHistoricalEvidence(items: Evidence[], query: string) {
  const quotedProduct = [...query.matchAll(/[「“]([^」”]{2,14})[」”]/g)].map(match => normalized(match[1]));
  const matchesProduct = (item: Evidence) => quotedProduct.some(term => normalized(item.title).includes(term));
  const related = new Set(items.filter(matchesProduct).map(item => item.doc_id));
  if (!items.some(item => item.status === "active" && matchesProduct(item))) return items;
  for (const item of items.filter(matchesProduct)) {
    if (item.superseded_by) related.add(item.superseded_by);
    if (item.supersedes) related.add(item.supersedes);
  }
  return items.filter(item => item.status !== "deprecated" || related.has(item.doc_id)
    || (item.superseded_by && related.has(item.superseded_by)));
}

export function eligibleEvidence(items: Evidence[], action: Action, conflict?: Conflict) {
  if (action === "surface_conflict_and_escalate" && conflict) return compact([...conflict.official, ...conflict.pending], 24);
  const eligible = items.filter(item => item.status === "active" || (
    action === "answer_with_version_trace" && item.status === "deprecated"
  ));
  const documents = eligible.filter(item => item.complete_document);
  const chunks = eligible.filter(item => !item.complete_document);
  const projects = [...new Set(chunks.map(item => item.project_id))];
  const projectChunks = projects.map(project => chunks.filter(item => item.project_id === project));
  const balanced = Array.from({ length: Math.max(0, ...projectChunks.map(group => group.length)) }, (_, index) =>
    projectChunks.flatMap(group => group[index] ? [group[index]] : [])).flat();
  return compact([...documents, ...balanced], 38);
}

function extractDatedDigest(route: Route, items: Evidence[]) {
  if (route.intent !== "single" || !/汇总|整理|列出|梳理/.test(route.query) || !/时间|日期|何时/.test(route.query)) return undefined;
  const named = quotedDocumentTitle(route.query);
  if (!named) return undefined;
  for (const item of items) {
    if (!item.complete_document || !isOfficial(item) || item.status !== "active" || !titleKey(item.title).includes(titleKey(named))) continue;
    const rows = passagesOf(item).flatMap(({ quote, section }) => {
      const title = quote.match(/^【[^】\n]{0,12}名称】([^\n]+)/)?.[1]?.trim();
      const date = quote.match(/^【(?:执行|生效|实施|开始)(?:时间|日期)】([^\n]+)/m)?.[1]?.trim();
      const summary = title && date ? title + " · " + date : !title && /^\*\s+/.test(quote) ? quote.replace(/^\*\s+/, "") : undefined;
      return summary ? [{ quote, section, summary, dated: Boolean(date) }] : [];
    });
    if (rows.filter(row => row.dated).length < 2 || rows.length > 16) continue;
    let previousSection = "";
    const lines = rows.flatMap(({ section, summary }) => {
      const heading = section !== previousSection ? section.split(" / ").at(-1) : undefined;
      previousSection = section;
      return [...(heading ? ["### " + heading] : []), "- " + summary + " [" + item.doc_id + "]"];
    });
    return {
      answer: ["根据《" + item.title + "》整理。 [" + item.doc_id + "]", ...lines].join("\n\n"),
      citations: mergeCitations(rows.map(({ section, quote }) => citation({ ...item, section_path: section }, quote))),
    };
  }
  return undefined;
}

export function extractiveAnswer(route: Route, items: Evidence[], action: Action, conflict?: Conflict) {
  const digest = action === "direct_answer" ? extractDatedDigest(route, items) : undefined;
  if (digest) return digest;
  const sections: { heading?: string; items: Evidence[]; limit: number; distinctDocuments?: boolean }[] = [];
  if (action === "surface_conflict_and_escalate" && conflict) {
    sections.push(
      { heading: "现行生效规则", items: conflict.official, limit: 4, distinctDocuments: true },
      { heading: "待确认群聊线索（未生效）", items: conflict.pending, limit: 3 },
    );
  } else if (route.intent === "compare") {
    for (const project of route.projects) {
      sections.push({ heading: projectById.get(project)?.name ?? project, items: items.filter(item => item.project_id === project), limit: 5 });
    }
  } else if (action === "answer_with_version_trace") {
    const historical = items.filter(item => item.status === "deprecated");
    if (historical.length) {
      sections.push(
        { heading: "现行与更新资料", items: items.filter(item => item.status === "active"), limit: 5 },
        { heading: "历史版本（已失效）", items: historical, limit: 4 },
      );
    } else {
      const notice = items.filter(item => /公告|通知|规则更新|规则速递|修订/.test(item.title));
      const main = items.filter(item => !notice.includes(item));
      if (notice.length && main.length) {
        sections.push(
          { heading: "现行更新通知", items: notice, limit: 4 },
          { heading: "相关主规则与历史表述", items: main, limit: 4 },
        );
      } else {
        sections.push({ heading: "可核对的现行资料", items, limit: 7 });
      }
    }
  } else {
    sections.push({ items, limit: 8 });
  }

  const extracted = sections.map(section => ({ ...section, ...extractGroup(section.items, route.query, section.limit, section.distinctDocuments) }));
  const answer = [
    "以下为知识库原文摘录（抽取式降级）。",
    ...extracted.map(section => [
      section.heading ? "### " + section.heading : "",
      section.text || "当前知识库证据不足，请补充对应规则名称或生效日期。",
    ].filter(Boolean).join("\n")),
    conflict?.owners.length ? "确认建议：继续按现行规则执行。请联系 " + conflict.owners.map(owner => {
      const project = conflict.pending.map(item => projectById.get(item.project_id))
        .find(entry => entry?.owner.split(/[（(]/)[0].trim() === owner);
      return project?.owner_contact ? owner + "（" + project.owner_contact + "）" : owner;
    }).join("、") + " 核实草案及适用范围。收到正式通知后，登记生效日、适用范围和来源，再更新知识库中的规则状态。" : "",
  ].filter(Boolean).join("\n\n");
  return { answer, citations: mergeCitations(extracted.flatMap(section => section.citations)) };
}

function compareVersionDocuments(items: Evidence[], query: string) {
  const full = rankNamedEvidence(items.filter(item => item.complete_document && isOfficial(item)), query);
  for (const current of full.filter(item => item.status === "active")) {
    const predecessor = full.find(item => item.status === "deprecated"
      && (item.superseded_by === current.doc_id || current.supersedes === item.doc_id));
    if (predecessor) return new Map([[current.doc_id, predecessor], [predecessor.doc_id, current]]);
  }
  return new Map<string, Evidence>();
}

function relevantPassages(chunks: Evidence[], query: string, budget: number) {
  const fragments = [...new Set(query.split(/[？！?。；;\n、，,]/).map(fragment => fragment.trim()).filter(fragment => fragment.length >= 5))];
  const topics = fragments.length > 1 ? [query, ...fragments.slice(0, 9)] : [query];
  const rankings = topics.map(fragment => selectExcerpts(chunks, fragment, 12));
  const seen = new Set<string>();
  const selected: string[] = [];
  let remaining = budget;
  function include(quote: string, section: string) {
    if (seen.has(quote)) return;
    const passage = (section ? "【章节】" + section + "\n" : "") + quote;
    if (passage.length + 2 > remaining) return;
    selected.push(passage);
    seen.add(quote);
    remaining -= passage.length + 2;
  }
  const tableSections = new Map<string, string[]>();
  for (const chunk of chunks.filter(item => item.complete_document)) {
    const passages = passagesOf(chunk);
    const boundaries = new Set(documentParagraphs(documentBody(chunk.text)).flatMap(paragraph => boundaryRows(paragraph, query)));
    for (const { section, quote } of passages) {
      if (boundaries.has(quote) && budget - remaining + quote.length <= Math.min(1_200, budget / 5)) include(quote, section);
      if (!/(?:^| \/ )表\s*[零一二三四五六七八九十\d]+\s*[：:、]/.test(section)
        || !/^【表格行】[^|：]{0,28}(?:范围|资格|门槛|条件)[^|：]{0,16}\s*(?:\||：)/.test(quote)) continue;
      const peers = tableSections.get(section) ?? [];
      peers.push(quote);
      tableSections.set(section, peers);
    }
  }
  for (const [index, fragment] of topics.entries()) {
    if (!/准入|门槛|资格|条件|要求|触发|失效/.test(fragment) || (index === 0 && topics.length > 1)) continue;
    const anchor = rankings[index].find(match => tableSections.has(match.section) && match.quote.startsWith("【表格行】"));
    if (!anchor) continue;
    include(anchor.quote, anchor.section);
    for (const peer of tableSections.get(anchor.section) ?? []) include(peer, anchor.section);
  }
  for (let index = 0; index < 12; index++) {
    for (const ranking of rankings) {
      const match = ranking[index];
      if (match) include(match.quote, match.section);
    }
  }
  return selected.join("\n\n");
}

function versionText(document: Evidence, counterpart: Evidence, budget: number, query: string) {
  const body = documentBody(document.text);
  if (body.length <= budget) return { text: body, coverage: "full" };
  const reference = new Set(passagesOf(counterpart).map(({ quote }) => normalized(quote).replace(/\s+/g, "")));
  const changed = passagesOf(document).filter(({ quote }) => !reference.has(normalized(quote).replace(/\s+/g, "")));
  const evidence = changed.map(({ quote }) => ({ ...document, text: quote }));
  const marked = selectExcerpts(evidence, query, 16).map(({ quote }) => quote);
  const topical = selectExcerpts([document], query, 12).map(({ quote }) => quote);
  const selected = [];
  let used = 0;
  for (const line of new Set([...marked, ...topical])) {
    if (used + line.length + 1 > budget) continue;
    selected.push(line);
    used += line.length + 1;
  }
  return { text: selected.join("\n"), coverage: "excerpts" };
}

export function evidenceForModel(items: Evidence[], query: string, versionReview = false) {
  const counterparts = versionReview ? compareVersionDocuments(items, query) : new Map<string, Evidence>();
  const projects = [...new Set(items.map(item => item.project_id))];
  const projectBudget = Math.floor((counterparts.size ? 29_000 : 25_000) / Math.max(projects.length, 1));
  return projects.flatMap(project => {
    const within = items.filter(item => item.project_id === project);
    const ids = [...new Set([...counterparts.keys()].filter(id => within.some(item => item.doc_id === id))
      .concat(within.map(item => item.doc_id)))].slice(0, projects.length > 1 ? 5 : 9);
    let remaining = projectBudget;
    const documents = [];
    for (const [index, id] of ids.entries()) {
      const chunks = within.filter(item => item.doc_id === id);
      const [item] = chunks;
      const counterpart = counterparts.get(id);
      const full = chunks.find(chunk => chunk.complete_document);
      const max = counterpart ? versionDocumentBudget : index === 0 ? 9_000 : full && index < 3 ? 5_500 : 2_200;
      const body = full ? documentBody(full.text) : "";
      const supportCount = ids.length - index - 1;
      const reserve = index === 0 && body && body.length <= Math.min(max, remaining - (supportCount * 300)) ? 300 : 520;
      const budget = Math.min(max, Math.max(0, remaining - supportCount * reserve));
      const document = full && counterpart ? versionText(full, counterpart, budget, query)
        : full && body.length <= budget ? { text: body, coverage: "full" }
          : { text: relevantPassages(chunks, query, budget), coverage: "excerpts" };
      if (!document.text) continue;
      remaining -= document.text.length;
      documents.push({
        doc_id: item.doc_id, project_id: item.project_id, title: item.title, status: item.status,
        authority_level: item.authority_level ?? "", owner: item.owner ?? "", effective_date: item.effective_date ?? "",
        ...(item.supersedes ? { supersedes: item.supersedes } : {}),
        ...(item.superseded_by ? { superseded_by: item.superseded_by } : {}), ...document,
      });
    }
    return documents;
  });
}

function claimsByCitation(answer: string, references: { id: string; start: number; end: number }[]) {
  let start = 0;
  let last: string[] = [];
  const claims = new Map<string, string[]>();
  for (const reference of references) {
    const text = answer.slice(start, reference.start).split("\n").at(-1)?.trim() ?? "";
    const clauses = text.split(/(?<=[。！？；])\s*/).filter(clause => /[A-Za-z0-9\u3400-\u9fff]/.test(clause));
    if (clauses.length) last = clauses;
    claims.set(reference.id, [...(claims.get(reference.id) ?? []), ...last]);
    start = reference.end;
  }
  return claims;
}

function checkModelAnswer(
  proposed: string, items: Evidence[], route: Route, action: Action, conflict?: Conflict,
  onRejected?: (reason: string) => void, localOnly = false,
) {
  const reject = (reason: string) => {
    onRejected?.(reason);
    return undefined;
  };
  const answer = proposed.trim();
  if (!answer || answer.length > 12_000 || /\]\([^)]+\)/.test(answer) || /(?:^|\n)[ \t]*(?:[-*+]|\d+[.)])$/.test(answer)) {
    return reject("response_format");
  }
  const references = readDocumentReferences(answer, new Set(items.map(item => item.doc_id)));
  if (!references?.ids.length) return reject("missing_or_unknown_reference");
  const used = references.ids.map(id => items.filter(item => item.doc_id === id));
  if (!localOnly && route.intent === "compare" && route.projects.some(project => !used.some(chunks => chunks[0].project_id === project))) {
    return reject("comparison_project_omitted");
  }
  if (!localOnly && action === "answer_with_version_trace" && items.some(item => item.status === "deprecated")
    && (!/历史|旧版|已失效/.test(answer) || !used.some(chunks => chunks[0].status === "deprecated")
      || !used.some(chunks => chunks[0].status === "active"))) return reject("version_evidence_omitted");
  if (!localOnly && conflict && (!/待确认|未生效/.test(answer) || !conflict.owners.every(owner => answer.includes(owner))
    || !used.some(chunks => chunks[0].status === "pending_confirmation")
    || !used.some(chunks => chunks[0].status === "active"))) return reject("conflict_evidence_omitted");
  const evidenceNumbers = new Set(used.flatMap(chunks => chunks.flatMap(item => factNumbers(item.text + "\n" + item.title + "\n" + (item.effective_date ?? "")))));
  const body = normalized(references.withoutReferences).replace(
    /^[ \t]*(?:#{1,6}[ \t]+)?(?:[-*+][ \t]+)?(?:\*{1,2})?(?:\(\d+\)|\d+(?:\.(?!\d)|[)、]|:(?!\d)))[ \t]*/gm, "",
  );
  const claimed = factNumbers(body);
  if (claimed.some(number => !evidenceNumbers.has(number))) return reject("unsupported_numeric_claim");
  const claims = claimsByCitation(answer, references.references);
  if (action === "answer_with_version_trace" && originalTextAbsence.test(references.withoutReferences)) {
    const fullIds = new Set(evidenceForModel(items, route.query, true)
      .filter(item => item.coverage === "full").map(item => item.doc_id));
    const asserted = [...claims].filter(([, contexts]) => contexts.some(context => originalTextAbsence.test(context)));
    if (!asserted.length || asserted.some(([id]) => !fullIds.has(id))) return reject("absence_without_full_document");
  }
  const citations = used.flatMap(chunks => {
    const focuses = [...new Set(claims.get(chunks[0].doc_id) ?? [])];
    const topics = focuses.flatMap(focus => focus.includes("、") ? focus.split("、").filter(topic =>
      topic.length >= 4 && topic.length <= 40 && /[\u3400-\u9fff]{4}/.test(topic)) : []);
    const excerpts = (focuses.length ? [...focuses, ...new Set(topics)] : [route.query]).flatMap(focus =>
      selectExcerpts(chunks, focus, 1, { matchNumbers: true }));
    return excerpts.map(({ item, quote }) => citation(item, quote));
  });
  return { answer, citations: mergeCitations(citations) };
}

export function validateModelAnswer(
  proposed: string, items: Evidence[], route: Route, action: Action, conflict?: Conflict,
  onRejected?: (reason: string) => void,
) {
  return checkModelAnswer(proposed, items, route, action, conflict, onRejected);
}

export function recoverGroundedAnswer(proposed: string, items: Evidence[], route: Route, action: Action, conflict?: Conflict) {
  if (conflict || route.intent === "compare" || (action === "direct_answer" && extractDatedDigest(route, items))) return undefined;
  const visible = evidenceForModel(items, route.query, action === "answer_with_version_trace").map(doc => ({
    ...items.find(item => item.doc_id === doc.doc_id)!, text: doc.text, complete_document: doc.coverage === "full",
  }));
  const ids = new Set(visible.map(item => item.doc_id));
  const blocks = proposed.split(/\n\s*\n|\n(?=[ \t]{0,3}(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]))/);
  const retained: string[] = [];
  const omitted: string[] = [];
  const seen = new Set<string>();
  for (const candidate of blocks) {
    const block = candidate.trim();
    if (block.length < 10 || /^#/.test(block)) continue;
    const refs = readDocumentReferences(block, ids);
    const last = refs?.references.at(-1);
    if (!last || /[\p{L}\d]/u.test(block.slice(last.end)) || !checkModelAnswer(block, visible, route, action, undefined, undefined, true)) {
      if (refs?.ids.length) omitted.push(...refs.ids);
      continue;
    }
    retained.push(block);
    for (const id of refs?.ids ?? []) seen.add(id);
  }
  if (retained.length < 2) return undefined;
  if (action === "answer_with_version_trace" && !items.some(item => item.status === "deprecated" && seen.has(item.doc_id))) {
    const historical = items.filter(item => isOfficial(item) && item.status === "deprecated" && omitted.includes(item.doc_id));
    const excerpts = selectExcerpts(historical, route.query, 2).filter(({ quote }) => /\d|修订|公告|执行|规则/.test(quote));
    if (excerpts.length) retained.push("### 历史资料（已失效）\n" + excerpts.map(({ item, quote }) =>
      "- " + quote + " [" + item.doc_id + "]").join("\n"));
  }
  return validateModelAnswer(retained.join("\n\n"), items, route, action);
}

export function withCitationDetails(result: { answer: string; citations: Citation[] }) {
  if (!result.citations.length) return result;
  const lines = result.citations.map(item => {
    const metadata = ["项目 " + item.project_id, item.authority_level && "权威度 " + item.authority_level,
      "状态 " + item.status, item.effective_date && "生效日期索引 " + item.effective_date].filter(Boolean);
    return "- [" + item.doc_id + "] " + metadata.join(" · ");
  });
  return { ...result, answer: result.answer + "\n\n### 引用出处\n" + lines.join("\n") };
}

export function primaryProjects(route: Route) {
  const shouldSearchGlobal = route.intent === "single" && route.projects[0] !== "global"
    && /平台(?:一般|严重|服务|通用)违规|营业执照主体.*违规|跨端连带|全平台通用|风控评审纪要|通用风控纪要/.test(route.query);
  return shouldSearchGlobal ? [...route.projects, "global" as ProjectId] : route.projects;
}
