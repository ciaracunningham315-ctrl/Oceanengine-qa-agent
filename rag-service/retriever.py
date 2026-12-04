"""ACL-filtered hybrid retrieval, related evidence and restricted-content probes."""

from collections import Counter, defaultdict
from datetime import date
from difflib import SequenceMatcher
import logging
import math
import re
from urllib.parse import urlsplit

import httpx

from embeddings import local_vector, normalize, provider_error, tokens
from store import CURRENT, HISTORY
from table_text import readable_tables
from vector_search import all_filters, any_value, exclude_values, query_vector


LANE_LIMIT = 12
RELATED_RELEVANCE_FLOOR = 0.12
TITLE_QUOTES = re.compile(r"《([^》]{3,160})》")
TOPIC_QUOTES = re.compile(r"[「“]([^」”]{2,32})[」”]")
TITLE_QUALIFIERS = re.compile(r"[（(]([^）)]{3,40})[）)]")
QUERY_PARTS = re.compile(r"[。！？?；;，,、：:\n]+")
DOCUMENT_URL = re.compile(r"https?://[^\s、。，；）)<>]+")
PENDING_CUES = ("传言", "群里", "听说", "待确认", "听群", "马上", "要把", "正式拍板")
SUBJECT_STOPWORDS = {
    "巨量千川", "巨量营销", "巨量广告", "巨量本地推", "本地推", "千川", "平台", "规则", "指引", "内部", "项目",
    "成本保障", "核算", "投放", "违规", "账户", "广告", "通知", "授权", "公司", "客户", "合作", "管理", "最新版",
    "消耗", "门槛", "最新", "具体", "重要", "是否", "问题", "政策", "攻略", "赔付", "执行", "技术", "审核",
}
QUERY_VERBS = {"提问", "询问", "麻烦", "请帮我", "帮我", "我们", "打听", "查一下", "请问", "分别", "想问", "请确认"}
FACET_STOPWORDS = SUBJECT_STOPWORDS | QUERY_VERBS | {"对比", "哪些", "什么", "分别", "区别", "差异", "规则", "通知"}
YEAR = re.compile(r"\b(20\d{2})\s*年")
log = logging.getLogger(__name__)


def related_ids(doc):
    return doc["related_l1_doc_ids"]


def scoped_links(doc, documents):
    return [doc_id for doc_id in related_ids(doc) if doc_id in documents]


def document_view(doc, project, visible, *, chunk=None, score=None):
    label = project["name"]
    section_path = chunk["section_path"] if chunk else doc["section_path"]
    body = chunk["body"] if chunk else doc["body"]
    header = (
        f"[项目: {doc['project_id']}({label}) | 权威度: {doc['authority_level']} | 状态: {doc['status']} | "
        f"生效日: {doc['effective_date'] or '未注明'} | 文档ID: {doc['doc_id']} | Owner: {doc['owner']}]\n"
        f"章节：{section_path}\n正文："
    )
    view = {
        **{key: doc[key] for key in (
            "doc_id", "title", "project_id", "scope", "category_group", "status", "owner", "authority_level",
            "effective_date", "updated_at", "ingested_at", "valid_until", "version", "source_url",
        )},
        "source_type": doc["authority_level"],
        "superseded_by": doc["superseded_by"] if doc["superseded_by"] in visible else None,
        "supersedes": doc["supersedes"] if doc["supersedes"] in visible else None,
        "related_l1_doc_ids": scoped_links(doc, visible),
        "section_path": section_path,
        "text": header + readable_tables(body),
    }
    if score is not None:
        view["score"] = round(score, 5)
    if chunk:
        view["chunk_id"] = chunk["chunk_id"]
    return view


def active_date_weight(doc):
    try:
        effective = date.fromisoformat(doc["effective_date"][:10])
    except (TypeError, ValueError):
        return 0
    days = max(0, (date.today() - effective).days)
    return 0.002 * math.exp(-days / 125)


