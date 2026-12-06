import { externalScopePatterns, projectIds, settings } from "./config.js";
import { isDocumentId } from "./document-id.js";
import type {
  AclScopeInfo, Candidate, CatalogDocument, Category, CategoryItem, DocumentDetail,
  Evidence, ExternalScope, Identity, ProjectCatalogItem, ProjectId, PublicTitleMatch, SearchResponse,
} from "./types.js";

export class RagError extends Error {
  constructor(readonly status: number, readonly detail?: string) {
    super(detail || "知识服务暂不可用");
  }
}

const configuredTimeout = Number(process.env.HARNESS_RAG_TIMEOUT_MS);
const ragTimeoutMs = Number.isSafeInteger(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 60_000;

async function request<T>(path: string, data?: unknown, signal?: AbortSignal, timeoutMs = ragTimeoutMs): Promise<T> {
  const headers = new Headers({ Accept: "application/json" });
  if (data !== undefined) headers.set("Content-Type", "application/json");
  if (settings.ragToken) headers.set("X-RAG-Token", settings.ragToken);
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetch(settings.ragUrl + path, {
      method: data === undefined ? "GET" : "POST",
      headers,
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    throw new RagError(502);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => undefined) as { detail?: unknown } | undefined;
    const detail = typeof body?.detail === "string" ? body.detail : undefined;
    throw new RagError(response.status, detail);
  }
  try {
    return await response.json() as T;
  } catch {
    throw new RagError(502);
  }
}

function ragIdentityBody(identity: Identity) {
  return identity.acl_overridden
    ? { user_acl: [...identity.acl] }
    : { user_role: identity.role, user_acl: [...identity.acl] };
}

function appendRagIdentity(params: URLSearchParams, identity: Identity) {
  if (!identity.acl_overridden) params.set("user_role", identity.role);
  for (const acl of identity.acl) params.append("user_acl", acl);
}

export async function routeProfiles(categories: Category[], query: string, signal?: AbortSignal) {
  const result = await request<{ candidates?: Candidate[] }>("/kb/route-profiles", {
    category_groups: categories, route_query: query, top_k: projectIds.length,
  }, signal);
  return (result.candidates ?? [])
    .filter(item => projectIds.includes(item.project_id) && Number.isFinite(item.score))
    .map(({ project_id, score }) => ({ project_id, score }))
    .sort((left, right) => right.score - left.score);
}

export async function publicTitleMatches(
  terms: string[], projects: ProjectId[], identity: Identity, signal?: AbortSignal,
): Promise<PublicTitleMatch[]> {
  if (!terms.length || !projects.length || !identity.acl.includes("public")) return [];
  const result = await request<{ matches?: PublicTitleMatch[] }>("/kb/public-title-matches", {
    terms, allowed_projects: projects,
    ...(identity.acl_overridden ? { user_acl: [...identity.acl] } : { user_role: identity.role }),
  }, signal, 5_000);
  const dateOnly = (value: unknown) => typeof value === "string" ? value.match(/^\d{4}-\d{2}-\d{2}(?=$|[T ])/u)?.[0] : undefined;
  return (result.matches ?? []).filter(match => terms.includes(match.term)).map(match => ({
    term: match.term,
    documents: match.documents.filter(doc => isDocumentId(doc.doc_id) && projects.includes(doc.project_id)
      && doc.status === "active" && typeof doc.title === "string" && doc.title.trim()).map(doc => ({
      doc_id: doc.doc_id,
      project_id: doc.project_id,
      title: doc.title.replace(/\s+/gu, " ").trim(),
      status: doc.status,
      effective_date: dateOnly(doc.effective_date),
      updated_at: dateOnly(doc.updated_at),
    })),
  })).filter(match => match.documents.length);
}

export async function searchKnowledge(
  query: string, project: ProjectId, identity: Identity, historical: boolean, signal?: AbortSignal,
  externalScope?: ExternalScope,
): Promise<SearchResponse> {
  const result = await request<SearchResponse>("/kb/search", {
    query, allowed_projects: [project], ...ragIdentityBody(identity),
    include_deprecated: historical, top_k: 9,
  }, signal);
  const clean = (items?: Evidence[]) => (items ?? []).filter(item => validEvidence(item, project, historical));
  const chunks = clean(result.chunks);
  const expanded_docs = clean(result.expanded_docs);
  if (!externalScope) return { ...result, chunks, expanded_docs };

  const scope = externalScopePatterns[externalScope];
  const inScope = (item: Evidence) => scope.test(item.title.normalize("NFKC"))
    || scope.test(String(item.section_path ?? "").normalize("NFKC"));
  const scopedChunks = chunks.filter(inScope);
  const scopedDocs = expanded_docs.filter(inScope);
  return {
    ...result,
    chunks: scopedChunks,
    expanded_docs: scopedDocs,
    has_sufficient_evidence: (scopedChunks.length > 0 || scopedDocs.length > 0) && result.has_sufficient_evidence,
  };
}

function validEvidence(item: Evidence, project: ProjectId, historical: boolean) {
  const statuses = historical ? ["active", "deprecated", "pending_confirmation"] : ["active", "pending_confirmation"];
  return item && item.project_id === project && statuses.includes(item.status)
    && isDocumentId(item.doc_id) && (!item.doc_id.startsWith("custom:") || item.doc_id.split(":")[1] === project)
    && typeof item.title === "string" && typeof item.text === "string" && item.text.trim().length > 0;
}

export async function versionPair(id: string, project: ProjectId, identity: Identity, signal?: AbortSignal) {
  const params = new URLSearchParams({ include_version_chain: "true", allowed_projects: project });
  appendRagIdentity(params, identity);
  try {
    const result = await request<Evidence & { version_chain?: Evidence[]; document?: Evidence }>(
      "/kb/doc/" + encodeURIComponent(id) + "?" + params, undefined, signal,
    );
    return [result.document ?? result, ...(result.version_chain ?? [])]
      .filter(item => validEvidence(item, project, true))
      .map(item => ({ ...item, complete_document: true }));
  } catch (error) {
    if (error instanceof RagError && [403, 404].includes(error.status)) return [];
    throw error;
  }
}

export async function checkAcl(query: string, projects: ProjectId[], identity: Identity, signal?: AbortSignal) {
  const result = await request<{ blocked_by_acl?: boolean; restricted_owner?: string | null }>("/kb/blind-acl-probe", {
    query, allowed_projects: projects, ...ragIdentityBody(identity),
  }, signal);
  return {
    blocked: result.blocked_by_acl === true,
    owner: typeof result.restricted_owner === "string" ? result.restricted_owner.slice(0, 70) : null,
  };
}

export function applyFeedback(payload: Record<string, unknown>) {
  return request<Record<string, unknown>>("/kb/feedback/apply", payload);
}

export function rollbackFeedback(version: string, operator: string) {
  return request<Record<string, unknown>>("/kb/feedback/rollback/" + encodeURIComponent(version), { operator });
}

export async function ragHealthy() {
  try {
    await request("/health", undefined, undefined, 2_000);
    return true;
  } catch {
    return false;
  }
}

export function feedbackStatus() {
  return request<{ active_updates: { scenario_id: string; version_tag: string }[] }>("/kb/feedback/status");
}

export function ingestKnowledge(payload: Record<string, unknown>) {
  return request<Record<string, unknown>>("/kb/ingest-unstructured", payload);
}

export function fetchRagCatalog(identity: Identity) {
  const params = new URLSearchParams();
  appendRagIdentity(params, identity);
  return request<{
    categories: CategoryItem[];
    documents: CatalogDocument[];
    acl_scopes: AclScopeInfo[];
  }>("/kb/catalog?" + params);
}

export function fetchRagDocument(docId: string, identity: Identity) {
  const params = new URLSearchParams({ include_version_chain: "true" });
  appendRagIdentity(params, identity);
  return request<DocumentDetail>("/kb/doc/" + encodeURIComponent(docId) + "?" + params);
}

export function updateRagDocumentStatus(docId: string, status: string, operator: string) {
  return request<{ doc_id: string; status: string; updated_at: string }>(
    "/kb/doc/" + encodeURIComponent(docId) + "/status",
    { status, operator },
  );
}

export function createRagCategory(payload: { name: string; description: string }) {
  return request<CategoryItem>("/kb/categories", payload);
}

export function createRagProject(payload: {
  category_group: string;
  name: string;
  aliases: string[];
  slang_terms?: string[];
  core_topics: string[];
  owner: string;
  owner_contact?: string;
}) {
  return request<ProjectCatalogItem>("/kb/projects", payload);
}
