"""Authoritative lifecycle state in SQLite, with a recoverable Qdrant projection."""

from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from threading import RLock
from unicodedata import normalize
from uuid import NAMESPACE_URL, uuid4, uuid5
import json
import logging
import os
import sqlite3

import httpx
from qdrant_client import QdrantClient, models

from chunker import chunk_document, split_frontmatter
from embeddings import Embeddings, LOCAL_DIMENSIONS, REMOTE_DIMENSIONS, Reranker, local_vector, provider_error
from vector_search import MetadataVectorStore


BASE = Path(__file__).resolve().parent
CHUNKS = "knowledge_chunks"
PROFILES = "project_profiles"
CURRENT = ("active", "pending_confirmation")
HISTORY = ("active", "deprecated")
VALID_SOURCE_TYPES = ("product_doc", "project_plan", "meeting_minutes", "group_chat", "case_study")
AUTHORITY_TO_SOURCE_TYPE = {
    "L1_official_doc": "product_doc",
    "L1_internal_restricted": "project_plan",
    "L2_meeting_minutes": "meeting_minutes",
    "L2_case_study": "case_study",
    "L3_chat_discussion": "group_chat",
}
BUILTIN_CATEGORIES = (
    {
        "category_id": "CAT_GLOBAL_COMPLIANCE",
        "name": "全局合规与风控",
        "description": "平台通用合规规范、服务积分、骗赔作弊治理、申诉有效期与商务风控制度",
        "is_builtin": True,
    },
    {
        "category_id": "CAT_COMMERCIAL_ADS",
        "name": "商业广告投放",
        "description": "巨量广告、巨量千川、巨量本地推等商业投放业务线规则与运营沉淀",
        "is_builtin": True,
    },
)
log = logging.getLogger(__name__)


def infer_source_type(authority_level, source_type=None):
    if source_type in VALID_SOURCE_TYPES:
        return source_type
    return AUTHORITY_TO_SOURCE_TYPE.get(authority_level, "product_doc")


def make_excerpt(body, limit=180):
    compact = " ".join((body or "").split())
    return compact[:limit] + ("…" if len(compact) > limit else "")


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def timestamp(value):
    return value.isoformat() if hasattr(value, "isoformat") else value


def make_id(namespace, key):
    return str(uuid5(NAMESPACE_URL, f"ocean-kb:{namespace}:{key}"))


def match_any(key, values):
    return models.FieldCondition(key=key, match=models.MatchAny(any=list(values)))


def matches_acl(document, acl):
    return bool(set(document["acl"]).intersection(acl))


def normalized_title(value):
    return " ".join(normalize("NFKC", value).casefold().split())


