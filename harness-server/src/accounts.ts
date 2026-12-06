import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { categoryById, projectById, projectIds, registry, setIdentityResolver } from "./config.js";
import type { AccessRequestRecord, AccountRecord, AclScopeInfo, Identity } from "./types.js";

interface AccessState {
  version: number;
  accounts: AccountRecord[];
  requests: AccessRequestRecord[];
}

export class AccessError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, readonly code: string, message: string) {
    super(message);
  }
}

const DEFAULT_CREATED_AT = "2026-12-01T00:00:00Z";

function defaultState(): AccessState {
  return {
    version: 1,
    accounts: [
      {
        account_id: "general_ops",
        name: "林晓",
        title: "通用运营",
        department: "商业化运营中心",
        is_admin: false,
        is_builtin: true,
        acl: ["public", "general_ops"],
        writable_projects: [],
        created_at: DEFAULT_CREATED_AT,
      },
      {
        account_id: "ocean_ad_ops",
        name: "陈明",
        title: "巨量广告内部运营",
        department: "巨量广告业务线",
        is_admin: false,
        is_builtin: true,
        acl: ["public", "general_ops", "ocean_ad_internal"],
        writable_projects: ["ocean_ad"],
        created_at: DEFAULT_CREATED_AT,
      },
      {
        account_id: "qianchuan_ops",
        name: "林岚",
        title: "巨量千川内部运营",
        department: "巨量千川业务线",
        is_admin: false,
        is_builtin: true,
        acl: ["public", "general_ops", "qianchuan_internal"],
        writable_projects: ["qianchuan"],
        created_at: DEFAULT_CREATED_AT,
      },
      {
        account_id: "local_ads_ops",
        name: "周正",
        title: "巨量本地推内部运营",
        department: "巨量本地推业务线",
        is_admin: false,
        is_builtin: true,
        acl: ["public", "general_ops", "local_ads_internal"],
        writable_projects: ["local_ads"],
        created_at: DEFAULT_CREATED_AT,
      },
      {
        account_id: "finance_admin",
        name: "沈佳",
        title: "财务与系统管理员",
        department: "财务与风控管理部",
        is_admin: true,
        is_builtin: true,
        acl: [
          "public",
          "general_ops",
          "finance_admin",
          "ocean_ad_internal",
          "qianchuan_internal",
          "local_ads_internal",
        ],
        writable_projects: ["global", "ocean_ad", "qianchuan", "local_ads"],
        created_at: DEFAULT_CREATED_AT,
      },
    ],
    requests: [
      {
        request_id: "req_demo_ocean_ad_001",
        requester_id: "general_ops",
        requester_name: "林晓",
        requester_department: "商业化运营中心",
        category_group: "CAT_COMMERCIAL_ADS",
        category_name: "商业广告投放",
        project_id: "ocean_ad",
        project_name: "巨量广告（巨量营销）",
        requested_acl: ["ocean_ad_internal"],
        requested_labels: ["巨量广告（巨量营销） 内部"],
        reason: "大促前需与大盘策略团队对齐调价口径，申请查阅巨量广告内部调价策略与赔付特批规则。",
        duration_days: 30,
        status: "pending",
        created_at: "2026-12-05T09:00:00Z",
        reviewed_at: null,
        reviewer_name: null,
        review_comment: null,
      },
    ],
  };
}

let cachedPath: string | undefined;
let cachedState: AccessState | undefined;
const extraScopes = new Map<string, AclScopeInfo>();

function stateFilePath(): string {
  return process.env.HARNESS_ACCESS_STATE_PATH
    ? resolve(process.env.HARNESS_ACCESS_STATE_PATH)
    : fileURLToPath(new URL("../storage/access_state.json", import.meta.url));
}

function persistState(filePath: string, state: AccessState) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  writeFileSync(filePath, JSON.stringify(state, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
}

function loadState(): AccessState {
  const filePath = stateFilePath();
  if (cachedState && cachedPath === filePath) return cachedState;
  cachedPath = filePath;
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<AccessState>;
      if (Array.isArray(parsed.accounts) && Array.isArray(parsed.requests)) {
        const seed = defaultState();
        const existingIds = new Set(parsed.accounts.map(item => item.account_id));
        for (const builtin of seed.accounts) {
          if (!existingIds.has(builtin.account_id)) parsed.accounts.push(builtin);
        }
        cachedState = { version: 1, accounts: parsed.accounts, requests: parsed.requests };
        return cachedState;
      }
    } catch {
      // 文件损坏时回退至默认种子状态
    }
  }
  cachedState = defaultState();
  persistState(filePath, cachedState);
  return cachedState;
}

