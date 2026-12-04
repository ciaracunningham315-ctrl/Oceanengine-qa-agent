import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { bodyLimit } from "hono/body-limit";
import { resolveIdentity, settings } from "./config.js";
import { runChat } from "./harness.js";
import { model, modelEnabled } from "./model.js";
import { applyFeedback, feedbackStatus, ingestKnowledge, ragHealthy, RagError, rollbackFeedback } from "./rag.js";
import type { PendingClarification, RecentProject } from "./router.js";
import type { ChatResult, Identity, ProjectId, TraceEvent, TraceRecord } from "./types.js";

interface RoleSession {
  pending?: PendingClarification;
  recent?: RecentProject;
  tail: Promise<void>;
}
type Session = { touched: number; roles: Map<string, RoleSession> };

const oneDay = 24 * 60 * 60 * 1000;
const sessions = new Map<string, Session>();
const tracePath = settings.traceFile instanceof URL ? fileURLToPath(settings.traceFile) : resolve(settings.traceFile);
const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ingestScopes = new Map<string, { project_id: ProjectId; acl: string[] }>([
  ["ocean_ad_ops", { project_id: "ocean_ad", acl: ["ocean_ad_internal"] }],
  ["qianchuan_ops", { project_id: "qianchuan", acl: ["qianchuan_internal"] }],
  ["local_ads_ops", { project_id: "local_ads", acl: ["local_ads_internal"] }],
  ["finance_admin", { project_id: "global", acl: ["finance_admin"] }],
]);
const authorizedOrigins = new Set((process.env.HARNESS_ALLOWED_ORIGINS ?? "").split(",").map(s => s.trim()).filter(Boolean));