class KnowledgeStore:
    def __init__(self, suite=None, storage=None):
        self.suite = Path(suite or os.getenv("KB_SUITE_DIR", BASE.parent / "data" / "suite")).resolve()
        self.storage = Path(storage or os.getenv("KB_STORAGE_DIR", BASE / "storage")).resolve()
        self.storage.mkdir(parents=True, exist_ok=True)
        self.db = self.storage / "governance.db"
        self.lock = RLock()
        self.embeddings = Embeddings(self.storage / "embedding_cache.db")
        self.reranker = Reranker()
        self.embedding_index_error = None
        config = self.find_config("project_registry.json")
        registry = load_json(config)
        self.roles = {role: frozenset(meta["user_acl"]) for role, meta in registry["roles"].items()}
        self._builtin_projects = {
            project["project_id"]: {
                **project,
                "category_group": project.get("category_group") or (
                    "CAT_GLOBAL_COMPLIANCE" if project["project_id"] == "global" else "CAT_COMMERCIAL_ADS"
                ),
                "is_builtin": True,
            }
            for project in registry["projects"]
        }
        self.categories = {item["category_id"]: dict(item) for item in BUILTIN_CATEGORIES}
        self.projects = {key: dict(value) for key, value in self._builtin_projects.items()}
        scenarios = load_json(self.find_config("update_scenarios.json"))
        self.scenarios = {scenario["scenario_id"]: scenario for scenario in scenarios["scenarios"]}
        self.qdrant = QdrantClient(path=str(self.storage / "qdrant"))
        self.index_available = False
        try:
            self.initialize()
            self.profile_index = MetadataVectorStore(collection_name=PROFILES, client=self.qdrant, dense_vector_name="local")
            self.chunk_indexes = {
                name: MetadataVectorStore(collection_name=CHUNKS, client=self.qdrant, dense_vector_name=name)
                for name in (["local", "qwen"] if self.embeddings.remote else ["local"])
            }
        except BaseException:
            self.close()
            raise

    def close(self):
        self.qdrant.close()
        self.embeddings.close()
        self.reranker.close()

    def find_config(self, filename):
        for directory in (self.suite / "评测与配置", self.suite):
            path = directory / filename
            if path.is_file():
                return path
        raise FileNotFoundError(f"{filename} is missing in KB_SUITE_DIR ({self.suite})")

    def connect(self):
        connection = sqlite3.connect(self.db)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        return closing(connection)

    def initialize(self):
        with self.connect() as db, db:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS documents (
                    doc_id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT NOT NULL,
                    category_group TEXT NOT NULL, scope TEXT NOT NULL,
                    authority_level TEXT NOT NULL, status TEXT NOT NULL,
                    acl_json TEXT NOT NULL, owner TEXT NOT NULL, effective_date TEXT,
                    updated_at TEXT, ingested_at TEXT NOT NULL, valid_until TEXT,
                    superseded_by TEXT, supersedes TEXT, related_l1_doc_ids_json TEXT NOT NULL,
                    is_core_labeled INTEGER NOT NULL, file_path TEXT, source_url TEXT,
                    section_path TEXT NOT NULL, version TEXT NOT NULL, body TEXT NOT NULL,
                    source_type TEXT
                );
                CREATE INDEX IF NOT EXISTS doc_search ON documents(project_id, status);
                CREATE INDEX IF NOT EXISTS doc_successor ON documents(superseded_by);
                CREATE TABLE IF NOT EXISTS chunks (
                    chunk_id TEXT PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(doc_id),
                    chunk_index INTEGER NOT NULL, section_path TEXT NOT NULL, body TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS chunks_by_doc ON chunks(doc_id, chunk_index);
                CREATE TABLE IF NOT EXISTS audit_logs (
                    log_id INTEGER PRIMARY KEY, version_tag TEXT NOT NULL, action TEXT NOT NULL,
                    scenario_id TEXT, deprecated_doc_ids_json TEXT NOT NULL, activated_doc_id TEXT,
                    previous_state_json TEXT NOT NULL, feedback_text TEXT, operator TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS categories (
                    category_id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
                    is_builtin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS projects (
                    project_id TEXT PRIMARY KEY, category_group TEXT NOT NULL, name TEXT NOT NULL,
                    aliases_json TEXT NOT NULL, slang_terms_json TEXT NOT NULL,
                    core_topics_json TEXT NOT NULL, owner TEXT NOT NULL, owner_contact TEXT,
                    default_acl_json TEXT NOT NULL, is_builtin INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );
                """
            )
            # 幂等迁移旧库，确保 documents 表具备 source_type 列
            columns = {row["name"] for row in db.execute("PRAGMA table_info(documents)")}
            if "source_type" not in columns:
                db.execute("ALTER TABLE documents ADD COLUMN source_type TEXT")
            self.seed_catalog(db)
            self.reload_catalog(db)
            if not self.setting(db, "seeded"):
                self.seed(db)
                self.set_setting(db, "seeded", True)
        with self.connect() as db:
            signature = f"chunks-1:{self.embeddings.signature}"
            if self.setting(db, "index_signature") != signature or not self.qdrant.collection_exists(CHUNKS):
                with db:
                    self.set_setting(db, "index_signature", None)
                self.reset_index(db)
                with db:
                    if not self.embedding_index_error:
                        self.set_setting(db, "index_signature", signature)
                    self.set_setting(db, "dirty_docs", [])
            elif dirty := self.setting(db, "dirty_docs"):
                self.sync_docs(db, dirty)
                with db:
                    self.set_setting(db, "dirty_docs", [])
            self.refresh_profiles(db)
        self.index_available = True

    def seed_catalog(self, db):
        now = utc_now()
        for category in BUILTIN_CATEGORIES:
            db.execute(
                "INSERT OR IGNORE INTO categories (category_id, name, description, is_builtin, created_at) VALUES (?, ?, ?, ?, ?)",
                (category["category_id"], category["name"], category["description"], 1, now),
            )
        for project in self._builtin_projects.values():
            db.execute(
                """
                INSERT OR IGNORE INTO projects (
                    project_id, category_group, name, aliases_json, slang_terms_json,
                    core_topics_json, owner, owner_contact, default_acl_json, is_builtin, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    project["project_id"], project["category_group"], project["name"],
                    json.dumps(project.get("aliases") or [], ensure_ascii=False),
                    json.dumps(project.get("slang_terms") or [], ensure_ascii=False),
                    json.dumps(project.get("core_topics") or [], ensure_ascii=False),
                    project["owner"], project.get("owner_contact"),
                    json.dumps(project.get("default_acl") or ["public", "general_ops"], ensure_ascii=False),
                    1, now,
                ),
            )

    def reload_catalog(self, db):
        categories = {}
        for row in db.execute("SELECT * FROM categories ORDER BY is_builtin DESC, rowid ASC"):
            categories[row["category_id"]] = {
                "category_id": row["category_id"],
                "name": row["name"],
                "description": row["description"],
                "is_builtin": bool(row["is_builtin"]),
                "created_at": row["created_at"],
            }
        self.categories = categories
        projects = {}
        for row in db.execute("SELECT * FROM projects ORDER BY is_builtin DESC, rowid ASC"):
            builtin = self._builtin_projects.get(row["project_id"], {})
            projects[row["project_id"]] = {
                **builtin,
                "project_id": row["project_id"],
                "category_group": row["category_group"],
                "name": row["name"],
                "scope": builtin.get("scope", "L2_project"),
                "aliases": json.loads(row["aliases_json"]),
                "slang_terms": json.loads(row["slang_terms_json"]),
                "core_topics": json.loads(row["core_topics_json"]),
                "owner": row["owner"],
                "owner_contact": row["owner_contact"],
                "default_acl": json.loads(row["default_acl_json"]),
                "is_builtin": bool(row["is_builtin"]),
                "created_at": row["created_at"],
            }
        self.projects = projects
        if "finance_admin" in self.roles:
            dynamic_internals = {
                f"{pid}_internal" for pid in self.projects if pid != "global"
            }
            self.roles["finance_admin"] = frozenset(self.roles["finance_admin"] | dynamic_internals)

    def known_acl_groups(self):
        groups = set().union(*self.roles.values())
        for project_id, project in self.projects.items():
            groups.update(project.get("default_acl") or [])
            if project_id != "global":
                groups.add(f"{project_id}_internal")
        return groups

    def acl_scopes(self):
        scopes = [
            {"key": "public", "label": "全员公开", "level": "public"},
            {"key": "general_ops", "label": "通用运营基础", "level": "public"},
        ]
        for project_id, project in self.projects.items():
            if project_id == "global":
                continue
            scopes.append({
                "key": f"{project_id}_internal",
                "label": f"{project['name']} 内部",
                "category_group": project["category_group"],
                "project_id": project_id,
                "level": "project",
            })
        scopes.append({
            "key": "finance_admin",
            "label": "财务与系统管理员",
            "category_group": "CAT_GLOBAL_COMPLIANCE",
            "project_id": "global",
            "level": "admin",
        })
        return scopes

    def create_category(self, db, name, description=""):
        clean_name = name.strip()
        if any(item["name"] == clean_name for item in self.categories.values()):
            raise ValueError("Category name already exists")
        category_id = f"CAT_{uuid4().hex[:8].upper()}"
        now = utc_now()
        with db:
            db.execute(
                "INSERT INTO categories (category_id, name, description, is_builtin, created_at) VALUES (?, ?, ?, 0, ?)",
                (category_id, clean_name, description.strip(), now),
            )
        self.reload_catalog(db)
        return {
            "category_id": category_id,
            "name": clean_name,
            "description": description.strip(),
            "is_builtin": False,
            "projects": [],
        }

    def create_project(self, db, category_group, name, aliases, slang_terms, core_topics, owner, owner_contact=None):
        if category_group not in self.categories:
            raise KeyError("Unknown category_group")
        clean_name = name.strip()
        if any(item["name"] == clean_name for item in self.projects.values()):
            raise ValueError("Project name already exists")
        project_id = f"proj_{uuid4().hex[:8]}"
        clean_aliases = list(dict.fromkeys([clean_name, *(item.strip() for item in aliases if item.strip())]))
        clean_slang = list(dict.fromkeys(item.strip() for item in slang_terms if item.strip()))
        clean_topics = list(dict.fromkeys(item.strip() for item in core_topics if item.strip()))
        default_acl = [f"{project_id}_internal"]
        now = utc_now()
        with db:
            db.execute(
                """
                INSERT INTO projects (
                    project_id, category_group, name, aliases_json, slang_terms_json,
                    core_topics_json, owner, owner_contact, default_acl_json, is_builtin, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                """,
                (
                    project_id, category_group, clean_name,
                    json.dumps(clean_aliases, ensure_ascii=False),
                    json.dumps(clean_slang, ensure_ascii=False),
                    json.dumps(clean_topics, ensure_ascii=False),
                    owner.strip(), owner_contact.strip() if owner_contact else None,
                    json.dumps(default_acl, ensure_ascii=False), now,
                ),
            )
        self.reload_catalog(db)
        self.refresh_profiles(db)
        return {
            "project_id": project_id,
            "category_group": category_group,
            "name": clean_name,
            "aliases": clean_aliases,
            "core_topics": clean_topics,
            "owner": owner.strip(),
            "owner_contact": owner_contact.strip() if owner_contact else None,
            "default_acl": default_acl,
            "is_builtin": False,
            "counts": {
                "total": 0, "active": 0, "pending_confirmation": 0, "deprecated": 0, "pending_update": 0,
            },
        }

    def seed(self, db):
        data = load_json(self.find_config("corpus_metadata.json"))
        for metadata in data["documents"]:
            relative = metadata.get("relative_path") or metadata["file_path"]
            path = (self.suite / relative).resolve()
            if self.suite not in path.parents or not path.is_file():
                raise FileNotFoundError(f"Corpus document {metadata['doc_id']} is missing: {relative}")
            frontmatter, text = split_frontmatter(path.read_text(encoding="utf-8"))
            self.insert_doc(db, metadata, text, frontmatter.get("category_path"), str(path.relative_to(self.suite)))

    def insert_doc(self, db, metadata, text, category_path=None, path=None):
        doc_id = metadata["doc_id"]
        project = self.projects[metadata["project_id"]]
        title = metadata["title"]
        section_path = category_path or title
        source_type = infer_source_type(metadata["authority_level"], metadata.get("source_type"))
        db.execute(
            """
            INSERT INTO documents (
                doc_id, title, project_id, category_group, scope, authority_level, status,
                acl_json, owner, effective_date, updated_at, ingested_at, valid_until,
                superseded_by, supersedes, related_l1_doc_ids_json, is_core_labeled,
                file_path, source_url, section_path, version, body, source_type
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                doc_id, title, project["project_id"], project["category_group"],
                metadata.get("scope", project.get("scope", "L2_project")), metadata["authority_level"], metadata["status"],
                json.dumps(metadata.get("acl", project["default_acl"])), metadata.get("owner", project["owner"]),
                timestamp(metadata.get("effective_date")), timestamp(metadata.get("updated_at")) or utc_now(),
                utc_now(), timestamp(metadata.get("valid_until")), metadata.get("superseded_by"), metadata.get("supersedes"),
                json.dumps(metadata.get("related_l1_doc_ids") or []), bool(metadata.get("is_core_labeled")),
                path, metadata.get("source_url"), section_path, metadata.get("version", "v1"), text, source_type,
            ),
        )
        db.executemany(
            "INSERT INTO chunks (chunk_id, doc_id, chunk_index, section_path, body) VALUES (?, ?, ?, ?, ?)",
            (
                (make_id(CHUNKS, f"{doc_id}:{index}"), doc_id, index, section, contents)
                for index, (section, contents) in enumerate(chunk_document(text, title, category_path))
            ),
        )

    @staticmethod
    def setting(db, key):
        row = db.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return json.loads(row["value"]) if row else None

    @staticmethod
    def set_setting(db, key, value):
        db.execute("INSERT OR REPLACE INTO settings VALUES (?, ?)", (key, json.dumps(value)))

    @staticmethod
    def document(row):
        document = dict(row)
        document["acl"] = json.loads(document.pop("acl_json"))
        document["related_l1_doc_ids"] = json.loads(document.pop("related_l1_doc_ids_json"))
        document["is_core_labeled"] = bool(document["is_core_labeled"])
        document["source_type"] = infer_source_type(document["authority_level"], document.get("source_type"))
        return document

    def get_doc(self, db, doc_id):
        row = db.execute("SELECT * FROM documents WHERE doc_id = ?", (doc_id,)).fetchone()
        return self.document(row) if row else None

    def eligible_docs(self, db, projects, statuses, acl):
        if not projects or not statuses:
            return {}
        project_marks = ",".join("?" for _ in projects)
        status_marks = ",".join("?" for _ in statuses)
        rows = db.execute(
            f"SELECT * FROM documents WHERE project_id IN ({project_marks}) AND status IN ({status_marks})",
            (*projects, *statuses),
        )
        documents = (self.document(row) for row in rows)
        return {doc["doc_id"]: doc for doc in documents if matches_acl(doc, acl)}

    @staticmethod
    def public_title_matches(db, terms, projects, acl):
        if not projects or "public" not in acl:
            return []
        project_marks = ",".join("?" for _ in projects)
        rows = db.execute(
            f"""
            SELECT doc_id, title, project_id, status, effective_date, updated_at, acl_json
            FROM documents
            WHERE project_id IN ({project_marks}) AND status = 'active' AND authority_level = 'L1_official_doc'
            ORDER BY effective_date DESC, doc_id
            """,
            tuple(projects),
        )
        visible = []
        for row in rows:
            metadata = dict(row)
            if "public" in json.loads(metadata.pop("acl_json")):
                visible.append((normalized_title(metadata["title"]), metadata))

        results = []
        for term in terms:
            name = normalized_title(term)
            matches = sorted(
                ((title, metadata) for title, metadata in visible if name in title),
                key=lambda pair: pair[0] != name,
            )
            documents = []
            for project in projects:
                documents.extend([metadata for _, metadata in matches if metadata["project_id"] == project][:2])
            if documents:
                results.append({"term": term, "documents": documents})
        return results

    @staticmethod
    def probe_metadata(db, projects, statuses, acl):
        if not projects or not statuses:
            return {}
        project_marks = ",".join("?" for _ in projects)
        status_marks = ",".join("?" for _ in statuses)
        rows = db.execute(
            f"SELECT doc_id, title, owner, acl_json FROM documents WHERE project_id IN ({project_marks}) AND status IN ({status_marks})",
            (*projects, *statuses),
        )
        return {row["doc_id"]: row for row in rows if not acl.intersection(json.loads(row["acl_json"]))}

    @staticmethod
    def chunks(db, documents):
        if not documents:
            return []
        doc_marks = ",".join("?" for _ in documents)
        return [dict(row) for row in db.execute(
            f"SELECT * FROM chunks WHERE doc_id IN ({doc_marks}) ORDER BY chunk_index, doc_id",
            tuple(documents),
        )]

    @staticmethod
    def indexed_text(doc, chunk):
        return "\n".join((doc["title"], chunk["section_path"], chunk["body"]))

    def reset_index(self, db):
        if self.qdrant.collection_exists(CHUNKS):
            self.qdrant.delete_collection(CHUNKS)
        vectors = {"local": models.VectorParams(size=LOCAL_DIMENSIONS, distance=models.Distance.COSINE)}
        if self.embeddings.remote:
            vectors["qwen"] = models.VectorParams(size=REMOTE_DIMENSIONS, distance=models.Distance.COSINE)
        self.qdrant.create_collection(CHUNKS, vectors_config=vectors)
        docs = {
            row["doc_id"]: self.document(row)
            for row in db.execute("SELECT * FROM documents")
        }
        self.index_chunks(docs, self.chunks(db, docs))

    def refresh_profiles(self, db):
        signature = sha256(json.dumps(self.projects, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        exists = self.qdrant.collection_exists(PROFILES)
        if exists and self.setting(db, "profile_signature") == signature:
            return
        with db:
            self.set_setting(db, "profile_signature", None)
        if exists:
            self.qdrant.delete_collection(PROFILES)
        self.qdrant.create_collection(PROFILES, vectors_config={
            "local": models.VectorParams(size=LOCAL_DIMENSIONS, distance=models.Distance.COSINE),
        })
        self.qdrant.upsert(PROFILES, points=[
            models.PointStruct(
                id=make_id(PROFILES, project["project_id"]),
                vector={"local": local_vector(" ".join([
                    project["name"], *project["aliases"], *project["slang_terms"], *project["core_topics"],
                ]))},
                payload={key: project[key] for key in ("project_id", "category_group", "name", "aliases", "owner")},
            ) for project in self.projects.values()
        ])
        with db:
            db.executemany(
                "UPDATE documents SET category_group = ? WHERE project_id = ? AND category_group != ?",
                ((project["category_group"], project["project_id"], project["category_group"]) for project in self.projects.values()),
            )
            self.set_setting(db, "profile_signature", signature)

    @staticmethod
    def payload(doc, chunk):
        return {
            **{key: doc[key] for key in (
                "doc_id", "project_id", "scope", "authority_level", "status", "acl",
                "effective_date", "valid_until", "superseded_by", "owner",
            )},
            "section_path": chunk["section_path"],
        }

    @staticmethod
    def remote_eligible(doc):
        return doc["authority_level"] == "L1_official_doc" and "public" in doc["acl"] and bool(doc["source_url"])

    def index_chunks(self, docs, chunks):
        for offset in range(0, len(chunks), 64):
            batch = chunks[offset : offset + 64]
            remote_batch = []
            if self.embeddings.remote and not self.embedding_index_error:
                remote_batch = [chunk for chunk in batch if self.remote_eligible(docs[chunk["doc_id"]])]
            remote_index = {}
            if remote_batch:
                try:
                    vectors = self.embeddings.remote_vectors(
                        [self.indexed_text(docs[chunk["doc_id"]], chunk) for chunk in remote_batch], cache_documents=True,
                    )
                    remote_index = dict(zip((chunk["chunk_id"] for chunk in remote_batch), vectors))
                except (httpx.HTTPError, KeyError, TypeError, ValueError) as exc:
                    self.embedding_index_error = provider_error(exc)
                    log.warning("DashScope corpus embedding degraded to local indexing: %s", self.embedding_index_error)
            points = []
            for chunk in batch:
                doc = docs[chunk["doc_id"]]
                vectors = {"local": local_vector(self.indexed_text(doc, chunk))}
                if chunk["chunk_id"] in remote_index:
                    vectors["qwen"] = remote_index[chunk["chunk_id"]]
                points.append(models.PointStruct(id=chunk["chunk_id"], vector=vectors, payload=self.payload(doc, chunk)))
            if points:
                self.qdrant.upsert(CHUNKS, points=points)

    def sync_docs(self, db, dirty_ids):
        for doc_id in dirty_ids:
            doc = self.get_doc(db, doc_id)
            doc_filter = models.Filter(must=[match_any("doc_id", [doc_id])])
            points, cursor = self.qdrant.scroll(CHUNKS, scroll_filter=doc_filter, with_payload=False, limit=100)
            existing = {str(point.id) for point in points}
            while cursor is not None:
                points, cursor = self.qdrant.scroll(
                    CHUNKS, scroll_filter=doc_filter, offset=cursor, with_payload=False, limit=100,
                )
                existing.update(str(point.id) for point in points)
            current = self.chunks(db, [doc_id]) if doc else []
            orphaned = existing.difference(chunk["chunk_id"] for chunk in current)
            if orphaned:
                self.qdrant.delete(CHUNKS, points_selector=models.PointIdsList(points=list(orphaned)))
            if doc and existing.difference(orphaned):
                self.qdrant.set_payload(
                    CHUNKS, points=list(existing.difference(orphaned)),
                    payload={key: doc[key] for key in ("status", "valid_until", "superseded_by")},
                )
            if doc:
                self.index_chunks({doc_id: doc}, [chunk for chunk in current if chunk["chunk_id"] not in existing])

    def mutate(self, db, dirty_ids, change):
        """Commit metadata after projecting it and recover after a crash or a failed write."""
        if not self.index_available:
            raise RuntimeError("Index unavailable; restart the RAG service to reconcile SQLite and Qdrant")
        with db:
            self.set_setting(db, "dirty_docs", dirty_ids)
        try:
            with db:
                result = change()
                self.sync_docs(db, dirty_ids)
                self.set_setting(db, "dirty_docs", [])
        except Exception:
            try:
                with db:
                    self.sync_docs(db, dirty_ids)
                    self.set_setting(db, "dirty_docs", [])
            except Exception:
                self.index_available = False
            raise
        return result

    @staticmethod
    def audit(db, tag, action, scenario_id, deprecated, activated, states, feedback, operator):
        at = utc_now()
        cursor = db.execute(
            """
            INSERT INTO audit_logs (version_tag, action, scenario_id, deprecated_doc_ids_json, activated_doc_id,
            previous_state_json, feedback_text, operator, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (tag, action, scenario_id, json.dumps(deprecated), activated, json.dumps(states), feedback, operator, at),
        )
        return {
            "log_id": cursor.lastrowid, "version_tag": tag, "action": action, "scenario_id": scenario_id,
            "deprecated_ids": deprecated, "activated_id": activated, "operator": operator, "created_at": at,
        }

    @staticmethod
    def active_logs(db):
        return db.execute(
            """
            SELECT * FROM audit_logs AS updates WHERE updates.action = 'apply_update' AND NOT EXISTS (
                SELECT 1 FROM audit_logs AS rollbacks
                WHERE rollbacks.version_tag = updates.version_tag AND rollbacks.action = 'rollback'
            ) ORDER BY log_id
            """
        ).fetchall()
