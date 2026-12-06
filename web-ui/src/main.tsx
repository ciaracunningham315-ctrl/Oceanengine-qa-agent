import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
} from 'react';
import {createRoot} from 'react-dom/client';
import {AnimatePresence, MotionConfig, motion} from 'motion/react';
import type {ChatResult} from '../../shared/types';
import {
  BookOpen,
  Check,
  FileText,
  KeyRound,
  ListFilter,
  Menu,
  MessageCircle,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  SquarePen,
  Trash2,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import {
  SOURCE_TYPE_META,
  askAccount,
  fetchAccessRequests,
  fetchAccounts,
  fetchCatalog,
  type AccessRequestRecord,
  type AccountRecord,
  type AclScopeInfo,
  type CatalogResponse,
} from './api';
import {businessText} from './businessText';
import {ChatView, type OpenIngestOptions} from './ChatView';
import {roles as builtinRoleLabels} from './client';
import {
  AnimatedToastStack,
  CommandPalette,
  DropdownMenu,
  EASE_OUT,
  getAvatarTone,
  useMotionSafe,
  type CommandPaletteGroup,
  type DropdownMenuItem,
  type ToastItem,
} from './components/motion';
import {IngestWizardModal} from './IngestWizardModal';
import {Inspector, type EvidenceSelection} from './Inspector';
import {KnowledgeBaseView} from './KnowledgeBaseView';
import {PermissionsView} from './PermissionsView';
import {SyncWorkersView} from './SyncWorkersView';
import {
  conversationTitle,
  createConversation,
  deleteConversation,
  groupConversations,
  loadConversations,
  readPreferences,
  saveConversation,
  startOfDay,
  writePreferences,
  type Conversation,
  type Screen,
  type Turn,
  type WorkspacePreferences,
} from './workspace';
import './tokens.css';
import './components/motion/motion.css';
import './shell.css';
import './modules.css';

type NotifyHandler = (toast: Omit<ToastItem, 'id'>) => void;

// 兼容并行子模块可选 onNotify 属性的安全类型包装
const KnowledgeBaseViewSlot = KnowledgeBaseView as ComponentType<
  ComponentProps<typeof KnowledgeBaseView> & {onNotify?: NotifyHandler}
>;
const SyncWorkersViewSlot = SyncWorkersView as ComponentType<
  ComponentProps<typeof SyncWorkersView> & {
    accountId?: string;
    onRefreshCatalog?: () => Promise<void> | void;
    onAskQuestion?: (question: string) => void;
    onNotify?: NotifyHandler;
  }
>;
const PermissionsViewSlot = PermissionsView as ComponentType<
  ComponentProps<typeof PermissionsView> & {onNotify?: NotifyHandler}
>;
const IngestWizardModalSlot = IngestWizardModal as ComponentType<
  ComponentProps<typeof IngestWizardModal> & {
    onNotify?: NotifyHandler;
    initialFile?: {title: string; content: string} | null;
  }
>;

const SCREEN_TITLES: Record<Screen, string> = {
  chat: '知识问答',
  kb: '知识库管理',
  sync: '多源同步',
  permissions: '权限与审批',
};

function avatarInitial(name: string): string {
  const clean = name.trim();
  return clean ? clean.slice(0, 1).toUpperCase() : '好';
}

function App() {
  const {reduced, springLayout, springPress} = useMotionSafe();
  const [preferences, setPreferences] = useState(readPreferences);
  const {role: accountId, screen} = preferences;

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [hoveredNav, setHoveredNav] = useState<Screen | null>(null);
  const [historyFilter, setHistoryFilter] = useState<'all' | 'pinned'>('all');

  // 历史对话内联重命名状态
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // 全局灵动岛通知栈
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const pushToast = useCallback((toast: Omit<ToastItem, 'id'>) => {
    const id = crypto.randomUUID();
    setToasts(prev => [...prev.slice(-5), {...toast, id}]);
  }, []);
  const dismissToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(item => item.id !== id));
  }, []);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [emptyConversation, setEmptyConversation] = useState(() =>
    createConversation(accountId, preferences.active[accountId]),
  );
  const [calendarDay, setCalendarDay] = useState(() => startOfDay(new Date()));
  const [conversationsLoading, setConversationsLoading] = useState(true);
  const [storageError, setStorageError] = useState(false);

  // 账号、目录与权限审批实时数据
  const [accounts, setAccounts] = useState<AccountRecord[]>([]);
  const [aclScopes, setAclScopes] = useState<AclScopeInfo[]>([]);
  const [requests, setRequests] = useState<AccessRequestRecord[]>([]);
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);

  // 问答状态与按对话 ID 隔离的并发运行态
  const [question, setQuestion] = useState('');
  const [liveTurnsByConv, setLiveTurnsByConv] = useState<Record<string, Turn>>({});
  const [selection, setSelection] = useState<EvidenceSelection | null>(null);

  // 跨页面联动状态
  const [ingestState, setIngestState] = useState<{
    open: boolean;
    categoryId?: string;
    projectId?: string;
    queryHint?: string;
    initialFile?: {title: string; content: string} | null;
  }>({open: false});
  const [highlightDocId, setHighlightDocId] = useState<string | null>(null);
  const [permissionsTab, setPermissionsTab] = useState<'accounts' | 'approvals' | undefined>(
    undefined,
  );
  const [prefillRequest, setPrefillRequest] = useState<{
    categoryGroup?: string;
    projectId?: string;
    reason?: string;
  } | null>(null);

  const editorRef = useRef<HTMLTextAreaElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const deletedConvIdsRef = useRef<Set<string>>(new Set());
  const conversationsRef = useRef<Conversation[]>([]);
  const activeConvIdRef = useRef<string>('');
  conversationsRef.current = conversations;

  const resolvedAccounts = useMemo<AccountRecord[]>(() => {
    if (accounts.length > 0) return accounts;
    return Object.entries(builtinRoleLabels).map(([id, label]) => ({
      account_id: id,
      name: label,
      title: label,
      department: '默认角色',
      is_admin: id === 'finance_admin',
      is_builtin: true,
      acl: ['public'],
      writable_projects: [],
      created_at: '',
    }));
  }, [accounts]);

  const currentAccount = useMemo(() => {
    const found = resolvedAccounts.find(item => item.account_id === accountId);
    return found ?? resolvedAccounts[0];
  }, [resolvedAccounts, accountId]);

  const pendingRequestCount = useMemo(
    () => requests.filter(item => item.status === 'pending').length,
    [requests],
  );

  const visibleConversations = useMemo(
    () => conversations.filter(item => item.role === accountId),
    [conversations, accountId],
  );
  const pinnedConversations = useMemo(
    () =>
      visibleConversations
        .filter(item => item.pinned)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [visibleConversations],
  );
  const regularConversations = useMemo(
    () => visibleConversations.filter(item => !item.pinned),
    [visibleConversations],
  );
  const history = useMemo(
    () => groupConversations(regularConversations, new Date(calendarDay)),
    [regularConversations, calendarDay],
  );

  const conversation =
    visibleConversations.find(item => item.id === preferences.active[accountId]) ?? emptyConversation;
  activeConvIdRef.current = conversation.id;

  const activeLiveTurn = liveTurnsByConv[conversation.id];
  const currentConversationBusy = Boolean(activeLiveTurn);
  const turns = activeLiveTurn
    ? conversation.turns.some(turn => turn.id === activeLiveTurn.id)
      ? conversation.turns.map(turn => (turn.id === activeLiveTurn.id ? activeLiveTurn : turn))
      : [...conversation.turns, activeLiveTurn]
    : conversation.turns;

  const updatePreferences = useCallback(
    (updater: WorkspacePreferences | ((prev: WorkspacePreferences) => WorkspacePreferences)) => {
      setPreferences(prev => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (next === prev) return prev;
        try {
          writePreferences(next);
        } catch {
          queueMicrotask(() => setStorageError(true));
        }
        return next;
      });
    },
    [],
  );

  const refreshCatalog = useCallback(
    async (targetAccountId = accountId) => {
      setCatalogLoading(true);
      try {
        const data = await fetchCatalog(targetAccountId);
        setCatalog(data);
      } catch {
        // 目录拉取失败时保留现有状态
      } finally {
        setCatalogLoading(false);
      }
    },
    [accountId],
  );

  const refreshAuth = useCallback(async () => {
    try {
      const [acctRes, reqRes] = await Promise.all([fetchAccounts(), fetchAccessRequests()]);
      setAccounts(acctRes.accounts);
      setAclScopes(acctRes.acl_scopes);
      setRequests(reqRes.requests);
    } catch {
      // 网络波动时静默保持
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    loadConversations()
      .then(
        items => {
          if (!disposed) setConversations(items);
        },
        () => {
          if (!disposed) setStorageError(true);
        },
      )
      .finally(() => {
        if (!disposed) setConversationsLoading(false);
      });
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    void refreshCatalog(accountId);
    void refreshAuth();
  }, [accountId, refreshCatalog, refreshAuth]);

  // 跨午夜自动刷新历史分组标题
  useEffect(() => {
    let timer: number;
    function refreshDay() {
      window.clearTimeout(timer);
      const now = new Date();
      setCalendarDay(startOfDay(now));
      const nextDay = new Date(now).setHours(24, 0, 0, 0);
      timer = window.setTimeout(refreshDay, nextDay - now.getTime());
    }
    refreshDay();
    window.addEventListener('focus', refreshDay);
    return () => {
      window.removeEventListener('focus', refreshDay);
      window.clearTimeout(timer);
    };
  }, []);

  // 全局 ⌘K / Ctrl+K 唤起快捷命令面板
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen(prev => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 点击外部或按 Esc 关闭账号切换弹层
  useEffect(() => {
    if (!accountMenuOpen) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('.sidebar-footer')) {
        setAccountMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setAccountMenuOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [accountMenuOpen]);

  // 进入内联重命名时自动聚焦并全选
  useEffect(() => {
    if (!renamingId) return;
    const frame = requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [renamingId]);

  function recordConversation(next: Conversation) {
    setConversations(items => [next, ...items.filter(item => item.id !== next.id)]);
    void saveConversation(next).catch(() => setStorageError(true));
  }

  function buildUpdatedConversation(
    base: Conversation,
    turnId: string,
    nextTurn: Turn,
    updatedAt: number,
  ): Conversation {
    const hasTurn = base.turns.some(t => t.id === turnId);
    return {
      ...base,
      updatedAt: Math.max(base.updatedAt, updatedAt),
      turns: hasTurn
        ? base.turns.map(t => (t.id === turnId ? nextTurn : t))
        : [...base.turns, nextTurn],
    };
  }

  function commitConversationTurn(
    targetConvSnapshot: Conversation,
    nextTurn: Turn,
    updatedAt: number,
  ) {
    if (deletedConvIdsRef.current.has(targetConvSnapshot.id)) return;
    const latestBase =
      conversationsRef.current.find(item => item.id === targetConvSnapshot.id) ?? targetConvSnapshot;
    const forDb = buildUpdatedConversation(latestBase, nextTurn.id, nextTurn, updatedAt);
    setConversations(items => {
      const base = items.find(item => item.id === targetConvSnapshot.id) ?? targetConvSnapshot;
      const next = buildUpdatedConversation(base, nextTurn.id, nextTurn, updatedAt);
      return [next, ...items.filter(item => item.id !== next.id)];
    });
    void saveConversation(forDb).catch(() => setStorageError(true));
  }

  function closeEvidence() {
    setSelection(null);
    requestAnimationFrame(() => returnFocusRef.current?.focus({preventScroll: true}));
  }

  function inspect(turnIndex: number, opts?: {doc?: string; tab?: 'trace' | 'citations'}) {
    const anchor = document.activeElement as HTMLElement | null;
    if (anchor && !anchor.closest('.inspector-drawer')) {
      returnFocusRef.current = anchor;
    }
    setSelection({turn: turnIndex, doc: opts?.doc, tab: opts?.tab});
  }

  const openConversation = useCallback(
    (nextAccountId: string, existing: Conversation | undefined, nextScreen: Screen) => {
      if (conversationsLoading) return;
      const next = existing ?? createConversation(nextAccountId);
      setMobileMenuOpen(false);
      setAccountMenuOpen(false);
      setSelection(null);
      setQuestion('');
      if (!existing) setEmptyConversation(next);
      updatePreferences(prev => ({
        role: nextAccountId,
        screen: nextScreen,
        active: {...prev.active, [nextAccountId]: next.id},
      }));
    },
    [conversationsLoading, updatePreferences],
  );

  const handleNavigate = useCallback(
    (nextScreen: Screen) => {
      setMobileMenuOpen(false);
      if (nextScreen !== 'chat') setSelection(null);
      if (nextScreen !== 'kb') setHighlightDocId(null);
      updatePreferences(prev => ({...prev, screen: nextScreen}));
    },
    [updatePreferences],
  );

  const handleSwitchAccount = useCallback(
    (nextAccountId: string) => {
      if (nextAccountId === accountId) {
        setAccountMenuOpen(false);
        return;
      }
      const choices = conversations.filter(item => item.role === nextAccountId);
      const target =
        choices.find(item => item.id === preferences.active[nextAccountId]) ?? choices[0];
      openConversation(nextAccountId, target, screen);
      const nextAcct = resolvedAccounts.find(item => item.account_id === nextAccountId);
      if (nextAcct) {
        pushToast({
          tone: 'info',
          title: `已切换至 ${nextAcct.name}`,
          description: `${nextAcct.department} · ${nextAcct.title}`,
        });
      }
    },
    [accountId, conversations, openConversation, preferences.active, pushToast, resolvedAccounts, screen],
  );

  // 历史对话操作：置顶 / 重命名 / 删除
  function handleTogglePin(target: Conversation) {
    const nextPinned = !target.pinned;
    const updated: Conversation = {...target, pinned: nextPinned};
    setConversations(items => items.map(item => (item.id === target.id ? updated : item)));
    void saveConversation(updated).catch(() => setStorageError(true));
    pushToast({
      tone: 'success',
      title: nextPinned ? '已置顶对话' : '已取消置顶',
      description: conversationTitle(updated),
    });
  }

  function handleStartRename(target: Conversation) {
    setRenamingId(target.id);
    setRenameDraft(conversationTitle(target));
  }

  function handleCommitRename(target: Conversation) {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (!trimmed || trimmed === conversationTitle(target)) return;
    const updated: Conversation = {...target, title: trimmed};
    setConversations(items => items.map(item => (item.id === target.id ? updated : item)));
    void saveConversation(updated).catch(() => setStorageError(true));
    pushToast({
      tone: 'success',
      title: '已重命名对话',
      description: trimmed,
    });
  }

  function handleDeleteConversation(target: Conversation) {
    deletedConvIdsRef.current.add(target.id);
    const runningController = controllersRef.current.get(target.id);
    if (runningController) {
      controllersRef.current.delete(target.id);
      runningController.abort();
    }
    setLiveTurnsByConv(prev => {
      if (!(target.id in prev)) return prev;
      const next = {...prev};
      delete next[target.id];
      return next;
    });
    setConversations(items => items.filter(item => item.id !== target.id));
    void deleteConversation(target.id).catch(() => setStorageError(true));
    if (preferences.active[accountId] === target.id) {
      const fresh = createConversation(accountId);
      setEmptyConversation(fresh);
      setSelection(null);
      updatePreferences(prev => ({
        ...prev,
        active: {...prev.active, [accountId]: fresh.id},
      }));
    }
    pushToast({
      tone: 'info',
      title: '已删除对话',
      description: conversationTitle(target),
    });
  }

  const stopConversation = useCallback((targetConvId: string) => {
    const controller = controllersRef.current.get(targetConvId);
    if (!controller) return;
    controller.abort();
  }, []);

  async function send(value: string, overrideConversation?: Conversation) {
    const query = value.trim();
    const targetConversation = overrideConversation ?? conversation;
    if (!query || conversationsLoading || controllersRef.current.has(targetConversation.id)) {
      return;
    }

    const targetAccountId = targetConversation.role || accountId;
    const startedAt = Date.now();
    const controller = new AbortController();
    controllersRef.current.set(targetConversation.id, controller);
    deletedConvIdsRef.current.delete(targetConversation.id);

    const initial: Turn = {
      id: crypto.randomUUID(),
      question: query,
      trace: [],
      createdAt: startedAt,
    };
    const started: Conversation = {
      ...targetConversation,
      role: targetAccountId,
      updatedAt: startedAt,
      turns: [...targetConversation.turns, initial],
    };

    let progress = initial;
    function advance(fields: Partial<Turn>) {
      progress = {...progress, ...fields};
      setLiveTurnsByConv(prev => {
        if (
          deletedConvIdsRef.current.has(targetConversation.id) ||
          controllersRef.current.get(targetConversation.id) !== controller
        ) {
          return prev;
        }
        return {...prev, [targetConversation.id]: progress};
      });
    }

    setQuestion('');
    setLiveTurnsByConv(prev => ({...prev, [targetConversation.id]: initial}));
    recordConversation(started);

    updatePreferences(prev => {
      if (prev.active[targetAccountId] === targetConversation.id && prev.screen === 'chat') {
        return prev;
      }
      return {
        ...prev,
        screen: 'chat',
        active: {...prev.active, [targetAccountId]: targetConversation.id},
      };
    });

    try {
      const result = await askAccount(
        query,
        targetAccountId,
        targetConversation.id,
        event => advance({trace: [...progress.trace, event]}),
        (text, citations) =>
          advance({answerDraft: (progress.answerDraft ?? '') + text, draftCitations: citations}),
        controller.signal,
      );
      if (deletedConvIdsRef.current.has(targetConversation.id)) return;
      const completedAt = Date.now();
      commitConversationTurn(
        started,
        {...initial, result, thinkingMs: Math.max(120, completedAt - startedAt)},
        completedAt,
      );
    } catch (error) {
      if (deletedConvIdsRef.current.has(targetConversation.id)) return;
      const stoppedAt = Date.now();
      const isAborted =
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === 'AbortError');

      if (isAborted) {
        const partialAnswer = progress.answerDraft;
        const partialResult: ChatResult | undefined = partialAnswer?.trim()
          ? {
              session_id: targetConversation.id,
              answer: partialAnswer,
              citations: progress.draftCitations ?? [],
              trace: progress.trace,
              action: 'direct_answer',
              backend: 'llm',
              provider: null,
              model: null,
            }
          : undefined;
        commitConversationTurn(
          started,
          {
            ...initial,
            trace: progress.trace,
            thinkingMs: Math.max(120, stoppedAt - startedAt),
            stopped: true,
            ...(partialResult ? {result: partialResult} : {}),
          },
          stoppedAt,
        );
        return;
      }

      commitConversationTurn(
        started,
        {
          ...initial,
          trace: progress.trace,
          thinkingMs: Math.max(120, stoppedAt - startedAt),
          error: error instanceof Error ? error.message : '请求失败，请重试。',
        },
        stoppedAt,
      );
      if (activeConvIdRef.current === targetConversation.id) {
        setQuestion(current => current || query);
      }
    } finally {
      if (controllersRef.current.get(targetConversation.id) === controller) {
        controllersRef.current.delete(targetConversation.id);
      }
      setLiveTurnsByConv(prev => {
        if (prev[targetConversation.id]?.id !== initial.id) return prev;
        const next = {...prev};
        delete next[targetConversation.id];
        return next;
      });
    }
  }

  function handleAskFromModule(queryText: string) {
    setIngestState({open: false});
    setSelection(null);
    const fresh = createConversation(accountId);
    setEmptyConversation(fresh);
    void send(queryText, fresh);
  }

  function handleRequestAccess(prefill: {
    categoryGroup?: string;
    projectId?: string;
    reason?: string;
  }) {
    setSelection(null);
    setPermissionsTab('approvals');
    setPrefillRequest(prefill);
    updatePreferences(prev => ({...prev, screen: 'permissions'}));
  }

  const handleOpenIngest = useCallback((opts?: OpenIngestOptions) => {
    setIngestState({
      open: true,
      categoryId: opts?.categoryId,
      projectId: opts?.projectId,
      queryHint: opts?.queryHint,
      initialFile: opts?.initialFile ?? null,
    });
  }, []);

  const handleOpenDocFromInspector = useCallback(
    (docId: string) => {
      setSelection(null);
      setHighlightDocId(docId);
      updatePreferences(prev => ({...prev, screen: 'kb'}));
    },
    [updatePreferences],
  );

  // 命令面板 4 大分组：快捷操作 / 切换工作区 / 切换账号 / 快速打开知识文档
  const commandGroups = useMemo<CommandPaletteGroup[]>(() => {
    const projectMap: Record<string, string> = {};
    if (catalog) {
      for (const cat of catalog.categories) {
        for (const proj of cat.projects) {
          projectMap[proj.project_id] = proj.name;
        }
      }
    }

    const docItems = (catalog?.documents ?? []).slice(0, 20).map(doc => {
      const projName = projectMap[doc.project_id] ?? '团队知识库';
      const srcLabel = SOURCE_TYPE_META[doc.source_type]?.label ?? '知识文档';
      const cleanTitle = businessText(doc.title);
      return {
        id: `doc-${doc.doc_id}`,
        title: cleanTitle,
        subtitle: `${projName} · ${srcLabel}`,
        icon: <FileText size={14} />,
        keywords: `${doc.doc_id} ${projName} ${srcLabel} ${doc.owner ?? ''}`,
        onSelect: () => handleOpenDocFromInspector(doc.doc_id),
      };
    });

    const groups: CommandPaletteGroup[] = [
      {
        id: 'quick',
        label: '快捷操作',
        items: [
          {
            id: 'cmd-new-chat',
            title: '发起新对话',
            subtitle: '开启一轮新的知识问答',
            icon: <SquarePen size={14} />,
            shortcut: 'N',
            keywords: 'new chat 新建 对话 问答',
            onSelect: () => {
              openConversation(accountId, undefined, 'chat');
              requestAnimationFrame(() => editorRef.current?.focus());
            },
          },
          {
            id: 'cmd-ingest',
            title: '接入新知识',
            subtitle: '沉淀项目文档、会议纪要或群聊规则到知识库',
            icon: <Plus size={14} />,
            shortcut: 'I',
            keywords: 'ingest upload 上传 入库 新知识 文档',
            onSelect: () => handleOpenIngest(),
          },
        ],
      },
      {
        id: 'nav',
        label: '切换工作区',
        items: [
          {
            id: 'nav-chat',
            title: '知识问答',
            subtitle: '带证据引用与实时推理轨迹的规则问答',
            icon: <MessageCircle size={14} />,
            keywords: 'chat qa 问答',
            onSelect: () => handleNavigate('chat'),
          },
          {
            id: 'nav-kb',
            title: '知识库管理',
            subtitle: '按业务大类与项目浏览文档台账及版本流转',
            icon: <BookOpen size={14} />,
            keywords: 'kb knowledge 知识库 文档 台账',
            onSelect: () => handleNavigate('kb'),
          },
          {
            id: 'nav-sync',
            title: '多源同步',
            subtitle: '查看飞书、群聊与产品文档同步管线',
            icon: <RefreshCw size={14} />,
            keywords: 'sync worker 同步 定时',
            onSelect: () => handleNavigate('sync'),
          },
          {
            id: 'nav-permissions',
            title: '权限与审批',
            subtitle:
              pendingRequestCount > 0
                ? `${pendingRequestCount} 条待审批权限申请`
                : '账号权限管理与飞书审批流',
            icon: <ShieldCheck size={14} />,
            keywords: 'acl permissions 权限 审批 账号',
            onSelect: () => handleNavigate('permissions'),
          },
        ],
      },
      {
        id: 'accounts',
        label: '切换工作台账号',
        items: resolvedAccounts.map(acct => ({
          id: `acct-${acct.account_id}`,
          title: acct.account_id === accountId ? `${acct.name}（当前）` : acct.name,
          subtitle: `${acct.department} · ${acct.title}`,
          icon: <UserRound size={14} />,
          keywords: `${acct.account_id} ${acct.department} ${acct.title}`,
          onSelect: () => handleSwitchAccount(acct.account_id),
        })),
      },
    ];

    if (docItems.length > 0) {
      groups.push({
        id: 'docs',
        label: '快速打开知识文档',
        items: docItems,
      });
    }

    return groups;
  }, [
    accountId,
    catalog,
    handleNavigate,
    handleOpenDocFromInspector,
    handleOpenIngest,
    handleSwitchAccount,
    openConversation,
    pendingRequestCount,
    resolvedAccounts,
  ]);

  const latestTurn = turns.at(-1);
  const latestCitationCount =
    latestTurn?.result?.citations.length ?? latestTurn?.draftCitations?.length ?? 0;

  const navItems: Array<{
    id: Screen;
    label: string;
    icon: typeof MessageCircle;
    badge?: number;
  }> = [
    {id: 'chat', label: '知识问答', icon: MessageCircle},
    {id: 'kb', label: '知识库管理', icon: BookOpen},
    {id: 'sync', label: '多源同步', icon: RefreshCw},
    {id: 'permissions', label: '权限与审批', icon: ShieldCheck, badge: pendingRequestCount},
  ];

  const renderHistoryRow = (item: Conversation) => {
    const title = conversationTitle(item);
    const isCurrent = screen === 'chat' && conversation.id === item.id;
    const isRenaming = renamingId === item.id;
    const isRunning = Boolean(liveTurnsByConv[item.id]);

    const menuItems: DropdownMenuItem[] = [
      {
        id: 'pin',
        label: item.pinned ? '取消置顶' : '置顶对话',
        icon: item.pinned ? <PinOff size={14} /> : <Pin size={14} />,
        onSelect: () => handleTogglePin(item),
      },
      {
        id: 'rename',
        label: '重命名',
        icon: <Pencil size={14} />,
        onSelect: () => handleStartRename(item),
      },
      {
        id: 'delete',
        label: '删除',
        icon: <Trash2 size={14} />,
        danger: true,
        dividerBefore: true,
        onSelect: () => handleDeleteConversation(item),
      },
    ];

    return (
      <div
        key={item.id}
        className={isCurrent ? 'history-row is-active' : 'history-row'}
      >
        {isRenaming ? (
          <input
            ref={renameInputRef}
            type="text"
            className="history-rename-input"
            aria-label="重命名对话"
            value={renameDraft}
            maxLength={80}
            onChange={e => setRenameDraft(e.target.value)}
            onBlur={() => handleCommitRename(item)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleCommitRename(item);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setRenamingId(null);
              }
            }}
          />
        ) : (
          <>
            <button
              type="button"
              className={isCurrent ? 'history-item active' : 'history-item'}
              aria-current={isCurrent || undefined}
              title={isRunning ? `${title}（正在思考）` : title}
              disabled={conversationsLoading}
              onClick={() => openConversation(accountId, item, 'chat')}
            >
              {item.pinned && <Pin size={12} strokeWidth={2} className="history-pin-icon" aria-hidden="true" />}
              <span className="history-item-title">{title}</span>
              {isRunning && (
                <span className="history-running-dot" aria-label="正在后台思考" title="正在后台思考" />
              )}
            </button>
            <div className="history-more-wrap">
              <DropdownMenu
                align="left"
                side="bottom"
                ariaLabel={`管理对话 ${title}`}
                items={menuItems}
                trigger={
                  <button
                    type="button"
                    className="history-more-btn"
                    aria-label="对话操作"
                    disabled={conversationsLoading}
                  >
                    <MoreHorizontal size={15} />
                  </button>
                }
              />
            </div>
          </>
        )}
      </div>
    );
  };

  const renderSidebarContent = (isMobile = false) => {
    const compact = !isMobile && sidebarCollapsed;
    const activeLayoutId = isMobile ? 'mobile-nav-active-pill' : 'nav-active-pill';
    const hoverLayoutId = isMobile ? 'mobile-nav-hover-pill' : 'nav-hover-pill';
    const currentAvatarTone = getAvatarTone(
      currentAccount?.account_id ?? accountId,
      currentAccount?.is_admin,
    );
    const todayDay = startOfDay(new Date(calendarDay));
    const hasOlderGroups = history.some(group => group.day !== todayDay);
    const showGroupDivider =
      history.length > 1 || (hasOlderGroups && regularConversations.length > 4);
    const showPinnedOnly = historyFilter === 'pinned';
    const hasVisibleHistory = showPinnedOnly
      ? pinnedConversations.length > 0
      : pinnedConversations.length > 0 || history.length > 0;

    return (
      <div className={compact ? 'sidebar-inner collapsed' : 'sidebar-inner'}>
        <div className="sidebar-top">
          <button
            type="button"
            className={compact ? 'brand-lockup is-compact' : 'brand-lockup'}
            onClick={() => handleNavigate('chat')}
            title="好有效 — 广告知识 AGENT"
            aria-label="好有效 — 广告知识 AGENT"
          >
            {compact ? (
              <span className="brand-monogram" aria-hidden="true">好</span>
            ) : (
              <span className="brand-copy">
                <span className="brand-name">好有效</span>
                <span className="brand-sub">广告知识 AGENT</span>
              </span>
            )}
          </button>

          <div className="sidebar-top-actions">
            {!compact && (
              <button
                type="button"
                className="icon-btn"
                aria-label="快捷搜索 (⌘K)"
                title="快捷搜索与命令 (⌘K)"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setCommandOpen(true);
                }}
              >
                <Search size={17} strokeWidth={1.85} />
              </button>
            )}

            {isMobile ? (
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭侧栏"
                onClick={() => setMobileMenuOpen(false)}
              >
                <X size={17} />
              </button>
            ) : (
              <button
                type="button"
                className="icon-btn"
                aria-label={compact ? '展开侧栏' : '收起侧栏'}
                title={compact ? '展开侧栏' : '收起侧栏'}
                onClick={() => setSidebarCollapsed(prev => !prev)}
              >
                {compact ? (
                  <PanelLeftOpen size={17} strokeWidth={1.85} />
                ) : (
                  <PanelLeftClose size={17} strokeWidth={1.85} />
                )}
              </button>
            )}
          </div>
        </div>

        {/* 轻盈主操作胶囊（思考期间保持完全可用） */}
        <div className="sidebar-cta-wrap">
          <motion.button
            type="button"
            className="new-chat-pill"
            disabled={conversationsLoading}
            title="发起新对话"
            whileTap={!conversationsLoading && !reduced ? {scale: 0.98} : undefined}
            transition={springPress}
            onClick={() => {
              openConversation(accountId, undefined, 'chat');
              requestAnimationFrame(() => editorRef.current?.focus());
            }}
          >
            <SquarePen size={16} strokeWidth={1.85} />
            {!compact && <span>发起新对话</span>}
          </motion.button>
        </div>

        {/* 4 个极简主导航项：带 layoutId 弹簧滑块选中态与滑过跟随底色 */}
        <nav
          className="sidebar-nav"
          aria-label="工作台导航"
          onMouseLeave={() => setHoveredNav(null)}
        >
          {navItems.map(item => {
            const Icon = item.icon;
            const active = screen === item.id;
            const isHovered = hoveredNav === item.id && !active;
            return (
              <button
                key={item.id}
                type="button"
                className={active ? 'nav-pill active' : 'nav-pill'}
                aria-current={active ? 'page' : undefined}
                title={item.label}
                onMouseEnter={() => setHoveredNav(item.id)}
                onFocus={() => setHoveredNav(item.id)}
                onClick={() => handleNavigate(item.id)}
              >
                {active && (
                  <motion.span
                    layoutId={activeLayoutId}
                    className="nav-pill-active-bg"
                    transition={springLayout}
                    aria-hidden="true"
                  />
                )}
                {isHovered && (
                  <motion.span
                    layoutId={hoverLayoutId}
                    className="nav-pill-hover-bg"
                    transition={springLayout}
                    aria-hidden="true"
                  />
                )}
                <span className="nav-pill-icon">
                  <Icon size={16} strokeWidth={active ? 2 : 1.75} />
                  {compact && item.badge ? (
                    <span className="nav-dot-badge" aria-hidden="true" />
                  ) : null}
                </span>
                {!compact && <span className="nav-pill-label">{item.label}</span>}
                {!compact && item.badge ? (
                  <span className="nav-count-badge tabular" aria-label={`${item.badge} 项待审批`}>
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* 中段历史对话列表：单行筛选工具条 + 提纯紧致列表 + 悬浮 ··· 菜单 */}
        {!compact && (
          <section className="sidebar-history">
            <div className="sidebar-history-head">
              <span className="sidebar-history-title">
                {showPinnedOnly ? '仅置顶' : '全部'}
              </span>
              <button
                type="button"
                className={showPinnedOnly ? 'history-filter-btn is-active' : 'history-filter-btn'}
                aria-pressed={showPinnedOnly}
                aria-label={showPinnedOnly ? '切换为全部对话' : '仅看置顶对话'}
                title={showPinnedOnly ? '切换为全部对话' : '仅看置顶对话'}
                onClick={() => setHistoryFilter(prev => (prev === 'all' ? 'pinned' : 'all'))}
              >
                <ListFilter size={14} strokeWidth={1.9} />
              </button>
            </div>

            {hasVisibleHistory ? (
              <nav className="history-scroll" aria-label="对话记录">
                {showPinnedOnly ? (
                  <div className="history-group" role="group" aria-label="仅置顶对话">
                    {pinnedConversations.map(renderHistoryRow)}
                  </div>
                ) : (
                  <>
                    {pinnedConversations.length > 0 && (
                      <div className="history-group" role="group" aria-label="已置顶">
                        <h3 className="history-day-title">已置顶</h3>
                        {pinnedConversations.map(renderHistoryRow)}
                      </div>
                    )}

                    {history.map((group, idx) => {
                      // 仅存在昨天/更早分组时展示轻量日期分隔，首段今天直接紧贴工具条平铺
                      const showDayTitle = showGroupDivider && (group.day !== todayDay || idx > 0);
                      const needPinnedDivider =
                        idx === 0 && pinnedConversations.length > 0 && !showDayTitle;
                      return (
                        <div
                          className={
                            needPinnedDivider ? 'history-group is-after-pinned' : 'history-group'
                          }
                          role="group"
                          aria-label={group.label}
                          key={group.day}
                        >
                          {showDayTitle && <h3 className="history-day-title">{group.label}</h3>}
                          {group.conversations.map(renderHistoryRow)}
                        </div>
                      );
                    })}
                  </>
                )}
              </nav>
            ) : (
              <p className="history-empty">
                {showPinnedOnly ? '暂无置顶对话' : '当前账号暂无历史对话'}
              </p>
            )}
            {storageError && (
              <p className="storage-hint" role="status">
                本地对话存储暂不可用
              </p>
            )}
          </section>
        )}

        {/* 左下角极简账号栏 + 设置图标与向上弹簧浮层 */}
        <div className="sidebar-footer">
          <AnimatePresence>
            {accountMenuOpen && (
              <motion.div
                className="account-popover"
                role="menu"
                aria-label="切换工作台账号与权限快捷入口"
                initial={reduced ? {opacity: 0} : {opacity: 0, y: 8, scale: 0.97}}
                animate={{opacity: 1, y: 0, scale: 1}}
                exit={reduced ? {opacity: 0} : {opacity: 0, y: 6, scale: 0.98}}
                transition={springPress}
              >
                <div className="account-popover-head">
                  <span>切换工作台账号</span>
                </div>
                <div className="account-popover-list">
                  {resolvedAccounts.map(item => {
                    const selected = item.account_id === accountId;
                    const tone = getAvatarTone(item.account_id, item.is_admin);
                    return (
                      <button
                        key={item.account_id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        className={selected ? 'account-option active' : 'account-option'}
                        disabled={conversationsLoading}
                        onClick={() => handleSwitchAccount(item.account_id)}
                      >
                        <span
                          className="avatar-circle"
                          style={{
                            backgroundColor: tone.bg,
                            color: tone.fg,
                            borderColor: tone.border,
                          }}
                        >
                          {avatarInitial(item.name)}
                        </span>
                        <span className="account-option-info">
                          <span className="account-option-name">
                            <strong>{item.name}</strong>
                          </span>
                          <span className="account-option-sub">{item.title}</span>
                        </span>
                        {selected && <Check size={15} className="account-check" />}
                      </button>
                    );
                  })}
                </div>

                <div className="account-popover-divider" role="separator" />

                <div className="account-popover-footer">
                  <button
                    type="button"
                    role="menuitem"
                    className="account-footer-link"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setMobileMenuOpen(false);
                      setPermissionsTab('accounts');
                      handleNavigate('permissions');
                    }}
                  >
                    <Users size={14} strokeWidth={1.85} />
                    <span>管理账号与权限</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="account-footer-link"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setMobileMenuOpen(false);
                      setPermissionsTab('approvals');
                      handleNavigate('permissions');
                    }}
                  >
                    <KeyRound size={14} strokeWidth={1.85} />
                    <span>发起权限申请</span>
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {compact ? (
            <button
              type="button"
              className="account-trigger account-trigger-compact"
              aria-expanded={accountMenuOpen}
              aria-haspopup="menu"
              disabled={conversationsLoading}
              title={currentAccount ? `${currentAccount.name} · ${currentAccount.title}` : '切换账号与权限设置'}
              onClick={() => setAccountMenuOpen(prev => !prev)}
            >
              <span
                className="avatar-circle"
                style={{
                  backgroundColor: currentAvatarTone.bg,
                  color: currentAvatarTone.fg,
                  borderColor: currentAvatarTone.border,
                }}
              >
                {avatarInitial(currentAccount?.name ?? '好')}
              </span>
            </button>
          ) : (
            <div className="account-bar">
              <button
                type="button"
                className="account-bar-main"
                aria-expanded={accountMenuOpen}
                aria-haspopup="menu"
                disabled={conversationsLoading}
                title={currentAccount ? `${currentAccount.name}（${currentAccount.title}）` : '切换账号'}
                onClick={() => setAccountMenuOpen(prev => !prev)}
              >
                <span
                  className="avatar-circle"
                  style={{
                    backgroundColor: currentAvatarTone.bg,
                    color: currentAvatarTone.fg,
                    borderColor: currentAvatarTone.border,
                  }}
                >
                  {avatarInitial(currentAccount?.name ?? '好')}
                </span>
                <span className="account-meta">
                  <strong className="account-name">{currentAccount?.name ?? '加载中'}</strong>
                  <span className="account-sub">{currentAccount?.title ?? ''}</span>
                </span>
              </button>
              <button
                type="button"
                className="account-settings-btn"
                aria-label="切换账号与管理权限"
                aria-expanded={accountMenuOpen}
                aria-haspopup="menu"
                disabled={conversationsLoading}
                title="切换账号与管理权限"
                onClick={() => setAccountMenuOpen(prev => !prev)}
              >
                <Settings size={16} strokeWidth={1.8} />
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  const inspectorActive = screen === 'chat' && Boolean(selection);
  const shellClass = [
    'app-shell',
    sidebarCollapsed ? 'is-collapsed' : '',
    inspectorActive ? 'is-inspector-open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const currentTopicTitle = turns.length > 0 ? conversationTitle(conversation) : '';

  return (
    <div className={shellClass}>
      <aside className="sidebar" aria-label="主侧边栏">
        {renderSidebarContent(false)}
      </aside>

      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.div
            className="mobile-drawer-backdrop"
            initial={{opacity: 0}}
            animate={{opacity: 1}}
            exit={{opacity: 0}}
            transition={{duration: reduced ? 0 : 0.16, ease: EASE_OUT}}
            onClick={() => setMobileMenuOpen(false)}
          >
            <motion.aside
              className="mobile-drawer"
              aria-label="移动端导航"
              initial={reduced ? {opacity: 0} : {x: -24, opacity: 0}}
              animate={{x: 0, opacity: 1}}
              exit={reduced ? {opacity: 0} : {x: -24, opacity: 0}}
              transition={springPress}
              onClick={event => event.stopPropagation()}
            >
              {renderSidebarContent(true)}
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      <main className="app-main" id="workspace">
        <header className={screen === 'chat' ? 'topbar' : 'topbar topbar-module-only'}>
          <div className="topbar-left">
            <button
              type="button"
              className="icon-btn mobile-menu-btn"
              aria-label="打开导航"
              onClick={() => setMobileMenuOpen(true)}
            >
              <Menu size={20} />
            </button>
            <span className="topbar-screen">{SCREEN_TITLES[screen]}</span>
            {screen === 'chat' && currentTopicTitle && (
              <span className="topbar-topic" title={currentTopicTitle}>
                {currentTopicTitle}
              </span>
            )}
          </div>

          <div className="topbar-right">
            {screen === 'chat' && turns.length > 0 && (
              <button
                type="button"
                className={selection ? 'topbar-evidence-pill active' : 'topbar-evidence-pill'}
                aria-expanded={Boolean(selection)}
                aria-controls="evidence-drawer"
                onClick={() => {
                  if (selection) closeEvidence();
                  else inspect(turns.length - 1, {tab: 'trace'});
                }}
              >
                <PanelRight size={15} strokeWidth={1.85} />
                <span>证据与轨迹</span>
                {latestCitationCount > 0 && (
                  <span className="topbar-evidence-count tabular">{latestCitationCount}</span>
                )}
              </button>
            )}
          </div>
        </header>

        <div className="workspace-stage">
          {screen === 'chat' && (
            <>
              <ChatView
                account={currentAccount}
                accountId={accountId}
                catalog={catalog}
                turns={turns}
                conversationUpdatedAt={conversation.updatedAt}
                busy={currentConversationBusy}
                locked={conversationsLoading}
                question={question}
                editorRef={editorRef}
                onQuestionChange={setQuestion}
                onSend={send}
                onStop={() => stopConversation(conversation.id)}
                onInspect={inspect}
                onOpenIngest={handleOpenIngest}
                onRequestAccess={handleRequestAccess}
              />
              <Inspector
                turn={selection ? turns[selection.turn] : undefined}
                selection={selection}
                catalog={catalog}
                onClose={closeEvidence}
                onOpenDocument={handleOpenDocFromInspector}
              />
            </>
          )}

          {screen === 'kb' && (
            <div className="module-scroll">
              <KnowledgeBaseViewSlot
                accountId={accountId}
                account={currentAccount}
                catalog={catalog}
                loading={catalogLoading}
                highlightDocId={highlightDocId}
                onRefreshCatalog={() => refreshCatalog(accountId)}
                onOpenIngest={opts => handleOpenIngest(opts)}
                onAskQuestion={handleAskFromModule}
                onNotify={pushToast}
              />
            </div>
          )}

          {screen === 'sync' && (
            <div className="module-scroll">
              <SyncWorkersViewSlot
                accountId={accountId}
                catalog={catalog}
                onOpenIngest={opts => handleOpenIngest(opts)}
                onRefreshCatalog={() => refreshCatalog(accountId)}
                onAskQuestion={handleAskFromModule}
                onNotify={pushToast}
              />
            </div>
          )}

          {screen === 'permissions' && (
            <div className="module-scroll">
              <PermissionsViewSlot
                accountId={accountId}
                accounts={accounts}
                aclScopes={aclScopes}
                catalog={catalog}
                requests={requests}
                initialTab={permissionsTab}
                prefillRequest={prefillRequest}
                onClearPrefill={() => setPrefillRequest(null)}
                onRefreshAuth={async () => {
                  await Promise.all([refreshAuth(), refreshCatalog(accountId)]);
                }}
                onSwitchAccount={handleSwitchAccount}
                onNotify={pushToast}
              />
            </div>
          )}
        </div>
      </main>

      {/* 全局知识接入多步向导弹窗 */}
      <IngestWizardModalSlot
        open={ingestState.open}
        onClose={() => setIngestState({open: false})}
        accountId={accountId}
        account={currentAccount}
        catalog={catalog}
        initialCategoryId={ingestState.categoryId}
        initialProjectId={ingestState.projectId}
        initialQueryHint={ingestState.queryHint}
        initialFile={ingestState.initialFile ?? null}
        onCatalogChanged={() => refreshCatalog(accountId)}
        onAskQuestion={handleAskFromModule}
        onSwitchToPermissions={() => {
          setIngestState({open: false});
          setPermissionsTab('approvals');
          updatePreferences(prev => ({...prev, screen: 'permissions'}));
        }}
        onNotify={pushToast}
      />

      {/* 全局 ⌘K 快捷命令面板 */}
      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        groups={commandGroups}
        placeholder="搜索命令、切换账号或快速打开知识文档…"
      />

      {/* 全局灵动岛通知栈 */}
      <AnimatedToastStack toasts={toasts} onDismiss={dismissToast} position="bottom-right" />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <MotionConfig reducedMotion="user">
    <App />
  </MotionConfig>,
);
