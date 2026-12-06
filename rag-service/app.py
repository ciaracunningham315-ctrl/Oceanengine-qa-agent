"""FastAPI internal knowledge service. Bind to loopback for the local demo."""

from contextlib import asynccontextmanager
from datetime import date
from typing import Annotated, Literal
import hmac
import os

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field, StringConstraints, model_validator

from governance import apply_feedback, ingest_unstructured, rollback, update_document_status
from retriever import blind_probe, document_view, route_profiles, search, version_chain
from store import KnowledgeStore, infer_source_type, make_excerpt, matches_acl


QueryText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
DocumentId = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$")]
DocumentText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50000)]
Operator = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
SourceType = Literal["product_doc", "project_plan", "meeting_minutes", "group_chat", "case_study"]


class ScopedQuery(BaseModel):
    query: QueryText
    allowed_projects: list[str] = Field(max_length=30)
    user_role: str | None = None
    user_acl: list[str] | None = Field(default=None, max_length=30)


class SearchQuery(ScopedQuery):
    include_deprecated: bool = False
    top_k: int = Field(default=6, ge=1, le=24)


class RouteQuery(BaseModel):
    category_groups: list[str] = Field(default_factory=list, max_length=30)
    route_query: QueryText
    top_k: int = Field(default=4, ge=1, le=24)


class PublicTitleQuery(BaseModel):
    terms: list[Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=120)]] = Field(min_length=1, max_length=4)
    allowed_projects: list[str] = Field(min_length=1, max_length=30)
    user_role: str | None = None
    user_acl: list[str] | None = Field(default=None, max_length=30)


class NewDocument(BaseModel):
    doc_id: DocumentId
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    text: DocumentText
    project_id: str
    owner: str | None = None
    authority_level: Literal["L1_official_doc", "L1_internal_restricted", "L2_meeting_minutes", "L2_case_study", "L3_chat_discussion"] = "L2_meeting_minutes"
    effective_date: date | None = None
    acl: list[str] | None = Field(default=None, max_length=30)
    related_l1_doc_ids: list[DocumentId] = Field(default_factory=list, max_length=30)


class CustomUpdate(BaseModel):
    deprecated_doc_ids: list[DocumentId] = Field(min_length=1, max_length=30)
    new_active_doc_id: DocumentId | None = None
    new_document: NewDocument | None = None
    feedback_text: str | None = Field(default=None, max_length=4000)

    @model_validator(mode="after")
    def one_replacement(self):
        if bool(self.new_active_doc_id) == bool(self.new_document):
            raise ValueError("Supply one replacement document or existing replacement ID")
        return self


class FeedbackRequest(BaseModel):
    scenario_id: str | None = None
    custom_update: CustomUpdate | None = None
    operator: Operator = "demo"

    @model_validator(mode="after")
    def one_update(self):
        if bool(self.scenario_id) == bool(self.custom_update):
            raise ValueError("Supply scenario_id or custom_update")
        return self


class RollbackRequest(BaseModel):
    operator: Operator = "demo"


class IngestRequest(BaseModel):
    raw_text: DocumentText
    title: str | None = Field(default=None, max_length=300)
    doc_id: DocumentId | None = None
    project_id: str | None = None
    owner: str | None = Field(default=None, max_length=120)
    acl: list[str] | None = Field(default=None, max_length=30)
    related_l1_doc_ids: list[DocumentId] = Field(default_factory=list, max_length=30)
    effective_date: date | None = None
    source_type: SourceType | None = None
    is_confirmed: bool | None = None
    allow_external_processing: bool = False
    operator: Operator = "demo"