function saveState(state: AccessState) {
  const filePath = stateFilePath();
  cachedPath = filePath;
  cachedState = state;
  persistState(filePath, state);
}

export function getAclScopes(): AclScopeInfo[] {
  const map = new Map<string, AclScopeInfo>([
    ["public", { key: "public", label: "全员公开", level: "public" }],
    ["general_ops", { key: "general_ops", label: "通用运营基础", level: "public" }],
  ]);
  for (const project of registry.projects) {
    if (project.project_id === "global") continue;
    const key = `${project.project_id}_internal`;
    map.set(key, {
      key,
      label: `${project.name} 内部`,
      category_group: project.category_group,
      project_id: project.project_id,
      level: "project",
    });
  }
  for (const [key, scope] of extraScopes) {
    if (!map.has(key)) map.set(key, scope);
  }
  map.set("finance_admin", {
    key: "finance_admin",
    label: "财务与系统管理员",
    category_group: "CAT_GLOBAL_COMPLIANCE",
    project_id: "global",
    level: "admin",
  });
  return [...map.values()];
}

export function syncAclScopes(scopes: readonly AclScopeInfo[]) {
  const state = loadState();
  let changed = false;
  for (const scope of scopes) {
    if (!scope?.key) continue;
    extraScopes.set(scope.key, scope);
    if (scope.level === "project") {
      for (const account of state.accounts) {
        if (!account.is_admin) continue;
        if (!account.acl.includes(scope.key)) {
          account.acl.push(scope.key);
          changed = true;
        }
        if (scope.project_id && !account.writable_projects.includes(scope.project_id)) {
          account.writable_projects.push(scope.project_id);
          changed = true;
        }
      }
    }
  }
  if (changed) saveState(state);
}

export function registerProjectAcl(project: { project_id: string; name: string; category_group: string }) {
  if (project.project_id === "global") return;
  const scopeKey = `${project.project_id}_internal`;
  extraScopes.set(scopeKey, {
    key: scopeKey,
    label: `${project.name} 内部`,
    category_group: project.category_group,
    project_id: project.project_id,
    level: "project",
  });
  const state = loadState();
  let changed = false;
  for (const account of state.accounts) {
    if (!account.is_admin) continue;
    if (!account.acl.includes(scopeKey)) {
      account.acl.push(scopeKey);
      changed = true;
    }
    if (!account.writable_projects.includes(project.project_id)) {
      account.writable_projects.push(project.project_id);
      changed = true;
    }
  }
  if (changed) saveState(state);
}

function knownScopeKeys(): Set<string> {
  return new Set(getAclScopes().map(item => item.key));
}

function sameAclSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...new Set(left)].sort();
  const b = [...new Set(right)].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function normalizeAcl(input: readonly string[], isAdmin: boolean): string[] {
  const known = knownScopeKeys();
  const cleaned = [...new Set(input.map(item => item.trim()).filter(Boolean))];
  for (const key of cleaned) {
    if (!known.has(key)) throw new AccessError(400, "invalid_acl_scope", `未知的权限组：${key}`);
  }
  if (!cleaned.includes("public")) cleaned.unshift("public");
  if (isAdmin) {
    for (const key of known) {
      if (!cleaned.includes(key)) cleaned.push(key);
    }
  }
  return cleaned;
}

function normalizeWritableProjects(input: readonly string[] | undefined, isAdmin: boolean): string[] {
  if (isAdmin) return [...new Set(projectIds)];
  if (!input) return [];
  const cleaned = [...new Set(input.map(item => item.trim()).filter(Boolean))];
  for (const pid of cleaned) {
    if (!projectById.has(pid)) throw new AccessError(400, "invalid_project", `未知的项目：${pid}`);
  }
  return cleaned;
}

export function getAccount(accountId: string): AccountRecord | undefined {
  return loadState().accounts.find(item => item.account_id === accountId);
}

