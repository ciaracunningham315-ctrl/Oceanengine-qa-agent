from test_rag import client


def catalogue(client, term, projects, role="general_ops"):
    response = client.post("/kb/public-title-matches", json={
        "terms": [term], "allowed_projects": projects, "user_role": role,
    })
    assert response.status_code == 200, response.text
    return response.json()["matches"]


def test_public_catalogue_matches_literal_titles_only_in_requested_projects(client):
    matches = catalogue(client, "撞审", ["qianchuan", "local_ads"])
    assert len(matches) == 1
    assert matches[0]["term"] == "撞审"
    assert {doc["project_id"] for doc in matches[0]["documents"]} == {"qianchuan", "local_ads"}
    for doc in matches[0]["documents"]:
        assert set(doc) == {"doc_id", "title", "project_id", "status", "effective_date", "updated_at"}
        assert doc["status"] == "active"
        assert "撞审" in doc["title"]
        assert doc["effective_date"]

    assert catalogue(client, "以考代罚", ["global", "local_ads"]) == []
    assert catalogue(client, "以考试代替处罚", ["global", "qianchuan", "local_ads"]) == []


def test_public_catalogue_cannot_expose_private_or_deprecated_metadata(client):
    for role in ("general_ops", "finance_admin"):
        assert catalogue(client, "年度阶梯返点", ["global"], role) == []
        assert catalogue(client, "历史版本", ["qianchuan"], role) == []


def test_public_catalogue_requires_internal_credentials(client, monkeypatch):
    monkeypatch.setenv("RAG_INTERNAL_TOKEN", "test-catalogue-token")
    response = client.post("/kb/public-title-matches", json={
        "terms": ["撞审"], "allowed_projects": ["qianchuan"], "user_role": "general_ops",
    })
    assert response.status_code == 401
