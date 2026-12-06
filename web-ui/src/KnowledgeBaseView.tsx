import {useEffect, useMemo, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Layers,
  Loader2,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  SOURCE_TYPE_META,
  createCategory,
  createProject,
  fetchDocumentDetail,
  type AccountRecord,
  type CatalogDocument,
  type CatalogResponse,
  type DocStatus,
  type DocumentDetail,
  type SourceType,
} from './api';
import {businessText, displayMarkdown} from './businessText';
import {
  AnimatedBreadcrumb,
  AnimatedCollapsible,
  CopyButton,
  MorphingModal,
  MotionSelect,
  MotionTabs,
  NumberTicker,
  ProjectFolder,
  StatefulButton,
  StatusTag,
  useMotionSafe,
  type BreadcrumbItem,
  type MotionSelectOption,
  type StatusTagTone,
  type ToastItem,
} from './components/motion';
import {Reading} from './Reading';
import './modules.css';

export interface KnowledgeBaseViewProps {
  accountId: string;
  account: AccountRecord | undefined;
  catalog: CatalogResponse | null;
  loading: boolean;
  highlightDocId?: string | null;
  onRefreshCatalog: () => Promise<void> | void;
  onOpenIngest: (opts?: {categoryId?: string; projectId?: string}) => void;
  onAskQuestion: (question: string) => void;
  onNotify?: (toast: Omit<ToastItem, 'id'>) => void;
}

type VisibleStatusFilter = 'all' | 'active' | 'pending_confirmation' | 'deprecated';

function getVisibilityInfo(acl: string[]): {label: string; className: string} {
  if (!acl || acl.length === 0 || acl.includes('public') || acl.includes('general_ops')) {
    return {label: '全员公开', className: 'zx-vis-tag'};
  }
  if (acl.every(k => k === 'finance_admin')) {
    return {label: '机密受限', className: 'zx-vis-tag is-restricted'};
  }
  return {label: '项目内部', className: 'zx-vis-tag is-internal'};
}

function docStatusTagProps(status: DocStatus): {label: string; tone: StatusTagTone} {
  if (status === 'active') return {label: '现行生效', tone: 'success'};
  if (status === 'pending_confirmation') return {label: '未确认线索', tone: 'warning'};
  return {label: '已归档', tone: 'neutral'};
}

function formatDate(raw?: string | null): string {
  if (!raw) return '—';
  return raw.slice(0, 10);
}

function shortProjectName(name: string): string {
  if (name.includes('通用合规')) return '通用合规';
  return name.replace(/[（(][^）)]*[）)]/g, '').trim() || name;
}

function shortOwnerName(owner?: string | null): string {
  if (!owner) return '—';
  return owner.replace(/[（(][^）)]*[）)]/g, '').trim() || owner;
}

/** 剥离底层机器索引头（[项目: ...] / 章节：... / 正文：） */
function stripMachinePrefix(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/^\s*\[项目:[^\]]*\][\s\S]*?(?:正文[:：]\s*)/i, '')
    .replace(/^\s*\[项目:[^\]]*\]\s*/i, '')
    .replace(/^\s*章节[:：][^\n]*\n?/i, '')
    .replace(/^\s*正文[:：]\s*/i, '')
    .trim();
}

