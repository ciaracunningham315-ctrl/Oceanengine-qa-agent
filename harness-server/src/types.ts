export type ProjectId = "global" | "ocean_ad" | "qianchuan" | "local_ads";
export type Category = "CAT_GLOBAL_COMPLIANCE" | "CAT_COMMERCIAL_ADS";
export type ExternalScope = "巨量星图" | "TikTok Shop" | "TikTok Ads";
export type SharedTopic = "service_points" | "benefits" | "review_abuse" | "full_funnel" | "cost_protection";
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
