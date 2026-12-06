import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const calls: { method: string; path: string; body: Record<string, any> }[] = [];

const dynamicCategories: any[] = [
  {
    category_id: "CAT_GLOBAL_COMPLIANCE",
    name: "全局合规与风控",
    description: "全局通用规范",
    is_builtin: true,
    projects: [
      {
        project_id: "global",
        category_group: "CAT_GLOBAL_COMPLIANCE",
        name: "全局通用合规与风控规范",
        aliases: ["全局通用"],
        core_topics: ["平台服务管理规范"],
        owner: "赵敏",
        default_acl: ["public", "general_ops"],
        is_builtin: true,
        counts: { total: 1, active: 1, pending_confirmation: 0, deprecated: 0, pending_update: 0 },
      },
    ],
  },
  {
    category_id: "CAT_COMMERCIAL_ADS",
    name: "商业广告投放",
    description: "商业广告业务线",
    is_builtin: true,
    projects: [
      {
        project_id: "ocean_ad",
        category_group: "CAT_COMMERCIAL_ADS",
        name: "巨量广告（巨量营销）",
        aliases: ["巨量广告"],
        core_topics: ["成本保障规则"],
        owner: "陈明",
        default_acl: ["public", "general_ops"],
        is_builtin: true,
        counts: { total: 1, active: 1, pending_confirmation: 0, deprecated: 0, pending_update: 0 },
      },
    ],
  },
];

