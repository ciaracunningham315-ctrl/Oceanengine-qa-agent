import type {ActiveUpdate, ChatResult, TraceEvent} from '../../shared/types';
import {api, ask as baseAsk, projects, roles, scenarios} from './client';

export {api, projects, roles, scenarios};

export type SourceType =
  | 'product_doc'
  | 'project_plan'
  | 'meeting_minutes'
  | 'group_chat'
  | 'case_study';

export type DocStatus = 'active' | 'pending_confirmation' | 'deprecated' | 'pending_update';
export type VisibilityLevel = 'public' | 'internal' | 'restricted';

export interface AclScopeInfo {
  key: string;
  label: string;
  category_group?: string;
  project_id?: string;
  level: 'public' | 'project' | 'admin';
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
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
  reviewed_at?: string | null;
  reviewer_name?: string | null;
  review_comment?: string | null;
}

export interface IngestDocumentPayload {
  project_id: string;
  title: string;
  raw_text: string;
  source_type: SourceType;
  is_confirmed: boolean;
  visibility: VisibilityLevel;
  operator_role: string;
  owner?: string;
}

export interface IngestResult {
  doc_id: string;
  project_id: string;
  status: DocStatus;
  owner: string;
  authority_level: string;
  source_type?: SourceType;
  summary: string;
  is_confirmed: boolean;
  chunk_count?: number;
  distiller: string;
}

export const SOURCE_TYPE_META: Record<
  SourceType,
  {label: string; short: string; defaultConfirmed: boolean; hint: string}
> = {
  product_doc: {
    label: '产品文档',
    short: '产品文档',
    defaultConfirmed: true,
    hint: '官方规则或帮助文档，建议设为「现行生效」直接参与问答。',
  },
  project_plan: {
    label: '项目方案',
    short: '项目方案',
    defaultConfirmed: true,
    hint: '已定稿的专项执行方案或政策手册，可直接生效。',
  },
  meeting_minutes: {
    label: '会议记录',
    short: '会议记录',
    defaultConfirmed: false,
    hint: '若会议结论已拍板可设为现行生效；未定稿建议先标「待确认」。',
  },
  group_chat: {
    label: '群聊讨论',
    short: '群聊',
    defaultConfirmed: false,
    hint: '非正式群聊口径默认建议标为「待确认」，核实后在台账一键转正。',
  },
  case_study: {
    label: '历史案例',
    short: '历史案例',
    defaultConfirmed: true,
    hint: '历史复盘、异常赔付或运营实操沉淀案例。',
  },
};

export const STATUS_META: Record<DocStatus, {label: string; tone: 'active' | 'pending' | 'deprecated' | 'draft'}> = {
  active: {label: '现行生效', tone: 'active'},
  pending_confirmation: {label: '待确认', tone: 'pending'},
  deprecated: {label: '已归档', tone: 'deprecated'},
  pending_update: {label: '待发布', tone: 'draft'},
};

export const VISIBILITY_META: Record<VisibilityLevel, {label: string; desc: string}> = {
  public: {label: '全员公开', desc: '团队内所有成员均可检索引用'},
  internal: {label: '项目内部', desc: '仅归属项目组成员与管理员可见'},
  restricted: {label: '机密受限', desc: '仅财务与管理员等授权角色可见'},
};

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/api/' + path, {cache: 'no-store', ...init});
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const message = body.message ?? body.error?.message ?? body.detail ?? body.error;
    throw new Error(typeof message === 'string' ? message : `请求失败（HTTP ${response.status}）`);
  }
  return response.json();
}

export function askAccount(
  query: string,
  accountId: string,
  session: string,
  onTrace: (trace: TraceEvent) => void,
  onAnswerDelta?: (text: string, citations: ChatResult['citations']) => void,
  signal?: AbortSignal,
): Promise<ChatResult> {
  return baseAsk(query, accountId as never, session, onTrace, onAnswerDelta, signal);
}

export function fetchCatalog(accountId: string): Promise<CatalogResponse> {
  return requestJson(`knowledge/catalog?user_role=${encodeURIComponent(accountId)}`);
}

export function fetchDocumentDetail(docId: string, accountId: string): Promise<DocumentDetail> {
  return requestJson(`knowledge/doc/${encodeURIComponent(docId)}?user_role=${encodeURIComponent(accountId)}`);
}

export function updateDocumentStatus(
  docId: string,
  status: 'active' | 'pending_confirmation' | 'deprecated',
  operatorRole: string,
): Promise<{doc_id: string; status: DocStatus; updated_at: string}> {
  return requestJson(`knowledge/doc/${encodeURIComponent(docId)}/status`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({status, operator_role: operatorRole}),
  });
}

export function createCategory(payload: {
  name: string;
  description: string;
  operator_role: string;
}): Promise<CategoryItem> {
  return requestJson('knowledge/categories', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
}

export function createProject(payload: {
  category_group: string;
  name: string;
  aliases: string[];
  core_topics: string[];
  owner: string;
  owner_contact?: string;
  operator_role: string;
}): Promise<ProjectCatalogItem> {
  return requestJson('knowledge/projects', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
}

export function ingestDocument(payload: IngestDocumentPayload): Promise<IngestResult> {
  return requestJson('knowledge/ingest', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
}

export function fetchFeedbackStatus(): Promise<{active_updates: ActiveUpdate[]}> {
  return requestJson('feedback/status');
}

export function applyFeedbackScenario(scenarioId: string, operator: string): Promise<unknown> {
  return requestJson('feedback/apply', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({scenario_id: scenarioId, operator}),
  });
}

export function rollbackFeedbackScenario(versionTag: string, operator: string): Promise<unknown> {
  return requestJson(`feedback/rollback/${encodeURIComponent(versionTag)}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({operator}),
  });
}

export function fetchAccounts(): Promise<{accounts: AccountRecord[]; acl_scopes: AclScopeInfo[]}> {
  return requestJson('admin/accounts');
}

export function createAccount(payload: {
  name: string;
  title: string;
  department: string;
  is_admin?: boolean;
  acl: string[];
  writable_projects?: string[];
  operator_role: string;
}): Promise<AccountRecord> {
  return requestJson('admin/accounts', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
}

export function updateAccount(
  accountId: string,
  payload: {
    name?: string;
    title?: string;
    department?: string;
    is_admin?: boolean;
    acl?: string[];
    writable_projects?: string[];
    operator_role: string;
  },
): Promise<AccountRecord> {
  return requestJson(`admin/accounts/${encodeURIComponent(accountId)}`, {
    method: 'PATCH',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
}

export function fetchAccessRequests(): Promise<{requests: AccessRequestRecord[]}> {
  return requestJson('access-requests');
}

export function createAccessRequest(payload: {
  requester_id: string;
  category_group?: string;
  project_id?: string;
  requested_acl: string[];
  reason: string;
  duration_days: number | null;
}): Promise<AccessRequestRecord> {
  return requestJson('access-requests', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
}

export function reviewAccessRequest(
  requestId: string,
  payload: {
    decision: 'approved' | 'rejected';
    reviewer_id: string;
    comment?: string;
  },
): Promise<{request: AccessRequestRecord; account?: AccountRecord}> {
  return requestJson(`access-requests/${encodeURIComponent(requestId)}/review`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
}