def lexical_rank(query, chunks, docs):
    terms = set(tokens(query))
    features = {}
    document_frequency = Counter()
    lengths = []
    for chunk in chunks:
        doc = docs[chunk["doc_id"]]
        body = Counter(tokens(chunk["body"]))
        title = frozenset(tokens(doc["title"]))
        section = frozenset(tokens(chunk["section_path"]))
        features[chunk["chunk_id"]] = (body, title, section)
        document_frequency.update((set(body) | title | section).intersection(terms))
        lengths.append(sum(body.values()))
    if not lengths or not terms:
        return {}, {}, 0.0
    count = len(chunks)
    average = max(1, sum(lengths) / count)
    idf = {term: math.log1p((count - num + 0.5) / (num + 0.5)) for term, num in document_frequency.items()}
    scores = {}
    matches = {}
    for point, (body, title, section) in features.items():
        length_factor = 1.5 * (0.25 + 0.75 * sum(body.values()) / average)
        overlap = terms.intersection(set(body) | title | section)
        score = sum(
            idf[term] * (
                2.5 * body[term] / (body[term] + length_factor) + 1.25 * (term in title) + 0.45 * (term in section)
            )
            for term in overlap
        )
        if score:
            scores[point] = score
            matches[point] = overlap
    return scores, matches, max(scores.values(), default=0.0)


def normalize_alias(value):
    return re.sub(r"\s+", "", normalize(value))


def title_key(value):
    return re.sub(r"[^a-z0-9\u3400-\u9fff]", "", normalize(value))


def without_project_prefix(title, project):
    prefixes = sorted((title_key(alias) for alias in project["aliases"] if len(alias) >= 4), key=len, reverse=True)
    return next((title[len(prefix):] for prefix in prefixes if title.startswith(prefix)), title)


def focus_documents(query, docs, projects, historical):
    clean_query = title_key(query)
    quoted = [title_key(name) for name in TITLE_QUOTES.findall(query)]
    quoted_topics = {title_key(name) for name in TOPIC_QUOTES.findall(query)}
    qualifiers = {title_key(name) for name in TITLE_QUALIFIERS.findall(query)}
    strengths = {}
    for doc_id, doc in docs.items():
        if doc["authority_level"] != "L1_official_doc" or doc["status"] != "active":
            continue
        title = title_key(doc["title"])
        project = projects[doc["project_id"]]
        topic = without_project_prefix(title, project)
        if any(name == title or without_project_prefix(name, project) == topic for name in quoted):
            strengths[doc_id] = 1.0
            continue
        if len(title) >= 8 and title in clean_query:
            strengths[doc_id] = 0.95
            continue
        if len(topic) >= 8 and topic in clean_query:
            strengths[doc_id] = 0.88
            continue
        series = title_key(re.split(r"[-—（(]", doc["title"], maxsplit=1)[0])
        if len(series) >= 4 and series in quoted:
            strengths[doc_id] = 0.91
            continue
        doc_topics = {title_key(name) for name in TOPIC_QUOTES.findall(doc["title"])}
        mentions_branded_topic = any(
            title_key(alias) + name in clean_query for alias in project["aliases"] for name in doc_topics
        )
        if mentions_branded_topic and doc_topics & quoted_topics:
            strengths[doc_id] = 0.98
            continue
        if doc_topics & quoted_topics:
            strengths[doc_id] = 0.90
            continue
        if mentions_branded_topic:
            strengths[doc_id] = 0.87
            continue
        blocks = SequenceMatcher(None, topic, clean_query, autojunk=False).get_matching_blocks()
        title_qualifiers = {title_key(name) for name in TITLE_QUALIFIERS.findall(doc["title"])}
        if (blocks[0].a == 0 and blocks[0].size >= 4 and any(
            len(qualifier) >= 3 and name.startswith(qualifier)
            for name in title_qualifiers for qualifier in qualifiers
        )):
            strengths[doc_id] = 0.92
            continue
        shared = sum(block.size for block in blocks if block.size >= 2)
        longest = max(block.size for block in blocks)
        subjects = set(tokens(topic)) - FACET_STOPWORDS - {"保障", "使用"}
        if (longest >= 6 and shared >= 8 and shared / len(topic) >= 0.70
                and any(len(term) >= 2 and term in clean_query for term in subjects)):
            strengths[doc_id] = 0.54 + 0.20 * shared / len(topic)
    if not strengths:
        return set()
    best = max(strengths.values())
    minimum = best - 0.08
    if best == 1.0:
        minimum = best
    elif best >= 0.92:
        minimum = max(minimum, 0.92)
    primary = {doc_id for doc_id, score in strengths.items() if score >= minimum}
    if historical:
        primary |= {doc_id for doc_id, doc in docs.items() if doc["superseded_by"] in primary}
    return primary


