import {useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  ChevronDown,
  ExternalLink,
  FileText,
  ListTree,
  PanelRight,
  UserRound,
  X,
} from 'lucide-react';
import type {ChatResult, TraceEvent} from '../../shared/types';
import {SOURCE_TYPE_META, type CatalogResponse, type SourceType} from './api';
import {businessText, citationName, statusLabels} from './businessText';
import {projects as builtinProjects} from './client';
import {
  AnimatedCollapsible,
  BreathingLoader,
  CopyButton,
  EASE_OUT,
  INSTANT_TRANSITION,
  MotionTabs,
  StatusTag,
  useMotionSafe,
  type StatusTagTone,
} from './components/motion';
import {Reading} from './Reading';

export type EvidenceSelection = {
  turn: number;
  doc?: string;
  tab?: 'trace' | 'citations';
};

export type InspectedTurn = {
  result?: ChatResult;
  error?: string;
  trace: TraceEvent[];
  draftCitations?: ChatResult['citations'];
  createdAt?: number;
  thinkingMs?: number;
};

export type ActionTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

export interface ActionMeta {
  label: string;
  tone: ActionTone;
}

const ACTION_META: Record<string, ActionMeta> = {
  direct_answer: {label: '已核验回答', tone: 'success'},
  answer_with_version_trace: {label: '版本追溯', tone: 'info'},
  surface_conflict_and_escalate: {label: '存在待确认口径', tone: 'warning'},
  clarify_project: {label: '待澄清项目', tone: 'info'},
  acl_deny_no_leak: {label: '权限受限', tone: 'danger'},
  insufficient_evidence_guide: {label: '证据不足', tone: 'warning'},
};

export function getActionMeta(action?: string): ActionMeta {
  if (!action) return {label: '核验中', tone: 'info'};
  return ACTION_META[action] ?? {label: '已完成', tone: 'neutral'};
}

const CATEGORY_NAMES: Record<string, string> = {
  CAT_GLOBAL_COMPLIANCE: '通用规范与合规',
  CAT_COMMERCIAL_ADS: '商业化投放业务',
};

const INTENT_NAMES: Record<string, string> = {
  single: '单项目规则查询',
  compare: '跨项目口径对比',
  version_trace: '规则历史版本追溯',
  clarify: '多项目歧义待澄清',
  out_of_scope: '超出当前知识库覆盖范围',
};

const AUTHORITY_SOURCE_LABELS: Record<string, string> = {
  L1_official_doc: '产品文档',
  L1_internal_restricted: '机密内部资料',
  L2_meeting_minutes: '会议记录',
  L2_case_study: '历史案例',
  L3_chat_discussion: '群聊讨论',
};

// 正常完成的推理步骤保持安静排版，仅对异常或进行中状态标出克制标签
const ABNORMAL_STEP_STATUS: Partial<
  Record<TraceEvent['status'], {label: string; tone: StatusTagTone}>
> = {
  running: {label: '进行中', tone: 'info'},
  warning: {label: '需关注', tone: 'warning'},
  blocked: {label: '已拦截', tone: 'danger'},
  error: {label: '异常', tone: 'danger'},
};

function citationStatusTone(status?: string): StatusTagTone {
  if (status === 'active') return 'success';
  if (status === 'pending_confirmation' || status === 'pending_update') return 'warning';
  return 'neutral';
}

const DRAWER_SPRING = {
  type: 'spring' as const,
  stiffness: 320,
  damping: 32,
  mass: 0.9,
};

export function buildProjectMap(catalog?: CatalogResponse | null): Record<string, string> {
  const map: Record<string, string> = {...builtinProjects};
  if (catalog) {
    for (const cat of catalog.categories) {
      for (const proj of cat.projects) {
        map[proj.project_id] = proj.name;
      }
    }
  }
  return map;
}

export function buildCategoryMap(catalog?: CatalogResponse | null): Record<string, string> {
  const map: Record<string, string> = {...CATEGORY_NAMES};
  if (catalog) {
    for (const cat of catalog.categories) {
      map[cat.category_id] = cat.name;
    }
  }
  return map;
}

function resolveProjectNames(ids: unknown, projectMap: Record<string, string>): string[] {
  if (!Array.isArray(ids)) return [];
  const unique = new Set<string>();
  for (const id of ids) {
    if (typeof id === 'string' && projectMap[id]) {
      unique.add(projectMap[id]);
    }
  }
  return [...unique];
}

function resolveCategoryNames(ids: unknown, categoryMap: Record<string, string>): string[] {
  if (!Array.isArray(ids)) return [];
  const unique = new Set<string>();
  for (const id of ids) {
    if (typeof id === 'string') {
      unique.add(categoryMap[id] ?? id);
    }
  }
  return [...unique];
}

/** 格式化自然思考时长：支持秒级与分钟级，不显示毫秒数 */
export function formatThinkingDuration(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return '思考 < 1 秒';
  if (ms < 9950) return `思考 ${(ms / 1000).toFixed(1)} 秒`;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `思考 ${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (seconds === 0) return `思考 ${minutes} 分钟`;
  return `思考 ${minutes} 分 ${seconds} 秒`;
}

/** 格式化对话发生时间：当天显示 HH:mm，非当天显示 M月D日 HH:mm */
export function formatClockTime(timestamp: number | null | undefined): string | null {
  if (timestamp === null || timestamp === undefined || !Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const timePart = `${hh}:${mm}`;
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) return timePart;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${timePart}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${timePart}`;
}