function acceptedOrigin(origin: string) {
  return authorizedOrigins.has(origin) || /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(origin);
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function sessionFor(id?: string) {
  const now = Date.now();
  if (sessions.size > 5_000) {
    for (const [key, session] of sessions) if (now - session.touched > oneDay) sessions.delete(key);
    while (sessions.size > 5_000) sessions.delete(sessions.keys().next().value!);
  }
  const sessionId = id ?? randomUUID();
  const session = sessions.get(sessionId);
  if (session && now - session.touched <= oneDay) {
    session.touched = now;
    return { id: sessionId, session };
  }
  const fresh: Session = { touched: now, roles: new Map() };
  sessions.set(sessionId, fresh);
  return { id: sessionId, session: fresh };
}

async function appendTrace(record: TraceRecord) {
  await mkdir(dirname(tracePath), { recursive: true, mode: 0o700 });
  await appendFile(tracePath, JSON.stringify(record) + "\n", { mode: 0o600 });
}

async function traceHistory(sessionId: string, role: string, limit: number) {
  const recent: TraceRecord[] = [];
  try {
    const lines = createInterface({ input: createReadStream(tracePath, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of lines) {
      try {
        const record = JSON.parse(line) as TraceRecord;
        if (record.session_id === sessionId && record.user_role === role && Array.isArray(record.trace)) {
          recent.push(record);
          if (recent.length > limit) recent.shift();
        }
      } catch {
        continue;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return recent.reverse();
}

async function chat(
  id: string, session: Session, identity: Identity, query: string, signal: AbortSignal, publish?: (frame: TraceEvent) => void,
): Promise<ChatResult> {
  let state = session.roles.get(identity.role);
  if (!state) {
    state = { tail: Promise.resolve() };
    session.roles.set(identity.role, state);
  }
  const previous = state.tail;
  let finish: () => void = () => {};
  state.tail = new Promise<void>(resolvePromise => { finish = resolvePromise; });
  await previous;
  try {
    const result = await runChat(query, identity, id, {
      pending: state.pending,
      recent: state.recent,
      setPending: pending => { state.pending = pending; },
      setRecent: recent => { state.recent = recent; },
    }, publish, signal);
    await appendTrace({ session_id: id, user_role: identity.role, at: new Date().toISOString(), action: result.action, trace: result.trace });
    return result;
  } finally {
    finish();
  }
}

function* answerChunks(answer: string, hasCitations: boolean): Generator<string> {
  // Keep whole Markdown lines (and the generated source appendix) together, so
  // incremental rendering never exposes half a citation or an incomplete index.
  const appendixStart = hasCitations ? answer.lastIndexOf("\n\n### 引用出处\n") : -1;
  const body = appendixStart < 0 ? answer : answer.slice(0, appendixStart);
  let chunk = "";
  for (const line of body.matchAll(/[^\n]*\n|[^\n]+/g)) {
    chunk += line[0];
    if ((line[0] === "\n" && chunk.trim()) || chunk.length >= 256) {
      yield chunk;
      chunk = "";
    }
  }
  if (chunk) yield chunk;
  if (appendixStart >= 0) yield answer.slice(appendixStart);
}

const app = new Hono();

app.use("/api/*", async (context, next) => {
  const origin = context.req.header("Origin");
  if (origin && !acceptedOrigin(origin)) return context.json({ error: "origin_not_allowed" }, 403);
  return next();
});
app.use("/api/*", cors({ origin: origin => acceptedOrigin(origin) ? origin : undefined, allowMethods: ["GET", "POST", "OPTIONS"] }));
app.use("/api/*", bodyLimit({ maxSize: 256_000, onError: context => context.json({ error: "payload_too_large" }, 413) }));

app.get("/health", async context => context.json({
  status: "ok", service: "harness-server", engine: "pi-agent-core",
  identity_mode: "loopback_demo_roles",
  rag_ready: await ragHealthy(),
  backend: modelEnabled ? "llm" : "extractive",
  provider: modelEnabled ? model.provider : null,
  model: modelEnabled ? model.id : null,
}));

app.post("/api/chat", async context => {
  const data = object(await context.req.json().catch(() => undefined));
  if (!data || typeof data.query !== "string" || !data.query.trim() || data.query.length > 3_600
    || (data.stream !== undefined && typeof data.stream !== "boolean")) return context.json({ error: "invalid_chat_request" }, 400);
  if (Object.hasOwn(data, "user_acl") || Object.hasOwn(data, "allowed_projects")) {
    return context.json({ error: "acl_and_project_scope_are_server_managed" }, 400);
  }
  const identity = resolveIdentity(data.user_role ?? "general_ops");
  if (!identity) return context.json({ error: "invalid_role" }, 400);
  if (data.session_id !== undefined && (typeof data.session_id !== "string" || !sessionIdPattern.test(data.session_id))) {
    return context.json({ error: "invalid_session_id" }, 400);
  }
  const current = sessionFor(data.session_id as string | undefined);
  const query = data.query.trim();
  const requestSignal = context.req.raw.signal;
  const wantsStream = data.stream ?? context.req.header("Accept")?.includes("text/event-stream");
  if (!wantsStream) return context.json(await chat(current.id, current.session, identity, query, requestSignal));

  context.header("X-Accel-Buffering", "no");
  return streamSSE(context, async stream => {
    const cancelled = new AbortController();
    stream.onAbort(() => cancelled.abort());
    const signal = AbortSignal.any([requestSignal, cancelled.signal]);
    let writes = Promise.resolve();
    try {
      const result = await chat(
        current.id, current.session, identity, query, signal,
        frame => {
          writes = writes.then(() => stream.writeSSE({ event: "trace", data: JSON.stringify(frame) })).catch(() => {});
        },
      );
      await writes;
      if (signal.aborted) return;
      // The harness has finished access checks and answer validation. Release
      // only its public result, never the model's draft or thinking stream.
      await stream.writeSSE({ event: "answer_start", data: JSON.stringify({ citations: result.citations }) });
      for (const text of answerChunks(result.answer, result.citations.length > 0)) {
        if (signal.aborted) return;
        await stream.writeSSE({ event: "answer_delta", data: JSON.stringify({ text }) });
      }
      if (!signal.aborted) await stream.writeSSE({ event: "final", data: JSON.stringify(result) });
    } catch {
      if (!signal.aborted) await stream.writeSSE({ event: "error", data: JSON.stringify({ error: "harness_unavailable" }) });
    }
  });
});

app.get("/api/traces", async context => {
  const sessionId = context.req.query("session_id");
  const identity = resolveIdentity(context.req.query("user_role") ?? "general_ops");
  const limit = Number(context.req.query("limit") ?? 20);
  if (!sessionId || !sessionIdPattern.test(sessionId) || !identity || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return context.json({ error: "invalid_trace_query" }, 400);
  }
  return context.json({ traces: await traceHistory(sessionId, identity.role, limit) });
});

app.post("/api/knowledge/ingest", async context => {
  const data = object(await context.req.json().catch(() => undefined));
  if (!data || typeof data.raw_text !== "string" || !data.raw_text.trim() || data.raw_text.length > 50_000) {
    return context.json({ error: "invalid_ingest_request" }, 400);
  }
  const identity = resolveIdentity(data.user_role);
  const scope = identity ? ingestScopes.get(identity.role) : undefined;
  if (!identity || !scope || (data.project_id !== undefined && data.project_id !== scope.project_id)) {
    return context.json({ error: "ingest_project_not_allowed" }, 403);
  }
  if (["acl", "user_acl", "operator", "doc_id", "allow_external_processing"].some(field => Object.hasOwn(data, field))) {
    return context.json({ error: "ingest_scope_is_server_managed" }, 400);
  }
  const related = data.related_l1_doc_ids;
  if (related !== undefined && (!Array.isArray(related) || related.length > 30 || related.some(id =>
    typeof id !== "string" || !id.startsWith(scope.project_id + ":") || !/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(id)))) {
    return context.json({ error: "invalid_ingest_related_documents" }, 400);
  }
  const result = await ingestKnowledge({
    raw_text: data.raw_text, title: data.title, owner: data.owner,
    related_l1_doc_ids: related, effective_date: data.effective_date, is_confirmed: data.is_confirmed,
    project_id: scope.project_id, acl: scope.acl, operator: identity.role, allow_external_processing: false,
  });
  return context.json(result);
});

app.get("/api/feedback/status", async context => context.json(await feedbackStatus()));

app.post("/api/feedback/apply", async context => {
  const data = object(await context.req.json().catch(() => undefined));
  const identity = resolveIdentity(data?.user_role ?? "general_ops");
  if (!data || !identity) return context.json({ error: "invalid_feedback_request" }, 400);
  const scenario = typeof data.scenario_id === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(data.scenario_id) ? data.scenario_id : undefined;
  const customUpdate = object(data.custom_update);
  if (Boolean(scenario) === Boolean(customUpdate)) return context.json({ error: "choose_scenario_id_or_custom_update" }, 400);
  const result = await applyFeedback({ ...(scenario ? { scenario_id: scenario } : { custom_update: customUpdate }), operator: identity.role });
  return context.json(result);
});

app.post("/api/feedback/rollback/:version", async context => {
  const version = context.req.param("version");
  if (!/^[\w.-]{1,120}$/.test(version)) return context.json({ error: "invalid_version_tag" }, 400);
  const raw = await context.req.text();
  let data;
  try {
    data = raw.trim() ? object(JSON.parse(raw)) : {};
  } catch {
    return context.json({ error: "invalid_rollback_request" }, 400);
  }
  const identity = data && resolveIdentity(data.user_role ?? "general_ops");
  if (!identity) return context.json({ error: "invalid_rollback_request" }, 400);
  return context.json(await rollbackFeedback(version, identity.role));
});

app.onError((error, context) => {
  if (error instanceof RagError) {
    if (error.status === 400 || error.status === 404 || error.status === 409 || error.status === 422) {
      return context.json({ error: "knowledge_service_rejected_request" }, error.status);
    }
    return context.json({ error: "knowledge_service_unavailable" }, 502);
  }
  return context.json({ error: "harness_unavailable" }, 500);
});

export { app };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  serve({ fetch: app.fetch, hostname: "127.0.0.1", port: settings.port }, address => {
    console.log("Harness listening at http://127.0.0.1:" + address.port);
  });
}
