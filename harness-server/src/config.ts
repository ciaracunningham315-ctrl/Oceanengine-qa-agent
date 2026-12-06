import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Category, ExternalScope, Identity, ProjectId } from "./types.js";

export interface RegistryProject {
  project_id: ProjectId;
  category_group?: Category;
  name: string;
  aliases: string[];
  slang_terms: string[];
  core_topics: string[];
  owner: string;
  owner_contact?: string;
  default_acl?: string[];
  is_builtin?: boolean;
}

export interface CategoryMeta {
  category_id: Category;
  name: string;
  description: string;
  is_builtin?: boolean;
}

interface Registry {
  projects: RegistryProject[];
  roles: Record<string, { label?: string; user_acl: string[] }>;
}

const registryPath = process.env.PROJECT_REGISTRY_PATH ?? (process.env.KB_SUITE_DIR
  ? resolve(process.env.KB_SUITE_DIR, "评测与配置/project_registry.json")
  : new URL("../../data/suite/评测与配置/project_registry.json", import.meta.url));

export const registry = JSON.parse(readFileSync(registryPath, "utf8")) as Registry;
for (const project of registry.projects) {
  project.category_group = project.category_group ?? (project.project_id === "global" ? "CAT_GLOBAL_COMPLIANCE" : "CAT_COMMERCIAL_ADS");
  project.is_builtin = true;
}

export const projectIds: ProjectId[] = registry.projects.map(({ project_id }) => project_id);
export const projectById = new Map<ProjectId, RegistryProject>(registry.projects.map(project => [project.project_id, project]));

const builtinCategories: CategoryMeta[] = [
  {
    category_id: "CAT_GLOBAL_COMPLIANCE",
    name: "全局合规与风控",
    description: "平台通用合规规范、服务积分、骗赔作弊治理、申诉有效期与商务风控制度",
    is_builtin: true,
  },
  {
    category_id: "CAT_COMMERCIAL_ADS",
    name: "商业广告投放",
    description: "巨量广告、巨量千川、巨量本地推等商业投放业务线规则与运营沉淀",
    is_builtin: true,
  },
];

export const categoryIds: Category[] = builtinCategories.map(item => item.category_id);
export const categoryById = new Map<Category, CategoryMeta>(builtinCategories.map(item => [item.category_id, item]));

export function syncDynamicCategories(categories: readonly Pick<CategoryMeta, "category_id" | "name" | "description" | "is_builtin">[]) {
  for (const item of categories) {
    if (!item?.category_id) continue;
    categoryById.set(item.category_id, {
      category_id: item.category_id,
      name: item.name,
      description: item.description ?? "",
      is_builtin: item.is_builtin,
    });
    if (!categoryIds.includes(item.category_id)) categoryIds.push(item.category_id);
  }
}

export function syncDynamicProjects(projects: readonly {
  project_id: string;
  category_group?: string;
  name: string;
  aliases?: string[];
  slang_terms?: string[];
  core_topics?: string[];
  owner: string;
  owner_contact?: string;
  default_acl?: string[];
  is_builtin?: boolean;
}[]) {
  for (const item of projects) {
    if (!item?.project_id) continue;
    const existing = projectById.get(item.project_id);
    const merged: RegistryProject = {
      project_id: item.project_id,
      category_group: item.category_group ?? existing?.category_group ?? "CAT_COMMERCIAL_ADS",
      name: item.name || existing?.name || item.project_id,
      aliases: item.aliases?.length ? item.aliases : (existing?.aliases ?? [item.name]),
      slang_terms: item.slang_terms?.length ? item.slang_terms : (existing?.slang_terms ?? []),
      core_topics: item.core_topics?.length ? item.core_topics : (existing?.core_topics ?? []),
      owner: item.owner || existing?.owner || "规则负责人",
      owner_contact: item.owner_contact ?? existing?.owner_contact,
      default_acl: item.default_acl ?? existing?.default_acl,
      is_builtin: item.is_builtin ?? existing?.is_builtin ?? false,
    };
    projectById.set(item.project_id, merged);
    if (!projectIds.includes(item.project_id)) projectIds.push(item.project_id);
    const idx = registry.projects.findIndex(project => project.project_id === item.project_id);
    if (idx >= 0) registry.projects[idx] = merged;
    else registry.projects.push(merged);
  }
}

export const externalScopePatterns: Record<ExternalScope, RegExp> = {
  巨量星图: /巨量星图/iu,
  "TikTok Shop": /\bTikTok\s*Shop\b/iu,
  "TikTok Ads": /\bTikTok\s*Ads\b/iu,
};

let dynamicIdentityResolver: ((role: string) => Identity | undefined) | undefined;

export function setIdentityResolver(resolver: (role: string) => Identity | undefined) {
  dynamicIdentityResolver = resolver;
}

export function resolveIdentity(role: unknown): Identity | undefined {
  if (typeof role !== "string" || !role.trim()) return undefined;
  const resolved = dynamicIdentityResolver?.(role);
  if (resolved) return resolved;
  if (!Object.hasOwn(registry.roles, role)) return undefined;
  return { role, acl: registry.roles[role].user_acl };
}

export const settings = {
  port: Number(process.env.HARNESS_PORT ?? process.env.PORT ?? 3001),
  ragUrl: (process.env.RAG_BASE_URL ?? process.env.RAG_SERVICE_URL ?? "http://127.0.0.1:8001").replace(/\/$/, ""),
  ragToken: process.env.RAG_INTERNAL_TOKEN,
  traceFile: process.env.HARNESS_TRACE_PATH
    ?? new URL("../logs/traces.jsonl", import.meta.url),
};