// 供问答页实时流式状态使用的呼吸感文案描述
export function describeTrace(event: TraceEvent): {stageText: string; title: string; detail?: string} | null {
  const details = event.details ?? {};
  const projectMap = builtinProjects;
  switch (event.event) {
    case 'routing_started':
      return {stageText: '正在定位业务线并检索现行依据…', title: '意图识别与大类路由'};
    case 'general_conversation':
      return {stageText: '正在组织回答…', title: '通用对话直出', detail: '本问无需查询团队资料'};
    case 'project_route': {
      const names = resolveProjectNames(details.project_ids, projectMap).join('、');
      return {
        stageText: '正在定位业务线并检索现行依据…',
        title: '意图识别与大类路由',
        detail: names || undefined,
      };
    }
    case 'project_clarification':
      return {
        stageText: '正在核对业务线归属…',
        title: '等待确认业务线',
        detail: resolveProjectNames(details.options, projectMap).join('、') || undefined,
      };
    case 'public_title_catalogue':
      return {stageText: '正在核对现行公开规则目录…', title: '核对现行公开规则目录'};
    case 'scope_outside_collection':
      return {stageText: '正在核验知识库覆盖范围…', title: '问题超出知识库范围'};
    case 'project_locked':
      return {
        stageText: '正在定位业务线并检索现行依据…',
        title: '项目范围锁定',
        detail: resolveProjectNames(details.project_ids, projectMap).join('、') || undefined,
      };
    case 'tool_execution_start':
    case 'tool_execution_end': {
      const tool = typeof details.tool === 'string' ? details.tool : '';
      const stageMap: Record<string, string> = {
        search_knowledge: '正在定位业务线并检索现行依据…',
        compare_projects: '正在跨项目比对规则口径…',
        fetch_version_pair: '正在比对版本与核验条款…',
        read_retrieved_documents: '正在比对版本与核验条款…',
        check_acl_boundary: '正在校验访问权限…',
      };
      const titleMap: Record<string, string> = {
        search_knowledge: '混合检索与时效过滤',
        compare_projects: '跨项目对比检索',
        fetch_version_pair: '现行与历史版本比对',
        read_retrieved_documents: '原文条款深度核对',
        check_acl_boundary: '权限门禁校验',
      };
      const title = titleMap[tool];
      if (!title) return null;
      const attempt =
        typeof details.attempt === 'number' && details.attempt > 1
          ? `第 ${details.attempt} 轮检索`
          : undefined;
      return {
        stageText: stageMap[tool] ?? '正在检索现行依据…',
        title,
        detail: attempt,
      };
    }
    case 'acl_boundary':
      return {
        stageText: '正在校验访问权限…',
        title: '权限门禁校验',
        detail: details.decision === 'denied' ? '无权查阅受限资料' : '暂无法核验权限',
      };
    case 'insufficient_evidence':
      return {stageText: '正在比对版本与核验条款…', title: '冲突与缺口裁决', detail: '暂缺足以支撑结论的正式依据'};
    case 'evidence_selected':
      return {
        stageText: '正在比对版本与核验条款…',
        title: '冲突与缺口裁决',
        detail: event.status === 'warning' ? '存在待确认口径，保留各自状态' : '已筛选合规依据',
      };
    case 'synthesis_started': {
      const count = typeof details.document_count === 'number' ? details.document_count : 0;
      return {
        stageText: '正在组织有据回答…',
        title: '组织受控回答',
        detail: count > 0 ? `基于 ${count} 份核验资料` : undefined,
      };
    }
    case 'completion_retry':
      return {stageText: '正在组织有据回答…', title: '安全重试生成'};
    case 'answer_revision':
      return {stageText: '正在组织有据回答…', title: '修订未通过核对的内容'};
    case 'answer_recovery':
      return {stageText: '正在组织有据回答…', title: '回收可验证结论'};
    case 'citation_validation': {
      const count = typeof details.citation_count === 'number' ? details.citation_count : 0;
      return {
        stageText: '正在组织有据回答…',
        title: '答案事实核验',
        detail: `核对 ${count} 份引用依据`,
      };
    }
    case 'harness_error':
      return {stageText: '核验中断', title: '本轮核验未完成'};
    default:
      return null;
  }
}

export interface StepDetailRow {
  label: string;
  value: string;
}

export interface TimelineStep {
  id: string;
  title: string;
  summary: string;
  status: TraceEvent['status'];
  rows: StepDetailRow[];
  documents?: Array<{title: string; project?: string; status?: string}>;
}