/** 清洗知识台账行摘要：去除机器前缀、HTML/Markdown 噪音及开头重复标题 */
function cleanLedgerExcerpt(excerpt?: string | null, title?: string): string {
  if (!excerpt) return '';
  let text = stripMachinePrefix(excerpt);
  // 移除完整及末尾被截断的 HTML 标签与 Markdown 表格分隔线
  text = text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:table|thead|tbody|tr|th|td|p|div|span)[^>]*>/gi, ' ')
    .replace(/<[^>]*$/g, '')
    .replace(/\|\s*:?-{2,}:?\s*/g, ' ')
    .replace(/\|+/g, ' ');
  // 若内部文档 ID 后紧跟书名号标题，直接去除冗余 ID，再走统一业务术语映射
  text = text.replace(
    /`?(?:sim|global|ocean_ad|qianchuan|local_ads|ingested|custom):[A-Za-z0-9_.:-]+`?\s*(?=《)/g,
    '',
  );
  text = displayMarkdown(text, [], false);
  // 去掉 Markdown 标题、连续引用符号、加粗与展平后的孤立列表短横
  text = text
    .replace(/(^|\s)(?:#{1,6}\s*)+/g, '$1')
    .replace(/(^|\s)(?:>+\s*)+/g, '$1')
    .replace(/\s*>\s*(?=[\u3400-\u9fff])/g, ' ')
    .replace(/[*`~]+/g, '')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\s+-\s+(?=[\u3400-\u9fff])/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();

  if (title) {
    const cleanTitle = businessText(title)
      .replace(/[#*`~>]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const coreTitle = cleanTitle.replace(/^【[^】]+】\s*/, '').trim();
    for (const candidate of [cleanTitle, coreTitle]) {
      if (candidate && text.startsWith(candidate)) {
        const stripped = text.slice(candidate.length).replace(/^[\s:：·\-—|/，,。]+/, '').trim();
        if (stripped) {
          text = stripped;
          break;
        }
      }
    }
  }

  return text.replace(/^(?:[-•·]\s*)+/, '').trim();
}

interface StructuredKeyPoint {
  title?: string;
  content: string;
  kind: 'rule' | 'pending' | 'warning';
}

interface ParsedDocumentData {
  cleanMarkdown: string;
  charCount: number;
  sourceChannel?: string;
  effectiveTime?: string;
  scopeNote?: string;
  statusNote?: string;
  keyPoints: StructuredKeyPoint[];
}

function normalizeTitleKey(value: string): string {
  return value.replace(/[\s#*_`~【】《》「」()（）:：\-—/]/g, '').toLowerCase();
}

function cleanInlineMarkdown(raw: string): string {
  const withoutDocThenBook = raw
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:table|thead|tbody|tr|th|td|p|div|span)[^>]*>/gi, ' ')
    .replace(
      /`?(?:sim|global|ocean_ad|qianchuan|local_ads|ingested|custom):[A-Za-z0-9_.:-]+`?\s*(?=《)/g,
      '',
    );
  const transformed = displayMarkdown(
    withoutDocThenBook
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
    [],
    false,
  );
  return transformed
    .replace(/(^|\s)(?:#{1,6}\s*)+/g, '$1')
    .replace(/(^|\s)(?:>+\s*)+/g, '$1')
    .replace(/\s*>\s*(?=[\u3400-\u9fff])/g, ' ')
    .replace(/[*~]+/g, '')
    .replace(/__(.*?)__/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const BULLET_LEAD_RE =
  /^\s*(?:\d+[.、)）]|（[一二三四五六七八九十\d]+）|[-*•])\s*/;

function splitPointTitleAndBody(rawLine: string): StructuredKeyPoint {
  const withoutBullet = rawLine.replace(BULLET_LEAD_RE, '').trim();
  const isPending = /待确认|未确认|传言|冲突|尚未拍板|未拍板|待核实/.test(withoutBullet);
  const isWarning = /严禁|禁止|红线|取消|失效|拒赔|违规|扣减|清零|超限|封停/.test(withoutBullet);
  const kind: StructuredKeyPoint['kind'] = isPending
    ? 'pending'
    : isWarning
      ? 'warning'
      : 'rule';

  // 匹配开头的加粗小标题：**标题**：正文
  const boldPrefixMatch = withoutBullet.match(/^\*\*([^*]+)\*\*\s*[:：]\s*(.+)$/);
  if (boldPrefixMatch) {
    return {
      title: cleanInlineMarkdown(boldPrefixMatch[1]),
      content: truncateKeyPoint(cleanInlineMarkdown(boldPrefixMatch[2])),
      kind,
    };
  }

  const cleaned = cleanInlineMarkdown(withoutBullet);
  // 匹配“第一条：...”、“核心原则：...”等中文冒号前导小标题
  const colonMatch = cleaned.match(/^([^：:]{2,18})[:：]\s*(.{8,})$/);
  if (colonMatch && !/^https?$/i.test(colonMatch[1])) {
    return {
      title: colonMatch[1].trim(),
      content: truncateKeyPoint(colonMatch[2].trim()),
      kind,
    };
  }

  return {content: truncateKeyPoint(cleaned), kind};
}

function truncateKeyPoint(text: string, maxLen = 148): string {
  if (text.length <= maxLen) return text;
  const slice = text.slice(0, maxLen);
  const cutIdx = Math.max(slice.lastIndexOf('。'), slice.lastIndexOf('；'), slice.lastIndexOf('，'));
  if (cutIdx > maxLen * 0.55) {
    return slice.slice(0, cutIdx + 1);
  }
  return slice.trimEnd() + '…';
}

const KEY_SECTION_RE =
  /(结构化蒸馏要点|已拍板结论|核心结论|核心规则|核心条款|执行规范|调整内容|生效条件|应急垫付|复核时效|经验沉淀|逐项归因|对公结算|扣罚|赠款权益|规则内容|规则详情|处理措施|违规认定|处罚|准入|权益|使用规则|申诉|资质要求|审核规范|核心原则|待确认)/;
const SKIP_SECTION_RE = /(背景|原始群聊|原群聊|目录|附录|引言)/;
const META_FIELD_RE =
  /^(?:[-*•>]\s*)?\*\*?(来源渠道|权威度与状态|待确认\s*Owner|会议时间|主持人[^：:]*|决策人|参会人|关联[^：:]*|所属项目|复盘时间|生效日期|发布人|替代旧文档|密级与权限)\*\*?\s*[:：]\s*(.+)$/i;
const RULE_SIGNAL_RE =
  /(?:\d+(?:\.\d+)?\s*[%万元倍次单日天年分秒小时]|≥|≤|不得|禁止|严禁|不可|必须|红线|门槛|保障|赔付|时效|账期|扣减|生效|有效期|审批|复核|封停)/;

/** 解析文档正文：剥离机器头、提炼元信息属性与 3~6 条高密度核心要点 */
function parseStructuredDocument(rawText: string, doc: CatalogDocument): ParsedDocumentData {
  let body = stripMachinePrefix(rawText || '');
  const lines = body.split('\n');

  // 若正文首行是重复的一级/二级文档标题则剥离
  if (lines.length > 0 && /^#{1,2}\s+/.test(lines[0])) {
    const firstHeading = lines[0].replace(/^#{1,2}\s+/, '').trim();
    const docNorm = normalizeTitleKey(businessText(doc.title));
    const headNorm = normalizeTitleKey(businessText(firstHeading));
    if (
      /^#\s+/.test(lines[0]) ||
      headNorm === docNorm ||
      docNorm.includes(headNorm) ||
      headNorm.includes(docNorm)
    ) {
      lines.shift();
      while (lines.length > 0 && !lines[0].trim()) lines.shift();
    }
  }

  body = lines.join('\n').trim();

  let sourceChannel: string | undefined;
  let effectiveTime: string | undefined;
  let scopeNote: string | undefined;
  let statusNote: string | undefined;

  // 提取散落在元数据行中的渠道、生效时间、状态警示与范围
  for (const line of lines) {
    const trimmed = line.trim();
    const m = trimmed.match(META_FIELD_RE);
    if (!m) continue;
    const key = m[1];
    const val = cleanInlineMarkdown(m[2]);
    if (/来源渠道/.test(key) && !sourceChannel) {
      sourceChannel = val;
    } else if (/会议时间/.test(key) && !sourceChannel) {
      sourceChannel = `会议纪要 · ${val.replace(/\s*\d{1,2}:\d{2}.*$/, '')}`;
    } else if (/生效日期|复盘时间/.test(key) && !effectiveTime) {
      effectiveTime = val;
    } else if (/密级与权限/.test(key) && !scopeNote) {
      scopeNote = val;
    } else if (/权威度与状态/.test(key) && !statusNote) {
      const paren = val.match(/[（(]([^）)]+)[）)]/);
      if (paren) statusNote = paren[1].trim();
    }
  }

  // 解析章节分段（## ~ ######）
  const sections: Array<{heading: string; lines: string[]}> = [];
  let curSection: {heading: string; lines: string[]} = {heading: '', lines: []};
  for (const line of lines) {
    const hMatch = line.match(/^#{2,6}\s+(.+)$/);
    if (hMatch) {
      if (curSection.heading || curSection.lines.length > 0) {
        sections.push(curSection);
      }
      curSection = {heading: cleanInlineMarkdown(hMatch[1]), lines: []};
    } else {
      curSection.lines.push(line);
    }
  }
  if (curSection.heading || curSection.lines.length > 0) {
    sections.push(curSection);
  }

  // 从专门小节【执行范围】【执行时间】【适用范围】提取属性短项
  for (const sec of sections) {
    const bodyText = cleanInlineMarkdown(sec.lines.join(' '));
    if (!bodyText) continue;
    if (/^(?:【)?(?:执行范围|适用范围)(?:】)?$/.test(sec.heading) && !scopeNote) {
      scopeNote = bodyText;
    } else if (/^(?:【)?(?:执行时间|生效时间)(?:】)?$/.test(sec.heading) && !effectiveTime) {
      effectiveTime = bodyText;
    } else if (!effectiveTime) {
      const effInHead = sec.heading.match(/(\d{4}年\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2})/);
      if (effInHead && /生效|执行/.test(sec.heading)) effectiveTime = effInHead[1];
    }
  }

  const docTitleNorm = normalizeTitleKey(businessText(doc.title));

  // 汇总列表项、条款项与有效规则句，过滤表格、机器索引头与重复标题噪音
  function collectBullets(secLines: string[]): string[] {
    const items: string[] = [];
    for (const raw of secLines) {
      const trimmed = raw.trim();
      if (
        !trimmed ||
        trimmed.startsWith('|') ||
        trimmed.startsWith('【表格行】') ||
        /^<\/?table/i.test(trimmed) ||
        /^#{1,6}\s+/.test(trimmed) ||
        /^(?:正文|章节)\s*[:：]/.test(trimmed) ||
        META_FIELD_RE.test(trimmed) ||
        /^[\u4e00-\u9fa5]{2,8}$/.test(trimmed) ||
        /^\d{4}年\d{1,2}月\d{1,2}日$/.test(trimmed) ||
        normalizeTitleKey(cleanInlineMarkdown(trimmed)) === docTitleNorm
      ) {
        continue;
      }

      const indent = raw.search(/\S/);
      const isBullet = BULLET_LEAD_RE.test(trimmed);
      if (isBullet && indent <= 2) {
        items.push(trimmed);
      } else if (isBullet && indent > 2 && items.length > 0) {
        const subClean = trimmed.replace(BULLET_LEAD_RE, '').trim();
        if (subClean && items[items.length - 1].length < 130) {
          items[items.length - 1] = `${items[items.length - 1].replace(/[：:]$/, '：')}${subClean}`;
        }
      } else if (!trimmed.startsWith('>') && trimmed.length >= 16) {
        items.push(trimmed);
      }
    }
    return items;
  }

  const candidateStrings: string[] = [];
  // 1. 优先命中“结构化蒸馏要点”和“已拍板结论”等高浓缩章节
  const distilledSections = sections.filter(s =>
    /结构化蒸馏要点|已拍板结论|核心结论|更新后/.test(s.heading),
  );
  const coreSections = sections.filter(
    s =>
      !distilledSections.includes(s) &&
      KEY_SECTION_RE.test(s.heading) &&
      !SKIP_SECTION_RE.test(s.heading),
  );

  for (const sec of [...distilledSections, ...coreSections]) {
    const collected = collectBullets(sec.lines);
    for (const item of collected) {
      if (!candidateStrings.includes(item)) candidateStrings.push(item);
    }
  }

  // 2. 若仍不足 3 条，从非跳过章节的带数字/规则信号的条目或关键句中补充
  if (candidateStrings.length < 3) {
    const fallbackLines: string[] = [];
    for (const sec of sections) {
      if (
        SKIP_SECTION_RE.test(sec.heading) ||
        /^(?:【)?(?:执行范围|执行时间|生效时间|适用范围)/.test(sec.heading)
      ) {
        continue;
      }
      for (const item of collectBullets(sec.lines)) {
        if (!candidateStrings.includes(item)) fallbackLines.push(item);
      }
    }
    const ranked = fallbackLines.sort(
      (a, b) => Number(RULE_SIGNAL_RE.test(b)) - Number(RULE_SIGNAL_RE.test(a)),
    );
    for (const item of ranked) {
      if (candidateStrings.length >= 5) break;
      candidateStrings.push(item);
    }
  }

  // 3. 若依然不足（纯段落短文），按句号拆句提取
  if (candidateStrings.length < 2) {
    const plainLines = lines
      .filter(l => {
        const t = l.trim();
        return (
          t &&
          !t.startsWith('#') &&
          !t.startsWith('|') &&
          !t.startsWith('【表格行】') &&
          !META_FIELD_RE.test(t) &&
          !t.startsWith('>')
        );
      })
      .join('\n');
    const sentences = plainLines
      .split(/(?<=[。！？；])\s+|\n+/)
      .map(s => s.trim())
      .filter(s => s.length >= 10);
    for (const s of sentences) {
      if (candidateStrings.length >= 4) break;
      if (!candidateStrings.includes(s)) candidateStrings.push(s);
    }
  }

  const keyPoints: StructuredKeyPoint[] = candidateStrings
    .slice(0, 5)
    .map(splitPointTitleAndBody)
    .filter(kp => kp.content.length > 2);

  // 将后端展开的【表格行】整理为工整 Markdown 列表行以便原文折叠区美观排版
  const cleanMarkdown = body
    .replace(/^【表格行】\s*/gm, '- ')
    .trim();
  const plainCharCount = cleanMarkdown.replace(/[#>*`|\-\s]/g, '').length;

  return {
    cleanMarkdown: cleanMarkdown || '暂无正文内容。',
    charCount: plainCharCount,
    sourceChannel,
    effectiveTime,
    scopeNote,
    statusNote,
    keyPoints,
  };
}

const HIGHLIGHT_TOKEN_RE =
  /(?:(?:≥|≤|>|<|=|T\+)\s*\d+(?:\.\d+)?(?:\s*%|[个天日小时分秒次万元单倍条篇])?|\d+(?:[.,]\d+)?\s*(?:%|个自然日|个工作日|自然日|工作日|小时|分钟|天|年|倍|元|万元|次|单|分)(?:以上|以下|以内|不含)?|第\s*\d+\s*(?:个)?(?:自然日|工作日|天))/g;

/** 为核心要点内的数字、阈值与时间节点渲染加粗高光 */
function renderHighlightedText(text: string) {
  const parts: Array<string | {value: string; key: number}> = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const regex = new RegExp(HIGHLIGHT_TOKEN_RE.source, 'g');
  let keyIdx = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    parts.push({value: match[0], key: keyIdx++});
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts.map((part, i) =>
    typeof part === 'string' ? (
      <span key={`t-${i}`}>{part}</span>
    ) : (
      <strong key={`n-${i}-${part.key}`} className="zx-kp-num">
        {part.value}
      </strong>
    ),
  );
}

export function KnowledgeBaseView({
  accountId,
  account,
  catalog,
  loading,
  highlightDocId,
  onRefreshCatalog,
  onOpenIngest,
  onAskQuestion,
  onNotify,
}: KnowledgeBaseViewProps) {
  const {reduced, springLayout, springSheet, easeOut} = useMotionSafe();

  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({});
  const [foldersCollapsed, setFoldersCollapsed] = useState(false);

  // 台账筛选条件
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<VisibleStatusFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | SourceType>('all');

  // 文档详情抽屉
  const [drawerDocId, setDrawerDocId] = useState<string | null>(null);
  const [docDetail, setDocDetail] = useState<DocumentDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [rawExpanded, setRawExpanded] = useState(false);
  const [versionsExpanded, setVersionsExpanded] = useState(false);

  // 新建大类 / 新建项目弹窗
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catSubmitting, setCatSubmitting] = useState(false);

  const [projModalCatId, setProjModalCatId] = useState<string | null>(null);
  const [projName, setProjName] = useState('');
  const [projOwner, setProjOwner] = useState('');
  const [projAliases, setProjAliases] = useState('');
  const [projTopics, setProjTopics] = useState('');
  const [projSubmitting, setProjSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');

  const categories = catalog?.categories ?? [];
  // 过滤内部演练态 pending_update 文档，知识库管理仅呈现真实三态
  const visibleDocuments = useMemo(
    () => (catalog?.documents ?? []).filter(doc => doc.status !== 'pending_update'),
    [catalog?.documents],
  );
  const canManage = Boolean(account?.is_admin || catalog?.can_manage_catalog);

  // 按项目统计可见三态篇数，保证目录树、项目卡片与台账总数一致
  const projectCountsMap = useMemo(() => {
    const map = new Map<
      string,
      {total: number; active: number; pending_confirmation: number; deprecated: number}
    >();
    for (const doc of visibleDocuments) {
      const cur = map.get(doc.project_id) ?? {
        total: 0,
        active: 0,
        pending_confirmation: 0,
        deprecated: 0,
      };
      cur.total += 1;
      if (doc.status === 'active') cur.active += 1;
      else if (doc.status === 'pending_confirmation') cur.pending_confirmation += 1;
      else if (doc.status === 'deprecated') cur.deprecated += 1;
      map.set(doc.project_id, cur);
    }
    return map;
  }, [visibleDocuments]);

  // 项目名称与大类名称索引
  const projectMap = useMemo(() => {
    const map = new Map<string, {name: string; categoryName: string; categoryId: string}>();
    for (const cat of categories) {
      for (const proj of cat.projects) {
        map.set(proj.project_id, {
          name: proj.name,
          categoryName: cat.name,
          categoryId: cat.category_id,
        });
      }
    }
    return map;
  }, [categories]);

  // 全部项目空间列表（供 ProjectFolder 快览网格展示）
  const flatProjects = useMemo(
    () =>
      categories.flatMap(cat =>
        cat.projects.map(proj => ({
          ...proj,
          categoryId: cat.category_id,
          categoryName: cat.name,
        })),
      ),
    [categories],
  );

  const parsedDoc = useMemo(
    () => (docDetail ? parseStructuredDocument(docDetail.text, docDetail) : null),
    [docDetail],
  );

  useEffect(() => {
    if (categories.length === 0) return;
    setExpandedCats(prev => {
      const next = {...prev};
      for (const c of categories) {
        if (next[c.category_id] === undefined) next[c.category_id] = true;
      }
      return next;
    });
  }, [categories]);

  useEffect(() => {
    if (!highlightDocId) return;
    setDrawerDocId(highlightDocId);
  }, [highlightDocId]);

  useEffect(() => {
    setRawExpanded(false);
    setVersionsExpanded(false);
    if (!drawerDocId) {
      setDocDetail(null);
      setDetailError('');
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError('');
    fetchDocumentDetail(drawerDocId, accountId)
      .then(data => {
        if (!cancelled) setDocDetail(data);
      })
      .catch(err => {
        if (!cancelled) {
          setDetailError(err instanceof Error ? err.message : '读取文档原文失败。');
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [drawerDocId, accountId]);

  // 抽屉 Esc 关闭
  useEffect(() => {
    if (!drawerDocId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerDocId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerDocId]);

  const scopedDocs = useMemo(() => {
    return visibleDocuments.filter(doc => {
      if (selectedProjectId) return doc.project_id === selectedProjectId;
      if (selectedCategoryId) {
        const info = projectMap.get(doc.project_id);
        return doc.category_group === selectedCategoryId || info?.categoryId === selectedCategoryId;
      }
      return true;
    });
  }, [visibleDocuments, selectedCategoryId, selectedProjectId, projectMap]);

  const stats = useMemo(() => {
    let active = 0;
    let pending = 0;
    let deprecated = 0;
    for (const d of scopedDocs) {
      if (d.status === 'active') active += 1;
      else if (d.status === 'pending_confirmation') pending += 1;
      else if (d.status === 'deprecated') deprecated += 1;
    }
    return {total: scopedDocs.length, active, pending, deprecated};
  }, [scopedDocs]);

  const filteredDocs = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return scopedDocs.filter(doc => {
      if (statusFilter !== 'all' && doc.status !== statusFilter) return false;
      if (sourceFilter !== 'all' && doc.source_type !== sourceFilter) return false;
      if (!q) return true;
      const projName = projectMap.get(doc.project_id)?.name ?? '';
      return (
        doc.title.toLowerCase().includes(q) ||
        (doc.excerpt ?? '').toLowerCase().includes(q) ||
        doc.owner.toLowerCase().includes(q) ||
        projName.toLowerCase().includes(q)
      );
    });
  }, [scopedDocs, statusFilter, sourceFilter, searchText, projectMap]);

  const breadcrumbItems = useMemo<BreadcrumbItem[]>(() => {
    const items: BreadcrumbItem[] = [
      {
        id: 'root',
        label: '全部知识',
        onClick:
          selectedCategoryId || selectedProjectId
            ? () => {
                setSelectedCategoryId(null);
                setSelectedProjectId(null);
              }
            : undefined,
      },
    ];
    if (selectedCategoryId) {
      const cat = categories.find(c => c.category_id === selectedCategoryId);
      if (cat) {
        items.push({
          id: `cat-${cat.category_id}`,
          label: cat.name,
          onClick: selectedProjectId ? () => setSelectedProjectId(null) : undefined,
        });
      }
    }
    if (selectedProjectId) {
      const proj = projectMap.get(selectedProjectId);
      items.push({
        id: `proj-${selectedProjectId}`,
        label: proj ? shortProjectName(proj.name) : selectedProjectId,
      });
    }
    return items;
  }, [selectedCategoryId, selectedProjectId, categories, projectMap]);

  const sourceSelectOptions = useMemo<MotionSelectOption[]>(
    () => [
      {value: 'all', label: '全部来源'},
      ...(Object.keys(SOURCE_TYPE_META) as SourceType[]).map(k => ({
        value: k,
        label: SOURCE_TYPE_META[k].label,
      })),
    ],
    [],
  );

  const categorySelectOptions = useMemo<MotionSelectOption[]>(
    () =>
      categories.map(c => ({
        value: c.category_id,
        label: c.name,
        badge: `${c.projects.length} 项目`,
      })),
    [categories],
  );

  const activeTreeKey = selectedProjectId
    ? `proj:${selectedProjectId}`
    : selectedCategoryId
      ? `cat:${selectedCategoryId}`
      : 'all';

  const showFolderOverview =
    !selectedCategoryId && !selectedProjectId && !searchText.trim() && flatProjects.length > 0;

  async function handleCreateCategorySubmit() {
    if (!catName.trim()) {
      setModalError('请填写知识大类名称。');
      return;
    }
    setCatSubmitting(true);
    setModalError('');
    try {
      const created = await createCategory({
        name: catName.trim(),
        description: catDesc.trim() || `${catName.trim()}相关业务知识与规则`,
        operator_role: accountId,
      });
      await onRefreshCatalog();
      setSelectedCategoryId(created.category_id);
      setSelectedProjectId(null);
      setCatModalOpen(false);
      setCatName('');
      setCatDesc('');
      onNotify?.({
        tone: 'success',
        title: `已新建知识大类「${created.name}」`,
        description: '可在目录树中继续为其添加项目空间',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '新建大类失败，请重试。';
      setModalError(msg);
      onNotify?.({tone: 'error', title: '新建大类失败', description: msg});
    } finally {
      setCatSubmitting(false);
    }
  }

  async function handleCreateProjectSubmit() {
    if (!projModalCatId || !projName.trim()) {
      setModalError('请填写项目空间名称。');
      return;
    }
    setProjSubmitting(true);
    setModalError('');
    try {
      const aliases = projAliases
        .split(/[,，、\s]+/)
        .map(s => s.trim())
        .filter(Boolean);
      const topics = projTopics
        .split(/[,，、\s]+/)
        .map(s => s.trim())
        .filter(Boolean);
      const created = await createProject({
        category_group: projModalCatId,
        name: projName.trim(),
        aliases: aliases.length ? aliases : [projName.trim()],
        core_topics: topics.length ? topics : ['业务规则', '项目方案'],
        owner: projOwner.trim() || account?.name || '项目负责人',
        operator_role: accountId,
      });
      await onRefreshCatalog();
      setSelectedCategoryId(projModalCatId);
      setSelectedProjectId(created.project_id);
      setExpandedCats(prev => ({...prev, [projModalCatId]: true}));
      setProjModalCatId(null);
      setProjName('');
      setProjOwner('');
      setProjAliases('');
      setProjTopics('');
      onNotify?.({
        tone: 'success',
        title: `已新建项目空间「${created.name}」`,
        description: '已自动定位至新项目台账',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '新建项目失败，请重试。';
      setModalError(msg);
      onNotify?.({tone: 'error', title: '新建项目失败', description: msg});
    } finally {
      setProjSubmitting(false);
    }
  }

  return (
    <div className="zx-page">
      {/* 顶部清爽单行工具栏 */}
      <header className="zx-header">
        <div className="zx-header-left zx-kb-header-left">
          <h1 className="zx-title">知识库管理</h1>
          <span className="zx-count-chip zx-tabular">{visibleDocuments.length} 篇</span>
        </div>

        <div className="zx-header-actions">
          <button
            type="button"
            className="zx-btn zx-btn-primary"
            onClick={() =>
              onOpenIngest({
                categoryId: selectedCategoryId ?? undefined,
                projectId: selectedProjectId ?? undefined,
              })
            }
          >
            <Plus size={15} />
            接入知识
          </button>
        </div>
      </header>

      {/* 三层结构（项目大类 → 项目 → 项目文档）浮岛知识台账 */}
      <div className="zx-kb-body">
          <aside className="zx-tree-pane" aria-label="知识库层级目录">
            <div className="zx-tree-top">
              <span className="zx-tree-label">层级目录</span>
              {canManage && (
                <button
                  type="button"
                  className="zx-btn zx-btn-ghost zx-btn-xs"
                  onClick={() => {
                    setModalError('');
                    setCatModalOpen(true);
                  }}
                >
                  <FolderPlus size={13} />
                  新建大类
                </button>
              )}
            </div>

            <button
              type="button"
              className={`zx-tree-item ${activeTreeKey === 'all' ? 'is-selected' : ''}`}
              onClick={() => {
                setSelectedCategoryId(null);
                setSelectedProjectId(null);
              }}
            >
              {activeTreeKey === 'all' && (
                <motion.span
                  layoutId="kb-tree-active"
                  className="zx-tree-active-bg"
                  transition={springLayout}
                  aria-hidden="true"
                />
              )}
              <span className="zx-tree-item-left">
                <Layers size={14} />
                <span className="zx-tree-name">全部知识</span>
              </span>
              <span className="zx-tree-count">{visibleDocuments.length}</span>
            </button>

            {categories.map(cat => {
              const expanded = expandedCats[cat.category_id] ?? true;
              const catKey = `cat:${cat.category_id}`;
              const catSelected = activeTreeKey === catKey;
              const catTotal = cat.projects.reduce(
                (sum, p) => sum + (projectCountsMap.get(p.project_id)?.total ?? 0),
                0,
              );
              return (
                <div key={cat.category_id}>
                  <div className="zx-tree-cat-row">
                    <button
                      type="button"
                      className={`zx-tree-item ${catSelected ? 'is-selected' : ''}`}
                      onClick={() => {
                        setSelectedCategoryId(cat.category_id);
                        setSelectedProjectId(null);
                      }}
                    >
                      {catSelected && (
                        <motion.span
                          layoutId="kb-tree-active"
                          className="zx-tree-active-bg"
                          transition={springLayout}
                          aria-hidden="true"
                        />
                      )}
                      <span className="zx-tree-item-left">
                        <span
                          role="button"
                          tabIndex={-1}
                          onClick={e => {
                            e.stopPropagation();
                            setExpandedCats(prev => ({...prev, [cat.category_id]: !expanded}));
                          }}
                          style={{display: 'inline-flex', alignItems: 'center'}}
                        >
                          <motion.span
                            style={{display: 'inline-flex'}}
                            animate={{rotate: expanded ? 90 : 0}}
                            transition={easeOut(0.16)}
                          >
                            <ChevronRight size={13} />
                          </motion.span>
                        </span>
                        {expanded ? <FolderOpen size={14} /> : <Folder size={14} />}
                        <span className="zx-tree-name">{cat.name}</span>
                      </span>
                      <span className="zx-tree-count">{catTotal}</span>
                    </button>

                    {canManage && (
                      <button
                        type="button"
                        className="zx-tree-add-mini"
                        title={`在「${cat.name}」下新建项目`}
                        aria-label={`在${cat.name}下新建项目`}
                        onClick={() => {
                          setModalError('');
                          setProjModalCatId(cat.category_id);
                        }}
                      >
                        <Plus size={13} />
                      </button>
                    )}
                  </div>

                  <AnimatePresence initial={false}>
                    {expanded && (
                      <motion.div
                        className="zx-tree-children"
                        initial={reduced ? {opacity: 0} : {height: 0, opacity: 0}}
                        animate={reduced ? {opacity: 1} : {height: 'auto', opacity: 1}}
                        exit={reduced ? {opacity: 0} : {height: 0, opacity: 0}}
                        transition={easeOut(0.2)}
                      >
                        {cat.projects.map(proj => {
                          const projKey = `proj:${proj.project_id}`;
                          const projSelected = activeTreeKey === projKey;
                          const pCounts = projectCountsMap.get(proj.project_id);
                          const projPending = pCounts?.pending_confirmation ?? 0;
                          const projTotal = pCounts?.total ?? 0;
                          return (
                            <button
                              key={proj.project_id}
                              type="button"
                              className={`zx-tree-item ${projSelected ? 'is-selected' : ''}`}
                              onClick={() => {
                                setSelectedCategoryId(cat.category_id);
                                setSelectedProjectId(proj.project_id);
                              }}
                            >
                              {projSelected && (
                                <motion.span
                                  layoutId="kb-tree-active"
                                  className="zx-tree-active-bg"
                                  transition={springLayout}
                                  aria-hidden="true"
                                />
                              )}
                              <span className="zx-tree-item-left">
                                <span
                                  className="zx-tree-name"
                                  title={`${proj.name} · 负责人 ${proj.owner}`}
                                >
                                  {proj.name}
                                </span>
                              </span>
                              <span className="zx-tree-right">
                                {projPending > 0 && (
                                  <span
                                    className="zx-tree-pending"
                                    title={`${projPending} 篇未确认线索`}
                                  >
                                    {projPending}
                                  </span>
                                )}
                                <span className="zx-tree-count">{projTotal}</span>
                              </span>
                            </button>
                          );
                        })}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              );
            })}
          </aside>

          {/* 右侧浮岛台账主区 */}
          <section className="zx-table-pane">
            <div className="zx-stat-strip">
              <AnimatedBreadcrumb items={breadcrumbItems} />
              <div className="zx-stat-metrics">
                <span className="zx-stat-item">
                  文档总数{' '}
                  <strong>
                    <NumberTicker value={stats.total} />
                  </strong>
                </span>
                <span className="zx-stat-divider" aria-hidden="true" />
                <span className="zx-stat-item">
                  现行生效{' '}
                  <strong>
                    <NumberTicker value={stats.active} />
                  </strong>
                </span>
                <span className="zx-stat-divider" aria-hidden="true" />
                <span className="zx-stat-item">
                  未确认线索{' '}
                  <strong>
                    <NumberTicker value={stats.pending} />
                  </strong>
                </span>
                <span className="zx-stat-divider" aria-hidden="true" />
                <span className="zx-stat-item">
                  已归档{' '}
                  <strong>
                    <NumberTicker value={stats.deprecated} />
                  </strong>
                </span>
              </div>
            </div>

            <div className="zx-table-body-scroll">
              <AnimatePresence initial={false}>
                {showFolderOverview && (
                  <motion.div
                    className="zx-folder-section"
                    initial={reduced ? {opacity: 0} : {opacity: 0, height: 0}}
                    animate={reduced ? {opacity: 1} : {opacity: 1, height: 'auto'}}
                    exit={reduced ? {opacity: 0} : {opacity: 0, height: 0}}
                    transition={easeOut(0.22)}
                  >
                    <div className="zx-folder-head">
                      <span className="zx-folder-title">
                        项目空间快览
                        <span className="zx-count-chip zx-tabular">
                          {flatProjects.length}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="zx-btn zx-btn-ghost zx-btn-xs"
                        onClick={() => setFoldersCollapsed(v => !v)}
                      >
                        {foldersCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                        {foldersCollapsed ? '展开快览' : '收起快览'}
                      </button>
                    </div>

                    <AnimatePresence initial={false}>
                      {!foldersCollapsed && (
                        <motion.div
                          className="zx-folder-grid"
                          initial={reduced ? {opacity: 0} : {opacity: 0, height: 0}}
                          animate={reduced ? {opacity: 1} : {opacity: 1, height: 'auto'}}
                          exit={reduced ? {opacity: 0} : {opacity: 0, height: 0}}
                          transition={easeOut(0.2)}
                        >
                          {flatProjects.map(proj => {
                            const pCounts = projectCountsMap.get(proj.project_id);
                            return (
                              <ProjectFolder
                                key={proj.project_id}
                                name={shortProjectName(proj.name)}
                                category={proj.categoryName}
                                count={pCounts?.total ?? 0}
                                pendingCount={pCounts?.pending_confirmation ?? 0}
                                owner={shortOwnerName(proj.owner)}
                                onClick={() => {
                                  setSelectedCategoryId(proj.categoryId);
                                  setSelectedProjectId(proj.project_id);
                                  setExpandedCats(prev => ({...prev, [proj.categoryId]: true}));
                                }}
                              />
                            );
                          })}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* 浮起纯白台账岛 */}
              <div className="zx-ledger-island">
                <div className="zx-filter-bar">
                  <div className="zx-search-wrap">
                    <Search size={14} className="zx-search-icon" />
                    <input
                      className="zx-search-input"
                      placeholder="搜索文档标题、摘要或负责人…"
                      value={searchText}
                      onChange={e => setSearchText(e.target.value)}
                    />
                  </div>

                  <div className="zx-filter-right">
                    <MotionTabs
                      layoutId="kb-status-filter"
                      variant="pill"
                      size="sm"
                      ariaLabel="按生效状态筛选"
                      value={statusFilter}
                      onChange={id => setStatusFilter(id as VisibleStatusFilter)}
                      items={[
                        {id: 'all', label: '全部状态'},
                        {id: 'active', label: '现行生效'},
                        {id: 'pending_confirmation', label: '未确认线索'},
                        {id: 'deprecated', label: '已归档'},
                      ]}
                    />

                    <MotionSelect
                      size="sm"
                      ariaLabel="按信息来源筛选"
                      value={sourceFilter}
                      onChange={val => setSourceFilter(val as 'all' | SourceType)}
                      options={sourceSelectOptions}
                    />
                  </div>
                </div>

                <div className="zx-table-scroll">
                  {loading && visibleDocuments.length === 0 ? (
                    <div className="zx-empty">
                      <Loader2 size={20} className="zx-spin" />
                      <span>正在加载知识台账…</span>
                    </div>
                  ) : filteredDocs.length === 0 ? (
                    <div className="zx-empty">
                      <div className="zx-empty-icon">
                        <FileText size={20} />
                      </div>
                      <div style={{fontSize: 14, fontWeight: 600, color: 'var(--ink-primary, #18181b)'}}>
                        当前筛选条件下暂无文档
                      </div>
                      <span className="zx-hint">可切换筛选条件，或点击右上角「接入知识」录入新内容。</span>
                    </div>
                  ) : (
                    <table className="zx-table">
                      <thead>
                        <tr>
                          <th>文档标题</th>
                          <th>所属项目</th>
                          <th>来源形态</th>
                          <th>生效状态</th>
                          <th>可见范围</th>
                          <th>更新日期</th>
                          <th style={{textAlign: 'right'}}>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredDocs.map(doc => {
                          const projInfo = projectMap.get(doc.project_id);
                          const vis = getVisibilityInfo(doc.acl);
                          const isHighlighted = highlightDocId === doc.doc_id;
                          return (
                            <tr
                              key={doc.doc_id}
                              className={isHighlighted ? 'is-highlighted' : ''}
                              onClick={() => setDrawerDocId(doc.doc_id)}
                            >
                              <td className="zx-doc-title-cell">
                                <div className="zx-doc-title">{businessText(doc.title)}</div>
                                {doc.excerpt && (
                                  <div className="zx-doc-excerpt">
                                    {cleanLedgerExcerpt(doc.excerpt, doc.title)}
                                  </div>
                                )}
                              </td>
                              <td style={{whiteSpace: 'nowrap'}}>
                                <span
                                  title={projInfo?.name ?? doc.project_id}
                                  style={{fontWeight: 500, color: 'var(--ink-primary, #18181b)'}}
                                >
                                  {shortProjectName(projInfo?.name ?? doc.project_id)}
                                </span>
                              </td>
                              <td>
                                <span className="zx-meta-tag">
                                  {SOURCE_TYPE_META[doc.source_type]?.short ?? '产品文档'}
                                </span>
                              </td>
                              <td>
                                <StatusTag {...docStatusTagProps(doc.status)} size="xs" />
                              </td>
                              <td>
                                <span className={vis.className}>{vis.label}</span>
                              </td>
                              <td className="zx-tabular" style={{whiteSpace: 'nowrap'}}>
                                {formatDate(doc.updated_at || doc.effective_date)}
                              </td>
                              <td onClick={e => e.stopPropagation()}>
                                <div className="zx-row-actions" style={{justifyContent: 'flex-end'}}>
                                  <button
                                    type="button"
                                    className="zx-btn zx-btn-ghost zx-btn-xs"
                                    onClick={() => setDrawerDocId(doc.doc_id)}
                                  >
                                    <Eye size={13} />
                                    查看
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>
          </section>
      </div>

      {/* 右侧滑出：精工文档档案与版本抽屉 */}
      <AnimatePresence>
        {drawerDocId && (
          <motion.div
            className="zx-drawer-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="文档档案与核心要点"
            initial={{opacity: 0}}
            animate={{opacity: 1}}
            exit={{opacity: 0}}
            transition={easeOut(0.18)}
            onMouseDown={e => {
              if (e.target === e.currentTarget) setDrawerDocId(null);
            }}
          >
            <motion.div
              className="zx-drawer"
              tabIndex={-1}
              initial={reduced ? {opacity: 0} : {x: 42, opacity: 0.75}}
              animate={reduced ? {opacity: 1} : {x: 0, opacity: 1}}
              exit={reduced ? {opacity: 0} : {x: 36, opacity: 0}}
              transition={springSheet}
            >
              <header className="zx-drawer-head">
                <div style={{minWidth: 0, flex: 1}}>
                  <h2 className="zx-drawer-title">
                    {docDetail ? businessText(docDetail.title) : '正在读取文档详情…'}
                  </h2>
                  {docDetail && (
                    <div className="zx-drawer-badges">
                      <StatusTag {...docStatusTagProps(docDetail.status)} size="sm" />
                      <span className="zx-meta-tag">
                        {SOURCE_TYPE_META[docDetail.source_type]?.label ?? '产品文档'}
                      </span>
                      <span className={getVisibilityInfo(docDetail.acl).className}>
                        {getVisibilityInfo(docDetail.acl).label}
                      </span>
                      {parsedDoc?.scopeNote && (
                        <span className="zx-meta-tag zx-drawer-scope-tag" title={parsedDoc.scopeNote}>
                          {parsedDoc.scopeNote}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div className="zx-drawer-head-actions">
                  {parsedDoc?.cleanMarkdown && (
                    <CopyButton
                      text={parsedDoc.cleanMarkdown}
                      label="复制正文"
                      copiedLabel="已复制"
                      size="sm"
                    />
                  )}
                  <button
                    type="button"
                    className="zx-icon-btn"
                    aria-label="关闭抽屉"
                    onClick={() => setDrawerDocId(null)}
                  >
                    <X size={17} />
                  </button>
                </div>
              </header>

              <div className="zx-drawer-body">
                {detailLoading ? (
                  <div className="zx-empty">
                    <Loader2 size={20} className="zx-spin" />
                    <span>正在提炼核心要点与完整档案…</span>
                  </div>
                ) : detailError ? (
                  <div className="zx-inline-alert zx-inline-alert-error">{detailError}</div>
                ) : docDetail && parsedDoc ? (
                  <>
                    {/* 紧凑 4 格属性条 */}
                    <div className="zx-drawer-props-bar">
                      <div className="zx-drawer-prop">
                        <span className="zx-drawer-prop-label">归属项目</span>
                        <span
                          className="zx-drawer-prop-val"
                          title={`${projectMap.get(docDetail.project_id)?.categoryName ?? docDetail.category_group} / ${projectMap.get(docDetail.project_id)?.name ?? docDetail.project_id}`}
                        >
                          {shortProjectName(
                            projectMap.get(docDetail.project_id)?.name ?? docDetail.project_id,
                          )}
                        </span>
                      </div>
                      <div className="zx-drawer-prop">
                        <span className="zx-drawer-prop-label">负责人</span>
                        <span className="zx-drawer-prop-val" title={docDetail.owner}>
                          {shortOwnerName(docDetail.owner)}
                        </span>
                      </div>
                      <div className="zx-drawer-prop">
                        <span className="zx-drawer-prop-label">
                          {docDetail.effective_date || parsedDoc.effectiveTime ? '生效日期' : '更新日期'}
                        </span>
                        <span className="zx-drawer-prop-val zx-tabular">
                          {parsedDoc.effectiveTime ||
                            formatDate(docDetail.effective_date || docDetail.updated_at)}
                        </span>
                      </div>
                      <div className="zx-drawer-prop">
                        <span className="zx-drawer-prop-label">来源渠道</span>
                        <span
                          className="zx-drawer-prop-val"
                          title={
                            parsedDoc.sourceChannel ||
                            SOURCE_TYPE_META[docDetail.source_type]?.label ||
                            '知识库档案'
                          }
                        >
                          {parsedDoc.sourceChannel ||
                            SOURCE_TYPE_META[docDetail.source_type]?.label ||
                            '知识库档案'}
                        </span>
                      </div>
                    </div>

                    {/* 核心要点卡片（默认展开，视觉绝对主角） */}
                    <section className="zx-drawer-kp-card" aria-label="核心要点">
                      <div className="zx-drawer-kp-head">
                        <div className="zx-drawer-kp-title-row">
                          <h3 className="zx-drawer-kp-title">核心要点</h3>
                          <span className="zx-count-chip zx-tabular">
                            {parsedDoc.keyPoints.length} 条
                          </span>
                        </div>
                        {parsedDoc.statusNote && (
                          <span className="zx-drawer-kp-note">{parsedDoc.statusNote}</span>
                        )}
                      </div>

                      {parsedDoc.keyPoints.length > 0 ? (
                        <ol className="zx-drawer-kp-list">
                          {parsedDoc.keyPoints.map((kp, idx) => (
                            <li key={idx} className="zx-drawer-kp-item">
                              <span
                                className={`zx-drawer-kp-num ${kp.kind === 'pending' ? 'is-pending' : kp.kind === 'warning' ? 'is-warning' : ''}`}
                                aria-hidden="true"
                              >
                                {idx + 1}
                              </span>
                              <div className="zx-drawer-kp-text">
                                {kp.title && (
                                  <strong className="zx-drawer-kp-label">{kp.title}：</strong>
                                )}
                                <span>{renderHighlightedText(kp.content)}</span>
                              </div>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <div className="zx-hint">暂无可提炼要点，请展开下方完整原文查看。</div>
                      )}
                    </section>

                    {/* 可折叠：完整原文与记录（默认收起） */}
                    <section className="zx-drawer-collapse-card">
                      <button
                        type="button"
                        className="zx-drawer-collapse-trigger"
                        aria-expanded={rawExpanded}
                        onClick={() => setRawExpanded(v => !v)}
                      >
                        <span className="zx-drawer-collapse-left">
                          <FileText size={14} />
                          <span>{rawExpanded ? '收起完整原文与记录' : '展开完整原文与记录'}</span>
                        </span>
                        <span className="zx-drawer-collapse-right">
                          <span className="zx-drawer-collapse-meta zx-tabular">
                            约 {parsedDoc.charCount} 字
                          </span>
                          <motion.span
                            style={{display: 'inline-flex'}}
                            animate={{rotate: rawExpanded ? 180 : 0}}
                            transition={easeOut(0.18)}
                          >
                            <ChevronDown size={15} />
                          </motion.span>
                        </span>
                      </button>

                      <AnimatedCollapsible open={rawExpanded}>
                        <div className="zx-drawer-collapse-body">
                          <div className="zx-doc-prose">
                            <Reading
                              text={parsedDoc.cleanMarkdown}
                              citations={[]}
                              answer={false}
                            />
                          </div>
                        </div>
                      </AnimatedCollapsible>
                    </section>

                    {/* 可折叠：版本演进与溯源（默认收起，有版本链或替代关系时显示） */}
                    {(() => {
                      const visibleVersions = (docDetail.version_chain ?? []).filter(
                        ver => ver.status !== 'pending_update',
                      );
                      if (
                        visibleVersions.length <= 1 &&
                        !docDetail.supersedes &&
                        !docDetail.superseded_by
                      ) {
                        return null;
                      }
                      return (
                        <section className="zx-drawer-collapse-card">
                          <button
                            type="button"
                            className="zx-drawer-collapse-trigger"
                            aria-expanded={versionsExpanded}
                            onClick={() => setVersionsExpanded(v => !v)}
                          >
                            <span className="zx-drawer-collapse-left">
                              <GitBranch size={14} />
                              <span>版本演进与溯源</span>
                              <span className="zx-count-chip zx-tabular">
                                {visibleVersions.length || 1} 个版本
                              </span>
                            </span>
                            <span className="zx-drawer-collapse-right">
                              <span className="zx-drawer-collapse-meta">
                                {versionsExpanded ? '收起' : '查看替代与历史'}
                              </span>
                              <motion.span
                                style={{display: 'inline-flex'}}
                                animate={{rotate: versionsExpanded ? 180 : 0}}
                                transition={easeOut(0.18)}
                              >
                                <ChevronDown size={15} />
                              </motion.span>
                            </span>
                          </button>

                          <AnimatedCollapsible open={versionsExpanded}>
                            <div className="zx-drawer-collapse-body zx-drawer-versions-body">
                              {visibleVersions.length > 0 && (
                                <div className="zx-version-list">
                                  {visibleVersions.map(ver => {
                                    const isCur = ver.doc_id === docDetail.doc_id;
                                    return (
                                      <button
                                        key={ver.doc_id}
                                        type="button"
                                        className={`zx-version-node ${isCur ? 'is-current' : ''}`}
                                        onClick={() => setDrawerDocId(ver.doc_id)}
                                      >
                                        <span
                                          style={{
                                            minWidth: 0,
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                            whiteSpace: 'nowrap',
                                          }}
                                        >
                                          {businessText(ver.title)}
                                        </span>
                                        <span
                                          style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 6,
                                            flexShrink: 0,
                                          }}
                                        >
                                          <span className="zx-hint zx-tabular">
                                            <Clock
                                              size={11}
                                              style={{verticalAlign: '-1px', marginRight: 3}}
                                            />
                                            {formatDate(ver.effective_date || ver.updated_at)}
                                          </span>
                                          <StatusTag {...docStatusTagProps(ver.status)} size="xs" />
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </AnimatedCollapsible>
                        </section>
                      );
                    })()}
                  </>
                ) : null}
              </div>

              {docDetail && (
                <footer className="zx-drawer-foot">
                  <button
                    type="button"
                    className="zx-btn zx-btn-secondary zx-btn-sm"
                    onClick={() => {
                      const cleanTitle = businessText(docDetail.title);
                      setDrawerDocId(null);
                      onAskQuestion(`请帮我总结「${cleanTitle}」的核心规则和执行要点。`);
                    }}
                  >
                    <Sparkles size={13} />
                    就本文发起提问
                  </button>

                  {docDetail.status === 'pending_confirmation' && (
                    <span className="zx-drawer-foot-note">
                      来自非正式信息源，问答命中时将自动提醒风险，权威源更新后自动核销
                    </span>
                  )}
                </footer>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* MorphingModal：新建知识大类 */}
      <MorphingModal
        open={catModalOpen}
        onClose={() => {
          if (!catSubmitting) setCatModalOpen(false);
        }}
        viewKey="new-category"
        maxWidth={460}
        ariaLabel="新建知识大类"
        className="zx-ingest-modal"
        header={
          <div className="zx-wiz-header-v5">
            <h2 className="zx-wiz-title-v5">新建知识大类</h2>
            <div className="zx-wiz-header-right-v5">
              <button
                type="button"
                className="zx-icon-btn"
                aria-label="关闭弹窗"
                disabled={catSubmitting}
                onClick={() => setCatModalOpen(false)}
              >
                <X size={17} />
              </button>
            </div>
          </div>
        }
        footer={
          <div className="zx-mmodal-foot">
            <button
              type="button"
              className="zx-btn zx-btn-ghost"
              disabled={catSubmitting}
              onClick={() => setCatModalOpen(false)}
            >
              取消
            </button>
            <div className="zx-mmodal-foot-right">
              <StatefulButton
                variant="dark"
                state={catSubmitting ? 'loading' : 'idle'}
                idleLabel="确认创建"
                loadingLabel="创建中…"
                disabled={!catName.trim()}
                onClick={handleCreateCategorySubmit}
              />
            </div>
          </div>
        }
      >
        <div className="zx-mmodal-stack">
          {modalError && <div className="zx-inline-alert zx-inline-alert-error">{modalError}</div>}
          <div className="zx-field">
            <label className="zx-label" htmlFor="zx-cat-name">
              大类名称
            </label>
            <input
              id="zx-cat-name"
              className="zx-input"
              placeholder="例如：出海商业化、内容电商业务"
              value={catName}
              onChange={e => setCatName(e.target.value)}
            />
          </div>
          <div className="zx-field">
            <label className="zx-label" htmlFor="zx-cat-desc">
              业务说明（选填）
            </label>
            <textarea
              id="zx-cat-desc"
              className="zx-textarea"
              rows={3}
              placeholder="简述该知识大类归属的业务线或适用场景"
              value={catDesc}
              onChange={e => setCatDesc(e.target.value)}
            />
          </div>
        </div>
      </MorphingModal>

      {/* MorphingModal：新建项目空间 */}
      <MorphingModal
        open={Boolean(projModalCatId)}
        onClose={() => {
          if (!projSubmitting) setProjModalCatId(null);
        }}
        viewKey="new-project"
        maxWidth={480}
        ariaLabel="新建项目空间"
        className="zx-ingest-modal"
        header={
          <div className="zx-wiz-header-v5">
            <h2 className="zx-wiz-title-v5">新建项目空间</h2>
            <div className="zx-wiz-header-right-v5">
              <button
                type="button"
                className="zx-icon-btn"
                aria-label="关闭弹窗"
                disabled={projSubmitting}
                onClick={() => setProjModalCatId(null)}
              >
                <X size={17} />
              </button>
            </div>
          </div>
        }
        footer={
          <div className="zx-mmodal-foot">
            <button
              type="button"
              className="zx-btn zx-btn-ghost"
              disabled={projSubmitting}
              onClick={() => setProjModalCatId(null)}
            >
              取消
            </button>
            <div className="zx-mmodal-foot-right">
              <StatefulButton
                variant="dark"
                state={projSubmitting ? 'loading' : 'idle'}
                idleLabel="创建项目空间"
                loadingLabel="创建中…"
                disabled={!projName.trim()}
                onClick={handleCreateProjectSubmit}
              />
            </div>
          </div>
        }
      >
        <div className="zx-mmodal-stack">
          {modalError && <div className="zx-inline-alert zx-inline-alert-error">{modalError}</div>}
          <div className="zx-field">
            <label className="zx-label">所属知识大类</label>
            <MotionSelect
              ariaLabel="选择所属知识大类"
              value={projModalCatId ?? ''}
              onChange={val => setProjModalCatId(val)}
              options={categorySelectOptions}
            />
          </div>
          <div className="zx-field">
            <label className="zx-label" htmlFor="zx-proj-name">
              项目空间名称
            </label>
            <input
              id="zx-proj-name"
              className="zx-input"
              placeholder="例如：星图达人采买专项"
              value={projName}
              onChange={e => setProjName(e.target.value)}
            />
          </div>
          <div className="zx-field">
            <label className="zx-label" htmlFor="zx-proj-owner">
              项目负责人
            </label>
            <input
              id="zx-proj-owner"
              className="zx-input"
              placeholder="例如：林舟（默认当前账号）"
              value={projOwner}
              onChange={e => setProjOwner(e.target.value)}
            />
          </div>
          <div className="zx-field">
            <label className="zx-label" htmlFor="zx-proj-aliases">
              业务简称 / 别名（选填，逗号分隔）
            </label>
            <input
              id="zx-proj-aliases"
              className="zx-input"
              placeholder="例如：星图, 达人投放"
              value={projAliases}
              onChange={e => setProjAliases(e.target.value)}
            />
          </div>
          <div className="zx-field">
            <label className="zx-label" htmlFor="zx-proj-topics">
              核心主题词（选填，逗号分隔）
            </label>
            <input
              id="zx-proj-topics"
              className="zx-input"
              placeholder="例如：报价规则, 返点结算, 履约验收"
              value={projTopics}
              onChange={e => setProjTopics(e.target.value)}
            />
          </div>
        </div>
      </MorphingModal>
    </div>
  );
}
