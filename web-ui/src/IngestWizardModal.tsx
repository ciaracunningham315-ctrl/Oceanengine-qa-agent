import {useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent} from 'react';
import {AnimatePresence, motion, type Transition} from 'motion/react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Briefcase,
  ChevronDown,
  FileText,
  Folder,
  FolderPlus,
  Globe,
  Info,
  Lock,
  MessageSquare,
  Plus,
  ShieldAlert,
  Sparkles,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  SOURCE_TYPE_META,
  VISIBILITY_META,
  createCategory,
  createProject,
  ingestDocument,
  type AccountRecord,
  type CatalogResponse,
  type DocStatus,
  type IngestResult,
  type SourceType,
  type VisibilityLevel,
} from './api';
import {
  AnimatedCollapsible,
  BreathingLoader,
  DropdownMenu,
  MorphingModal,
  StatefulButton,
  StatusIcon,
  StatusTag,
  TextShimmer,
  useMotionSafe,
  type DropdownMenuItem,
  type StatusTagTone,
  type ToastItem,
} from './components/motion';
import './modules.css';

export interface IngestWizardModalProps {
  open: boolean;
  onClose: () => void;
  accountId: string;
  account: AccountRecord | undefined;
  catalog: CatalogResponse | null;
  initialCategoryId?: string;
  initialProjectId?: string;
  initialQueryHint?: string;
  initialFile?: {title: string; content: string} | null;
  onCatalogChanged: () => Promise<void> | void;
  onAskQuestion: (question: string) => void;
  onSwitchToPermissions: () => void;
  onNotify?: (toast: Omit<ToastItem, 'id'>) => void;
}

const SOURCE_ITEMS: Array<{key: SourceType; icon: typeof BookOpen}> = [
  {key: 'product_doc', icon: BookOpen},
  {key: 'project_plan', icon: Briefcase},
  {key: 'meeting_minutes', icon: Users},
  {key: 'group_chat', icon: MessageSquare},
  {key: 'case_study', icon: Archive},
];

const VISIBILITY_ICON: Record<VisibilityLevel, typeof Globe> = {
  public: Globe,
  internal: Users,
  restricted: Lock,
};

interface DemoPreset {
  id: string;
  label: string;
  sourceType: SourceType;
  title: string;
  content: string;
  suggestedQuestion: string;
}

const DEMO_PRESETS: DemoPreset[] = [
  {
    id: 'chat_rule',
    label: '群聊口径变更',
    sourceType: 'group_chat',
    title: '【群聊同步】巨量广告大促期首投调价临时放宽讨论',
    content:
      '【群聊记录摘要｜巨量广告运营答疑群｜今日 14:20】\n' +
      '- 运营负责人（林舟）：618 预热期新计划起量压力较大，建议首投前三天内部调价申请次数从每天 2 次临时放宽至每天 3 次，单次调价幅度仍严格控制在 15% 以内。\n' +
      '- 策略同学（陈墨）：需要同步风险兜底线——单日累计涨幅不得超过 30%，且每次调价间隔不少于 4 小时，避免学习期重置。\n' +
      '- 结论：本口径暂为群内讨论稿，待大促正式公告同步后自动核销生效。',
    suggestedQuestion: '巨量广告大促期首投调价临时放宽到每天几次？是否已经正式生效？',
  },
  {
    id: 'meeting_memo',
    label: '周会政策纪要',
    sourceType: 'meeting_minutes',
    title: '千川全域放量周会纪要：直播间冷启消耗与 ROI 保护线',
    content:
      '【会议主题】巨量千川周例会（策略与投放协同）\n' +
      '【参会角色】千川策略负责人、行业运营团队、风控合规接口人\n\n' +
      '一、核心结论\n' +
      '1. 新开全域推广计划前 48 小时，日消耗门槛维持 3,000 元不变，低于该阈值不得手动下调 ROI 目标。\n' +
      '2. 若直播间实时支付 ROI 连续 2 小时低于目标值 18%，触发一级预警，运营需在 30 分钟内排查高耗低转素材。\n' +
      '3. 单次 ROI 下调幅度红线为 10%，且需在后台留存复盘说明。',
    suggestedQuestion: '千川全域放量新计划前 48 小时的消耗门槛和 ROI 一级预警线是什么？',
  },
  {
    id: 'official_policy',
    label: '项目正式新规',
    sourceType: 'project_plan',
    title: '本地推团购新店异常拒赔复核与垫付操作指引（2026 Q2 版）',
    content:
      '【适用范围】巨量本地推代运营及直客服务团队\n' +
      '【生效说明】自发布之日起正式生效，替代旧版口头约定。\n\n' +
      '一、复核时效规范\n' +
      '1. 收到平台异常拒赔通知后，运营接口人须在 2 个自然日内发起内部复核工单，超期视为默认接受原判。\n' +
      '2. 单笔赔付金额超过 5,000 元的争议单，须附完整投放录屏与门店核销流水，由项目负责人与财务双人复核。\n\n' +
      '二、应急垫付原则\n' +
      '对于确认属于平台系统误判的高优客户订单，可在复核受理后 24 小时内启动应急保底额度，避免大促期门店断投。',
    suggestedQuestion: '本地推团购新店收到异常拒赔通知后，要求几天内发起内部复核？单笔超 5000 元需要什么材料？',
  },
];

const PIPELINE_STEPS = [
  '内容清洗与语义片段切分',
  '向量索引构建与可见范围隔离写入',
  '知识台账登记与实时问答生效',
];