export function buildTimelineSteps(
  trace: TraceEvent[],
  pending: boolean,
  projectMap: Record<string, string>,
  categoryMap: Record<string, string>,
): TimelineStep[] {
  const steps: TimelineStep[] = [];
  let pendingRouteIndex = -1;
  let pendingToolIndex = -1;
  let pendingToolName = '';

  const toolConfig: Record<string, {title: string; summaryRunning: string; summaryDone: string}> = {
    search_knowledge: {
      title: '混合检索与时效过滤',
      summaryRunning: '正在检索生效规则并过滤过期文档',
      summaryDone: '已完成语义与关键词混合召回，并按生效状态过滤',
    },
    compare_projects: {
      title: '跨项目对比检索',
      summaryRunning: '正在并行检索多个业务线的对应口径',
      summaryDone: '已分别完成各业务线规则召回，准备口径对照',
    },
    fetch_version_pair: {
      title: '现行与历史版本比对',
      summaryRunning: '正在拉取新旧版本规则链路',
      summaryDone: '已核对现行生效版本与历史废止版本差异',
    },
    read_retrieved_documents: {
      title: '原文条款深度核对',
      summaryRunning: '正在精读命中文档的完整条款',
      summaryDone: '已逐段核对适用条件、例外条款与负责人',
    },
    check_acl_boundary: {
      title: '权限门禁校验',
      summaryRunning: '正在核对当前账号的项目访问边界',
      summaryDone: '已完成账号权限范围与机密文档门禁核验',
    },
  };

  for (let idx = 0; idx < trace.length; idx++) {
    const ev = trace[idx];
    const d = ev.details ?? {};

    if (ev.event === 'agent_start' || ev.event === 'agent_end') {
      continue;
    }

    if (ev.event === 'routing_started') {
      pendingRouteIndex = steps.length;
      steps.push({
        id: `route-${idx}`,
        title: '意图识别与大类路由',
        summary: '正在分析提问意图与所属业务大类',
        status: ev.status,
        rows: [],
      });
      continue;
    }

    if (ev.event === 'general_conversation') {
      const step: TimelineStep = {
        id: `general-${idx}`,
        title: '通用对话直出',
        summary: '识别为常规交流或引导提问，无需检索内部知识库',
        status: ev.status,
        rows: [{label: '处理策略', value: '直接响应，跳过检索与权限链路'}],
      };
      if (pendingRouteIndex >= 0) {
        steps[pendingRouteIndex] = step;
        pendingRouteIndex = -1;
      } else {
        steps.push(step);
      }
      continue;
    }

    if (ev.event === 'project_route') {
      const cats = resolveCategoryNames(d.categories, categoryMap);
      const projs = resolveProjectNames(d.project_ids, projectMap);
      const intentLabel = typeof d.intent === 'string' ? INTENT_NAMES[d.intent] ?? d.intent : undefined;
      const rows: StepDetailRow[] = [];
      if (intentLabel) rows.push({label: '路由意图', value: intentLabel});
      if (cats.length) rows.push({label: '命中大类', value: cats.join('、')});
      if (projs.length) rows.push({label: '候选业务线', value: projs.join('、')});
      if (d.project_context_reused === true) rows.push({label: '上下文继承', value: '沿用本会话已锁定的业务线'});
      if (d.category_widened === true) rows.push({label: '检索扩展', value: '已同步纳入通用规范大类'});

      const summaryParts = [
        projs.length ? `匹配到「${projs.join('、')}」` : '已完成意图分类',
        cats.length ? `归属${cats.join('、')}` : '',
      ].filter(Boolean);

      const step: TimelineStep = {
        id: `project-route-${idx}`,
        title: '意图识别与大类路由',
        summary: summaryParts.join('，'),
        status: ev.status,
        rows,
      };
      if (pendingRouteIndex >= 0) {
        steps[pendingRouteIndex] = step;
        pendingRouteIndex = -1;
      } else {
        steps.push(step);
      }
      continue;
    }

    if (ev.event === 'project_locked') {
      const projs = resolveProjectNames(d.project_ids, projectMap);
      const rows: StepDetailRow[] = [];
      if (projs.length) rows.push({label: '锁定范围', value: projs.join('、')});
      if (d.continued === true) rows.push({label: '锁定方式', value: '根据用户澄清结果锁定'});
      steps.push({
        id: `locked-${idx}`,
        title: '项目范围锁定',
        summary: projs.length
          ? `已将检索范围严格隔离在「${projs.join('、')}」，防止跨项目口径串线`
          : '已锁定本轮检索范围',
        status: ev.status,
        rows,
      });
      continue;
    }

    if (ev.event === 'project_clarification') {
      const options = resolveProjectNames(d.options, projectMap);
      steps.push({
        id: `clarify-${idx}`,
        title: '项目范围锁定',
        summary: options.length
          ? `多个业务线存在同名规则（${options.join('、')}），需先确认目标项目`
          : '问题涉及多个业务线，已发起澄清确认',
        status: ev.status,
        rows: options.length ? [{label: '候选项目', value: options.join('、')}] : [],
      });
      continue;
    }

    if (ev.event === 'public_title_catalogue') {
      const rawDocs = Array.isArray(d.documents) ? d.documents : [];
      const documents = rawDocs.slice(0, 6).map(item => ({
        title: businessText(String(item?.title ?? '现行公开文档')),
        project: typeof item?.project_id === 'string' ? projectMap[item.project_id] : undefined,
        status: typeof item?.status === 'string' ? statusLabels[item.status] ?? item.status : undefined,
      }));
      steps.push({
        id: `catalogue-${idx}`,
        title: '现行公开目录核对',
        summary: `已核对 ${rawDocs.length} 份候选业务线公开目录，确保选项准确`,
        status: ev.status,
        rows: [],
        documents,
      });
      continue;
    }

    if (ev.event === 'scope_outside_collection') {
      const ext = typeof d.external_scope === 'string' ? d.external_scope : '';
      steps.push({
        id: `oos-${idx}`,
        title: '项目范围锁定',
        summary: ext
          ? `所问业务「${ext}」不在当前团队知识库覆盖范围内`
          : '未匹配到当前团队知识库中的具体业务线',
        status: ev.status,
        rows: ext ? [{label: '识别业务', value: ext}] : [],
      });
      continue;
    }

    if (ev.event === 'tool_execution_start') {
      const tool = typeof d.tool === 'string' ? d.tool : '';
      const cfg = toolConfig[tool];
      if (!cfg) continue;
      const rows: StepDetailRow[] = [];
      const allowed = resolveProjectNames(d.allowed_projects, projectMap);
      if (allowed.length) rows.push({label: '检索业务线', value: allowed.join('、')});
      if (d.include_deprecated === true) rows.push({label: '版本范围', value: '包含历史废止版本用于追溯'});
      if (typeof d.attempt === 'number' && d.attempt > 1) {
        rows.push({label: '检索轮次', value: `第 ${d.attempt} 次补充检索`});
      }
      pendingToolIndex = steps.length;
      pendingToolName = tool;
      steps.push({
        id: `tool-${idx}`,
        title: cfg.title,
        summary: cfg.summaryRunning,
        status: ev.status,
        rows,
      });
      continue;
    }

    if (ev.event === 'tool_execution_end') {
      const tool = typeof d.tool === 'string' ? d.tool : '';
      const cfg = toolConfig[tool];
      if (!cfg) continue;
      const attempt = typeof d.attempt === 'number' ? d.attempt : 1;
      const retryCount = typeof d.retry_count === 'number' ? d.retry_count : 0;
      const isIssue = ev.status === 'warning' || ev.status === 'error';
      const summary = isIssue ? `${cfg.title}未返回完整结果，已触发容错处理` : cfg.summaryDone;

      if (pendingToolIndex >= 0 && pendingToolName === tool) {
        const prev = steps[pendingToolIndex];
        const extraRows = [...prev.rows];
        if (retryCount > 0 && !extraRows.some(r => r.label === '重试次数')) {
          extraRows.push({label: '重试次数', value: `${retryCount} 次`});
        }
        steps[pendingToolIndex] = {
          ...prev,
          summary,
          status: ev.status,
          rows: extraRows,
        };
        pendingToolIndex = -1;
        pendingToolName = '';
      } else {
        const rows: StepDetailRow[] = [];
        if (attempt > 1) rows.push({label: '检索轮次', value: `第 ${attempt} 轮`});
        steps.push({
          id: `tool-end-${idx}`,
          title: cfg.title,
          summary,
          status: ev.status,
          rows,
        });
      }
      continue;
    }

    if (ev.event === 'acl_boundary') {
      const denied = d.decision === 'denied';
      steps.push({
        id: `acl-${idx}`,
        title: '安全拦截裁决',
        summary: denied
          ? '当前账号无权查阅命中项目的内部或机密资料，已拦截并阻止内容泄露'
          : '权限服务暂不可用，已采取保守拦截策略',
        status: ev.status,
        rows: [
          {label: '门禁结果', value: denied ? '拒绝访问（零内容泄露）' : '暂无法校验'},
          {label: '后续建议', value: denied ? '可一键发起飞书权限申请，审批通过后立即生效' : '请稍后重试'},
        ],
      });
      continue;
    }

    if (ev.event === 'insufficient_evidence') {
      const unavailable = d.reason === 'retrieval_unavailable';
      steps.push({
        id: `insuff-${idx}`,
        title: '冲突与缺口裁决',
        summary: unavailable
          ? '检索服务暂不可用，未强行编造结论'
          : '未检索到足以支撑结论的现行依据，已触发缺口引导',
        status: ev.status,
        rows: [
          {label: '裁决结论', value: unavailable ? '检索中断' : '知识库覆盖缺口'},
          {label: '处理动作', value: unavailable ? '提示稍后重试' : '引导补充新知识入库'},
        ],
      });
      continue;
    }

    if (ev.event === 'evidence_selected') {
      const rawDocs = Array.isArray(d.documents) ? d.documents : [];
      const documents = rawDocs.slice(0, 8).map(item => ({
        title: businessText(String(item?.title ?? '相关资料')),
        project: typeof item?.project_id === 'string' ? projectMap[item.project_id] : undefined,
        status: typeof item?.status === 'string' ? statusLabels[item.status] ?? item.status : undefined,
      }));
      const isConflict = ev.status === 'warning';
      const actionLabel = typeof d.action === 'string' ? getActionMeta(d.action).label : undefined;
      const rows: StepDetailRow[] = [];
      if (actionLabel) rows.push({label: '裁决策略', value: actionLabel});
      rows.push({label: '入选依据数', value: `${rawDocs.length} 份`});
      steps.push({
        id: `evidence-${idx}`,
        title: '冲突与缺口裁决',
        summary: isConflict
          ? `检测到现行规则与待确认口径并存（共 ${rawDocs.length} 份），已明确区分状态`
          : `筛选出 ${rawDocs.length} 份高相关生效依据，无未决冲突`,
        status: ev.status,
        rows,
        documents,
      });
      continue;
    }

    if (ev.event === 'synthesis_started') {
      const count = typeof d.document_count === 'number' ? d.document_count : 0;
      steps.push({
        id: `synth-${idx}`,
        title: '受控依据组织回答',
        summary: count > 0 ? `严格基于 ${count} 份核验资料提炼结构化结论` : '正在基于核验依据生成回答',
        status: pending ? 'running' : 'ok',
        rows: count > 0 ? [{label: '输入依据', value: `${count} 份原文资料`}] : [],
      });
      continue;
    }

    if (ev.event === 'completion_retry') {
      steps.push({
        id: `retry-${idx}`,
        title: '空回复安全重试',
        summary: '初次生成未返回有效正文，已自动重试一次',
        status: ev.status,
        rows: [],
      });
      continue;
    }

    if (ev.event === 'answer_revision') {
      steps.push({
        id: `revise-${idx}`,
        title: '引用核对自动修订',
        summary: '初稿部分表述未严格对齐原文引用，已按同一证据重新修订',
        status: ev.status,
        rows: [],
      });
      continue;
    }

    if (ev.event === 'answer_recovery') {
      const count = typeof d.citation_count === 'number' ? d.citation_count : undefined;
      steps.push({
        id: `recover-${idx}`,
        title: '已验证结论安全回收',
        summary: '仅保留通过原文逐句核对的独立结论，剔除无依据推测',
        status: ev.status,
        rows: count !== undefined ? [{label: '保留引用', value: `${count} 份`}] : [],
      });
      continue;
    }

    if (ev.event === 'citation_validation') {
      const count = typeof d.citation_count === 'number' ? d.citation_count : 0;
      const isExtractive = d.backend === 'extractive';
      for (let i = steps.length - 1; i >= 0; i--) {
        if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'ok'};
      }
      steps.push({
        id: `validate-${idx}`,
        title: '答案事实核验',
        summary: isExtractive
          ? `已基于 ${count} 份原文摘录完成逐条核对与引用绑定`
          : `已完成事实一致性校验，共绑定 ${count} 份可追溯原文引用`,
        status: ev.status,
        rows: [
          {label: '绑定引用数', value: `${count} 份`},
          {label: '生成模式', value: isExtractive ? '原文摘录稳健模式' : '受控大模型生成 + 引用校验'},
        ],
      });
      continue;
    }

    if (ev.event === 'harness_error') {
      steps.push({
        id: `err-${idx}`,
        title: '核验链路异常',
        summary: '本轮资料核验未正常完成，请重试或检查后端状态',
        status: ev.status,
        rows: [],
      });
    }
  }

  if (!pending) {
    return steps.map(step => (step.status === 'running' ? {...step, status: 'ok'} : step));
  }
  return steps;
}

