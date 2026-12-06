import {useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  GitCompareArrows,
  History,
  Lock,
  Plus,
  RotateCcw,
  ShieldCheck,
  Square,
  Upload,
} from 'lucide-react';
import type {AccountRecord, CatalogResponse} from './api';
import {
  AnimatedCollapsible,
  BreathingLoader,
  CopyButton,
  EASE_OUT,
  ShaderHalo,
  TextShimmer,
  useMotionSafe,
} from './components/motion';
import {
  buildCategoryMap,
  buildProjectMap,
  buildTimelineSteps,
  describeTrace,
  extractTurnTelemetry,
  formatClockTime,
  formatThinkingDuration,
} from './Inspector';
import {Reading} from './Reading';
import type {Turn} from './workspace';

const STARTERS = [
  {
    tag: '千川全域',
    color: '#2563eb',
    query: '千川全域投放超成本，成本保障的赔付门槛和回传核对周期是什么？',
  },
  {
    tag: '巨量广告',
    color: '#0f766e',
    query: '巨量广告新计划首投前三天，团队内部每天最多允许几次调价？',
  },
  {
    tag: '跨项目对比',
    color: '#4f46e5',
    query: '巨量广告、千川和本地推在成本保障规则上有哪些核心差异？',
  },
  {
    tag: '合规与返点',
    color: '#92400e',
    query: '2026 Q4 代理商阶梯返点各档比例和结算账期怎么核算？',
  },
] as const;

export interface OpenIngestOptions {
  categoryId?: string;
  projectId?: string;
  queryHint?: string;
  initialFile?: {title: string; content: string} | null;
}

export interface ChatViewProps {
  account: AccountRecord | undefined;
  accountId: string;
  catalog: CatalogResponse | null;
  turns: Turn[];
  conversationUpdatedAt?: number;
  busy: boolean;
  locked: boolean;
  question: string;
  editorRef: React.RefObject<HTMLTextAreaElement | null>;
  onQuestionChange: (value: string) => void;
  onSend: (query: string) => void;
  onStop: () => void;
  onInspect: (turnIndex: number, opts?: {doc?: string; tab?: 'trace' | 'citations'}) => void;
  onOpenIngest: (opts?: OpenIngestOptions) => void;
  onRequestAccess: (prefill: {categoryGroup?: string; projectId?: string; reason?: string}) => void;
}