const server = createServer(async (request, response) => {
  response.setHeader("content-type", "application/json");
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  const url = request.url ?? "";
  const [pathname] = url.split("?");
  calls.push({ method: request.method ?? "GET", path: url, body });

  let result: unknown = {};
  if (pathname === "/kb/route-profiles") {
    const allProjects = dynamicCategories.flatMap(category => category.projects);
    const filtered = (body.category_groups?.length
      ? allProjects.filter((project: any) => body.category_groups.includes(project.category_group))
      : allProjects);
    result = {
      candidates: filtered.map((project: any, index: number) => ({
        project_id: project.project_id,
        score: Number((0.62 - index * 0.1).toFixed(2)),
      })),
    };
  } else if (pathname === "/kb/search") {
    const [project] = body.allowed_projects;
    const acl: string[] = body.user_acl ?? [];
    if (/内部调价策略/.test(body.query)) {
      if (acl.includes("ocean_ad_internal") || acl.includes("finance_admin")) {
        result = {
          has_sufficient_evidence: true,
          chunks: [{
            doc_id: "sim:ACL_02",
            project_id: project,
            title: "巨量广告内部调价策略",
            status: "active",
            authority_level: "L1_internal_restricted",
            text: "巨量广告内部调价策略规定大促期赔付系数上限为1.25倍，需经区域总监审批。",
          }],
          expanded_docs: [],
          conflict_signals: { has_pending_conflict: false, pending_doc_ids: [] },
        };
      } else {
        result = {
          has_sufficient_evidence: false,
          chunks: [],
          expanded_docs: [],
          conflict_signals: { has_pending_conflict: false, pending_doc_ids: [] },
        };
      }
    } else {
      result = {
        has_sufficient_evidence: true,
        chunks: [{
          doc_id: `${project}:doc_01`,
          project_id: project,
          title: "项目规范手册",
          status: "active",
          authority_level: "L1_official_doc",
          text: "该项目返点核算周期为次月15日前完成对账。",
        }],
        expanded_docs: [],
        conflict_signals: { has_pending_conflict: false, pending_doc_ids: [] },
      };
    }
  } else if (pathname === "/kb/blind-acl-probe") {
    const acl: string[] = body.user_acl ?? [];
    const blocked = /内部调价策略/.test(body.query) && !acl.includes("ocean_ad_internal") && !acl.includes("finance_admin");
    result = blocked
      ? { blocked_by_acl: true, restricted_owner: "陈明" }
      : { blocked_by_acl: false, restricted_owner: null };
  } else if (pathname === "/kb/catalog") {
    result = {
      categories: dynamicCategories,
      documents: [{
        doc_id: "ocean_ad:1001",
        title: "巨量广告成本保障规则",
        project_id: "ocean_ad",
        category_group: "CAT_COMMERCIAL_ADS",
        status: "pending_confirmation",
        authority_level: "L2_meeting_minutes",
        source_type: "meeting_minutes",
        owner: "陈明",
        acl: ["public", "general_ops"],
        version: "v1",
        excerpt: "成本保障核算口径摘要",
      }],
      acl_scopes: [
        { key: "public", label: "全员公开", level: "public" },
        { key: "general_ops", label: "通用运营基础", level: "public" },
        { key: "ocean_ad_internal", label: "巨量广告（巨量营销） 内部", category_group: "CAT_COMMERCIAL_ADS", project_id: "ocean_ad", level: "project" },
        { key: "finance_admin", label: "财务与系统管理员", category_group: "CAT_GLOBAL_COMPLIANCE", project_id: "global", level: "admin" },
      ],
    };
  } else if (pathname === "/kb/categories" && request.method === "POST") {
    const created = {
      category_id: "CAT_GLOBAL_EXPANSION",
      name: body.name,
      description: body.description ?? "",
      is_builtin: false,
      projects: [],
    };
    dynamicCategories.push(created);
    result = created;
  } else if (pathname === "/kb/projects" && request.method === "POST") {
    const created = {
      project_id: "proj_starfire",
      category_group: body.category_group,
      name: body.name,
      aliases: body.aliases?.length ? body.aliases : [body.name],
      core_topics: body.core_topics ?? [],
      owner: body.owner,
      owner_contact: body.owner_contact,
      default_acl: ["proj_starfire_internal"],
      is_builtin: false,
      counts: { total: 0, active: 0, pending_confirmation: 0, deprecated: 0, pending_update: 0 },
    };
    const cat = dynamicCategories.find(item => item.category_id === body.category_group);
    if (cat) cat.projects.push(created);
    result = created;
  } else if (pathname.startsWith("/kb/doc/") && pathname.endsWith("/status") && request.method === "POST") {
    const docId = decodeURIComponent(pathname.slice("/kb/doc/".length, -"/status".length));
    result = { doc_id: docId, status: body.status, updated_at: "2026-12-05T10:00:00Z" };
  } else if (pathname.startsWith("/kb/doc/") && request.method === "GET") {
    const docId = decodeURIComponent(pathname.slice("/kb/doc/".length));
    result = {
      doc_id: docId,
      title: "巨量广告成本保障规则",
      project_id: "ocean_ad",
      category_group: "CAT_COMMERCIAL_ADS",
      status: "pending_confirmation",
      authority_level: "L2_meeting_minutes",
      source_type: "meeting_minutes",
      owner: "陈明",
      acl: ["public", "general_ops"],
      version: "v1",
      excerpt: "成本保障核算口径摘要",
      text: "成本保障核算口径正文详情。",
      version_chain: [],
    };
  } else if (pathname === "/kb/ingest-unstructured") {
    result = {
      doc_id: "ingested:dynamic_01",
      project_id: body.project_id,
      status: body.is_confirmed ? "active" : "pending_confirmation",
      owner: body.owner ?? "沈佳",
      authority_level: "L1_official_doc",
      source_type: body.source_type ?? "product_doc",
      summary: String(body.raw_text).slice(0, 80),
      is_confirmed: Boolean(body.is_confirmed ?? true),
      chunk_count: 2,
      distiller: "direct",
    };
  } else {
    response.statusCode = 404;
    result = { detail: "Not found" };
  }
  response.end(JSON.stringify(result));
});

await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address !== "string");
const temp = await mkdtemp(join(tmpdir(), "harness-admin-"));
process.env.RAG_BASE_URL = "http://127.0.0.1:" + address.port;
process.env.HARNESS_TRACE_PATH = join(temp, "traces.jsonl");
process.env.HARNESS_ACCESS_STATE_PATH = join(temp, "access_state.json");
process.env.HARNESS_MODEL_MODE = "extractive";

const { app } = await import("../src/index.js");

after(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await rm(temp, { recursive: true, force: true });
});

const requestJson = (path: string, method: string, value?: object) => app.request(path, {
  method,
  headers: value ? { "content-type": "application/json" } : undefined,
  body: value ? JSON.stringify(value) : undefined,
});

