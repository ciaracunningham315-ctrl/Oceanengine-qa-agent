import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import app
from store import CHUNKS, KnowledgeStore, match_any
from qdrant_client import models


SUITE = Path(os.getenv("KB_SUITE_DIR", Path(__file__).resolve().parents[2] / "data" / "suite"))


@pytest.fixture()
def storage_dir(tmp_path):
    return tmp_path / "rag_dynamic"


@pytest.fixture()
def client(storage_dir):
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("KB_SUITE_DIR", str(SUITE))
        patch.setenv("KB_STORAGE_DIR", str(storage_dir))
        patch.setenv("RAG_EMBEDDING_PROVIDER", "local")
        patch.setenv("RAG_RERANK_PROVIDER", "local")
        patch.delenv("RAG_INTERNAL_TOKEN", raising=False)
        with TestClient(app, raise_server_exceptions=False) as api:
            yield api


def test_catalog_builtin_and_acl_filtering(client):
    ops_resp = client.get("/kb/catalog", params={"user_role": "general_ops"})
    assert ops_resp.status_code == 200, ops_resp.text
    ops = ops_resp.json()
    cat_ids = [item["category_id"] for item in ops["categories"]]
    assert cat_ids[:2] == ["CAT_GLOBAL_COMPLIANCE", "CAT_COMMERCIAL_ADS"]
    assert all(item["is_builtin"] is True for item in ops["categories"][:2])
    ops_doc_ids = {doc["doc_id"] for doc in ops["documents"]}
    assert "sim:ACL_01" not in ops_doc_ids
    assert "sim:ACL_02" not in ops_doc_ids
    assert all(doc["status"] != "pending_update" for doc in ops["documents"])
    assert all(doc["source_type"] in {"product_doc", "project_plan", "meeting_minutes", "group_chat", "case_study"} for doc in ops["documents"])
    assert all(len(doc["excerpt"]) <= 181 for doc in ops["documents"])

    admin_resp = client.get("/kb/catalog", params={"user_role": "finance_admin"})
    assert admin_resp.status_code == 200
    admin = admin_resp.json()
    admin_doc_ids = {doc["doc_id"] for doc in admin["documents"]}
    assert {"sim:ACL_01", "sim:ACL_02", "sim:ACL_04"}.issubset(admin_doc_ids)
    assert len(admin["documents"]) > len(ops["documents"])

    # 验证动态审批扩展 ACL 生效且未知 ACL 仍被拒绝
    upgraded = client.get("/kb/catalog", params={"user_acl": ["public", "general_ops", "ocean_ad_internal"]})
    assert upgraded.status_code == 200
    assert "sim:ACL_02" in {doc["doc_id"] for doc in upgraded.json()["documents"]}
    assert "sim:ACL_01" not in {doc["doc_id"] for doc in upgraded.json()["documents"]}

    invalid = client.get("/kb/catalog", params={"user_acl": ["public", "fake_evil_group"]})
    assert invalid.status_code == 422


