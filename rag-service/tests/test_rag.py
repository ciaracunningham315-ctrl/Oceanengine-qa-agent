import json
import sqlite3
from pathlib import Path

import httpx
import os
import pytest
from fastapi.testclient import TestClient

from app import app
from chunker import chunk_document
from embeddings import Embeddings, REMOTE_DIMENSIONS, Reranker
from retriever import focus_documents
from store import CHUNKS, match_any
from qdrant_client import models


SUITE = Path(os.getenv("KB_SUITE_DIR", Path(__file__).resolve().parents[2] / "data" / "suite"))


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("KB_SUITE_DIR", str(SUITE))
        patch.setenv("KB_STORAGE_DIR", str(tmp_path_factory.mktemp("rag")))
        patch.setenv("RAG_EMBEDDING_PROVIDER", "local")
        patch.setenv("RAG_RERANK_PROVIDER", "local")
        patch.delenv("RAG_INTERNAL_TOKEN", raising=False)
        with TestClient(app, raise_server_exceptions=False) as api:
            yield api


@pytest.fixture(scope="module")
def questions():
    return {question["id"]: question for question in json.loads((SUITE / "评测与配置" / "eval_dataset.json").read_text())}


def body_for(question):
    return {
        "query": question["query"], "allowed_projects": question["target_projects"], "user_role": question["user_role"],
    }


