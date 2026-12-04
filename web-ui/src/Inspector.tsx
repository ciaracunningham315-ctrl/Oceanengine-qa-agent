import {useEffect, useRef} from 'react';
import {ChevronRight, FileText, ListTree, PanelRight, X} from 'lucide-react';
import type {ChatResult, TraceEvent} from '../../shared/types';
import {CitationBody} from './Reading';
import {citationName, statusLabels} from './businessText';
import {projects} from './client';
import './inspector.css';

export type EvidenceSelection = {turn: number; doc?: string};

type InspectedTurn = {result?: ChatResult; error?: string; trace: TraceEvent[]; draftCitations?: ChatResult['citations']};
type TraceDescription = {title: string; detail?: string};

const toolNames: Record<string, string> = {
  search_knowledge: '检索相关资料',
  compare_projects: '分别检索各项目资料',
  fetch_version_pair: '核对现行版和历史版',
  read_retrieved_documents: '核对原文中的适用条款',
  check_acl_boundary: '核对资料访问权限',
};

function projectNames(ids: unknown) {
  if (!Array.isArray(ids)) return '';
  return [...new Set(ids.flatMap(id => typeof id === 'string' && Object.hasOwn(projects, id) ? [projects[id]] : []))].join('、');
}

export function describeTrace(event: TraceEvent): TraceDescription | null {
  const details = event.details ?? {};
  switch (event.event) {
    case 'routing_started':
      return {title: '识别问题涉及的业务线'};
    case 'general_conversation':
      return {title: '直接提供通用协助', detail: '本问无需查询团队资料'};
    case 'project_route': {
      const names = projectNames(details.project_ids);
      return names ? {title: '已识别业务线', detail: names} : null;
    }
    case 'project_clarification':
      return {title: '等待确认业务线', detail: projectNames(details.options) || undefined};
    case 'public_title_catalogue':
      return {title: '已核对现行公开规则目录'};
    case 'scope_outside_collection':
      return {title: '问题超出当前知识库范围'};
    case 'project_locked':
      return details.continued === true
        ? {title: '已结合本次对话确定业务线', detail: projectNames(details.project_ids) || undefined}
        : null;
    case 'tool_execution_start':
    case 'tool_execution_end': {
      const tool = typeof details.tool === 'string' && Object.hasOwn(toolNames, details.tool) ? toolNames[details.tool] : undefined;
      if (!tool) return null;
      const attempt = details.attempt;
      const detail = details.tool === 'search_knowledge' && typeof attempt === 'number' && attempt > 1
        ? '第 ' + attempt + ' 次检索' : undefined;
      if (event.status === 'warning' || event.status === 'error') return {title: tool + '未完成', detail};
      return {title: (event.event === 'tool_execution_end' ? '已' : '正在') + tool, detail};
    }
    case 'acl_boundary':
      return details.decision === 'denied'
        ? {title: '当前角色无权查阅所请求的资料'}
        : {title: '暂时无法核验资料访问权限'};
    case 'insufficient_evidence':
      return details.reason === 'retrieval_unavailable'
        ? {title: '资料检索暂不可用'}
        : {title: '未找到足以回答的资料'};
    case 'synthesis_started': {
      const count = details.document_count;
      const detail = typeof count === 'number' && Number.isSafeInteger(count) && count > 0
        ? '已找到 ' + count + ' 份可用资料' : undefined;
      return {title: '正在组织回答', detail};
    }
    case 'completion_retry':
      return {title: '初次生成未返回正文，正在重试'};
    case 'answer_revision':
      return {title: '正在修订未通过引用核对的内容'};
    case 'answer_recovery':
      return {title: '已保留可由原文验证的结论'};
    case 'evidence_selected': {
      const names = Array.isArray(details.documents)
        ? projectNames(details.documents.map(document => document?.project_id))
        : '';
      return event.status === 'warning'
        ? {title: '发现待确认口径', detail: '保留现行规则和待确认资料的各自状态'}
        : {title: '已筛选与本问相关的资料', detail: names || undefined};
    }
    case 'citation_validation': {
      const count = details.citation_count;
      const detail = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
        ? '核对 ' + count + ' 份引用资料' : undefined;
      return {
        title: details.backend === 'extractive' ? '已核对原文摘录与引用' : '已核对结论与引用',
        detail,
      };
    }
    case 'harness_error':
      return {title: '本轮资料核验未完成'};
    default:
      return null;
  }
}

