import type {Evidence} from '../../shared/types';
import {projects, roles} from './client';

export const statusLabels: Record<string, string> = {
  active: '现行', deprecated: '已废止', pending_confirmation: '待确认', pending_update: '待启用'
};

const sourceTypes: Record<string, string> = {
  L1_official_doc: '平台官方规则', L1_internal_restricted: '内部受限资料',
  L2_meeting_minutes: '团队会议纪要', L2_case_study: '项目案例', L3_chat_discussion: '群聊讨论'
};

const accessLabels: Record<string, string> = {
  public: '公开资料', general_ops: '通用运营资料', finance_admin: '财务管理资料',
  ocean_ad_internal: '巨量广告内部资料', qianchuan_internal: '千川内部资料', local_ads_internal: '本地推内部资料'
};

const labels: Record<string, string> = {
  ...projects, ...accessLabels, ...roles, ...sourceTypes, ...statusLabels,
  as_of: '截至', effective_date: '资料登记的生效日期', authority_level: '资料类型',
  project_id: '所属项目', doc_id: '资料编号', user_role: '当前角色', user_acl: '可查看资料',
  status: '状态', supersedes: '替代的旧版资料', superseded_by: '接替生效的资料',
  owner: '负责人', Owner: '负责人'
};

const docPattern = /(?:sim|global|ocean_ad|qianchuan|local_ads|ingested|custom):[A-Za-z0-9_-]+(?:[:./][A-Za-z0-9_-]+)*/g;
const parentheticCode = /(?<=[\u3400-\u9fff）)])[（(]\s*(?:general_ops|ocean_ad_ops|qianchuan_ops|local_ads_ops|finance_admin|qianchuan|ocean_ad|local_ads|global)\s*[）)]/g;
const codeToken = /(?<![a-zA-Z0-9_/@.-])[a-zA-Z][a-zA-Z0-9_]*(?![a-zA-Z0-9_/@.-])/g;

export function businessText(value: string): string {
  return value.replace(parentheticCode, '')
    .replace(/(?:的\s*)?[`]?coverage[`]?\s*(?:均为|为|[=:：])\s*[`]?full[`]?/gi, '已核对全文')
    .replace(/[`]?coverage[`]?\s*(?:均为|为|[=:：])\s*[`]?partial[`]?/gi, '仅核对了部分内容')
    .replace(/【表格行】\s*/g, '')
    .replace(/【闭环更新\s+v(\d+)】/gi, '【第 $1 版】')
    .replace(/(?<![\w./-])v(\d+)(?![\w./-])/gi, '第 $1 版')
    .replace(/\bL1\s*[/／]\s*L2\s*[/／]\s*L3\b/g, '正式规则、团队资料和讨论记录')
    .replace(/\bL[123]\s*(?=官方|正式|内部|团队|会议|群聊|待确认|案例)/g, '')
    .replace(/(官方|正式|团队|内部|群聊|讨论|案例)(?:来源|规则|资料)?[（(]L[123][）)]/g, '$1资料')
    .replace(/(?<![A-Za-z0-9_])L([123])(?![A-Za-z0-9_])/g, (_, n: string) =>
      ({'1': '正式资料', '2': '团队资料', '3': '讨论记录'}[n] ?? '资料'))
    .replace(/文档编号\s*[:：]?\s*相关资料/g, '')
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/权限范围为\s*((?:[a-z_]+[、,， ]*)+)/g, (_, list: string) =>
      '可查看' + list.trim().split(/[、,， ]+/).filter(Boolean).map(key => accessLabels[key] ?? key).join('、'))
    .replace(/按(?:本轮)?\s*as_of\s*[:=：]?\s*/gi, '截至')
    .replace(/[\x60]?as_of[\x60]?\s*[:=：]?\s*(?=\d{4}-)/gi, '截至')
    .replace(/(?:权威度|权威级别|权威等级)\s*[:：=]?\s*(L[123]_[a-z_]+)/g,
      (_, code: string) => sourceTypes[code] ?? '来源资料')
    .replace(/(?:\x60([a-zA-Z][a-zA-Z0-9_]*)\x60)/g, (original, code: string) => Object.hasOwn(labels, code) ? labels[code] : original)
    .replace(codeToken, (token, offset: number, original: string) => {
      if (!Object.hasOwn(labels, token)) return token;
      // Leave ordinary English and product names intact (for example “active users”).
      if (['active', 'global', 'public', 'status', 'owner'].includes(token)
        && /^[ \t]+[A-Za-z]+\b/.test(original.slice(offset + token.length))) return token;
      return labels[token];
    })
    .replace(/(接替生效的资料|替代的旧版资料|生效日期|状态)\s*[=：:]\s*/g, '$1为')
    .replace(/(?:状态为\s*)?现行\s*的现行/g, '现行')
    .replace(/截至\s*截至/g, '截至')
    .replace(/(请向|在|联系|提供) (?=[\u3400-\u9fff])/g, '$1')
    .replace(/(?<=[）\u3400-\u9fff]) (?=的可访问|范围内的|核实正式|提交内部)/g, '')
    .replace(/当前会话的角色为\s*/g, '当前使用的角色是')
    .replace(/(?<=负责人)\s*负责人/g, '')
    .replace(/(现行|待确认|已废止)[（(]\s*\1\s*[）)]/g, '$1')
    .replace(/生效日期索引/g, '资料登记的生效日期').replace(/(?<=规则)Owner\b/g, '负责人');
}

export function citationName(item: Evidence, index: number) {
  return item.title && item.title !== item.doc_id ? businessText(item.title) : '来源 ' + (index + 1);
}

export function evidenceMetadata(item: Evidence) {
  return [projects[item.project_id], sourceTypes[item.authority_level ?? ''],
    statusLabels[item.status], item.effective_date && '资料登记的生效日期 ' + item.effective_date,
    item.owner && businessText(item.owner)].filter(Boolean).join(' · ');
}

export function displayMarkdown(raw: string, citations: Evidence[], answer = true) {
  // The API appends this machine-readable index. The view already renders the same sources.
  let body = raw;
  if (answer && citations.length) {
    body = body.replace(/\n+### 引用出处[ \t]*\r?\n(?:- \[[^\]\n]+\] 项目 [^\n]+\r?\n?)+\s*$/, '');
  }
  const byId = new Map(citations.map((item, index) => [item.doc_id, index]));
  function reference(id: string) {
    const index = byId.get(id);
    return index === undefined ? '相关资料' : '[' + (index + 1) + '](#source-' + (index + 1) + ')';
  }
  // Treat URLs and email addresses as indivisible; transform only standalone vocabulary and citation IDs.
  const documentReferences = new RegExp('\\[(' + docPattern.source + ')\\](?!\\()|\\x60(' + docPattern.source + ')\\x60|(?<![\\w/:.-])(' + docPattern.source + ')', 'g');
  return body.split(/(https?:\/\/[^\s<>)）]+|[\w.+-]+@[\w.-]+\.[a-z]{2,})/gi).map((part, i) => {
    if (i % 2) return part;
    const prose = part.replace(/\x60([^\x60\n]+)\x60/g, (span, content: string) =>
      /^(?:superseded_by|supersedes|doc_id|status|effective_date|authority_level|project_id)\s*[:=]/.test(content) ? content : span);
    return businessText(prose.replace(documentReferences, (_, bracket, code, bare) => reference(bracket ?? code ?? bare)));
  }).join('');
}