const SOURCE_HINT: Record<SourceType, string> = {
  product_doc: '官方规则或帮助文档，建议设为「现行生效」直接参与正式回答。',
  project_plan: '已定稿的专项执行方案或政策手册，接入后即刻作为现行依据。',
  meeting_minutes: '若会议结论已拍板可设为「现行生效」；未定稿建议先标为「未确认线索」。',
  group_chat: '非正式群聊讨论默认标为「未确认线索」，问答命中时自动提示风险，待权威源更新后自动核销。',
  case_study: '历史复盘、异常赔付或运营实操沉淀案例，可直接参与检索引用。',
};

function docStatusTagProps(status: DocStatus): {label: string; tone: StatusTagTone} {
  if (status === 'active') return {label: '现行生效', tone: 'success'};
  if (status === 'pending_confirmation') return {label: '未确认线索', tone: 'warning'};
  return {label: '已归档', tone: 'neutral'};
}

/** 手绘选中对勾微徽标 */
function TileCheck({reduced, easeOut}: {reduced: boolean; easeOut: (d?: number) => Transition}) {
  return (
    <motion.span
      className="zx-tile-check"
      initial={reduced ? {opacity: 0} : {opacity: 0, scale: 0.72}}
      animate={{opacity: 1, scale: 1}}
      exit={reduced ? {opacity: 0} : {opacity: 0, scale: 0.72}}
      transition={easeOut(0.16)}
      aria-hidden="true"
    >
      <svg viewBox="0 0 14 14" width={11} height={11} fill="none">
        <motion.path
          d="M2.8 7.3L5.6 10.1L11.2 4.2"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={{pathLength: reduced ? 1 : 0}}
          animate={{pathLength: 1}}
          transition={easeOut(0.2)}
        />
      </svg>
    </motion.span>
  );
}