function listedTrace(trace: TraceEvent[], pending: boolean) {
  const entries: Array<TraceDescription & {status: TraceEvent['status']; key: number}> = [];
  let runningTool: (typeof entries)[number] | undefined;
  for (const [index, event] of trace.entries()) {
    const description = describeTrace(event);
    if (!description) continue;
    const entry = {...description, status: event.status, key: index};
    if (event.status === 'running') runningTool = entry;
    else {
      runningTool = undefined;
      entries.push(entry);
    }
  }
  if (pending && runningTool) entries.push(runningTool);
  return entries;
}

function noCitations(turn?: InspectedTurn) {
  if (!turn) return '提问后，这里会列出回答所引用的资料。';
  if (turn.error) return '本轮未能取得引用资料。';
  const trace = turn.result?.trace ?? turn.trace;
  if (trace.some(event => event.event === 'general_conversation')) return '这是通用协助，无需引用团队资料。';
  switch (turn.result?.action) {
    case undefined: return '正在查找资料，引用将在核验后显示。';
    case 'clarify_project': return '请先选择业务线，再查对应规则。';
    case 'acl_deny_no_leak': return '当前角色无权查看本问涉及的资料。';
    case 'insufficient_evidence_guide': return '本轮没有找到可据以得出结论的资料。';
    default: return '本轮未附引用。';
  }
}

export function Inspector({turn, selection, onClose}: {
  turn?: InspectedTurn; selection: EvidenceSelection | null; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const evidenceList = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const shown = selection !== null;
  useEffect(() => {
    const node = dialog.current;
    if (!node || !shown) return;
    const compact = window.matchMedia('(max-width: 1090px)');
    function open() {
      if (node?.open) node.close();
      if (compact.matches) node?.showModal();
      else node?.show();
      closeButton.current?.focus({preventScroll: true});
    }
    open();
    compact.addEventListener('change', open);
    return () => {
      compact.removeEventListener('change', open);
      node.close();
    };
  }, [shown]);

  const citations = turn?.result?.citations ?? turn?.draftCitations ?? [];
  const citationCount = citations.length;
  useEffect(() => {
    if (!selection?.doc) return;
    const target = Array.from(evidenceList.current?.querySelectorAll<HTMLDetailsElement>('.cite') ?? [])
      .find(item => item.dataset.doc === selection.doc);
    if (!target) return;
    target.open = true;
    target.scrollIntoView({block: 'nearest'});
    target.querySelector('summary')?.focus({preventScroll: true});
  }, [selection, citationCount]);

  const pending = Boolean(turn && !turn.result && !turn.error);
  const entries = listedTrace(turn?.result?.trace ?? turn?.trace ?? [], pending);
  return <dialog ref={dialog} className="inspector-drawer" id="evidence-drawer" aria-labelledby="evidence-heading"
    onCancel={event => {event.preventDefault(); onClose();}}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    }}>
    {shown && <>
      <div className="drawer-head">
        <h2 id="evidence-heading"><PanelRight size={19}/>证据与轨迹</h2>
        <button type="button" ref={closeButton} className="icon-button" aria-label="关闭证据面板" onClick={onClose}><X size={19}/></button>
      </div>
      <div className="inspector" key={selection.turn}>
        <section ref={evidenceList}>
          <h3><FileText size={16}/>引用资料 <span className="count">{citationCount}</span></h3>
          {citationCount === 0 ? <p className="muted">{noCitations(turn)}</p> :
            citations.map((citation, index) => {
              const status = Object.hasOwn(statusLabels, citation.status) ? statusLabels[citation.status] : undefined;
              return <details className="cite" key={citation.doc_id + ':' + index} data-doc={citation.doc_id}>
                <summary>
                  <span className="citation-no">{index + 1}</span>
                  <span className="citation-label">
                    <span>{citationName(citation, index)}</span>
                    {status && <small className="citation-status" data-status={citation.status}>{status}</small>}
                  </span>
                  <ChevronRight size={15}/>
                </summary>
                <CitationBody item={citation} citations={citations} excerptLimit={1}/>
              </details>;
            })}
        </section>
        <section>
          <h3><ListTree size={16}/>处理进度</h3>
          {entries.length === 0
            ? <p className="muted">{turn ? '本轮暂无可展示的处理记录。' : '提问后可查看资料如何选出。'}</p>
            : <ol className="timeline" aria-live="polite" aria-relevant="additions text">
              {entries.map(entry => <li key={entry.key} data-status={entry.status}>
                <strong>{entry.title}</strong>
                {entry.detail && <p>{entry.detail}</p>}
              </li>)}
            </ol>}
        </section>
      </div>
    </>}
  </dialog>;
}