export interface TurnTelemetry {
  lockedProjects: string[];
  lockedProjectIds: string[];
  lockedCategoryGroup?: string;
  totalDurationMs: number | null;
  stepCount: number;
  isGeneral: boolean;
}

export function extractTurnTelemetry(turn?: InspectedTurn, catalog?: CatalogResponse | null): TurnTelemetry {
  const trace = turn?.result?.trace ?? turn?.trace ?? [];
  const projectMap = buildProjectMap(catalog);
  const categoryMap = buildCategoryMap(catalog);
  const lockedIds = new Set<string>();
  let lockedCategoryGroup: string | undefined;
  let isGeneral = false;

  for (const ev of trace) {
    const d = ev.details ?? {};
    if (ev.event === 'general_conversation') isGeneral = true;
    if (ev.event === 'project_route') {
      if (Array.isArray(d.categories) && typeof d.categories[0] === 'string') {
        lockedCategoryGroup = d.categories[0];
      }
      if (Array.isArray(d.project_ids)) {
        for (const id of d.project_ids) {
          if (typeof id === 'string') lockedIds.add(id);
        }
      }
    }
    if (ev.event === 'project_locked' && Array.isArray(d.project_ids)) {
      lockedIds.clear();
      for (const id of d.project_ids) {
        if (typeof id === 'string') lockedIds.add(id);
      }
    }
  }

  const citations = turn?.result?.citations ?? turn?.draftCitations ?? [];
  if (lockedIds.size === 0 && citations.length > 0) {
    for (const c of citations) {
      if (c.project_id) lockedIds.add(c.project_id);
    }
  }

  let totalDurationMs: number | null = turn?.thinkingMs ?? null;
  if (totalDurationMs === null && trace.length >= 2) {
    const firstTs = Date.parse(trace[0].at);
    const lastTs = Date.parse(trace[trace.length - 1].at);
    if (Number.isFinite(firstTs) && Number.isFinite(lastTs) && lastTs >= firstTs) {
      totalDurationMs = lastTs - firstTs;
    }
  }
  if ((totalDurationMs === null || totalDurationMs === 0) && trace.length > 0) {
    const summed = trace.reduce(
      (sum, ev) => sum + (typeof ev.duration_ms === 'number' ? ev.duration_ms : 0),
      0,
    );
    if (summed > 0) totalDurationMs = summed;
  }

  const pending = Boolean(turn && !turn.result && !turn.error);
  const steps = buildTimelineSteps(trace, pending, projectMap, categoryMap);
  const lockedProjectIds = [...lockedIds];
  const lockedProjects = lockedProjectIds.map(id => projectMap[id]).filter(Boolean);

  return {
    lockedProjects,
    lockedProjectIds,
    lockedCategoryGroup,
    totalDurationMs,
    stepCount: steps.length,
    isGeneral,
  };
}