export function resolveAccountIdentity(roleOrAccountId: string): Identity | undefined {
  const account = getAccount(roleOrAccountId);
  if (!account) return undefined;
  const staticRole = Object.hasOwn(registry.roles, account.account_id)
    ? registry.roles[account.account_id].user_acl
    : undefined;
  const aclOverridden = !staticRole || !sameAclSet(account.acl, staticRole);
  return {
    role: account.account_id,
    acl: [...account.acl],
    is_admin: account.is_admin,
    writable_projects: account.is_admin ? [...projectIds] : [...account.writable_projects],
    acl_overridden: aclOverridden,
    name: account.name,
    title: account.title,
    department: account.department,
  };
}

export function listAccounts(): { accounts: AccountRecord[]; acl_scopes: AclScopeInfo[] } {
  const state = loadState();
  return {
    accounts: state.accounts.map(item => ({
      ...item,
      acl: [...item.acl],
      writable_projects: item.is_admin ? [...new Set([...item.writable_projects, ...projectIds])] : [...item.writable_projects],
    })),
    acl_scopes: getAclScopes(),
  };
}

export function createAccount(payload: {
  name: string;
  title: string;
  department: string;
  is_admin?: boolean;
  acl: string[];
  writable_projects?: string[];
}): AccountRecord {
  const name = payload.name.trim();
  const title = payload.title.trim();
  const department = payload.department.trim();
  if (!name || !title || !department) {
    throw new AccessError(400, "invalid_account_payload", "姓名、岗位与部门不能为空");
  }
  const isAdmin = Boolean(payload.is_admin);
  const acl = normalizeAcl(payload.acl ?? [], isAdmin);
  const writable = normalizeWritableProjects(payload.writable_projects, isAdmin);
  const state = loadState();
  const record: AccountRecord = {
    account_id: `acc_${randomBytes(4).toString("hex")}`,
    name,
    title,
    department,
    is_admin: isAdmin,
    is_builtin: false,
    acl,
    writable_projects: writable,
    created_at: new Date().toISOString(),
  };
  state.accounts.push(record);
  saveState(state);
  return { ...record, acl: [...record.acl], writable_projects: [...record.writable_projects] };
}

export function updateAccount(accountId: string, patch: {
  name?: string;
  title?: string;
  department?: string;
  is_admin?: boolean;
  acl?: string[];
  writable_projects?: string[];
}): AccountRecord {
  const state = loadState();
  const account = state.accounts.find(item => item.account_id === accountId);
  if (!account) throw new AccessError(404, "account_not_found", "未找到指定账号");
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new AccessError(400, "invalid_account_payload", "姓名不能为空");
    account.name = trimmed;
  }
  if (patch.title !== undefined) {
    const trimmed = patch.title.trim();
    if (!trimmed) throw new AccessError(400, "invalid_account_payload", "岗位不能为空");
    account.title = trimmed;
  }
  if (patch.department !== undefined) {
    const trimmed = patch.department.trim();
    if (!trimmed) throw new AccessError(400, "invalid_account_payload", "部门不能为空");
    account.department = trimmed;
  }
  if (patch.is_admin !== undefined) {
    if (account.account_id === "finance_admin" && !patch.is_admin) {
      throw new AccessError(400, "cannot_demote_root_admin", "内置系统管理员不可取消管理员身份");
    }
    account.is_admin = Boolean(patch.is_admin);
  }
  if (patch.acl !== undefined) {
    account.acl = normalizeAcl(patch.acl, account.is_admin);
  } else if (patch.is_admin) {
    account.acl = normalizeAcl(account.acl, true);
  }
  if (patch.writable_projects !== undefined) {
    account.writable_projects = normalizeWritableProjects(patch.writable_projects, account.is_admin);
  } else if (patch.is_admin) {
    account.writable_projects = [...new Set(projectIds)];
  }
  saveState(state);
  return { ...account, acl: [...account.acl], writable_projects: [...account.writable_projects] };
}

export function listAccessRequests(): AccessRequestRecord[] {
  const state = loadState();
  return [...state.requests]
    .sort((left, right) => right.created_at.localeCompare(left.created_at))
    .map(item => ({ ...item, requested_acl: [...item.requested_acl], requested_labels: [...item.requested_labels] }));
}