def test_dynamic_category_project_routing_ingest_and_persistence(storage_dir):
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("KB_SUITE_DIR", str(SUITE))
        patch.setenv("KB_STORAGE_DIR", str(storage_dir))
        patch.setenv("RAG_EMBEDDING_PROVIDER", "local")
        patch.setenv("RAG_RERANK_PROVIDER", "local")
        patch.delenv("RAG_INTERNAL_TOKEN", raising=False)
        with TestClient(app, raise_server_exceptions=False) as client:
            cat_resp = client.post("/kb/categories", json={
                "name": "出海商业化业务",
                "description": "面向海外广告与跨境结算的专项知识大类",
            })
            assert cat_resp.status_code == 200, cat_resp.text
            category = cat_resp.json()
            assert category["category_id"].startswith("CAT_")
            assert category["is_builtin"] is False

            proj_resp = client.post("/kb/projects", json={
                "category_group": category["category_id"],
                "name": "出海星火计划",
                "aliases": ["星火计划", "Starfire"],
                "slang_terms": ["星火返点"],
                "core_topics": ["海外广告结算", "星火激励门槛"],
                "owner": "陆远（出海业务负责人）",
                "owner_contact": "luyuan@team.internal",
            })
            assert proj_resp.status_code == 200, proj_resp.text
            project = proj_resp.json()
            project_id = project["project_id"]
            internal_acl = f"{project_id}_internal"
            assert project_id.startswith("proj_")
            assert project["default_acl"] == [internal_acl]

            route_resp = client.post("/kb/route-profiles", json={
                "category_groups": [category["category_id"]],
                "route_query": "星火计划海外广告结算规则",
            })
            assert route_resp.status_code == 200
            assert route_resp.json()["candidates"][0]["project_id"] == project_id

            ingest_resp = client.post("/kb/ingest-unstructured", json={
                "project_id": project_id,
                "title": "星火计划 Q4 结算手册",
                "raw_text": "星火计划规定单月海外广告消耗满 50000 美元可触发 6% 阶梯返点，次月 15 日前完成对账。",
                "source_type": "product_doc",
                "is_confirmed": True,
                "acl": [internal_acl, "finance_admin"],
                "operator": "finance_admin",
            })
            assert ingest_resp.status_code == 200, ingest_resp.text
            ingested = ingest_resp.json()
            assert ingested["authority_level"] == "L1_official_doc"
            assert ingested["source_type"] == "product_doc"
            assert ingested["chunk_count"] >= 1

            search_resp = client.post("/kb/search", json={
                "query": "星火计划单月消耗满多少美元触发返点？",
                "allowed_projects": [project_id],
                "user_acl": ["public", internal_acl],
            })
            assert search_resp.status_code == 200
            assert ingested["doc_id"] in {item["doc_id"] for item in search_resp.json()["chunks"]}

            doc_resp = client.get(
                f"/kb/doc/{ingested['doc_id']}",
                params={"user_acl": [internal_acl], "include_version_chain": True},
            )
            assert doc_resp.status_code == 200
            detail = doc_resp.json()
            assert detail["source_type"] == "product_doc"
            assert internal_acl in detail["acl"]
            assert isinstance(detail["version_chain"], list)

    # 服务关闭后重新加载，验证 SQLite 持久化的新大类与新项目完整恢复
    reloaded = KnowledgeStore(suite=SUITE, storage=storage_dir)
    try:
        assert category["category_id"] in reloaded.categories
        assert project_id in reloaded.projects
        assert internal_acl in reloaded.known_acl_groups()
    finally:
        reloaded.close()


def test_document_status_transition_syncs_sqlite_qdrant_and_audit(client):
    ingest_resp = client.post("/kb/ingest-unstructured", json={
        "project_id": "qianchuan",
        "title": "千川群聊草案：直播间赔付口径",
        "raw_text": "群聊讨论：拟把直播间素材抽检周期从 7 天调整为 5 天，待确认。",
        "source_type": "group_chat",
        "is_confirmed": False,
        "acl": ["public", "general_ops"],
        "operator": "qianchuan_ops",
    })
    assert ingest_resp.status_code == 200
    doc_id = ingest_resp.json()["doc_id"]
    assert ingest_resp.json()["status"] == "pending_confirmation"

    # 转正为 active
    activate_resp = client.post(f"/kb/doc/{doc_id}/status", json={
        "status": "active",
        "operator": "qianchuan_ops",
    })
    assert activate_resp.status_code == 200, activate_resp.text
    assert activate_resp.json()["status"] == "active"

    store = app.state.store
    points, _ = store.qdrant.scroll(
        CHUNKS, scroll_filter=models.Filter(must=[match_any("doc_id", [doc_id])]),
    )
    assert points and all(point.payload["status"] == "active" for point in points)

    # 归档为 deprecated 并检查 audit_logs
    archive_resp = client.post(f"/kb/doc/{doc_id}/status", json={
        "status": "deprecated",
        "operator": "finance_admin",
    })
    assert archive_resp.status_code == 200
    assert archive_resp.json()["status"] == "deprecated"
    with store.connect() as db:
        logs = db.execute(
            "SELECT action, operator FROM audit_logs WHERE action = 'update_status' ORDER BY log_id"
        ).fetchall()
        assert len(logs) == 2
        assert logs[-1]["operator"] == "finance_admin"