function Composer({
  busy,
  locked = false,
  question,
  editorRef,
  compact = false,
  onChange,
  onSend,
  onStop,
  onOpenIngest,
  onRequestAccess,
}: {
  busy: boolean;
  locked?: boolean;
  question: string;
  editorRef: React.RefObject<HTMLTextAreaElement | null>;
  compact?: boolean;
  onChange: (value: string) => void;
  onSend: (query: string) => void;
  onStop: () => void;
  onOpenIngest: (opts?: OpenIngestOptions) => void;
  onRequestAccess: (prefill: {categoryGroup?: string; projectId?: string; reason?: string}) => void;
}) {
  const {reduced, springPress} = useMotionSafe();
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const plusWrapRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canSend = !busy && !locked && Boolean(question.trim());

  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 180) + 'px';
  }, [question, editorRef]);

  // 点击外部或按 Esc 关闭 + 菜单
  useEffect(() => {
    if (!plusMenuOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (!plusWrapRef.current?.contains(event.target as Node)) {
        setPlusMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setPlusMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [plusMenuOpen]);

  function handleLocalFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      const title = file.name.replace(/\.(md|markdown|txt)$/i, '').trim() || '本地上传文档';
      onOpenIngest({initialFile: {title, content}});
    };
    reader.readAsText(file, 'utf-8');
  }

  function applyPromptPrefix(prefix: string) {
    const current = question.trim();
    const next = current ? (current.startsWith(prefix) ? question : `${prefix}${current}`) : prefix;
    onChange(next);
    setPlusMenuOpen(false);
    requestAnimationFrame(() => {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    });
  }

  return (
    <form
      className={compact ? 'gemini-composer compact' : 'gemini-composer'}
      onSubmit={e => {
        e.preventDefault();
        if (!busy && !locked) onSend(question);
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".md,.txt,.markdown"
        className="sr-only"
        aria-hidden="true"
        tabIndex={-1}
        onChange={handleLocalFileChange}
      />

      <textarea
        ref={editorRef}
        value={question}
        aria-label="输入业务问题"
        placeholder="向好有效提问，例如：千川全域放量的消耗门槛是多少？"
        rows={1}
        maxLength={3600}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (
            e.key === 'Enter' &&
            !e.shiftKey &&
            !e.nativeEvent.isComposing &&
            e.nativeEvent.keyCode !== 229
          ) {
            e.preventDefault();
            if (!busy && !locked) onSend(question);
          }
        }}
      />

      <div className="composer-bar">
        <div className="composer-left" ref={plusWrapRef}>
          <motion.button
            type="button"
            className={plusMenuOpen ? 'composer-plus-btn is-open' : 'composer-plus-btn'}
            aria-label="更多资料接入与对话能力"
            aria-expanded={plusMenuOpen}
            aria-haspopup="menu"
            whileTap={reduced ? undefined : {scale: 0.94}}
            transition={springPress}
            onClick={() => setPlusMenuOpen(prev => !prev)}
          >
            <motion.span
              className="composer-plus-icon"
              animate={{rotate: plusMenuOpen ? 45 : 0}}
              transition={springPress}
            >
              <Plus size={18} strokeWidth={1.9} />
            </motion.span>
          </motion.button>

          <AnimatePresence>
            {plusMenuOpen && (
              <motion.div
                className="composer-plus-menu"
                role="menu"
                aria-label="资料接入与常用对话能力"
                initial={reduced ? {opacity: 0} : {opacity: 0, y: 8, scale: 0.96}}
                animate={{opacity: 1, y: 0, scale: 1}}
                exit={reduced ? {opacity: 0} : {opacity: 0, y: 6, scale: 0.97}}
                transition={springPress}
              >
                <div className="composer-menu-group">
                  <div className="composer-menu-group-label">资料与接入</div>
                  <button
                    type="button"
                    role="menuitem"
                    className="composer-menu-item"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      onOpenIngest();
                    }}
                  >
                    <FilePlus2 size={15} strokeWidth={1.85} />
                    <span>接入新知识</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="composer-menu-item"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                  >
                    <Upload size={15} strokeWidth={1.85} />
                    <span>上传本地文档</span>
                  </button>
                </div>

                <div className="composer-menu-divider" role="separator" />

                <div className="composer-menu-group">
                  <div className="composer-menu-group-label">常用对话能力</div>
                  <button
                    type="button"
                    role="menuitem"
                    className="composer-menu-item"
                    onClick={() => applyPromptPrefix('请跨项目对比以下规则口径：')}
                  >
                    <GitCompareArrows size={15} strokeWidth={1.85} />
                    <span>跨项目口径对比</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="composer-menu-item"
                    onClick={() => applyPromptPrefix('请追溯以下规则的现行与历史版本演变：')}
                  >
                    <History size={15} strokeWidth={1.85} />
                    <span>历史版本追溯</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="composer-menu-item"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      onRequestAccess({});
                    }}
                  >
                    <ShieldCheck size={15} strokeWidth={1.85} />
                    <span>发起权限申请</span>
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="composer-right">
          <motion.button
            type={busy ? 'button' : 'submit'}
            className={busy ? 'composer-send-btn is-busy' : 'composer-send-btn'}
            disabled={busy ? false : !canSend}
            aria-label={busy ? '停止思考' : '发送'}
            title={busy ? '停止思考' : '发送'}
            whileTap={(busy || canSend) && !reduced ? {scale: 0.94} : undefined}
            transition={springPress}
            onClick={busy ? onStop : undefined}
          >
            <AnimatePresence mode="wait" initial={false}>
              {busy ? (
                <motion.span
                  key="sending"
                  className="composer-send-icon"
                  initial={{opacity: 0, scale: 0.75}}
                  animate={{opacity: 1, scale: 1}}
                  exit={{opacity: 0, scale: 0.75}}
                  transition={{duration: reduced ? 0 : 0.14}}
                >
                  <Square size={12} fill="currentColor" strokeWidth={0} />
                </motion.span>
              ) : (
                <motion.span
                  key="idle"
                  className="composer-send-icon"
                  initial={{opacity: 0, scale: 0.75}}
                  animate={{opacity: 1, scale: 1}}
                  exit={{opacity: 0, scale: 0.75}}
                  transition={{duration: reduced ? 0 : 0.14}}
                >
                  <ArrowUp size={17} strokeWidth={2.2} />
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        </div>
      </div>
    </form>
  );
}