export function IngestWizardModal({
  open,
  onClose,
  accountId,
  account,
  catalog,
  initialCategoryId,
  initialProjectId,
  initialQueryHint,
  initialFile,
  onCatalogChanged,
  onAskQuestion,
  onSwitchToPermissions,
  onNotify,
}: IngestWizardModalProps) {
  const {reduced, springPress, easeOut} = useMotionSafe();

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [categoryId, setCategoryId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [sourceType, setSourceType] = useState<SourceType>('product_doc');
  const [title, setTitle] = useState('');
  const [rawText, setRawText] = useState('');
  const [isConfirmed, setIsConfirmed] = useState(true);
  const [visibility, setVisibility] = useState<VisibilityLevel>('internal');
  const [presetQuestion, setPresetQuestion] = useState('');
  const [loadedSourceLabel, setLoadedSourceLabel] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // 第 1 步内联新建大类 / 项目状态
  const [showNewCat, setShowNewCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');
  const [creatingCat, setCreatingCat] = useState(false);

  const [showNewProj, setShowNewProj] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const [newProjOwner, setNewProjOwner] = useState('');
  const [newProjTopics, setNewProjTopics] = useState('');
  const [creatingProj, setCreatingProj] = useState(false);

  // 第 4 步入库进度与回执状态
  const [submitting, setSubmitting] = useState(false);
  const [pipeStage, setPipeStage] = useState(0);
  const [ingestResult, setIngestResult] = useState<IngestResult | null>(null);
  const [error, setError] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const categories = catalog?.categories ?? [];
  const canManage = Boolean(account?.is_admin || catalog?.can_manage_catalog);
  const writableSet = useMemo(() => {
    const list = catalog?.writable_projects ?? account?.writable_projects ?? [];
    return new Set(list);
  }, [catalog, account]);

  const hasAnyWriteAccess = canManage || writableSet.size > 0;

  // 打开弹窗时初始化业务线与外部预填文件
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setSourceType('product_doc');
    setIsConfirmed(true);
    setVisibility('internal');
    setPresetQuestion('');
    setDragOver(false);
    setShowNewCat(false);
    setShowNewProj(false);
    setIngestResult(null);
    setPipeStage(0);
    setSubmitting(false);
    setError('');

    if (initialFile) {
      const cleanTitle = initialFile.title.replace(/\.(md|markdown|txt)$/i, '').trim();
      setTitle(cleanTitle || initialFile.title);
      setRawText(initialFile.content);
      setLoadedSourceLabel(initialFile.title);
    } else {
      setTitle('');
      setRawText('');
      setLoadedSourceLabel(null);
    }

    let nextCat = initialCategoryId ?? '';
    let nextProj = initialProjectId ?? '';

    if (nextProj && !nextCat) {
      const found = categories.find(c => c.projects.some(p => p.project_id === nextProj));
      if (found) nextCat = found.category_id;
    }
    if (!nextCat && categories.length > 0) {
      const preferred = categories.find(c =>
        c.projects.some(p => canManage || writableSet.has(p.project_id)),
      );
      nextCat = preferred?.category_id ?? categories[0].category_id;
    }
    if (nextCat && !nextProj) {
      const cat = categories.find(c => c.category_id === nextCat);
      const writableProj = cat?.projects.find(p => canManage || writableSet.has(p.project_id));
      if (writableProj) nextProj = writableProj.project_id;
    }
    setCategoryId(nextCat);
    setProjectId(nextProj);
  }, [open, initialCategoryId, initialProjectId, initialFile]);

  const selectedCategory = categories.find(c => c.category_id === categoryId) ?? null;
  const selectedProject =
    selectedCategory?.projects.find(p => p.project_id === projectId) ?? null;

  const isSelectedProjectWritable = Boolean(
    selectedProject && (canManage || writableSet.has(selectedProject.project_id)),
  );

  const charCount = rawText.trim().length;
  const estimatedChunks = charCount === 0 ? 0 : Math.max(1, Math.ceil(charCount / 360));

  function handleSelectCategory(catId: string) {
    setCategoryId(catId);
    setShowNewProj(false);
    setError('');
    const cat = categories.find(c => c.category_id === catId);
    const firstWritable = cat?.projects.find(p => canManage || writableSet.has(p.project_id));
    setProjectId(firstWritable?.project_id ?? '');
  }

  function handleSelectSourceType(next: SourceType) {
    setSourceType(next);
    setIsConfirmed(SOURCE_TYPE_META[next].defaultConfirmed);
  }

  function readLocalFile(file: File) {
    if (!/\.(md|markdown|txt)$/i.test(file.name) && !file.type.startsWith('text/')) {
      setError('当前仅支持 .md、.markdown 或 .txt 纯文本文档。');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setRawText(content);
      const cleanName = file.name.replace(/\.(md|markdown|txt)$/i, '').trim();
      if (!title.trim() || loadedSourceLabel) {
        setTitle(cleanName || file.name);
      }
      setLoadedSourceLabel(file.name);
      setError('');
    };
    reader.readAsText(file, 'utf-8');
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) readLocalFile(file);
    e.target.value = '';
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) readLocalFile(file);
  }

  function applyPreset(preset: DemoPreset) {
    setSourceType(preset.sourceType);
    setIsConfirmed(SOURCE_TYPE_META[preset.sourceType].defaultConfirmed);
    setTitle(preset.title);
    setRawText(preset.content);
    setPresetQuestion(preset.suggestedQuestion);
    setLoadedSourceLabel(`示例 · ${preset.label}`);
    setError('');
  }

  const presetMenuItems: DropdownMenuItem[] = DEMO_PRESETS.map(preset => ({
    id: preset.id,
    label: preset.label,
    icon: <Sparkles size={13} />,
    onSelect: () => applyPreset(preset),
  }));

  async function handleCreateCategory() {
    if (!newCatName.trim()) {
      setError('请填写知识大类名称。');
      return;
    }
    setCreatingCat(true);
    setError('');
    try {
      const created = await createCategory({
        name: newCatName.trim(),
        description: newCatDesc.trim() || `${newCatName.trim()}相关业务知识与项目规范`,
        operator_role: accountId,
      });
      await onCatalogChanged();
      setCategoryId(created.category_id);
      setProjectId('');
      setNewCatName('');
      setNewCatDesc('');
      setShowNewCat(false);
      onNotify?.({
        tone: 'success',
        title: `已新建知识大类「${created.name}」`,
        description: '可继续在下方为其创建项目空间',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '新建知识大类失败，请重试。';
      setError(msg);
      onNotify?.({tone: 'error', title: '新建大类失败', description: msg});
    } finally {
      setCreatingCat(false);
    }
  }

  async function handleCreateProject() {
    if (!categoryId || !newProjName.trim()) {
      setError('请填写项目空间名称。');
      return;
    }
    setCreatingProj(true);
    setError('');
    try {
      const topics = newProjTopics
        .split(/[,，、\s]+/)
        .map(s => s.trim())
        .filter(Boolean);
      const created = await createProject({
        category_group: categoryId,
        name: newProjName.trim(),
        aliases: [newProjName.trim()],
        core_topics: topics.length ? topics : ['项目规范', '运营政策'],
        owner: newProjOwner.trim() || account?.name || '项目负责人',
        operator_role: accountId,
      });
      await onCatalogChanged();
      setProjectId(created.project_id);
      setNewProjName('');
      setNewProjOwner('');
      setNewProjTopics('');
      setShowNewProj(false);
      onNotify?.({
        tone: 'success',
        title: `已新建项目空间「${created.name}」`,
        description: '已自动选中为本次知识入库目标',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '新建项目空间失败，请重试。';
      setError(msg);
      onNotify?.({tone: 'error', title: '新建项目失败', description: msg});
    } finally {
      setCreatingProj(false);
    }
  }

  async function handleSubmitIngest() {
    if (!selectedProject || !title.trim() || !rawText.trim()) return;
    setStep(4);
    setSubmitting(true);
    setError('');
    setIngestResult(null);
    setPipeStage(1);

    const t1 = window.setTimeout(() => setPipeStage(prev => Math.max(prev, 2)), 320);
    const t2 = window.setTimeout(() => setPipeStage(prev => Math.max(prev, 3)), 720);

    try {
      const res = await ingestDocument({
        project_id: selectedProject.project_id,
        title: title.trim(),
        raw_text: rawText.trim(),
        source_type: sourceType,
        is_confirmed: isConfirmed,
        visibility,
        operator_role: accountId,
        owner: account?.name,
      });
      await new Promise(resolve => window.setTimeout(resolve, 420));
      setPipeStage(4);
      setIngestResult(res);
      await onCatalogChanged();
      onNotify?.({
        tone: 'success',
        title: '知识已成功接入台账',
        description: `${selectedCategory?.name ?? ''} / ${selectedProject.name} · ${title.trim()}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '知识入库失败，请检查内容后重试。';
      setError(msg);
      onNotify?.({tone: 'error', title: '知识入库失败', description: msg});
    } finally {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      setSubmitting(false);
    }
  }

  const recommendedQuestion = useMemo(() => {
    if (initialQueryHint && initialQueryHint.trim()) return initialQueryHint.trim();
    if (presetQuestion) return presetQuestion;
    const cleanTitle = title.trim().replace(/^【[^】]+】/, '');
    if (selectedProject && cleanTitle) {
      return `关于${selectedProject.name}的「${cleanTitle}」，最新规则和执行口径是什么？`;
    }
    return `关于「${cleanTitle || '最新接入的文档'}」的核心要求是什么？`;
  }, [initialQueryHint, presetQuestion, selectedProject, title]);

  const safeClose = () => {
    if (!submitting) onClose();
  };

  const stepHeadline = useMemo(() => {
    if (!hasAnyWriteAccess) return '接入新知识';
    if (step === 1) return '接入新知识 · 选择归属';
    if (step === 2) return '接入新知识 · 录入内容';
    if (step === 3) return '接入新知识 · 生效与范围';
    if (ingestResult) return '接入新知识 · 入库完成';
    if (error && !submitting) return '接入新知识 · 入库失败';
    return '接入新知识 · 建立索引';
  }, [hasAnyWriteAccess, step, ingestResult, error, submitting]);

  const modalHeader = (
    <div className="zx-wiz-header-v5">
      <AnimatePresence mode="wait" initial={false}>
        <motion.h2
          key={stepHeadline}
          className="zx-wiz-title-v5"
          initial={reduced ? {opacity: 0} : {opacity: 0, y: 3}}
          animate={{opacity: 1, y: 0}}
          exit={reduced ? {opacity: 0} : {opacity: 0, y: -3}}
          transition={easeOut(0.14)}
        >
          {stepHeadline}
        </motion.h2>
      </AnimatePresence>

      <div className="zx-wiz-header-right-v5">
        {hasAnyWriteAccess && (
          <>
            <div className="zx-wiz-steps-v5" aria-hidden="true">
              {[1, 2, 3, 4].map(n => (
                <span
                  key={n}
                  className={`zx-wiz-step-seg ${n <= step ? 'is-active' : ''}`}
                />
              ))}
            </div>
            <span className="zx-wiz-step-count-v5 zx-tabular">{step}/4</span>
          </>
        )}
        <button
          type="button"
          className="zx-icon-btn"
          aria-label="关闭弹窗"
          disabled={submitting}
          onClick={safeClose}
        >
          <X size={17} />
        </button>
      </div>
    </div>
  );

  const modalFooter = !hasAnyWriteAccess ? (
    <div className="zx-mmodal-foot">
      <button type="button" className="zx-btn zx-btn-ghost" onClick={safeClose}>
        暂不操作
      </button>
      <div className="zx-mmodal-foot-right">
        <button
          type="button"
          className="zx-btn zx-btn-primary"
          onClick={() => {
            onClose();
            onSwitchToPermissions();
          }}
        >
          前往权限与审批申请权限
          <ArrowRight size={15} />
        </button>
      </div>
    </div>
  ) : (
    <div className="zx-mmodal-foot">
      {step === 1 && (
        <>
          <button type="button" className="zx-btn zx-btn-ghost" onClick={safeClose}>
            取消
          </button>
          <div className="zx-mmodal-foot-right">
            <button
              type="button"
              className="zx-btn zx-btn-primary"
              disabled={!selectedCategory || !isSelectedProjectWritable}
              onClick={() => {
                setError('');
                setStep(2);
              }}
            >
              下一步：录入内容
              <ArrowRight size={15} />
            </button>
          </div>
        </>
      )}

      {step === 2 && (
        <>
          <button
            type="button"
            className="zx-btn zx-btn-ghost"
            onClick={() => {
              setError('');
              setStep(1);
            }}
          >
            <ArrowLeft size={15} />
            上一步
          </button>
          <div className="zx-mmodal-foot-right">
            <button
              type="button"
              className="zx-btn zx-btn-primary"
              disabled={!title.trim() || !rawText.trim()}
              onClick={() => {
                setError('');
                setStep(3);
              }}
            >
              下一步：生效与范围
              <ArrowRight size={15} />
            </button>
          </div>
        </>
      )}

      {step === 3 && (
        <>
          <button
            type="button"
            className="zx-btn zx-btn-ghost"
            onClick={() => {
              setError('');
              setStep(2);
            }}
          >
            <ArrowLeft size={15} />
            上一步
          </button>
          <div className="zx-mmodal-foot-right">
            <StatefulButton
              variant="dark"
              state={submitting ? 'loading' : 'idle'}
              idleLabel="确认接入知识库"
              loadingLabel="正在写入索引…"
              onClick={handleSubmitIngest}
            />
          </div>
        </>
      )}

      {step === 4 && (
        <>
          {error && !submitting ? (
            <>
              <button
                type="button"
                className="zx-btn zx-btn-ghost"
                onClick={() => {
                  setError('');
                  setStep(3);
                }}
              >
                <ArrowLeft size={15} />
                返回修改
              </button>
              <div className="zx-mmodal-foot-right">
                <StatefulButton
                  variant="dark"
                  state="idle"
                  idleLabel="重试接入"
                  onClick={handleSubmitIngest}
                />
              </div>
            </>
          ) : ingestResult ? (
            <>
              <button type="button" className="zx-btn zx-btn-secondary" onClick={safeClose}>
                留在台账查看
              </button>
              <div className="zx-mmodal-foot-right">
                <button
                  type="button"
                  className="zx-btn zx-btn-primary"
                  onClick={() => {
                    const q = recommendedQuestion;
                    onClose();
                    onAskQuestion(q);
                  }}
                >
                  立刻去提问验证
                  <ArrowRight size={15} />
                </button>
              </div>
            </>
          ) : (
            <span className="zx-hint">正在切分语义片段并同步至知识台账…</span>
          )}
        </>
      )}
    </div>
  );

  return (
    <MorphingModal
      open={open}
      onClose={safeClose}
      viewKey={!hasAnyWriteAccess ? 'no-access' : step}
      maxWidth={640}
      ariaLabel="接入新知识"
      className="zx-ingest-modal"
      header={modalHeader}
      footer={modalFooter}
    >
      {!hasAnyWriteAccess ? (
        <div className="zx-empty">
          <div className="zx-empty-icon">
            <ShieldAlert size={22} />
          </div>
          <div style={{fontSize: 15, fontWeight: 600, color: 'var(--ink-primary, #18181b)'}}>
            当前账号暂未开通知识录入权限
          </div>
          <p style={{margin: 0, fontSize: 13, maxWidth: 420, lineHeight: 1.6}}>
            您当前使用的是「{account?.name ?? accountId}」（只读成员）。如需向具体项目空间接入文档、会议纪要或群聊口径，请先发起项目权限申请，审批通过后即可立即写入。
          </p>
        </div>
      ) : (
        <div className="zx-mmodal-stack">
          {error && (
            <div className="zx-inline-alert zx-inline-alert-error" role="alert">
              <span className="zx-alert-body">
                <Info size={15} />
                {error}
              </span>
            </div>
          )}

          {/* 第 1 步：业务大类与项目空间瀑布选择 */}
          {step === 1 && (
            <>
              <div>
                <div className="zx-section-head">
                  <h3 className="zx-section-title">知识大类</h3>
                  {canManage && (
                    <button
                      type="button"
                      className="zx-btn zx-btn-secondary zx-btn-xs"
                      onClick={() => {
                        setShowNewCat(v => !v);
                        setError('');
                      }}
                    >
                      <FolderPlus size={13} />
                      新建大类
                    </button>
                  )}
                </div>

                <AnimatedCollapsible open={showNewCat}>
                  <div className="zx-inline-create">
                    <div className="zx-inline-row">
                      <input
                        className="zx-input"
                        placeholder="大类名称，如：出海投放业务"
                        value={newCatName}
                        onChange={e => setNewCatName(e.target.value)}
                      />
                      <input
                        className="zx-input"
                        placeholder="一句话简介（可选）"
                        value={newCatDesc}
                        onChange={e => setNewCatDesc(e.target.value)}
                      />
                    </div>
                    <div className="zx-inline-actions">
                      <button
                        type="button"
                        className="zx-btn zx-btn-ghost zx-btn-sm"
                        onClick={() => setShowNewCat(false)}
                      >
                        取消
                      </button>
                      <StatefulButton
                        variant="dark"
                        size="sm"
                        state={creatingCat ? 'loading' : 'idle'}
                        idleLabel="确认创建大类"
                        loadingLabel="创建中…"
                        disabled={!newCatName.trim()}
                        onClick={handleCreateCategory}
                      />
                    </div>
                  </div>
                </AnimatedCollapsible>

                <div className="zx-choice-grid">
                  {categories.map(cat => {
                    const selected = cat.category_id === categoryId;
                    const docTotal = cat.projects.reduce(
                      (sum, p) => sum + Math.max(0, p.counts.total - (p.counts.pending_update ?? 0)),
                      0,
                    );
                    return (
                      <motion.button
                        key={cat.category_id}
                        type="button"
                        whileTap={!reduced ? {scale: 0.985} : undefined}
                        transition={springPress}
                        className={`zx-tile-card ${selected ? 'is-selected' : ''}`}
                        onClick={() => handleSelectCategory(cat.category_id)}
                      >
                        <div className="zx-tile-card-top">
                          <span className="zx-tile-title-wrap">
                            <span className="zx-tile-icon-chip">
                              <Folder size={14} />
                            </span>
                            <span className="zx-choice-name">{cat.name}</span>
                          </span>
                          <AnimatePresence initial={false}>
                            {selected ? (
                              <TileCheck reduced={reduced} easeOut={easeOut} />
                            ) : (
                              <span className="zx-count-chip zx-tabular">
                                {cat.projects.length} 项目
                              </span>
                            )}
                          </AnimatePresence>
                        </div>
                        <span className="zx-choice-desc">
                          {cat.description || `${docTotal} 篇知识文档`}
                        </span>
                      </motion.button>
                    );
                  })}
                </div>
              </div>

              {selectedCategory && (
                <div>
                  <div className="zx-section-head">
                    <h3 className="zx-section-title">
                      「{selectedCategory.name}」下的项目空间
                    </h3>
                    {canManage && (
                      <button
                        type="button"
                        className="zx-btn zx-btn-secondary zx-btn-xs"
                        onClick={() => {
                          setShowNewProj(v => !v);
                          setError('');
                        }}
                      >
                        <Plus size={13} />
                        新建项目
                      </button>
                    )}
                  </div>

                  <AnimatedCollapsible open={showNewProj}>
                    <div className="zx-inline-create">
                      <div className="zx-inline-row">
                        <input
                          className="zx-input"
                          placeholder="项目名称，如：东南亚素材投放组"
                          value={newProjName}
                          onChange={e => setNewProjName(e.target.value)}
                        />
                        <input
                          className="zx-input"
                          placeholder="项目负责人，如：陈默"
                          value={newProjOwner}
                          onChange={e => setNewProjOwner(e.target.value)}
                        />
                      </div>
                      <input
                        className="zx-input"
                        placeholder="核心业务关键词（逗号分隔，用于智能路由）"
                        value={newProjTopics}
                        onChange={e => setNewProjTopics(e.target.value)}
                      />
                      <div className="zx-inline-actions">
                        <button
                          type="button"
                          className="zx-btn zx-btn-ghost zx-btn-sm"
                          onClick={() => setShowNewProj(false)}
                        >
                          取消
                        </button>
                        <StatefulButton
                          variant="dark"
                          size="sm"
                          state={creatingProj ? 'loading' : 'idle'}
                          idleLabel="创建并选中"
                          loadingLabel="创建中…"
                          disabled={!newProjName.trim()}
                          onClick={handleCreateProject}
                        />
                      </div>
                    </div>
                  </AnimatedCollapsible>

                  {selectedCategory.projects.length === 0 ? (
                    <div className="zx-inline-alert zx-inline-alert-info">
                      <span className="zx-alert-body">
                        <Info size={15} />
                        该大类下暂无项目空间，{canManage ? '可点击右上角「新建项目」创建。' : '请联系管理员创建项目。'}
                      </span>
                    </div>
                  ) : (
                    <motion.div
                      key={selectedCategory.category_id}
                      className="zx-choice-grid"
                      initial={reduced ? undefined : 'hidden'}
                      animate="show"
                      variants={{
                        hidden: {},
                        show: {
                          transition: {
                            staggerChildren: reduced ? 0 : 0.045,
                          },
                        },
                      }}
                    >
                      {selectedCategory.projects.map(proj => {
                        const writable = canManage || writableSet.has(proj.project_id);
                        const selected = proj.project_id === projectId;
                        return (
                          <motion.button
                            key={proj.project_id}
                            type="button"
                            disabled={!writable}
                            variants={{
                              hidden: reduced ? {opacity: 0} : {opacity: 0, y: 8},
                              show: {
                                opacity: 1,
                                y: 0,
                                transition: easeOut(0.22),
                              },
                            }}
                            whileTap={writable && !reduced ? {scale: 0.985} : undefined}
                            transition={springPress}
                            className={`zx-tile-card ${selected ? 'is-selected' : ''}`}
                            onClick={() => setProjectId(proj.project_id)}
                          >
                            <div className="zx-tile-card-top">
                              <span
                                className="zx-choice-name zx-proj-card-title"
                                title={proj.name}
                              >
                                {!writable && <Lock size={12} style={{color: '#5c6470', flexShrink: 0}} />}
                                <span className="zx-proj-card-title-text">{proj.name}</span>
                              </span>
                              {!writable ? (
                                <StatusTag label="只读" tone="neutral" size="xs" />
                              ) : selected ? (
                                <TileCheck reduced={reduced} easeOut={easeOut} />
                              ) : null}
                            </div>
                            <div className="zx-proj-meta-row">
                              <span className="zx-proj-owner" title={`负责人：${proj.owner}`}>
                                负责人：{proj.owner.replace(/[（(][^）)]*[）)]/g, '').trim() || proj.owner}
                              </span>
                              <span className="zx-proj-count zx-tabular">
                                {Math.max(0, proj.counts.total - (proj.counts.pending_update ?? 0))} 篇
                              </span>
                            </div>
                          </motion.button>
                        );
                      })}
                    </motion.div>
                  )}
                </div>
              )}
            </>
          )}

          {/* 第 2 步：极净来源胶囊 + 拖拽上传 + Notion 风格沉浸编辑器 */}
          {step === 2 && (
            <>
              <div style={{display: 'flex', flexDirection: 'column', gap: 8}}>
                <div className="zx-editor-toolbar">
                  <div className="zx-pill-group" role="radiogroup" aria-label="信息来源形态">
                    {SOURCE_ITEMS.map(({key, icon: Icon}) => (
                      <motion.button
                        key={key}
                        type="button"
                        role="radio"
                        aria-checked={sourceType === key}
                        whileTap={!reduced ? {scale: 0.96} : undefined}
                        transition={springPress}
                        className={`zx-pill-option ${sourceType === key ? 'is-selected' : ''}`}
                        onClick={() => handleSelectSourceType(key)}
                      >
                        <Icon size={13} />
                        {SOURCE_TYPE_META[key].label}
                      </motion.button>
                    ))}
                  </div>

                  <DropdownMenu
                    align="right"
                    side="bottom"
                    ariaLabel="载入示例"
                    items={presetMenuItems}
                    trigger={
                      <button type="button" className="zx-btn zx-btn-secondary zx-btn-sm">
                        <Sparkles size={13} />
                        载入示例
                        <ChevronDown size={13} />
                      </button>
                    }
                  />
                </div>
                <span className="zx-hint">{SOURCE_HINT[sourceType]}</span>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".md,.markdown,.txt"
                style={{display: 'none'}}
                onChange={handleFileChange}
              />

              {loadedSourceLabel ? (
                <div className="zx-file-pill-bar">
                  <div className="zx-file-pill-info">
                    <FileText size={15} style={{color: '#1d4ed8', flexShrink: 0}} />
                    <span className="zx-file-pill-name" title={loadedSourceLabel}>
                      已载入：{loadedSourceLabel}
                    </span>
                    <span className="zx-hint zx-tabular">· {charCount} 字</span>
                  </div>
                  <div className="zx-file-pill-actions">
                    <button
                      type="button"
                      className="zx-btn zx-btn-ghost zx-btn-xs"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      替换文件
                    </button>
                    <button
                      type="button"
                      className="zx-btn zx-btn-ghost zx-btn-xs"
                      onClick={() => {
                        setLoadedSourceLabel(null);
                        setTitle('');
                        setRawText('');
                        setPresetQuestion('');
                      }}
                    >
                      清空
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  role="button"
                  tabIndex={0}
                  className={`zx-dropzone ${dragOver ? 'is-dragging' : ''}`}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  onDragEnter={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOver(true);
                  }}
                  onDragOver={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOver(true);
                  }}
                  onDragLeave={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOver(false);
                  }}
                  onDrop={handleDrop}
                >
                  <div className="zx-dropzone-left">
                    <span className="zx-dropzone-icon">
                      <Upload size={16} />
                    </span>
                    <div style={{display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0}}>
                      <span style={{fontSize: 13, fontWeight: 550, color: 'var(--ink-primary)'}}>
                        {dragOver ? '松开即可读取文档内容' : '拖入 .md / .txt 文档，或点击从本地选择'}
                      </span>
                      <span className="zx-hint">自动提取标题与正文，也可直接在下方编辑区撰写</span>
                    </div>
                  </div>
                  <span className="zx-meta-tag">Markdown / TXT</span>
                </div>
              )}

              {/* Notion 风格无边框沉浸编辑器 */}
              <div className="zx-notion-editor">
                <input
                  id="zx-ingest-doc-title"
                  aria-label="知识标题"
                  className="zx-notion-title"
                  placeholder="输入简洁明确的业务标题…"
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                />
                <div className="zx-notion-divider" />
                <textarea
                  id="zx-ingest-doc-body"
                  aria-label="正文内容"
                  className="zx-notion-textarea"
                  rows={7}
                  placeholder="在此粘贴或书写完整规则、会议决议、群聊口径或复盘案例，系统会自动按语义切分并建立索引…"
                  value={rawText}
                  onChange={e => setRawText(e.target.value)}
                />
                <div className="zx-notion-foot">
                  <span>
                    归属：{selectedCategory?.name} / {selectedProject?.name}
                  </span>
                  <span>
                    {charCount} 字 · 预估切分 {estimatedChunks} 个片段
                  </span>
                </div>
              </div>
            </>
          )}

          {/* 第 3 步：生效策略、可见范围与票据式入库凭证 */}
          {step === 3 && (
            <>
              <div>
                <div className="zx-section-head">
                  <h3 className="zx-section-title">生效状态</h3>
                </div>
                <div className="zx-choice-grid">
                  <motion.button
                    type="button"
                    whileTap={!reduced ? {scale: 0.985} : undefined}
                    transition={springPress}
                    className={`zx-tile-card ${isConfirmed ? 'is-selected' : ''}`}
                    onClick={() => setIsConfirmed(true)}
                  >
                    <div className="zx-tile-card-top">
                      <span className="zx-choice-name">现行生效</span>
                      <div style={{display: 'inline-flex', alignItems: 'center', gap: 6}}>
                        <StatusTag label="权威正式源" tone="success" size="xs" />
                        {isConfirmed && <TileCheck reduced={reduced} easeOut={easeOut} />}
                      </div>
                    </div>
                    <span className="zx-choice-desc">
                      直接参与正式回答 · 适用于官方文档、正式公告或已定稿方案，接入后即刻作为现行依据。
                    </span>
                  </motion.button>

                  <motion.button
                    type="button"
                    whileTap={!reduced ? {scale: 0.985} : undefined}
                    transition={springPress}
                    className={`zx-tile-card ${!isConfirmed ? 'is-selected' : ''}`}
                    onClick={() => setIsConfirmed(false)}
                  >
                    <div className="zx-tile-card-top">
                      <span className="zx-choice-name">未确认线索</span>
                      <div style={{display: 'inline-flex', alignItems: 'center', gap: 6}}>
                        <StatusTag label="问答提示风险" tone="warning" size="xs" />
                        {!isConfirmed && <TileCheck reduced={reduced} easeOut={easeOut} />}
                      </div>
                    </div>
                    <span className="zx-choice-desc">
                      非正式讨论 · 适用于群聊传言或未定稿草案，问答命中时系统将自动提醒尚未最终确认，并在后续权威源同步后自动核销。
                    </span>
                  </motion.button>
                </div>

                {(sourceType === 'group_chat' || sourceType === 'meeting_minutes') && (
                  <div className="zx-inline-alert zx-inline-alert-info" style={{marginTop: 10}}>
                    <span className="zx-alert-body">
                      <Info size={14} />
                      当前来源为「{SOURCE_TYPE_META[sourceType].label}」，默认推荐「未确认线索」，问答命中时将自动提示风险，待后续权威源同步后自动核销。
                    </span>
                  </div>
                )}
              </div>

              <div>
                <div className="zx-section-head">
                  <h3 className="zx-section-title">可见范围</h3>
                </div>
                <div className="zx-choice-grid-3">
                  {(['public', 'internal', 'restricted'] as VisibilityLevel[]).map(level => {
                    const VisIcon = VISIBILITY_ICON[level];
                    const selected = visibility === level;
                    return (
                      <motion.button
                        key={level}
                        type="button"
                        whileTap={!reduced ? {scale: 0.985} : undefined}
                        transition={springPress}
                        className={`zx-tile-card ${selected ? 'is-selected' : ''}`}
                        onClick={() => setVisibility(level)}
                      >
                        <div className="zx-tile-card-top">
                          <span className="zx-tile-title-wrap">
                            <span className="zx-tile-icon-chip">
                              <VisIcon size={13} />
                            </span>
                            <span className="zx-choice-name">{VISIBILITY_META[level].label}</span>
                          </span>
                          {selected && <TileCheck reduced={reduced} easeOut={easeOut} />}
                        </div>
                        <span className="zx-choice-desc">{VISIBILITY_META[level].desc}</span>
                      </motion.button>
                    );
                  })}
                </div>
              </div>

              <div className="zx-voucher-card">
                <div className="zx-voucher-top">
                  <span className="zx-voucher-title" title={title.trim()}>
                    {title.trim()}
                  </span>
                  <span className="zx-meta-tag zx-tabular">
                    约 {estimatedChunks} 个语义片段
                  </span>
                </div>
                <div className="zx-voucher-grid">
                  <div className="zx-kv">
                    <span className="zx-kv-label">归属层级</span>
                    <span className="zx-kv-value">
                      {selectedCategory?.name} / {selectedProject?.name}
                    </span>
                  </div>
                  <div className="zx-kv">
                    <span className="zx-kv-label">来源形态</span>
                    <span className="zx-kv-value">{SOURCE_TYPE_META[sourceType].label}</span>
                  </div>
                  <div className="zx-kv">
                    <span className="zx-kv-label">生效状态</span>
                    <span className="zx-kv-value" style={{display: 'inline-flex', alignItems: 'center'}}>
                      <StatusTag
                        label={isConfirmed ? '现行生效' : '未确认线索'}
                        tone={isConfirmed ? 'success' : 'warning'}
                        size="xs"
                      />
                    </span>
                  </div>
                  <div className="zx-kv">
                    <span className="zx-kv-label">可见范围</span>
                    <span className="zx-kv-value">{VISIBILITY_META[visibility].label}</span>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* 第 4 步：呼吸感实时入库动效与高光回执 */}
          {step === 4 && (
            <>
              {!ingestResult ? (
                <div style={{display: 'flex', flexDirection: 'column', gap: 16}}>
                  {submitting && (
                    <div className="zx-ingest-loading-stage">
                      <BreathingLoader variant="comet" size={30} />
                      <TextShimmer active>正在解析文档语义并写入向量索引…</TextShimmer>
                    </div>
                  )}

                  <div className="zx-progress-list">
                    {PIPELINE_STEPS.map((label, idx) => {
                      const stageNum = idx + 1;
                      const done = pipeStage > stageNum;
                      const active = pipeStage === stageNum && submitting;
                      const iconState =
                        error && !submitting && pipeStage === stageNum
                          ? 'error'
                          : done
                            ? 'success'
                            : active
                              ? 'loading'
                              : 'idle';
                      return (
                        <div
                          key={label}
                          className={`zx-progress-item ${done ? 'is-done' : ''} ${active ? 'is-active' : ''}`}
                        >
                          <StatusIcon status={iconState} size={18} />
                          <span>{label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <motion.div
                  className="zx-receipt"
                  initial={reduced ? {opacity: 0} : {opacity: 0, y: 10, scale: 0.985}}
                  animate={{opacity: 1, y: 0, scale: 1}}
                  transition={easeOut(0.24)}
                >
                  <div className="zx-receipt-head">
                    <StatusIcon status="success" size={36} />
                    <div style={{minWidth: 0}}>
                      <div style={{fontSize: 15.5, fontWeight: 600, color: 'var(--ink-primary, #18181b)'}}>
                        知识已成功接入台账
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          color: 'var(--ink-secondary, #52525b)',
                          marginTop: 2,
                        }}
                      >
                        {title.trim()}
                      </div>
                    </div>
                  </div>

                  <div className="zx-receipt-grid">
                    <div className="zx-kv">
                      <span className="zx-kv-label">归属层级</span>
                      <span className="zx-kv-value">
                        {selectedCategory?.name} / {selectedProject?.name}
                      </span>
                    </div>
                    <div className="zx-kv">
                      <span className="zx-kv-label">索引切分</span>
                      <span className="zx-kv-value">
                        共生成 {ingestResult.chunk_count ?? estimatedChunks} 个语义片段
                      </span>
                    </div>
                    <div className="zx-kv">
                      <span className="zx-kv-label">当前状态</span>
                      <span className="zx-kv-value" style={{display: 'inline-flex', alignItems: 'center'}}>
                        <StatusTag {...docStatusTagProps(ingestResult.status)} size="xs" />
                      </span>
                    </div>
                    <div className="zx-kv">
                      <span className="zx-kv-label">可见范围</span>
                      <span className="zx-kv-value">{VISIBILITY_META[visibility].label}</span>
                    </div>
                  </div>

                  {ingestResult.summary && (
                    <div
                      style={{
                        fontSize: 12.5,
                        color: 'var(--ink-secondary, #52525b)',
                        lineHeight: 1.6,
                      }}
                    >
                      {ingestResult.summary}
                    </div>
                  )}
                </motion.div>
              )}
            </>
          )}
        </div>
      )}
    </MorphingModal>
  );
}