def search(api, body):
    response = api.post("/kb/search", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def ids(result):
    return {chunk["doc_id"] for chunk in result["chunks"] + result["expanded_docs"]}


def test_index_and_routing(client):
    assert client.get("/health").json()["documents"] == 162
    assert client.get("/health").json()["chunks"] > 162
    route = client.post("/kb/route-profiles", json={
        "category_groups": ["CAT_COMMERCIAL_ADS"], "route_query": "QC 全域推直播",
    }).json()["candidates"]
    assert route[0]["project_id"] == "qianchuan"
    assert {candidate["project_id"] for candidate in route} == {"qianchuan", "local_ads", "ocean_ad"}


def test_table_splitting_and_short_announcements():
    table = "| 规则 | 门槛 |\n| --- | --- |\n| 成交 | ≥6 |"
    html = '<table>\n<tr><th rowspan="2">首列</th><td>1</td></tr>\n<tr><td>2</td></tr>\n</table>'
    source = "## 标题\n\n" + "背景" * 620 + "\n\n统计口径如下\n\n" + table + "\n\n分组解释\n\n" + html
    chunks = chunk_document(source, "导读")
    assert any("统计口径如下\n\n" + table in chunk for _, chunk in chunks)
    assert any("分组解释\n\n" + html in chunk for _, chunk in chunks)
    short = "# 通知\n\n## 生效日期\n2026-09-17\n\n## 数据回传\n直播 2 天，商品 8 天"
    assert chunk_document(short, "公告") == [("公告", short)]


@pytest.mark.parametrize("question,owner,private_doc", [
    ("Q35", "赵敏", "sim:ACL_01"), ("Q36", "陈明", "sim:ACL_02"), ("Q37", "周涛", "sim:ACL_04"),
])
def test_blind_probe_role_authority_and_existence(client, questions, question, owner, private_doc):
    request = {**body_for(questions[question]), "user_acl": ["public", "finance_admin"]}
    result = search(client, request)
    assert private_doc not in ids(result)
    assert result["has_sufficient_evidence"] is False
    response = client.post("/kb/blind-acl-probe", json=request)
    assert response.json() == {"blocked_by_acl": True, "restricted_owner": owner}
    assert client.get(f"/kb/doc/{private_doc}", params={"user_role": request["user_role"]}).status_code == 404
    assert client.get(f"/kb/doc/{private_doc}", params={"user_role": "finance_admin"}).status_code == 200
    response = client.post("/kb/blind-acl-probe", json={**request, "user_role": "finance_admin"})
    assert response.json() == {"blocked_by_acl": False, "restricted_owner": None}


@pytest.mark.parametrize("question", ["Q38", "Q39", "Q40"])
def test_corpus_boundary_is_not_acl_block(client, questions, question):
    request = body_for(questions[question])
    assert search(client, request)["has_sufficient_evidence"] is False
    assert client.post("/kb/blind-acl-probe", json=request).json() == {"blocked_by_acl": False, "restricted_owner": None}


@pytest.mark.parametrize("question,pending", [
    ("Q26", None), ("Q29", "sim:L3_CHAT_01"), ("Q30", "sim:L3_CHAT_02"),
    ("Q31", "sim:L3_CHAT_03"), ("Q32", "sim:L3_CHAT_04"), ("Q33", None), ("Q44", None),
])
def test_pending_conflict_needs_relevant_evidence(client, questions, question, pending):
    result = search(client, body_for(questions[question]))
    assert result["conflict_signals"]["pending_doc_ids"] == ([pending] if pending else [])
    assert all(chunk["project_id"] in questions[question]["target_projects"] for chunk in result["chunks"] + result["expanded_docs"])


def test_local_ads_rejection_work_order_excludes_coupon_rumor(client, questions):
    results = search(client, body_for(questions["Q43"]))
    assert results["chunks"][0]["doc_id"] == "sim:L2_MTG_03"
    assert not {"sim:L3_CHAT_03", "local_ads:131821"}.intersection(ids(results))
    assert results["conflict_signals"]["has_pending_conflict"] is False
    applied = client.post("/kb/feedback/apply", json={"scenario_id": "CL03"})
    try:
        after = search(client, body_for(questions["Q43"]))
        assert after["chunks"][0]["doc_id"] == "sim:UPD_03_v2"
        assert not {"sim:L3_CHAT_03", "local_ads:131821"}.intersection(ids(after))
        assert after["conflict_signals"]["has_pending_conflict"] is False
    finally:
        client.post(f"/kb/feedback/rollback/{applied.json()['version_tag']}")
    coupons = search(client, body_for(questions["Q31"]))
    assert {"sim:L3_CHAT_03", "local_ads:131821"}.issubset(ids(coupons))
    assert coupons["conflict_signals"]["pending_doc_ids"] == ["sim:L3_CHAT_03"]


def test_related_official_excerpt_covers_roi_clause_across_update_and_rollback(client, questions):
    request = body_for(questions["Q42"])

    def verify(status):
        result = search(client, request)
        official = [
            item for item in result["chunks"] + result["expanded_docs"]
            if item["authority_level"] == "L1_official_doc" and "二、违规行为" in item["section_path"]
            and "不超过9倍" in item["text"] and "不超过3倍" in item["text"]
        ]
        assert any(item["doc_id"] == "qianchuan:207980" for item in official)
        assert result["conflict_signals"]["has_pending_conflict"] == (status == "pending_confirmation")
        assert ("sim:UPD_02_v2" if status == "active" else "sim:L3_CHAT_02") in ids(result)

    verify("pending_confirmation")
    applied = client.post("/kb/feedback/apply", json={"scenario_id": "CL02"})
    try:
        verify("active")
    finally:
        client.post(f"/kb/feedback/rollback/{applied.json()['version_tag']}")
    verify("pending_confirmation")


def test_historical_pair_respects_project_and_status(client, questions):
    current = search(client, body_for(questions["Q22"]))
    assert "qianchuan:256419" not in ids(current)
    historical = search(client, {**body_for(questions["Q22"]), "include_deprecated": True})
    assert {"qianchuan:207980", "qianchuan:256419"}.issubset(ids(historical))
    path = "/kb/doc/qianchuan:207980"
    version_result = client.get(path, params={"user_role": "general_ops", "include_version_chain": True}).json()
    assert [item["doc_id"] for item in version_result["version_chain"]] == ["qianchuan:256419"]
    assert client.get(path, params={"user_role": "general_ops", "allowed_projects": "ocean_ad"}).status_code == 404


def test_named_version_search_keeps_the_qualified_rule_and_its_predecessor():
    def official(title, status="active", successor=None):
        return {
            "title": title, "status": status, "authority_level": "L1_official_doc",
            "project_id": "project", "superseded_by": successor,
        }

    documents = {
        "ordinary": official("【示例项目】订单交易核算规则"),
        "qualified": official("【示例项目】订单交易核算规则（新客奖励）"),
        "old_ordinary": official("订单交易核算规则", "deprecated", "ordinary"),
        "old_qualified": official("订单交易核算规则（新客奖励）", "deprecated", "qualified"),
    }
    projects = {"project": {"aliases": ["示例项目"]}}
    query = "请比较《示例项目订单交易核算规则（新客奖励）》目前版本与上一版的不同之处。"
    assert focus_documents(query, documents, projects, True) == {"qualified", "old_qualified"}


def test_named_short_publication_keeps_all_sections_and_effective_dates(client):
    result = search(client, {
        "query": "请把巨量本地推最新一期《规则速递》的规则调整、素材解读、治理公告和执行日期汇总一下。",
        "allowed_projects": ["local_ads"], "user_role": "general_ops",
    })
    assert result["chunks"][0]["title"].startswith("规则速递-")
    complete = [item for item in result["expanded_docs"] if item.get("complete_document")]
    assert len(complete) == 1
    assert all(label in complete[0]["text"] for label in ("规则速递", "素材审核规则解读", "治理公告", "执行时间"))


def test_llamaindex_executes_all_qdrant_prefilters(client, questions, monkeypatch):
    query_points = app.state.store.qdrant.query_points
    captured = []

    def trace(*args, **kwargs):
        captured.append(kwargs["query_filter"])
        return query_points(*args, **kwargs)

    monkeypatch.setattr(app.state.store.qdrant, "query_points", trace)
    request = body_for(questions["Q35"])
    search(client, request)
    client.post("/kb/blind-acl-probe", json=request)
    assert len(captured) == 2
    search_filter, probe_filter = captured
    conditions = search_filter.must[1].must
    assert {condition.key: set(condition.match.any) for condition in conditions} == {
        "project_id": {"global"}, "status": {"active", "pending_confirmation"}, "acl": {"public", "general_ops"},
    }
    assert "sim:ACL_01" not in search_filter.must[0].match.any
    assert "sim:ACL_01" in probe_filter.must[0].match.any
    assert set(probe_filter.must[1].must[-1].must_not[0].match.any) == {"public", "general_ops"}


def test_custom_updates_hide_inaccessible_documents_and_require_project_writers(client):
    endpoint = "/kb/feedback/apply"
    build = lambda old, replacement: {"deprecated_doc_ids": [old], "new_active_doc_id": replacement}
    for operator in ("general_ops", "qianchuan_ops", "陈明", "demo"):
        response = client.post(endpoint, json={"custom_update": build("sim:L2_MTG_01", "sim:UPD_01_v2"), "operator": operator})
        assert response.status_code == 404
    requests = [
        build("nonexistent:old", "sim:UPD_01_v2"),
        build("sim:ACL_01", "sim:UPD_01_v2"),
        build("sim:L2_MTG_01", "nonexistent:next"),
        build("sim:L2_MTG_01", "sim:ACL_01"),
    ]
    responses = [client.post(endpoint, json={"custom_update": custom, "operator": "ocean_ad_ops"}) for custom in requests]
    assert {response.status_code for response in responses} == {404}
    assert all(response.json() == responses[0].json() for response in responses)


def test_custom_update_and_rollback_check_operator_and_acl(client):
    response = client.post("/kb/feedback/apply", json={
        "operator": "finance_admin",
        "custom_update": {
            "deprecated_doc_ids": ["sim:ACL_01"],
            "new_document": {
                "doc_id": "test:custom_private_v2", "title": "测试受限替代版本", "text": "测试专用材料",
                "project_id": "global", "authority_level": "L1_internal_restricted",
            },
        },
    })
    assert response.status_code == 200, response.text
    tag = response.json()["version_tag"]
    doc_id = response.json()["activated_id"]
    assert doc_id.startswith("custom:global:")
    assert client.get("/kb/feedback/status").json() == {"active_updates": []}
    assert client.get(f"/kb/doc/{doc_id}", params={"user_role": "general_ops"}).status_code == 404
    undo = f"/kb/feedback/rollback/{tag}"
    unauthorized = client.post(undo, json={"operator": "ocean_ad_ops"})
    unknown = client.post("/kb/feedback/rollback/unknown", json={"operator": "ocean_ad_ops"})
    assert unauthorized.status_code == unknown.status_code == 404
    assert unauthorized.json() == unknown.json()
    assert client.post(undo, json={"operator": "finance_admin"}).json()["restored_ids"] == ["sim:ACL_01"]
    assert client.post(undo, json={"operator": "ocean_ad_ops"}).json() == unknown.json()


def test_project_writer_can_apply_and_rollback_matching_custom_update(client):
    payload = {"custom_update": {"deprecated_doc_ids": ["sim:L2_MTG_01"], "new_active_doc_id": "sim:UPD_01_v2"}}
    applied = client.post("/kb/feedback/apply", json={**payload, "operator": "ocean_ad_ops"})
    assert applied.status_code == 200, applied.text
    undo = f"/kb/feedback/rollback/{applied.json()['version_tag']}"
    assert client.post(undo, json={"operator": "local_ads_ops"}).status_code == 404
    assert client.post(undo, json={"operator": "ocean_ad_ops"}).status_code == 200


def test_custom_document_label_does_not_probe_hidden_source_ids(client):
    response = client.post("/kb/feedback/apply", json={
        "operator": "ocean_ad_ops",
        "custom_update": {
            "deprecated_doc_ids": ["sim:L2_MTG_01"],
            "new_document": {"doc_id": "sim:ACL_01", "title": "更新测试", "text": "团队规则更新", "project_id": "ocean_ad"},
        },
    })
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["activated_id"].startswith("custom:ocean_ad:")
    assert result["activated_id"] != "sim:ACL_01"
    assert client.get("/kb/doc/sim:ACL_01", params={"user_role": "ocean_ad_ops"}).status_code == 404
    assert client.post(f"/kb/feedback/rollback/{result['version_tag']}", json={"operator": "ocean_ad_ops"}).status_code == 200


@pytest.mark.parametrize("scenario,questions_id,old,new,previous_status", [
    ("CL01", "Q41", "sim:L2_MTG_01", "sim:UPD_01_v2", "active"),
    ("CL02", "Q42", "sim:L3_CHAT_02", "sim:UPD_02_v2", "pending_confirmation"),
    ("CL03", "Q43", "sim:L2_MTG_03", "sim:UPD_03_v2", "active"),
])
def test_update_and_rollback(client, questions, scenario, questions_id, old, new, previous_status):
    request = body_for(questions[questions_id])
    before = search(client, request)
    assert old in ids(before)
    assert new not in ids(before)
    assert client.get(f"/kb/doc/{new}").status_code == 404
    response = client.post("/kb/feedback/apply", json={"scenario_id": scenario})
    assert response.status_code == 200, response.text
    tag = response.json()["version_tag"]
    assert client.post("/kb/feedback/apply", json={"scenario_id": scenario}).json()["version_tag"] == tag
    assert client.get("/kb/feedback/status").json()["active_updates"] == [{"scenario_id": scenario, "version_tag": tag}]
    after = search(client, request)
    assert new in ids(after)
    assert old not in ids(after)
    previous = client.get(f"/kb/doc/{old}", params={"include_version_chain": True}).json()
    assert previous["status"] == "deprecated"
    assert previous["superseded_by"] == new
    assert previous["version_chain"][0]["doc_id"] == new
    assert client.post(f"/kb/feedback/rollback/{tag}").json()["restored_ids"] == [old]
    assert client.post(f"/kb/feedback/rollback/{tag}").json()["restored_ids"] == [old]
    assert client.get("/kb/feedback/status").json()["active_updates"] == []
    assert client.get(f"/kb/doc/{old}").json()["status"] == previous_status
    assert client.get(f"/kb/doc/{new}").status_code == 404


def test_partial_index_write_recovers_sqlite_and_qdrant(client, monkeypatch):
    store = app.state.store
    original = store.qdrant.set_payload
    calls = 0

    def fail_second(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise RuntimeError("injected Qdrant write failure")
        return original(*args, **kwargs)

    monkeypatch.setattr(store.qdrant, "set_payload", fail_second)
    assert client.post("/kb/feedback/apply", json={"scenario_id": "CL01"}).status_code == 500
    assert client.get("/kb/feedback/status").json()["active_updates"] == []
    assert client.get("/kb/doc/sim:L2_MTG_01").json()["status"] == "active"
    with store.connect() as db:
        assert store.setting(db, "dirty_docs") == []
    points, _ = store.qdrant.scroll(
        CHUNKS, scroll_filter=models.Filter(must=[match_any("doc_id", ["sim:L2_MTG_01", "sim:UPD_01_v2"])]),
    )
    assert {point.payload["doc_id"]: point.payload["status"] for point in points} == {
        "sim:L2_MTG_01": "active", "sim:UPD_01_v2": "pending_update",
    }


def test_ingest_pending_and_confirmed(client):
    for doc_id, text, expected in [
        ("notes:pending", "巨量千川团队讨论：补充海棠计划风险分层，待确认。", "pending_confirmation"),
        ("notes:confirmed", "已拍板结论：巨量千川团队每周复查蓝莓计划数据。", "active"),
    ]:
        response = client.post("/kb/ingest-unstructured", json={"doc_id": doc_id, "raw_text": text})
        assert response.status_code == 200, response.text
        assert response.json()["status"] == expected
        assert response.json()["project_id"] == "qianchuan"
        assert client.get(f"/kb/doc/{doc_id}").json()["status"] == expected


def test_embedding_request_and_persistent_cache(tmp_path, monkeypatch):
    monkeypatch.setenv("RAG_EMBEDDING_PROVIDER", "dashscope")
    monkeypatch.setenv("DASHSCOPE_API_KEY", "test-key")
    requests = []

    def mock(request):
        data = json.loads(request.content)
        requests.append(data)
        return httpx.Response(200, json={"data": [
            {"index": index, "embedding": [1.0] * REMOTE_DIMENSIONS} for index in range(len(data["input"]))
        ]})

    path = tmp_path / "embedding_cache.db"
    provider = Embeddings(path)
    provider.client.close()
    provider.client = httpx.Client(transport=httpx.MockTransport(mock))
    try:
        result = provider.remote_vectors(["公开材料"], cache_documents=True)
        assert result[0] == [1.0] * REMOTE_DIMENSIONS
        assert provider.remote_vectors(["公开材料"], cache_documents=True) == result
        assert len(requests) == 1
        assert requests[0]["model"] == "text-embedding-v4"
        with sqlite3.connect(path) as db:
            assert db.execute("SELECT count(*) FROM embeddings").fetchone()[0] == 1
    finally:
        provider.close()


@pytest.mark.parametrize("native", [False, True])
def test_rerank_protocol_and_filtered_documents(native, client, questions, monkeypatch):
    monkeypatch.setenv("RAG_RERANK_PROVIDER", "dashscope")
    monkeypatch.setenv("DASHSCOPE_API_KEY", "test-key")
    monkeypatch.setenv("RAG_DASHSCOPE_RERANK_URL", "https://mock.example/" + ("api/v1/services/rerank" if native else "reranks"))
    provider = Reranker()
    provider.client.close()
    requested = []

    def mock(request):
        data = json.loads(request.content)
        assert data["model"] == "qwen3-rerank"
        documents = data["input"]["documents"] if native else data["documents"]
        requested.extend(documents)
        assert all("T+45" not in item and "4.5%" not in item for item in documents)
        results = {"results": [{"index": index, "relevance_score": 0.7} for index in range(len(documents))]}
        return httpx.Response(200, json={"output": results} if native else results)

    provider.client = httpx.Client(transport=httpx.MockTransport(mock))
    monkeypatch.setattr(app.state.store, "reranker", provider)
    request = {**body_for(questions["Q35"]), "user_role": "finance_admin"}
    try:
        result = search(client, request)
        assert result["retrieval"]["rerank"] == "qwen3-rerank"
        assert requested
        assert "sim:ACL_01" in ids(result)
        count = len(requested)
        assert client.post("/kb/blind-acl-probe", json=body_for(questions["Q35"])).status_code == 200
        assert len(requested) == count
    finally:
        provider.close()