function AnswerTurn({
  turn,
  index,
  conversationUpdatedAt,
  canClarify,
  canInteract,
  catalog,
  onInspect,
  onClarify,
  onRetry,
  onOpenIngest,
  onRequestAccess,
}: {
  turn: Turn;
  index: number;
  conversationUpdatedAt?: number;
  canClarify: boolean;
  canInteract: boolean;
  catalog: CatalogResponse | null;
  onInspect: (opts?: {doc?: string; tab?: 'trace' | 'citations'}) => void;
  onClarify: (label: string) => void;
  onRetry: (query: string) => void;
  onOpenIngest: (opts?: OpenIngestOptions) => void;
  onRequestAccess: (prefill: {categoryGroup?: string; projectId?: string; reason?: string}) => void;
}) {
  const {reduced} = useMotionSafe();
  const [stepsOpen, setStepsOpen] = useState(false);

  const result = turn.result;
  const stopped = Boolean(turn.stopped);
  const pending = !result && !turn.error && !stopped;
  const trace = result?.trace ?? turn.trace;
  const latestProgress = trace.map(describeTrace).filter(item => item !== null).at(-1);
  const projectMap = useMemo(() => buildProjectMap(catalog), [catalog]);
  const categoryMap = useMemo(() => buildCategoryMap(catalog), [catalog]);
  const steps = useMemo(
    () => buildTimelineSteps(trace, pending, projectMap, categoryMap),
    [trace, pending, projectMap, categoryMap],
  );
  const telemetry = useMemo(() => extractTurnTelemetry(turn, catalog), [turn, catalog]);

  const inferredProjectId = telemetry.lockedProjectIds[0];
  const inferredProjectName = telemetry.lockedProjects[0];
  const inferredCategoryGroup = telemetry.lockedCategoryGroup;
  const citationCount = result?.citations.length ?? turn.draftCitations?.length ?? 0;

  const liveStageText = turn.answerDraft
    ? '正在组织有据回答…'
    : latestProgress?.stageText ?? '正在定位业务线并检索现行依据…';

  // 思考进行中仅展示最近 1~2 条精简步骤轨迹，保持极简呼吸感
  const recentTrailSteps = useMemo(() => {
    const finished = steps.filter(s => s.status !== 'running');
    const source = finished.length > 0 ? finished : steps;
    return source.slice(-2);
  }, [steps]);

  const doneSummaryLabel = useMemo(() => {
    if (stopped) {
      return steps.length > 0 ? `思考已停止（已执行 ${steps.length} 步）· 查看过程` : '已停止思考';
    }
    if (citationCount > 0) return `已核验 ${citationCount} 份资料 · 查看思考过程`;
    if (telemetry.isGeneral) return '无需检索资料 · 查看思考过程';
    return `已完成 ${steps.length} 步核验 · 查看思考过程`;
  }, [stopped, citationCount, telemetry.isGeneral, steps.length]);

  const thinkingTimeText = formatThinkingDuration(turn.thinkingMs ?? telemetry.totalDurationMs);
  const firstTraceMs = trace.length > 0 ? Date.parse(trace[0].at) : Number.NaN;
  const occurredAt =
    turn.createdAt ??
    (Number.isFinite(firstTraceMs) ? firstTraceMs : undefined) ??
    conversationUpdatedAt;
  const clockTimeText = formatClockTime(occurredAt);
  const metaTimeLabel = [thinkingTimeText, clockTimeText].filter(Boolean).join(' · ');

  return (
    <article className="turn">
      <div className="user-row">
        <div className="user-bubble">{turn.question}</div>
      </div>

      <div className="assistant-row">
        <div className="assistant-body">
          {/* 无边框呼吸感思考过程（思考中流式呈现 / 完成后轻排版折叠） */}
          {pending && !turn.error && (
            <div className="thinking-live" aria-live="polite">
              <div className="thinking-live-head">
                <BreathingLoader variant="dot-matrix" size={15} />
                <TextShimmer active>{liveStageText}</TextShimmer>
              </div>
              {recentTrailSteps.length > 0 && (
                <div className="thinking-live-trail">
                  <AnimatePresence initial={false}>
                    {recentTrailSteps.map(step => (
                      <motion.div
                        key={step.id}
                        className="thinking-live-line"
                        initial={reduced ? {opacity: 0} : {opacity: 0, y: 4}}
                        animate={{opacity: 1, y: 0}}
                        exit={reduced ? {opacity: 0} : {opacity: 0}}
                        transition={{duration: reduced ? 0 : 0.2, ease: EASE_OUT}}
                      >
                        <span className="thinking-live-title">{step.title}</span>
                        <span className="thinking-live-summary">{step.summary}</span>
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>
              )}
            </div>
          )}

          {!pending && !turn.error && steps.length > 0 && (
            <div className="thinking-done">
              <div className="thinking-done-bar">
                <button
                  type="button"
                  className="thinking-done-trigger"
                  aria-expanded={stepsOpen}
                  aria-label={`展开或收起第 ${index + 1} 轮思考过程`}
                  onClick={() => setStepsOpen(prev => !prev)}
                >
                  <span>{doneSummaryLabel}</span>
                  <ChevronDown
                    size={14}
                    className={stepsOpen ? 'thinking-chevron is-open' : 'thinking-chevron'}
                  />
                </button>

                <button
                  type="button"
                  className="thinking-drawer-link"
                  onClick={() => onInspect({tab: 'trace'})}
                >
                  <span>打开证据抽屉</span>
                  <ArrowRight size={12} />
                </button>
              </div>

              <AnimatedCollapsible open={stepsOpen}>
                <ol className="thinking-steps-clean">
                  {steps.map(step => (
                    <li key={step.id} className="thinking-step-clean-row">
                      <span
                        className="thinking-step-dot"
                        data-status={step.status}
                        aria-hidden="true"
                      />
                      <div className="thinking-step-copy">
                        <span className="thinking-step-title">{step.title}</span>
                        <span className="thinking-step-summary">{step.summary}</span>
                      </div>
                    </li>
                  ))}
                </ol>
              </AnimatedCollapsible>
            </div>
          )}

          {result ? (
            <div className="answer">
              <div className="markdown">
                <Reading
                  text={result.answer}
                  citations={result.citations}
                  onInspect={doc => onInspect({doc, tab: 'citations'})}
                />
              </div>

              {stopped && (
                <div className="answer-stopped-note" role="status">
                  <span className="answer-stopped-badge">
                    <span className="answer-stopped-mark" aria-hidden="true">
                      <Square size={7} fill="currentColor" strokeWidth={0} />
                    </span>
                    <span>已手动停止生成</span>
                  </span>
                  <button
                    type="button"
                    className="answer-stopped-retry"
                    disabled={!canInteract}
                    onClick={() => onRetry(turn.question)}
                  >
                    <RotateCcw size={12} />
                    <span>继续重新提问</span>
                  </button>
                </div>
              )}

              {result.clarification_options?.length ? (
                <div className="clarify-choices" role="group" aria-label="请选择具体业务线">
                  {result.clarification_options.map(option => (
                    <button
                      type="button"
                      className="clarify-pill"
                      key={option.project_id}
                      disabled={!canClarify}
                      onClick={() => onClarify(option.label)}
                    >
                      <span>{option.label}</span>
                      <ChevronRight size={14} />
                    </button>
                  ))}
                </div>
              ) : null}

              {/* 权限受限业务闭环内嵌条 */}
              {result.action === 'acl_deny_no_leak' && (
                <div className="loop-strip loop-strip-acl" role="note">
                  <div className="loop-strip-copy">
                    <Lock size={15} />
                    <span>
                      当前账号暂无
                      {inferredProjectName ? `「${inferredProjectName}」` : '该项目'}
                      内部资料访问权限
                    </span>
                  </div>
                  <button
                    type="button"
                    className="loop-strip-btn primary"
                    onClick={() =>
                      onRequestAccess({
                        categoryGroup: inferredCategoryGroup,
                        projectId: inferredProjectId,
                        reason: `因业务咨询需查阅${inferredProjectName ? `「${inferredProjectName}」` : '相关项目'}内部规则（原问题：${turn.question.slice(0, 48)}）`,
                      })
                    }
                  >
                    <span>一键发起飞书权限申请</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              )}

              {/* 证据不足业务闭环内嵌条 */}
              {result.action === 'insufficient_evidence_guide' && (
                <div className="loop-strip loop-strip-ingest" role="note">
                  <div className="loop-strip-copy">
                    <FilePlus2 size={15} />
                    <span>当前知识库暂缺该规则的正式依据，可沉淀入库后立即复问</span>
                  </div>
                  <button
                    type="button"
                    className="loop-strip-btn primary"
                    onClick={() =>
                      onOpenIngest({
                        categoryId: inferredCategoryGroup,
                        projectId: inferredProjectId,
                        queryHint: turn.question,
                      })
                    }
                  >
                    <span>去补充这项知识</span>
                    <ArrowRight size={14} />
                  </button>
                </div>
              )}

              {/* 回答底部极简元信息与轻操作栏 */}
              <div className="answer-toolbar">
                {metaTimeLabel && (
                  <span className="answer-meta-time tabular">{metaTimeLabel}</span>
                )}
                <div className="answer-toolbar-actions">
                  <CopyButton
                    text={result.answer}
                    label="复制回答"
                    copiedLabel="已复制"
                    size="sm"
                    className="answer-copy-btn"
                  />
                  <button
                    type="button"
                    className="answer-toolbar-btn"
                    onClick={() => onInspect({tab: citationCount > 0 ? 'citations' : 'trace'})}
                    aria-label="查看本轮依据与轨迹"
                  >
                    <span>
                      {citationCount > 0 ? `查看依据 (${citationCount})` : '查看轨迹'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          ) : turn.error ? (
            <div className="answer-error-strip" role="alert">
              <div className="answer-error-copy">
                <AlertCircle size={16} />
                <span>{turn.error}</span>
              </div>
              <button
                type="button"
                className="loop-strip-btn"
                disabled={!canInteract}
                onClick={() => onRetry(turn.question)}
              >
                <RotateCcw size={13} />
                <span>重试</span>
              </button>
            </div>
          ) : stopped ? (
            <div className="answer-stopped-strip" role="status">
              <div className="answer-stopped-copy">
                <span className="answer-stopped-mark" aria-hidden="true">
                  <Square size={8} fill="currentColor" strokeWidth={0} />
                </span>
                <span>已停止本次思考</span>
                {metaTimeLabel && (
                  <span className="answer-stopped-meta tabular">· {metaTimeLabel}</span>
                )}
              </div>
              <button
                type="button"
                className="loop-strip-btn"
                disabled={!canInteract}
                onClick={() => onRetry(turn.question)}
              >
                <RotateCcw size={13} />
                <span>重新发送</span>
              </button>
            </div>
          ) : (
            <div className="answer answer-pending" aria-busy="true">
              {turn.answerDraft && (
                <div className="markdown">
                  <Reading text={turn.answerDraft} citations={turn.draftCitations ?? []} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

export function ChatView({
  catalog,
  turns,
  conversationUpdatedAt,
  busy,
  locked,
  question,
  editorRef,
  onQuestionChange,
  onSend,
  onStop,
  onInspect,
  onOpenIngest,
  onRequestAccess,
}: ChatViewProps) {
  const {reduced, springPress} = useMotionSafe();
  const transcriptRef = useRef<HTMLDivElement>(null);
  const autoStickRef = useRef(true);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const handleScroll = useCallback(() => {
    const el = transcriptRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance <= 52;
    autoStickRef.current = nearBottom;
    setShowScrollBottom(!nearBottom && el.scrollHeight > el.clientHeight + 80);
  }, []);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = transcriptRef.current;
    if (!el) return;
    autoStickRef.current = true;
    setShowScrollBottom(false);
    el.scrollTo({top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto'});
  }, []);

  // 新一轮提问发出时重新开启吸附底部
  useEffect(() => {
    autoStickRef.current = true;
    const el = transcriptRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      setShowScrollBottom(false);
    }
  }, [turns.length]);

  // 流式增量输出时仅在用户未手动上滑时自动吸附底部
  const latestDraft = turns[turns.length - 1]?.answerDraft;
  const latestTraceLen = turns[turns.length - 1]?.trace.length ?? 0;
  useEffect(() => {
    const el = transcriptRef.current;
    if (!el || !autoStickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [latestDraft, latestTraceLen, busy]);

  if (turns.length === 0) {
    return (
      <section className="chat-home" aria-label="知识问答">
        <div className="chat-home-halo" aria-hidden="true">
          <ShaderHalo />
        </div>
        <div className="chat-home-inner">
          <motion.div
            className="chat-home-hero"
            initial={reduced ? {opacity: 1} : {opacity: 0, y: 10}}
            animate={{opacity: 1, y: 0}}
            transition={{duration: reduced ? 0 : 0.36, ease: EASE_OUT}}
          >
            <h1 className="chat-home-title">今天需要查哪项业务规则？</h1>
            <p className="chat-home-subtitle">
              覆盖巨量广告、千川、本地推与通用合规 · 每条结论均附原文溯源
            </p>
          </motion.div>

          <motion.div
            className="chat-home-composer-wrap"
            initial={reduced ? {opacity: 1} : {opacity: 0, y: 12}}
            animate={{opacity: 1, y: 0}}
            transition={{duration: reduced ? 0 : 0.4, delay: reduced ? 0 : 0.05, ease: EASE_OUT}}
          >
            <Composer
              busy={busy}
              locked={locked}
              question={question}
              editorRef={editorRef}
              onChange={onQuestionChange}
              onSend={onSend}
              onStop={onStop}
              onOpenIngest={onOpenIngest}
              onRequestAccess={onRequestAccess}
            />
          </motion.div>

          <motion.div
            className="starter-grid"
            role="group"
            aria-label="常见业务问题"
            initial={reduced ? {opacity: 1} : {opacity: 0, y: 10}}
            animate={{opacity: 1, y: 0}}
            transition={{duration: reduced ? 0 : 0.36, delay: reduced ? 0 : 0.08, ease: EASE_OUT}}
          >
            {STARTERS.map(({tag, color, query}) => (
              <motion.button
                key={tag}
                type="button"
                className="starter-card"
                disabled={busy || locked}
                whileHover={busy || locked || reduced ? undefined : {y: -3}}
                whileTap={busy || locked || reduced ? undefined : {scale: 0.99}}
                transition={springPress}
                onClick={() => onSend(query)}
              >
                <span className="starter-card-head">
                  <span className="starter-card-tag" style={{color}}>
                    <span className="starter-card-dot" aria-hidden="true" />
                    <span>{tag}</span>
                  </span>
                  <ArrowUpRight
                    size={13}
                    strokeWidth={1.85}
                    className="starter-card-arrow"
                    aria-hidden="true"
                  />
                </span>
                <span className="starter-card-query">{query}</span>
              </motion.button>
            ))}
          </motion.div>
        </div>
      </section>
    );
  }

  return (
    <section className="chat-active" aria-label="知识问答">
      <div className="chat-transcript" ref={transcriptRef} onScroll={handleScroll}>
        <div className="chat-reading">
          {turns.map((turn, idx) => (
            <AnswerTurn
              key={turn.id}
              turn={turn}
              index={idx}
              conversationUpdatedAt={conversationUpdatedAt}
              canClarify={idx === turns.length - 1 && !busy && !locked}
              canInteract={!busy && !locked}
              catalog={catalog}
              onInspect={opts => onInspect(idx, opts)}
              onClarify={onSend}
              onRetry={onSend}
              onOpenIngest={onOpenIngest}
              onRequestAccess={onRequestAccess}
            />
          ))}
        </div>
      </div>

      <AnimatePresence>
        {showScrollBottom && (
          <motion.button
            type="button"
            className="scroll-bottom-btn"
            aria-label="滚动至最新内容"
            initial={reduced ? {opacity: 0} : {opacity: 0, y: 8, scale: 0.94}}
            animate={{opacity: 1, y: 0, scale: 1}}
            exit={reduced ? {opacity: 0} : {opacity: 0, y: 8, scale: 0.94}}
            transition={{duration: reduced ? 0 : 0.16, ease: EASE_OUT}}
            onClick={() => scrollToBottom(true)}
          >
            <ArrowDown size={14} strokeWidth={2.2} />
            <span>回到底部</span>
          </motion.button>
        )}
      </AnimatePresence>

      <div className="chat-composer-dock">
        <div className="chat-composer-dock-inner">
          <Composer
            busy={busy}
            locked={locked}
            question={question}
            editorRef={editorRef}
            compact
            onChange={onQuestionChange}
            onSend={onSend}
            onStop={onStop}
            onOpenIngest={onOpenIngest}
            onRequestAccess={onRequestAccess}
          />
        </div>
      </div>
    </section>
  );
}