test("accounts seed, admin CRUD and persistence work with strict admin guard", async () => {
  const initial = await (await requestJson("/api/admin/accounts", "GET")).json();
  assert.equal(initial.accounts.length, 5);
  assert(initial.accounts.some((item: any) => item.account_id === "finance_admin" && item.is_admin));

  const forbidden = await requestJson("/api/admin/accounts", "POST", {
    name: "越权用户",
    title: "测试运营",
    department: "测试部",
    acl: ["public"],
    operator_role: "general_ops",
  });
  assert.equal(forbidden.status, 403);

  const createdResp = await requestJson("/api/admin/accounts", "POST", {
    name: "宋明",
    title: "千川策略分析",
    department: "策略分析部",
    acl: ["public", "general_ops", "qianchuan_internal"],
    writable_projects: ["qianchuan"],
    operator_role: "finance_admin",
  });
  assert.equal(createdResp.status, 200);
  const created = await createdResp.json();
  assert(created.account_id.startsWith("acc_"));
  assert.deepEqual(created.writable_projects, ["qianchuan"]);

  const patchedResp = await requestJson(`/api/admin/accounts/${created.account_id}`, "PATCH", {
    title: "资深策略分析",
    acl: ["public", "general_ops", "qianchuan_internal", "ocean_ad_internal"],
    operator_role: "finance_admin",
  });
  assert.equal(patchedResp.status, 200);
  const patched = await patchedResp.json();
  assert.equal(patched.title, "资深策略分析");
  assert(patched.acl.includes("ocean_ad_internal"));

  // 新建动态账号可直接在 /api/chat 生效
  const chatResp = await requestJson("/api/chat", "POST", {
    query: "请查巨量广告内部调价策略的具体上限",
    user_role: created.account_id,
  });
  assert.equal(chatResp.status, 200);
  const chatBody = await chatResp.json();
  assert.equal(chatBody.action, "direct_answer");
  assert.match(chatBody.answer, /1\.25倍/);

  const persisted = JSON.parse(await readFile(process.env.HARNESS_ACCESS_STATE_PATH!, "utf8"));
  assert(persisted.accounts.some((item: any) => item.account_id === created.account_id));
});

test("Feishu-style access request approval upgrades requester ACL immediately in chat", async () => {
  const listResp = await (await requestJson("/api/access-requests", "GET")).json();
  assert(listResp.requests.some((item: any) => item.request_id === "req_demo_ocean_ad_001" && item.status === "pending"));

  // 审批前 general_ops 被权限拦截
  const before = await (await requestJson("/api/chat", "POST", {
    query: "请查巨量广告内部调价策略的赔付系数上限",
    user_role: "general_ops",
  })).json();
  assert.equal(before.action, "acl_deny_no_leak");

  // 非管理员审批返回 403
  const nonAdminReview = await requestJson("/api/access-requests/req_demo_ocean_ad_001/review", "POST", {
    decision: "approved",
    reviewer_id: "ocean_ad_ops",
  });
  assert.equal(nonAdminReview.status, 403);

  // 管理员批准后 ACL 立即生效
  const approvedResp = await requestJson("/api/access-requests/req_demo_ocean_ad_001/review", "POST", {
    decision: "approved",
    reviewer_id: "finance_admin",
    comment: "同意短期查阅大促调价口径",
  });
  assert.equal(approvedResp.status, 200);
  const approved = await approvedResp.json();
  assert.equal(approved.request.status, "approved");
  assert(approved.account.acl.includes("ocean_ad_internal"));

  const after = await (await requestJson("/api/chat", "POST", {
    query: "请查巨量广告内部调价策略的赔付系数上限",
    user_role: "general_ops",
  })).json();
  assert.equal(after.action, "direct_answer");
  assert.match(after.answer, /1\.25倍/);

  // 提权后的调用应仅传服务端权威 user_acl（省略静态 user_role）
  const lastSearch = calls.findLast(call => call.path === "/kb/search");
  assert.equal(lastSearch?.body.user_role, undefined);
  assert(lastSearch?.body.user_acl.includes("ocean_ad_internal"));

  // 新提交并拒绝申请单不增加权限
  const newReq = await (await requestJson("/api/access-requests", "POST", {
    requester_id: "general_ops",
    project_id: "qianchuan",
    requested_acl: ["qianchuan_internal"],
    reason: "临时查阅",
    duration_days: 7,
  })).json();
  assert.equal(newReq.status, "pending");
  const rejected = await (await requestJson(`/api/access-requests/${newReq.request_id}/review`, "POST", {
    decision: "rejected",
    reviewer_id: "finance_admin",
    comment: "暂不满足跨线授权条件",
  })).json();
  assert.equal(rejected.request.status, "rejected");
  assert.equal(rejected.account, undefined);
});