def linked_publications(primary, docs, by_doc, lexical):
    def link_path(url):
        try:
            return urlsplit(url).path
        except ValueError:
            return None

    by_project_path = {
        (doc["project_id"], path): doc_id
        for doc_id, doc in docs.items() if doc["source_url"] and doc["status"] == "active"
        and doc["authority_level"] == "L1_official_doc"
        and (path := link_path(doc["source_url"]))
    }
    linked = set()
    for doc_id in primary:
        doc = docs[doc_id]
        if doc["status"] != "active":
            continue
        for url in DOCUMENT_URL.findall(doc["body"]):
            related = by_project_path.get((doc["project_id"], link_path(url)))
            if related and related not in primary:
                linked.add(related)
    if not linked:
        return set()
    best = max(sorted(linked), key=lambda item: max((lexical.get(chunk["chunk_id"], 0) for chunk in by_doc[item]), default=0))
    return {best}


def query_facets(query):
    return [facet for part in QUERY_PARTS.split(TITLE_QUOTES.sub(" ", query))
            if (facet := set(tokens(part)) - FACET_STOPWORDS) and any(len(term) >= 2 for term in facet)]


def select_focused(query, ordered, primary, by_doc, lexical, limit):
    candidates = [chunk for doc_id in sorted(primary) for chunk in by_doc[doc_id]]
    facets = query_facets(query)
    position = {point: index for index, point in enumerate(ordered)}
    best_lexical = max((lexical.get(chunk["chunk_id"], 0.0) for chunk in candidates), default=0.0)
    if not candidates or not best_lexical:
        return []
    matches = {}
    coverage = [0.0] * len(facets)
    for chunk in candidates:
        body = set(tokens(chunk["body"])) | set(tokens(chunk["section_path"].split(" / ")[-1]))
        matches[chunk["chunk_id"]] = [len(facet & body) / len(facet) for facet in facets]

    selected = []
    spread = Counter()
    sections = Counter()
    quota = min(len(candidates), max(1, (limit * 3 + 1) // 4))
    for _ in range(quota):
        def utility(chunk):
            point = chunk["chunk_id"]
            rank = position.get(point, len(ordered))
            novelty = sum(max(0, new - old) for new, old in zip(matches[point], coverage))
            section_key = (chunk["doc_id"], chunk["section_path"])
            return (
                0.52 * lexical.get(point, 0.0) / best_lexical + 0.28 / (1 + rank / 4)
                + 0.45 * novelty + 0.12 / (1 + spread[chunk["doc_id"]]) + 0.10 / (1 + sections[section_key])
            )

        chunk = max(candidates, key=utility)
        candidates.remove(chunk)
        selected.append(chunk)
        spread[chunk["doc_id"]] += 1
        sections[chunk["doc_id"], chunk["section_path"]] += 1
        coverage = [max(old, new) for old, new in zip(coverage, matches[chunk["chunk_id"]])]
    return selected


def alias_match(alias, query):
    name = normalize_alias(alias)
    if name.isascii() and name.isalnum():
        return bool(re.search(r"(?<![a-z0-9])" + re.escape(name) + r"(?![a-z0-9])", normalize(query)))
    return name in normalize_alias(query)


def route_profiles(store, query, category_groups, limit):
    filters = all_filters(any_value("category_group", category_groups)) if category_groups else None
    matches = query_vector(store.profile_index, local_vector(query), len(store.projects), filters)
    candidates = []
    for node, similarity in zip(matches.nodes, matches.similarities):
        profile = store.projects[node.metadata["project_id"]]
        aliases = profile["aliases"] + profile["slang_terms"] + [profile["name"], profile["project_id"]]
        matched = [alias for alias in aliases if alias_match(alias, query)]
        query_terms = set(tokens(query)) - SUBJECT_STOPWORDS
        subject_matches = query_terms.intersection(tokens(" ".join(profile["core_topics"])))
        score = max(0.0, similarity) * 0.52 + min(0.18, len(subject_matches) * 0.035)
        if matched:
            score = min(1.0, score + 0.47 + min(0.12, 0.025 * sum(len(alias) for alias in matched)))
        payload = {key: profile[key] for key in ("project_id", "category_group", "name", "owner")}
        candidates.append({**payload, "score": round(score, 5)})
    candidates.sort(key=lambda candidate: (-candidate["score"], candidate["project_id"]))
    return candidates[:limit]


def dense_rank(store, query, projects, statuses, acl, docs, diagnostics):
    filters = all_filters(any_value("project_id", projects), any_value("status", statuses), any_value("acl", acl))
    local = query_vector(store.chunk_indexes["local"], local_vector(query), LANE_LIMIT, filters, docs)
    lanes = [([point for point, similarity in zip(local.ids, local.similarities) if similarity >= 0.04], 1.0)]
    if store.embeddings.remote and not store.embedding_index_error:
        try:
            remote_query = store.embeddings.remote_vectors([query])[0]
            remote = query_vector(store.chunk_indexes["qwen"], remote_query, LANE_LIMIT, filters, docs)
            lanes.append((remote.ids, 1.0))
            diagnostics["embedding"] = store.embeddings.model
        except (httpx.HTTPError, KeyError, TypeError, ValueError) as error:
            diagnostics["embedding_error"] = provider_error(error)
            log.warning("DashScope query embedding degraded to local ranking: %s", diagnostics["embedding_error"])
    return lanes


def rerank_public(store, query, ordered, lookup, docs, diagnostics):
    if not store.reranker.remote:
        return ordered, {}
    candidates = [point for point in ordered if "public" in docs[lookup[point]["doc_id"]]["acl"]][:18]
    if not candidates:
        return ordered, {}
    contents = [store.indexed_text(docs[lookup[point]["doc_id"]], lookup[point]) for point in candidates]
    try:
        scores = store.reranker.rank(query, contents)
    except (httpx.HTTPError, KeyError, TypeError, ValueError) as error:
        diagnostics["rerank_error"] = provider_error(error)
        log.warning("DashScope rerank degraded to hybrid ranking: %s", diagnostics["rerank_error"])
        return ordered, {}
    diagnostics["rerank"] = store.reranker.model
    by_point = {point: scores[index] for index, point in enumerate(candidates)}
    public_order = iter(sorted(candidates, key=lambda point: -by_point[point]))
    return [next(public_order) if point in by_point else point for point in ordered], by_point


def pending_query_relevant(query, matched_terms, rank):
    looks_unconfirmed = any(cue in query for cue in PENDING_CUES) or ("传" in query and "群" in query)
    strength = len(matched_terms - SUBJECT_STOPWORDS)
    if looks_unconfirmed:
        return strength >= 3 and rank >= 0.64
    return rank >= 0.82 and strength >= 5


def linked_official_chunk(query_terms, doc, anchor_docs, chunks, lexical):
    if doc["authority_level"] != "L1_official_doc" or doc["status"] != "active" or not chunks:
        return None
    reference = re.compile(r"(?<![\w.:/-])" + re.escape(doc["doc_id"]) + r"(?![\w.:/-])", re.ASCII)
    contexts = []
    for anchor in anchor_docs:
        is_decision = anchor["status"] == "active" and anchor["supersedes"]
        is_pending = anchor["status"] == "pending_confirmation" and anchor["authority_level"] == "L3_chat_discussion"
        if anchor["project_id"] != doc["project_id"] or not (is_decision or is_pending):
            continue
        for clause in re.split(r"[。！？；;\n]", anchor["body"]):
            if reference.search(clause) and len(query_terms.intersection(tokens(clause))) >= 2:
                contexts.append(reference.sub(" ", clause))
    if not contexts:
        return None
    scores, _, strongest = lexical_rank(" ".join(contexts), chunks, {doc["doc_id"]: doc})
    if not strongest:
        return None
    best_query_score = max(lexical.get(chunk["chunk_id"], 0.0) for chunk in chunks)
    return max(chunks, key=lambda chunk: (
        0.75 * scores.get(chunk["chunk_id"], 0) / strongest
        + (0.25 * lexical.get(chunk["chunk_id"], 0.0) / best_query_score if best_query_score else 0.0)
    ))


def expand_related(query, docs, selected, by_doc, lexical, overlap, maximum, historical, predecessors):
    seen_chunks = {chunk["chunk_id"] for chunk in selected}
    selected_ids = {chunk["doc_id"] for chunk in selected}
    anchors = {doc_id for doc_id in selected_ids if docs[doc_id]["authority_level"] == "L1_official_doc"}
    query_terms = set(tokens(query)) - SUBJECT_STOPWORDS - QUERY_VERBS
    ranked = []
    pending = []
    for doc_id, doc in docs.items():
        if doc["authority_level"] == "L1_internal_restricted":
            continue
        outgoing = {item for item in selected_ids if doc_id in related_ids(docs[item])}
        focused = (
            linked_official_chunk(query_terms, doc, [docs[item] for item in sorted(outgoing)], by_doc[doc_id], lexical)
            if outgoing else None
        )
        if doc_id in selected_ids and (not focused or focused["chunk_id"] in seen_chunks):
            continue
        related = anchors.intersection(related_ids(doc)) | outgoing
        pair = historical and (
            doc["superseded_by"] in selected_ids or any(docs[item]["superseded_by"] == doc_id for item in selected_ids)
        )
        if predecessors and doc["status"] == "deprecated" and doc_id not in predecessors:
            continue
        if not pair and not related:
            continue
        if doc["status"] == "deprecated" and not pair:
            continue
        strongest = focused or max(by_doc[doc_id], key=lambda chunk: lexical.get(chunk["chunk_id"], 0.0), default=None)
        match = strongest["chunk_id"] if strongest else None
        relevance = lexical.get(match, 0.0) / maximum if maximum else 0.0
        is_pending = doc["status"] == "pending_confirmation"
        if not pair and not focused and (
            relevance < RELATED_RELEVANCE_FLOOR
            or (is_pending and not pending_query_relevant(query, overlap.get(match, set()), relevance))
        ):
            continue
        anchor_relevance = max(
            (lexical.get(chunk["chunk_id"], 0.0) / maximum for anchor in outgoing for chunk in by_doc[anchor]),
            default=0.0,
        ) if maximum else 0.0
        if pair:
            priority = 3.0
        elif focused:
            priority = 2.0 + relevance
        else:
            priority = relevance + 0.40 * is_pending + 0.60 * anchor_relevance
        ranked.append((priority, doc_id, strongest if focused or len(doc["body"]) > 1200 else None))
        if is_pending:
            pending.append(doc_id)
    ranked.sort(key=lambda item: (-item[0], item[1]))
    return [(doc_id, chunk) for _, doc_id, chunk in ranked[:2]], pending


def restricted_title_matches(doc, query):
    query_normalized = normalize_alias(query)
    title_terms = {
        term for term in tokens(doc["title"])
        if term not in SUBJECT_STOPWORDS and len(term) >= 2 and not term.isdigit()
    }
    overlap = {term for term in title_terms if term in query_normalized}
    return len(overlap) if len(overlap) / max(1, len(title_terms)) >= 0.26 else 0


def has_evidence(query, top_chunks, docs, overlaps, lexical, strongest):
    if not top_chunks or strongest < 2.5:
        return False
    requested_years = {int(year) for year in YEAR.findall(query)}
    if requested_years and min(requested_years) > date.today().year:
        date_mentions = " ".join(
            item["body"] + " " + (docs[item["doc_id"]]["effective_date"] or "") for item in top_chunks
        )
        if not any(str(year) in date_mentions for year in requested_years):
            return False
    supported = set().union(*(overlaps.get(item["chunk_id"], set()) for item in top_chunks))
    query_terms = set(tokens(query)) - SUBJECT_STOPWORDS - QUERY_VERBS
    significant = {term for term in query_terms if not term.isdigit() and len(term) >= 2}
    matched = significant.intersection(supported)
    if significant and len(matched) < min(2, len(significant)):
        return False
    if len(significant) >= 7:
        best_chunk = max(len(significant.intersection(overlaps.get(item["chunk_id"], set()))) for item in top_chunks)
        if len(matched) / len(significant) < 0.28 or best_chunk / len(significant) < 0.22:
            return False
    return max((lexical.get(chunk["chunk_id"], 0.0) for chunk in top_chunks), default=0.0) >= strongest * 0.52


def search(store, db, query, projects, acl, historical, limit):
    statuses = HISTORY if historical else CURRENT
    docs = store.eligible_docs(db, projects, statuses, acl)
    empty_conflict = {"has_pending_conflict": False, "pending_doc_ids": [], "owner": None}
    diagnostics = {"embedding": "local", "rerank": "local", "embedding_index_error": store.embedding_index_error}
    if not docs:
        return {
            "chunks": [], "expanded_docs": [], "conflict_signals": empty_conflict,
            "has_sufficient_evidence": False, "retrieval": diagnostics,
        }
    chunks = store.chunks(db, docs)
    by_doc = defaultdict(list)
    for chunk in chunks:
        by_doc[chunk["doc_id"]].append(chunk)
    lookup = {chunk["chunk_id"]: chunk for chunk in chunks}
    lexical, overlap, lexical_top = lexical_rank(query, chunks, docs)
    sparse = sorted(lexical, key=lambda chunk_id: (-lexical[chunk_id], chunk_id))[:LANE_LIMIT]
    rrf = defaultdict(float)
    lanes = dense_rank(store, query, projects, statuses, acl, docs, diagnostics) + [(sparse, 1.20)]
    for lane, weight in lanes:
        for rank, chunk_id in enumerate(lane, start=1):
            if chunk_id in lookup:
                rrf[chunk_id] += weight / (30 + rank)
    for point, value in rrf.items():
        doc = docs[lookup[point]["doc_id"]]
        proportion = lexical.get(point, 0.0) / lexical_top if lexical_top else 0.0
        rrf[point] = value + active_date_weight(doc) + 0.026 * proportion
    ordered = sorted(rrf, key=lambda item: (-rrf[item], lookup[item]["doc_id"], lookup[item]["chunk_index"]))
    ordered = [point for point in ordered if (
        (doc := docs[lookup[point]["doc_id"]])["authority_level"] != "L1_internal_restricted"
        or restricted_title_matches(doc, query) >= 2
    )]
    matching_pending = set()
    if lexical_top:
        matching_pending = {
            chunk["doc_id"] for chunk in chunks if docs[chunk["doc_id"]]["status"] == "pending_confirmation"
            and pending_query_relevant(
                query, overlap.get(chunk["chunk_id"], set()), lexical.get(chunk["chunk_id"], 0) / lexical_top,
            )
        }
    ordered = [point for point in ordered if (
        (doc_id := lookup[point]["doc_id"]) in matching_pending or docs[doc_id]["status"] != "pending_confirmation"
    )]
    primary = focus_documents(query, docs, store.projects, historical)
    predecessors = {doc_id for doc_id in primary if docs[doc_id]["status"] == "deprecated"}
    if historical and predecessors:
        ordered = [point for point in ordered if (
            (doc_id := lookup[point]["doc_id"]) in primary or docs[doc_id]["status"] != "deprecated"
        )]
        primary |= linked_publications(primary, docs, by_doc, lexical)
    ordered, reranked = rerank_public(store, query, ordered, lookup, docs, diagnostics)
    selected = select_focused(query, ordered, primary, by_doc, lexical, limit) if primary else []
    selected_points = {chunk["chunk_id"] for chunk in selected}
    spread = Counter(chunk["doc_id"] for chunk in selected)
    for point in ordered:
        chunk = lookup[point]
        doc_id = chunk["doc_id"]
        if len(selected) == limit:
            break
        if point in selected_points or spread[doc_id] >= max(2, (limit + 1) // 2):
            continue
        spread[doc_id] += 1
        selected.append(chunk)
    selected_docs = set(spread)
    expanded, related_pending = expand_related(
        query, docs, selected, by_doc, lexical, overlap, lexical_top, historical, predecessors,
    )
    expanded_ids = {doc_id for doc_id, _ in expanded}
    visible_ids = set(docs)
    if not historical:
        visible_ids.update(store.eligible_docs(db, projects, ("deprecated",), acl))
    anchors = {
        doc_id for doc_id in selected_docs | expanded_ids if docs[doc_id]["authority_level"] == "L1_official_doc"
    }
    direct_pending = []
    for chunk in selected:
        doc = docs[chunk["doc_id"]]
        if doc["doc_id"] in matching_pending and anchors.intersection(related_ids(doc)):
            direct_pending.append(doc["doc_id"])
    pending_ids = sorted(set(direct_pending) | set(related_pending).intersection(expanded_ids))
    chunk_views = []
    for chunk in selected:
        doc = docs[chunk["doc_id"]]
        point = chunk["chunk_id"]
        score = rrf.get(point, 0.026 * lexical.get(point, 0.0) / lexical_top if lexical_top else 0.0)
        view = document_view(doc, store.projects[doc["project_id"]], visible_ids, chunk=chunk, score=score)
        if point in reranked:
            view["rerank_score"] = round(reranked[point], 5)
        chunk_views.append(view)
    expanded_views = [
        document_view(docs[doc_id], store.projects[docs[doc_id]["project_id"]], visible_ids, chunk=chunk)
        for doc_id, chunk in expanded
    ]
    for doc_id in sorted(primary & selected_docs - expanded_ids):
        doc = docs[doc_id]
        if len(by_doc[doc_id]) > 1 and len(doc["body"]) <= 3600:
            view = document_view(doc, store.projects[doc["project_id"]], visible_ids)
            expanded_views.append({**view, "complete_document": True})
    return {
        "chunks": chunk_views,
        "expanded_docs": expanded_views,
        "has_sufficient_evidence": has_evidence(query, selected, docs, overlap, lexical, lexical_top),
        "retrieval": diagnostics,
        "conflict_signals": {
            "has_pending_conflict": bool(pending_ids),
            "pending_doc_ids": pending_ids,
            "owner": docs[pending_ids[0]]["owner"] if pending_ids else None,
        },
    }


def blind_probe(store, db, query, projects, acl):
    empty = {"blocked_by_acl": False, "restricted_owner": None}
    docs = store.probe_metadata(db, projects, CURRENT, acl)
    if not docs:
        return empty
    clauses = [any_value("project_id", projects), any_value("status", CURRENT)]
    if acl:
        clauses.append(exclude_values("acl", acl))
    matches = query_vector(store.chunk_indexes["local"], local_vector(query), LANE_LIMIT, all_filters(*clauses), docs)
    scored = []
    for node, similarity in zip(matches.nodes, matches.similarities):
        doc = docs[node.metadata["doc_id"]]
        overlap = restricted_title_matches(doc, query)
        if overlap >= 2 and similarity >= 0.10:
            scored.append((similarity + 0.10 * overlap, doc["doc_id"]))
    if not scored:
        return empty
    _, doc_id = max(scored)
    owner = docs[doc_id]["owner"].split("（", 1)[0]
    return {"blocked_by_acl": True, "restricted_owner": owner}


def version_chain(store, db, document, projects, acl):
    visible = store.eligible_docs(db, projects, (*CURRENT, "deprecated"), acl)
    descendants = defaultdict(list)
    for doc in visible.values():
        if doc["superseded_by"] in visible:
            descendants[doc["superseded_by"]].append(doc["doc_id"])
    chain = []
    seen = {document["doc_id"]}
    queue = [document["doc_id"]]
    while queue and len(chain) < 10:
        current = visible[queue.pop(0)]
        neighbors = descendants[current["doc_id"]] + [current["superseded_by"]]
        for doc_id in neighbors:
            if doc_id in seen or doc_id not in visible or len(chain) == 10:
                continue
            seen.add(doc_id)
            queue.append(doc_id)
            doc = visible[doc_id]
            chain.append(document_view(doc, store.projects[doc["project_id"]], visible))
    return chain, visible