class CreateCategoryRequest(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    description: str = Field(default="", max_length=500)


class CreateProjectRequest(BaseModel):
    category_group: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    aliases: list[str] = Field(default_factory=list, max_length=20)
    slang_terms: list[str] = Field(default_factory=list, max_length=20)
    core_topics: list[str] = Field(default_factory=list, max_length=20)
    owner: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    owner_contact: str | None = Field(default=None, max_length=200)


class UpdateDocStatusRequest(BaseModel):
    status: Literal["active", "pending_confirmation", "deprecated"]
    operator: Operator = "demo"


@asynccontextmanager
async def lifespan(app):
    store = KnowledgeStore()
    app.state.store = store
    try:
        yield
    finally:
        store.close()


app = FastAPI(title="企业知识库 RAG", lifespan=lifespan)


def internal_access(x_rag_token: Annotated[str | None, Header()] = None):
    token = os.getenv("RAG_INTERNAL_TOKEN")
    if token and (not x_rag_token or not hmac.compare_digest(token, x_rag_token)):
        raise HTTPException(401, "Internal RAG credentials are required")


def get_store(request: Request, _: Annotated[None, Depends(internal_access)]):
    store = request.app.state.store
    if not store.index_available:
        raise HTTPException(503, "Index state is being reconciled")
    return store


Store = Annotated[KnowledgeStore, Depends(get_store)]


def trusted_acl(store, role, supplied):
    if role is not None:
        if role in store.roles:
            return store.roles[role]
        if supplied is None:
            raise HTTPException(422, "Unknown user_role")
    if supplied is None:
        return frozenset({"public"})
    acl = frozenset(part.strip() for group in supplied for part in group.split(",") if part.strip())
    if not acl or not acl.issubset(store.known_acl_groups()):
        raise HTTPException(422, "Unknown ACL group")
    return acl


def catalog_document(doc):
    return {
        "doc_id": doc["doc_id"],
        "title": doc["title"],
        "project_id": doc["project_id"],
        "category_group": doc["category_group"],
        "status": doc["status"],
        "authority_level": doc["authority_level"],
        "source_type": infer_source_type(doc["authority_level"], doc.get("source_type")),
        "owner": doc["owner"],
        "effective_date": doc["effective_date"],
        "updated_at": doc["updated_at"],
        "valid_until": doc["valid_until"],
        "supersedes": doc["supersedes"],
        "superseded_by": doc["superseded_by"],
        "acl": doc["acl"],
        "version": doc["version"],
        "excerpt": make_excerpt(doc["body"], 180),
    }


def scoped_projects(store, projects):
    filtered = list(dict.fromkeys(projects))
    if any(key not in store.projects for key in filtered):
        raise HTTPException(422, "Unknown allowed project")
    return filtered


@app.get("/health")
def health(request: Request):
    store = request.app.state.store
    if not store.index_available:
        raise HTTPException(503, "Index state is being reconciled")
    with store.lock, store.connect() as db:
        return {
            "status": "ok", "service": "rag-service", "embedding_provider": "dashscope" if store.embeddings.remote else "local",
            "embedding_model": store.embeddings.model if store.embeddings.remote and not store.embedding_index_error else None,
            "embedding_index_error": store.embedding_index_error,
            "rerank_provider": "dashscope" if store.reranker.remote else "local",
            "rerank_model": store.reranker.model if store.reranker.remote else None,
            "documents": db.execute("SELECT count(*) FROM documents").fetchone()[0],
            "chunks": db.execute("SELECT count(*) FROM chunks").fetchone()[0],
        }


@app.post("/kb/route-profiles")
def route(body: RouteQuery, store: Store):
    with store.lock:
        return {"candidates": route_profiles(store, body.route_query, body.category_groups, body.top_k)}


@app.post("/kb/public-title-matches")
def public_title_matches(body: PublicTitleQuery, store: Store):
    acl = trusted_acl(store, body.user_role, body.user_acl)
    projects = scoped_projects(store, body.allowed_projects)
    with store.lock, store.connect() as db:
        return {"matches": store.public_title_matches(db, body.terms, projects, acl)}


@app.post("/kb/search")
def search_knowledge(body: SearchQuery, store: Store):
    acl = trusted_acl(store, body.user_role, body.user_acl)
    projects = scoped_projects(store, body.allowed_projects)
    with store.lock, store.connect() as db:
        return search(store, db, body.query, projects, acl, body.include_deprecated, body.top_k)


@app.post("/kb/blind-acl-probe")
def probe(body: ScopedQuery, store: Store):
    acl = trusted_acl(store, body.user_role, body.user_acl)
    projects = scoped_projects(store, body.allowed_projects)
    with store.lock, store.connect() as db:
        return blind_probe(store, db, body.query, projects, acl)


@app.get("/kb/catalog")
def kb_catalog(
    store: Store,
    user_role: str | None = None,
    user_acl: Annotated[list[str] | None, Query()] = None,
):
    acl = trusted_acl(store, user_role, user_acl)
    is_admin = "finance_admin" in acl or user_role == "finance_admin"
    with store.lock, store.connect() as db:
        rows = db.execute("SELECT * FROM documents ORDER BY updated_at DESC, doc_id ASC").fetchall()
        docs = []
        counts_by_project = {
            pid: {"total": 0, "active": 0, "pending_confirmation": 0, "deprecated": 0, "pending_update": 0}
            for pid in store.projects
        }
        for row in rows:
            doc = store.document(row)
            if not is_admin and (doc["status"] == "pending_update" or not matches_acl(doc, acl)):
                continue
            docs.append(catalog_document(doc))
            bucket = counts_by_project.get(doc["project_id"])
            if bucket is not None:
                bucket["total"] += 1
                if doc["status"] in bucket:
                    bucket[doc["status"]] += 1
        categories = []
        for category_id, cat in store.categories.items():
            project_items = []
            for project_id, project in store.projects.items():
                if project["category_group"] != category_id:
                    continue
                project_items.append({
                    "project_id": project_id,
                    "category_group": project["category_group"],
                    "name": project["name"],
                    "aliases": project["aliases"],
                    "core_topics": project["core_topics"],
                    "owner": project["owner"],
                    "owner_contact": project.get("owner_contact"),
                    "default_acl": project["default_acl"],
                    "is_builtin": bool(project.get("is_builtin", False)),
                    "counts": counts_by_project[project_id],
                })
            categories.append({
                "category_id": category_id,
                "name": cat["name"],
                "description": cat["description"],
                "is_builtin": bool(cat.get("is_builtin", False)),
                "projects": project_items,
            })
        return {
            "categories": categories,
            "documents": docs,
            "acl_scopes": store.acl_scopes(),
        }


@app.post("/kb/categories")
def create_category(body: CreateCategoryRequest, store: Store):
    with store.lock, store.connect() as db:
        try:
            return store.create_category(db, body.name, body.description)
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc


@app.post("/kb/projects")
def create_project(body: CreateProjectRequest, store: Store):
    with store.lock, store.connect() as db:
        try:
            return store.create_project(
                db, body.category_group, body.name, body.aliases, body.slang_terms,
                body.core_topics, body.owner, body.owner_contact,
            )
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc


@app.get("/kb/doc/{doc_id}")
def read_document(
    doc_id: DocumentId,
    store: Store,
    user_role: str | None = None,
    user_acl: Annotated[list[str] | None, Query()] = None,
    allowed_projects: Annotated[list[str] | None, Query()] = None,
    include_version_chain: bool = False,
):
    acl = trusted_acl(store, user_role, user_acl)
    is_admin = "finance_admin" in acl or user_role == "finance_admin"
    projects = scoped_projects(store, allowed_projects if allowed_projects is not None else store.projects)
    with store.lock, store.connect() as db:
        document = store.get_doc(db, doc_id)
        if (
            not document
            or (document["status"] == "pending_update" and not is_admin)
            or (not is_admin and not matches_acl(document, acl))
            or document["project_id"] not in projects
        ):
            raise HTTPException(404, "Document not found")
        if document["status"] == "pending_update":
            visible = {doc_id: document}
            versions = []
        else:
            effective_acl = store.known_acl_groups() if is_admin else acl
            versions, visible = version_chain(store, db, document, projects, effective_acl)
        view = document_view(document, store.projects[document["project_id"]], visible)
        view["source_type"] = infer_source_type(document["authority_level"], document.get("source_type"))
        view["acl"] = document["acl"]
        view["excerpt"] = make_excerpt(document["body"], 180)
        if include_version_chain:
            enriched = []
            for item in versions:
                src = visible.get(item["doc_id"])
                enriched.append({
                    **item,
                    "source_type": infer_source_type(item["authority_level"], src.get("source_type") if src else None),
                    "acl": src["acl"] if src else [],
                    "excerpt": make_excerpt(src["body"], 180) if src else make_excerpt(item.get("text", ""), 180),
                })
            view["version_chain"] = enriched
        return view


@app.post("/kb/doc/{doc_id}/status")
def change_document_status(doc_id: DocumentId, body: UpdateDocStatusRequest, store: Store):
    with store.lock, store.connect() as db:
        return update_document_status(store, db, doc_id, body.status, body.operator)


@app.post("/kb/feedback/apply")
def apply(body: FeedbackRequest, store: Store):
    with store.lock, store.connect() as db:
        return apply_feedback(store, db, body.scenario_id, body.custom_update, body.operator)


@app.post("/kb/feedback/rollback/{version_tag}")
def undo(version_tag: str, store: Store, body: RollbackRequest | None = None):
    with store.lock, store.connect() as db:
        return rollback(store, db, version_tag, body.operator if body else "demo")


@app.get("/kb/feedback/status")
def feedback_status(store: Store):
    with store.lock, store.connect() as db:
        return {"active_updates": [
            {key: log[key] for key in ("scenario_id", "version_tag")}
            for log in store.active_logs(db) if log["scenario_id"] is not None
        ]}


@app.post("/kb/ingest-unstructured")
def ingest(body: IngestRequest, store: Store):
    with store.lock, store.connect() as db:
        return ingest_unstructured(store, db, body)
