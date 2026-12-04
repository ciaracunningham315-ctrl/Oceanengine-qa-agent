"""FastAPI internal knowledge service. Bind to loopback for the local demo."""

from contextlib import asynccontextmanager
from datetime import date
from typing import Annotated, Literal
import hmac
import os

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field, StringConstraints, model_validator

from governance import apply_feedback, ingest_unstructured, rollback
from retriever import blind_probe, document_view, route_profiles, search, version_chain
from store import KnowledgeStore, matches_acl


QueryText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
DocumentId = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$")]
DocumentText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50000)]
Operator = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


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
    user_role: str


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
    is_confirmed: bool | None = None
    allow_external_processing: bool = False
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
        if role not in store.roles:
            raise HTTPException(422, "Unknown user_role")
        return store.roles[role]
    if supplied is None:
        return frozenset({"public"})
    acl = frozenset(part.strip() for group in supplied for part in group.split(",") if part.strip())
    if not acl.issubset(set().union(*store.roles.values())):
        raise HTTPException(422, "Unknown ACL group")
    return acl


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
    acl = trusted_acl(store, body.user_role, None)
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
    projects = scoped_projects(store, allowed_projects if allowed_projects is not None else store.projects)
    with store.lock, store.connect() as db:
        document = store.get_doc(db, doc_id)
        if (
            not document or document["status"] == "pending_update" or not matches_acl(document, acl)
            or document["project_id"] not in projects
        ):
            raise HTTPException(404, "Document not found")
        versions, visible = version_chain(store, db, document, projects, acl)
        view = document_view(document, store.projects[document["project_id"]], visible)
        if include_version_chain:
            view["version_chain"] = versions
        return view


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
