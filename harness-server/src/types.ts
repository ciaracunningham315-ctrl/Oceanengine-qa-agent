export type ProjectId = string;
export type Category = string;
export type ExternalScope = "巨量星图" | "TikTok Shop" | "TikTok Ads";
export type SharedTopic = "service_points" | "benefits" | "review_abuse" | "full_funnel" | "cost_protection";
export type SourceType = "product_doc" | "project_plan" | "meeting_minutes" | "group_chat" | "case_study";
export type DocStatus = "active" | "pending_confirmation" | "deprecated" | "pending_update";
export type VisibilityLevel = "public" | "internal" | "restricted";
export type Action =
  | "direct_answer"
  | "clarify_project"
  | "answer_with_version_trace"
  | "surface_conflict_and_escalate"
  | "acl_deny_no_leak"
  | "insufficient_evidence_guide";

export interface Identity {
  role: string;
  acl: readonly string[];
  is_admin?: boolean;
  writable_projects?: readonly string[];
  acl_overridden?: boolean;
  name?: string;
  title?: string;
  department?: string;
}

export interface AclScopeInfo {
  key: string;
  label: string;
  category_group?: string;
  project_id?: string;
  level: "public" | "project" | "admin";
}

export interface ProjectCatalogItem {
  project_id: string;
  category_group: string;
  name: string;
  aliases: string[];
  core_topics: string[];
  owner: string;
  owner_contact?: string;
  default_acl: string[];
  is_builtin?: boolean;
  counts: {
    total: number;
    active: number;
    pending_confirmation: number;
    deprecated: number;
    pending_update: number;
  };
}

export interface CategoryItem {
  category_id: string;
  name: string;
  description: string;
  is_builtin?: boolean;
  projects: ProjectCatalogItem[];
}

export interface CatalogDocument {
  doc_id: string;
  title: string;
  project_id: string;
  category_group: string;
  status: DocStatus;
  authority_level: string;
  source_type: SourceType;
  owner: string;
  effective_date?: string | null;
  updated_at?: string | null;
  valid_until?: string | null;
  supersedes?: string | null;
  superseded_by?: string | null;
  acl: string[];
  version?: string | null;
  excerpt?: string;
}

export interface CatalogResponse {
  categories: CategoryItem[];
  documents: CatalogDocument[];
  acl_scopes: AclScopeInfo[];
  can_manage_catalog: boolean;
  writable_projects: string[];
}

export interface DocumentDetail extends CatalogDocument {
  text: string;
  version_chain: CatalogDocument[];
}

export interface AccountRecord {
  account_id: string;
  name: string;
  title: string;
  department: string;
  is_admin: boolean;
  is_builtin: boolean;
  acl: string[];
  writable_projects: string[];
  created_at: string;
}

export interface AccessRequestRecord {
  request_id: string;
  requester_id: string;
  requester_name: string;
  requester_department: string;
  category_group?: string;
  category_name?: string;
  project_id?: string;
  project_name?: string;
  requested_acl: string[];
  requested_labels: string[];
  reason: string;
  duration_days: number | null;
  status: "pending" | "approved" | "rejected";
  created_at: string;
  reviewed_at?: string | null;
  reviewer_name?: string | null;
  review_comment?: string | null;
}

export interface Candidate {
  project_id: ProjectId;
  score: number;
}

export interface ProjectOption {
  project_id: ProjectId;
  label: string;
  description: string;
}

export interface PublicTitleDocument {
  doc_id: string;
  project_id: ProjectId;
  title: string;
  status: "active";
  effective_date?: string;
  updated_at?: string;
}

export interface PublicTitleMatch {
  term: string;
  documents: PublicTitleDocument[];
}

export interface Route {
  query: string;
  categories: Category[];
  intent: "single" | "compare" | "version_trace" | "clarify" | "out_of_scope";
  projects: ProjectId[];
  explicit: ProjectId[];
  candidates: Candidate[];
  options?: ProjectOption[];
  shared_topic?: SharedTopic;
  external_scope?: ExternalScope;
  continued?: boolean;
  category_widened?: boolean;
  project_context_reused?: boolean;
}

export interface Evidence {
  doc_id: string;
  title: string;
  text: string;
  project_id: ProjectId;
  status: string;
  section_path?: string | string[];
  owner?: string;
  authority_level?: string;
  source_type?: string;
  source_url?: string;
  complete_document?: boolean;
  related_l1_doc_ids?: string[];
  superseded_by?: string | null;
  supersedes?: string | null;
  effective_date?: string;
}

export interface SearchResponse {
  chunks: Evidence[];
  expanded_docs: Evidence[];
  has_sufficient_evidence?: boolean;
  conflict_signals?: {
    has_pending_conflict?: boolean;
    pending_doc_ids?: string[];
    owner?: string;
  };
}

export interface CitationExcerpt {
  quote: string;
  section_path?: string | string[];
}

export interface Citation {
  doc_id: string;
  title: string;
  text: string;
  quote: string;
  excerpts?: CitationExcerpt[];
  project_id: ProjectId;
  status: string;
  owner?: string;
  authority_level?: string;
  effective_date?: string;
  section_path?: string | string[];
  source_url?: string;
}

export interface TraceEvent {
  stage: "route" | "ambiguity" | "retrieval" | "evidence" | "post_check";
  event: string;
  status: "running" | "ok" | "blocked" | "warning" | "error";
  message: string;
  at: string;
  duration_ms?: number;
  details: Record<string, unknown>;
}

export interface Backend {
  backend: "llm" | "extractive" | "deterministic";
  provider: string | null;
  model: string | null;
  fallback_reason?: "extractive_mode" | "model_not_configured" | "model_request_failed" | "citation_validation_failed";
}

export interface ChatResult extends Backend {
  session_id: string;
  answer: string;
  action: Action;
  citations: Citation[];
  trace: TraceEvent[];
  clarification_options?: ProjectOption[];
  service_error?: "retrieval_unavailable" | "acl_check_unavailable" | "harness_unavailable";
}

export interface TraceRecord {
  session_id: string;
  user_role: string;
  at: string;
  action: Action;
  trace: TraceEvent[];
}