test("dynamic categories, projects, catalog, doc preview, status updates and visibility ingest", async () => {
  // 创建新大类与新项目
  assert.equal((await requestJson("/api/knowledge/categories", "POST", {
    name: "越权大类",
    description: "无权创建",
    operator_role: "general_ops",
  })).status, 403);

  const cat = await (await requestJson("/api/knowledge/categories", "POST", {
    name: "出海增长业务",
    description: "海外推广规则",
    operator_role: "finance_admin",
  })).json();
  assert.equal(cat.category_id, "CAT_GLOBAL_EXPANSION");

  const proj = await (await requestJson("/api/knowledge/projects", "POST", {
    category_group: cat.category_id,
    name: "星火出海计划",
    aliases: ["星火计划"],
    core_topics: ["出海返点"],
    owner: "陆远",
    operator_role: "finance_admin",
  })).json();
  assert.equal(proj.project_id, "proj_starfire");

  // 新项目的内部 ACL 已自动注册到 acl_scopes 和管理员账号中
  const accountsRes = await (await requestJson("/api/admin/accounts", "GET")).json();
  assert(accountsRes.acl_scopes.some((item: any) => item.key === "proj_starfire_internal"));
  const adminAccount = accountsRes.accounts.find((item: any) => item.account_id === "finance_admin");
  assert(adminAccount.acl.includes("proj_starfire_internal"));
  assert(adminAccount.writable_projects.includes("proj_starfire"));

  // 空正文被拒
  const ingestResp = await requestJson("/api/knowledge/ingest", "POST", {});
  assert.equal(ingestResp.status, 400);

  const okIngest = await requestJson("/api/knowledge/ingest", "POST", {
    project_id: "proj_starfire",
    title: "星火出海结算政策",
    raw_text: "星火计划返点次月15日前完成对账。",
    source_type: "product_doc",
    is_confirmed: true,
    visibility: "internal",
    operator_role: "finance_admin",
  });
  assert.equal(okIngest.status, 200);
  const lastIngest = calls.findLast(call => call.path === "/kb/ingest-unstructured");
  assert.equal(lastIngest?.body.project_id, "proj_starfire");
  assert.equal(lastIngest?.body.source_type, "product_doc");
  assert.deepEqual(lastIngest?.body.acl, ["proj_starfire_internal", "finance_admin"]);

  // 新项目可立刻路由问答
  const chatNewProj = await (await requestJson("/api/chat", "POST", {
    query: "请问星火计划的返点核算周期是多少？",
    user_role: "finance_admin",
  })).json();
  assert.equal(chatNewProj.action, "direct_answer");
  assert.match(chatNewProj.answer, /次月15日/);

  // 台账、文档详情和状态流转权限校验
  const catalog = await (await requestJson("/api/knowledge/catalog?user_role=finance_admin", "GET")).json();
  assert.equal(catalog.can_manage_catalog, true);
  assert(catalog.writable_projects.includes("proj_starfire"));

  const detail = await (await requestJson("/api/knowledge/doc/ocean_ad%3A1001?user_role=ocean_ad_ops", "GET")).json();
  assert.equal(detail.doc_id, "ocean_ad:1001");
  assert.deepEqual(detail.version_chain, []);

  assert.equal((await requestJson("/api/knowledge/doc/ocean_ad%3A1001/status", "POST", {
    status: "active",
    operator_role: "general_ops",
  })).status, 403);

  assert.equal((await requestJson("/api/knowledge/doc/ocean_ad%3A1001/status", "POST", {
    status: "active",
    operator_role: "qianchuan_ops",
  })).status, 403);

  const okStatus = await requestJson("/api/knowledge/doc/ocean_ad%3A1001/status", "POST", {
    status: "active",
    operator_role: "ocean_ad_ops",
  });
  assert.equal(okStatus.status, 200);
  assert.equal((await okStatus.json()).status, "active");
});
