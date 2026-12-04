import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ExternalScope, Identity, ProjectId } from "./types.js";

interface RegistryProject {
  project_id: ProjectId;
  name: string;
  aliases: string[];
  slang_terms: string[];
  core_topics: string[];
  owner: string;
  owner_contact?: string;
}

interface Registry {
  projects: RegistryProject[];
  roles: Record<string, { label?: string; user_acl: string[] }>;
}

const registryPath = process.env.PROJECT_REGISTRY_PATH ?? (process.env.KB_SUITE_DIR
  ? resolve(process.env.KB_SUITE_DIR, "评测与配置/project_registry.json")
  : new URL("../../data/suite/评测与配置/project_registry.json", import.meta.url));

export const registry = JSON.parse(readFileSync(registryPath, "utf8")) as Registry;
export const projectIds = registry.projects.map(({ project_id }) => project_id);
export const projectById = new Map(registry.projects.map(project => [project.project_id, project]));

export const externalScopePatterns: Record<ExternalScope, RegExp> = {
  巨量星图: /巨量星图/iu,
  "TikTok Shop": /\bTikTok\s*Shop\b/iu,
  "TikTok Ads": /\bTikTok\s*Ads\b/iu,
};

export function resolveIdentity(role: unknown): Identity | undefined {
  if (typeof role !== "string" || !Object.hasOwn(registry.roles, role)) return undefined;
  return { role, acl: registry.roles[role].user_acl };
}

export const settings = {
  port: Number(process.env.HARNESS_PORT ?? process.env.PORT ?? 3001),
  ragUrl: (process.env.RAG_BASE_URL ?? process.env.RAG_SERVICE_URL ?? "http://127.0.0.1:8001").replace(/\/$/, ""),
  ragToken: process.env.RAG_INTERNAL_TOKEN,
  traceFile: process.env.HARNESS_TRACE_PATH
    ?? new URL("../logs/traces.jsonl", import.meta.url),
};