function resolveSourceTypeLabel(citation: ChatResult['citations'][number]): string | undefined {
  const rawSourceType = (citation as {source_type?: string}).source_type;
  if (rawSourceType && rawSourceType in SOURCE_TYPE_META) {
    return SOURCE_TYPE_META[rawSourceType as SourceType].label;
  }
  if (citation.authority_level && AUTHORITY_SOURCE_LABELS[citation.authority_level]) {
    return AUTHORITY_SOURCE_LABELS[citation.authority_level];
  }
  return undefined;
}

function citationCopyText(citation: ChatResult['citations'][number], index: number): string {
  const title = citationName(citation, index);
  const excerpts = citation.excerpts?.length
    ? citation.excerpts.map(item => item.quote).filter(Boolean)
    : [citation.quote || citation.text].filter(Boolean);
  return [`《${title}》`, ...excerpts].join('\n\n');
}

function resolvePreviewSnippet(citation: ChatResult['citations'][number]): {section?: string; quote: string} {
  const first = citation.excerpts?.find(item => item.quote);
  const rawSection = first?.section_path ?? citation.section_path;
  const section = Array.isArray(rawSection) ? rawSection.join(' / ') : rawSection;
  const rawQuote = first?.quote || citation.quote || citation.text || '此条资料暂未附带原文片段。';
  return {
    section: section ? businessText(section) : undefined,
    quote: businessText(rawQuote)
      .replace(/[*_`#>]+/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  };
}

function noCitationsText(turn?: InspectedTurn): string {
  if (!turn) return '发送问题后，这里会展示回答所引用的原文依据。';
  if (turn.error) return '本轮请求异常中断，未能取得引用依据。';
  const trace = turn.result?.trace ?? turn.trace;
  if (trace.some(event => event.event === 'general_conversation')) {
    return '本轮为通用对话协助，无需引用团队知识库资料。';
  }
  switch (turn.result?.action) {
    case undefined:
      return '正在检索并核验原文依据，完成后将自动展示。';
    case 'clarify_project':
      return '请先在左侧选择具体业务线，随后将展示该项目的规则依据。';
    case 'acl_deny_no_leak':
      return '当前账号无权查看本问涉及的内部或机密资料，已实施零泄露拦截。';
    case 'insufficient_evidence_guide':
      return '当前知识库中暂未检索到足以支撑结论的生效依据。';
    default:
      return '本轮回答未附带额外引用资料。';
  }
}

export function Inspector({
  turn,
  selection,
  catalog,
  onClose,
  onOpenDocument,
}: {
  turn?: InspectedTurn;
  selection: EvidenceSelection | null;
  catalog?: CatalogResponse | null;
  onClose: () => void;
  onOpenDocument?: (docId: string) => void;
}) {
  const shown = selection !== null;
  const {reduced} = useMotionSafe();
  const closeButton = useRef<HTMLButtonElement>(null);
  const evidenceList = useRef<HTMLDivElement>(null);
  const [activeTab, setActiveTab] = useState<'trace' | 'citations'>('trace');
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [expandedCitations, setExpandedCitations] = useState<Record<string, boolean>>({});

  const citations = turn?.result?.citations ?? turn?.draftCitations ?? [];
  const citationCount = citations.length;
  const pending = Boolean(turn && !turn.result && !turn.error);

  useEffect(() => {
    if (!selection) return;
    setExpandedSteps({});
    const initialOpen: Record<string, boolean> = {};
    if (selection.doc) {
      citations.forEach((c, idx) => {
        if (c.doc_id === selection.doc) {
          initialOpen[`${c.doc_id}:${idx}`] = true;
        }
      });
    } else if (citations.length === 1) {
      initialOpen[`${citations[0].doc_id}:0`] = true;
    }
    setExpandedCitations(initialOpen);

    if (selection.doc || selection.tab === 'citations') {
      setActiveTab('citations');
    } else {
      setActiveTab('trace');
    }
  }, [selection]);

  // Esc 快捷键关闭抽屉，打开时移入焦点
  useEffect(() => {
    if (!shown) return;
    const frame = requestAnimationFrame(() => closeButton.current?.focus({preventScroll: true}));
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [shown, onClose]);

  // 点击正文角标引用时自动展开并滚动定位到目标依据卡片
  useEffect(() => {
    if (!shown || !selection?.doc || activeTab !== 'citations') return;
    const frame = requestAnimationFrame(() => {
      const target = Array.from(
        evidenceList.current?.querySelectorAll<HTMLElement>('.cite-card') ?? [],
      ).find(item => item.dataset.doc === selection.doc);
      if (!target) return;
      target.scrollIntoView({block: 'nearest', behavior: 'smooth'});
    });
    return () => cancelAnimationFrame(frame);
  }, [shown, selection, activeTab, citationCount]);

  const projectMap = useMemo(() => buildProjectMap(catalog), [catalog]);
  const categoryMap = useMemo(() => buildCategoryMap(catalog), [catalog]);

  const trace = turn?.result?.trace ?? turn?.trace ?? [];
  const steps = useMemo(
    () => buildTimelineSteps(trace, pending, projectMap, categoryMap),
    [trace, pending, projectMap, categoryMap],
  );
  const telemetry = useMemo(() => extractTurnTelemetry(turn, catalog), [turn, catalog]);
  const scopeText = telemetry.lockedProjects.join(' / ');

  const tabItems = useMemo(
    () => [
      {id: 'trace', label: '推理轨迹', icon: <ListTree size={14} />, badge: steps.length},
      {id: 'citations', label: '引用依据', icon: <FileText size={14} />, badge: citationCount},
    ],
    [steps.length, citationCount],
  );

  const listVariants = useMemo(
    () => ({
      hidden: {opacity: 1},
      show: {
        opacity: 1,
        transition: reduced ? {staggerChildren: 0} : {staggerChildren: 0.045},
      },
    }),
    [reduced],
  );

  const itemVariants = useMemo(
    () => ({
      hidden: reduced ? {opacity: 1} : {opacity: 0, y: 8},
      show: {
        opacity: 1,
        y: 0,
        transition: reduced ? INSTANT_TRANSITION : {duration: 0.22, ease: EASE_OUT},
      },
    }),
    [reduced],
  );

  function toggleStepDetail(id: string) {
    setExpandedSteps(prev => ({...prev, [id]: !prev[id]}));
  }

  function toggleCitationFull(key: string) {
    setExpandedCitations(prev => ({...prev, [key]: !prev[key]}));
  }

  return (
    <AnimatePresence>
      {shown && selection ? (
        <div className="drawer-layer" key="inspector-layer">
          <motion.div
            className="drawer-scrim"
            aria-hidden="true"
            initial={{opacity: 0}}
            animate={{opacity: 1}}
            exit={{opacity: 0}}
            transition={{duration: reduced ? 0 : 0.18, ease: EASE_OUT}}
            onClick={onClose}
          />
          <motion.aside
            className="inspector-drawer"
            id="evidence-drawer"
            role="dialog"
            aria-label="证据与轨迹"
            aria-modal="false"
            initial={reduced ? {opacity: 0} : {x: 42, opacity: 0}}
            animate={{x: 0, opacity: 1}}
            exit={reduced ? {opacity: 0} : {x: 42, opacity: 0}}
            transition={reduced ? INSTANT_TRANSITION : DRAWER_SPRING}
          >
            <div className="drawer-head">
              <div className="drawer-title">
                <PanelRight size={17} strokeWidth={1.8} />
                <h2>证据与轨迹</h2>
              </div>
              <button
                type="button"
                ref={closeButton}
                className="icon-btn"
                aria-label="关闭证据与轨迹面板"
                onClick={onClose}
              >
                <X size={17} />
              </button>
            </div>

            {scopeText && (
              <div className="drawer-scope-bar">
                <span className="drawer-scope-label">检索范围</span>
                <span className="drawer-scope-value" title={scopeText}>
                  {scopeText}
                </span>
              </div>
            )}

            <div className="drawer-tabs-wrap">
              <MotionTabs
                items={tabItems}
                value={activeTab}
                onChange={id => setActiveTab(id as 'trace' | 'citations')}
                layoutId="inspector-tabs"
                variant="segment"
                size="sm"
                ariaLabel="面板视图切换"
                className="drawer-motion-tabs"
              />
            </div>

            <div className="drawer-body" key={selection.turn}>
              {activeTab === 'trace' ? (
                <div className="trace-panel" role="tabpanel" aria-label="推理轨迹">
                  {steps.length === 0 ? (
                    <div className="drawer-empty">
                      <ListTree size={22} strokeWidth={1.6} />
                      <p>
                        {turn
                          ? '本轮暂无可展示的推理步骤。'
                          : '发送问题后即可查看完整的意图路由与核验轨迹。'}
                      </p>
                    </div>
                  ) : (
                    <motion.ol
                      className="timeline"
                      aria-live="polite"
                      aria-relevant="additions text"
                      variants={listVariants}
                      initial="hidden"
                      animate="show"
                    >
                      {steps.map((step, index) => {
                        const hasDetail =
                          step.rows.length > 0 || (step.documents && step.documents.length > 0);
                        const isOpen = Boolean(expandedSteps[step.id]);
                        const stepTag = ABNORMAL_STEP_STATUS[step.status];
                        return (
                          <motion.li
                            key={step.id}
                            className="timeline-item"
                            data-status={step.status}
                            data-last={index === steps.length - 1 ? 'true' : undefined}
                            variants={itemVariants}
                          >
                            <div className="timeline-rail" aria-hidden="true">
                              <span className="timeline-status-node">
                                {step.status === 'running' ? (
                                  <BreathingLoader variant="pulse-ring" size={16} />
                                ) : (
                                  <span
                                    className="timeline-breath-dot"
                                    data-status={step.status}
                                  />
                                )}
                              </span>
                              {index < steps.length - 1 && <span className="timeline-line" />}
                            </div>

                            <div className="timeline-content">
                              <div className="timeline-head">
                                <strong className="timeline-title">{step.title}</strong>
                                {stepTag && (
                                  <StatusTag label={stepTag.label} tone={stepTag.tone} size="xs" />
                                )}
                              </div>
                              <p className="timeline-summary">{step.summary}</p>

                              {hasDetail && (
                                <div className="step-details">
                                  <button
                                    type="button"
                                    className={isOpen ? 'step-details-toggle is-open' : 'step-details-toggle'}
                                    aria-expanded={isOpen}
                                    onClick={() => toggleStepDetail(step.id)}
                                  >
                                    <span>{isOpen ? '收起步骤明细' : '查看步骤明细'}</span>
                                    <ChevronDown size={13} />
                                  </button>
                                  <AnimatedCollapsible open={isOpen}>
                                    <div className="step-details-body">
                                      {step.rows.length > 0 && (
                                        <dl className="step-kv">
                                          {step.rows.map((row, rIdx) => (
                                            <div className="step-kv-row" key={rIdx}>
                                              <dt>{row.label}</dt>
                                              <dd>{row.value}</dd>
                                            </div>
                                          ))}
                                        </dl>
                                      )}
                                      {step.documents && step.documents.length > 0 && (
                                        <div className="step-docs">
                                          <span className="step-docs-label">命中资料</span>
                                          <ul>
                                            {step.documents.map((doc, dIdx) => (
                                              <li key={dIdx}>
                                                <span className="step-doc-title">{doc.title}</span>
                                                <span className="step-doc-tags">
                                                  {doc.project && <span>{doc.project}</span>}
                                                  {doc.status && <span>{doc.status}</span>}
                                                </span>
                                              </li>
                                            ))}
                                          </ul>
                                        </div>
                                      )}
                                    </div>
                                  </AnimatedCollapsible>
                                </div>
                              )}
                            </div>
                          </motion.li>
                        );
                      })}
                    </motion.ol>
                  )}
                </div>
              ) : (
                <div className="citations-panel" role="tabpanel" aria-label="引用依据" ref={evidenceList}>
                  {citationCount === 0 ? (
                    <div className="drawer-empty">
                      <FileText size={22} strokeWidth={1.6} />
                      <p>{noCitationsText(turn)}</p>
                    </div>
                  ) : (
                    <motion.div
                      className="cite-list"
                      variants={listVariants}
                      initial="hidden"
                      animate="show"
                    >
                      {citations.map((citation, index) => {
                        const citeKey = `${citation.doc_id}:${index}`;
                        const statusLabel = Object.hasOwn(statusLabels, citation.status)
                          ? statusLabels[citation.status]
                          : undefined;
                        const projectLabel = projectMap[citation.project_id];
                        const sourceTypeLabel = resolveSourceTypeLabel(citation);
                        const isFocused = selection.doc === citation.doc_id;
                        const isExpanded = Boolean(expandedCitations[citeKey]);
                        const preview = resolvePreviewSnippet(citation);
                        const excerpts = citation.excerpts?.length
                          ? citation.excerpts
                          : [{quote: citation.quote || citation.text, section_path: citation.section_path}];
                        const excerptCopy = citationCopyText(citation, index);

                        return (
                          <motion.article
                            key={citeKey}
                            className={isFocused ? 'cite-card is-focused' : 'cite-card'}
                            data-doc={citation.doc_id}
                            variants={itemVariants}
                          >
                            <div className="cite-card-meta-row">
                              <span className="cite-card-index tabular">{index + 1}</span>
                              {projectLabel && <span className="cite-card-proj">{projectLabel}</span>}
                              {statusLabel && (
                                <StatusTag
                                  label={statusLabel}
                                  tone={citationStatusTone(citation.status)}
                                  size="xs"
                                />
                              )}
                              {citation.effective_date && (
                                <span className="cite-card-date tabular">
                                  生效 {citation.effective_date}
                                </span>
                              )}
                            </div>

                            <h3 className="cite-card-title">{citationName(citation, index)}</h3>

                            <div className="cite-card-highlight">
                              {preview.section && (
                                <span className="cite-card-section">{preview.section}</span>
                              )}
                              <p className="cite-card-excerpt">{preview.quote}</p>
                            </div>

                            <div className="cite-card-footer">
                              <button
                                type="button"
                                className={isExpanded ? 'cite-card-toggle is-open' : 'cite-card-toggle'}
                                aria-expanded={isExpanded}
                                onClick={() => toggleCitationFull(citeKey)}
                              >
                                <span>{isExpanded ? '收起全文与溯源' : '展开全文与溯源'}</span>
                                <ChevronDown size={14} />
                              </button>
                            </div>

                            <AnimatedCollapsible open={isExpanded}>
                              <div className="cite-card-full">
                                <div className="cite-card-excerpts">
                                  {excerpts.map((ex, eIdx) => {
                                    const section = Array.isArray(ex.section_path)
                                      ? ex.section_path.join(' / ')
                                      : ex.section_path;
                                    return (
                                      <div className="cite-full-block" key={eIdx}>
                                        {section && (
                                          <span className="cite-full-section">{businessText(section)}</span>
                                        )}
                                        <div className="markdown">
                                          <Reading
                                            citations={citations}
                                            text={ex.quote || '此条资料没有附带原文片段。'}
                                            answer={false}
                                          />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>

                                <div className="cite-card-trace-meta">
                                  {sourceTypeLabel && (
                                    <span className="cite-trace-chip">{sourceTypeLabel}</span>
                                  )}
                                  {citation.owner && (
                                    <span className="cite-trace-chip">
                                      <UserRound size={11} />
                                      {businessText(citation.owner)}
                                    </span>
                                  )}
                                  <span className="cite-trace-id tabular">资料编号 · {citation.doc_id}</span>
                                  {citation.source_url?.startsWith('https://') && (
                                    <a
                                      href={citation.source_url}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="cite-trace-link"
                                    >
                                      原始页面
                                    </a>
                                  )}
                                </div>

                                <div className="cite-actions">
                                  <CopyButton
                                    text={excerptCopy}
                                    label="复制条款"
                                    copiedLabel="已复制"
                                    size="sm"
                                  />
                                  {onOpenDocument && (
                                    <button
                                      type="button"
                                      className="cite-open-kb"
                                      onClick={() => onOpenDocument(citation.doc_id)}
                                    >
                                      <ExternalLink size={13} />
                                      <span>在知识库中查看</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            </AnimatedCollapsible>
                          </motion.article>
                        );
                      })}
                    </motion.div>
                  )}
                </div>
              )}
            </div>
          </motion.aside>
        </div>
      ) : null}
    </AnimatePresence>
  );
}