export function createAccessRequest(payload: {
  requester_id: string;
  category_group?: string;
  project_id?: string;
  requested_acl: string[];
  reason: string;
  duration_days: number | null;
}): AccessRequestRecord {
  const state = loadState();
  const requester = state.accounts.find(item => item.account_id === payload.requester_id);
  if (!requester) throw new AccessError(400, "invalid_requester", "申请人账号不存在");
  const reason = payload.reason.trim();
  if (!reason || reason.length > 1000) throw new AccessError(400, "invalid_reason", "请填写 1000 字以内的申请理由");
  if (payload.duration_days !== null && (!Number.isInteger(payload.duration_days) || payload.duration_days < 1 || payload.duration_days > 3650)) {
    throw new AccessError(400, "invalid_duration", "有效期必须为正整数天或长期有效");
  }
  const scopes = new Map(getAclScopes().map(item => [item.key, item]));
  const requestedAcl = [...new Set((payload.requested_acl ?? []).map(item => item.trim()).filter(Boolean))];
  if (!requestedAcl.length) throw new AccessError(400, "empty_requested_acl", "请至少选择一项申请权限");
  for (const key of requestedAcl) {
    if (!scopes.has(key)) throw new AccessError(400, "invalid_acl_scope", `未知的权限组：${key}`);
  }
  const firstProjectScope = requestedAcl.map(key => scopes.get(key)).find(item => item?.project_id);
  const projectId = payload.project_id ?? firstProjectScope?.project_id;
  const project = projectId ? projectById.get(projectId) : undefined;
  const categoryGroup = payload.category_group ?? project?.category_group ?? firstProjectScope?.category_group;
  const category = categoryGroup ? categoryById.get(categoryGroup) : undefined;

  const record: AccessRequestRecord = {
    request_id: `req_${randomBytes(4).toString("hex")}`,
    requester_id: requester.account_id,
    requester_name: requester.name,
    requester_department: requester.department,
    category_group: categoryGroup,
    category_name: category?.name,
    project_id: projectId,
    project_name: project?.name,
    requested_acl: requestedAcl,
    requested_labels: requestedAcl.map(key => scopes.get(key)?.label ?? key),
    reason,
    duration_days: payload.duration_days,
    status: "pending",
    created_at: new Date().toISOString(),
    reviewed_at: null,
    reviewer_name: null,
    review_comment: null,
  };
  state.requests.unshift(record);
  saveState(state);
  return { ...record, requested_acl: [...record.requested_acl], requested_labels: [...record.requested_labels] };
}

export function reviewAccessRequest(requestId: string, payload: {
  decision: "approved" | "rejected";
  reviewer_id: string;
  comment?: string;
}): { request: AccessRequestRecord; account?: AccountRecord } {
  const state = loadState();
  const reviewer = state.accounts.find(item => item.account_id === payload.reviewer_id);
  if (!reviewer || !reviewer.is_admin) {
    throw new AccessError(403, "admin_required", "仅系统管理员可审批权限申请");
  }
  const req = state.requests.find(item => item.request_id === requestId);
  if (!req) throw new AccessError(404, "request_not_found", "未找到该权限申请单");
  if (req.status !== "pending") throw new AccessError(409, "request_already_reviewed", "该申请单已完成审批");

  req.status = payload.decision;
  req.reviewed_at = new Date().toISOString();
  req.reviewer_name = reviewer.name;
  req.review_comment = payload.comment?.trim() || null;

  let updatedAccount: AccountRecord | undefined;
  if (payload.decision === "approved") {
    const requester = state.accounts.find(item => item.account_id === req.requester_id);
    if (requester) {
      const mergedAcl = [...new Set([...requester.acl, ...req.requested_acl])];
      requester.acl = mergedAcl;
      if (mergedAcl.includes("finance_admin")) {
        requester.is_admin = true;
      }
      updatedAccount = {
        ...requester,
        acl: [...requester.acl],
        writable_projects: [...requester.writable_projects],
      };
    }
  }
  saveState(state);
  return {
    request: { ...req, requested_acl: [...req.requested_acl], requested_labels: [...req.requested_labels] },
    ...(updatedAccount ? { account: updatedAccount } : {}),
  };
}

// 注册动态身份解析器到 config.ts，使 /api/chat 与其他路由自动感知最新账号权限
setIdentityResolver(resolveAccountIdentity);
