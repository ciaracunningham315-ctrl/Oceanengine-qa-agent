import {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Reading} from './Reading';
import {Inspector, describeTrace, type EvidenceSelection} from './Inspector';
import {
  ArrowUp, ArrowUpRight, BookOpen, ChevronDown, ChevronRight, GitBranch,
  FolderClosed, History, Layers3, Menu, MessageCircle, PanelRight, Plus, ScanText, ShieldCheck, UserRound, X
} from 'lucide-react';
import type {ChatResult, TraceEvent, UserRole} from '../../shared/types';
import {ask, roles} from './client';
import {Updates} from './Updates';
import {
  createConversation, inProject, loadConversations, projectGroups, readPreferences, saveConversation, writePreferences,
  type Conversation, type ProjectFilter, type Screen, type Turn,
} from './workspace';
import './style.css';
import './workspace.css';


const starters = [
  {icon: GitBranch, label: '辨明项目', query: '全域投放超成本了，单日要满多少单才有成本保障？'},
  {icon: ShieldCheck, label: '查看访问边界', query: '2026 Q4 代理商阶梯返点各档的比例和结算账期是多少？'},
  {icon: BookOpen, label: '查询现行规则', query: '巨量千川标准投放成本保障中，购物车凑单后 1 分钟退款的订单怎么处理？'}
];
const actionNames: Record<string, string> = {
  direct_answer: '已回答', clarify_project: '待澄清项目', answer_with_version_trace: '版本追溯',
  surface_conflict_and_escalate: '存在待确认口径', acl_deny_no_leak: '权限受限',
  insufficient_evidence_guide: '需要补充证据', regression_check: '规则核验'
};
function Brand({large = false}: {large?: boolean}) {
  return <span className={large ? 'brand-mark brand-mark-large' : 'brand-mark'} aria-hidden="true">
    <Layers3 size={large ? 31 : 19} strokeWidth={large ? 1.7 : 1.9}/>
  </span>;
}

function Navigation({screen, role, filter, selected, conversations, storageError, locked, busy, updating,
  onNavigate, onNew, onRole, onFilter, onOpen, onClose}: {
  screen: Screen; role: UserRole; filter: ProjectFilter; selected: string;
  conversations: Conversation[]; storageError: boolean; locked: boolean; busy: boolean; updating: boolean;
  onNavigate: (screen: Screen) => void; onNew: () => void; onRole: (role: UserRole) => void; onClose?: () => void;
  onFilter: (project: ProjectFilter) => void; onOpen: (id: string) => void;
}) {
  return <div className="navigation">
    <div className="navigation-head">
      <div className="wordmark"><Brand/><div><strong>知序</strong><small>团队知识工作台</small></div></div>
      {onClose && <button className="icon-button" type="button" aria-label="关闭导航" onClick={onClose}><X size={19}/></button>}
    </div>
    <button className="new-chat" disabled={locked} onClick={onNew}><Plus size={18}/>新对话</button>
    <nav aria-label="工作台导航">
      <button className="nav-link" aria-current={screen === 'chat' ? 'page' : undefined} disabled={updating} onClick={() => onNavigate('chat')}>
        <MessageCircle size={18}/>知识问答
      </button>
      <button className="nav-link" aria-current={screen === 'updates' ? 'page' : undefined} disabled={busy} onClick={() => onNavigate('updates')}>
        <History size={18}/>知识更新
      </button>
    </nav>
    <div className="workspace-sidebar">
      <section>
        <h2 title="用于整理对话。问答仍按问题内容判断所属业务线。">项目归档</h2>
        <nav className="project-list" aria-label="项目归档">
          {projectGroups.map(([id, name]) =>
            <button className="session-link" key={id} aria-current={filter === id || undefined} disabled={locked}
              onClick={() => onFilter(id)}>
              {id === 'all' ? <Layers3 size={15}/> : <FolderClosed size={15}/>}<span>{name}</span>
            </button>)}
        </nav>
      </section>
      <section>
        <h2>对话记录</h2>
        {conversations.length ? <nav className="history-list" aria-label="对话记录">
          {conversations.map(conversation =>
            <button className="session-link" key={conversation.id} title={conversation.turns[0]?.question}
              aria-current={screen === 'chat' && selected === conversation.id || undefined} disabled={locked}
              onClick={() => onOpen(conversation.id)}>
              <MessageCircle size={15}/><span>{conversation.turns[0]?.question}</span>
            </button>)}
        </nav> : <p className="history-empty">暂无对话</p>}
      </section>
      {storageError && <p className="workspace-warning" role="status">浏览器暂时无法保存对话。</p>}
    </div>
    <div className="account">
      <div className="role-icon"><UserRound size={17}/></div>
      <div className="role-control">
        <label htmlFor={onClose ? 'role-compact' : 'role-desktop'}>演示角色</label>
        <select id={onClose ? 'role-compact' : 'role-desktop'} disabled={locked} value={role} onChange={e => onRole(e.target.value as UserRole)}>
          {Object.entries(roles).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
        </select>
      </div>
      <ChevronDown className="role-chevron" size={15} aria-hidden="true"/>
    </div>
  </div>;
}

function Answer({turn, active, onInspect, onClarify}: {
  turn: Turn; active: boolean; onInspect: (doc?: string) => void; onClarify?: (project: string) => void;
}) {
  const result = turn.result;
  const title = result && (actionNames[result.action] ?? '已完成回答');
  const questionId = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) questionId.current?.scrollIntoView({block: 'start'});
  }, [active]);
  const progress = turn.trace.map(describeTrace).filter(event => event !== null).at(-1);
  return <article className="turn" ref={questionId}>
    <div className="user-line"><div className="user-question">{turn.question}</div></div>
    <div className="answer-line">
      <Brand/>
      {result ? <div className="answer">
        <div className="answer-head">
          <strong>知序</strong><span className={result.action === 'acl_deny_no_leak' || result.action === 'surface_conflict_and_escalate' ? 'answer-state attention' : 'answer-state'}>{title}</span>
        </div>
        <div className="markdown">
          <Reading text={result.answer} citations={result.citations} onInspect={onInspect}/>
        </div>
        {result.clarification_options?.length && onClarify ? <div className="choices">
          {result.clarification_options.map(project => <button className="outline" key={project.project_id} onClick={() => onClarify(project.label)}>
            {project.label}<ChevronRight size={15}/>
          </button>)}
        </div> : null}
        <button className="evidence-link" onClick={() => onInspect()}>
          <ScanText size={16}/>本轮证据与轨迹
          {result.citations.length > 0 && <span>{result.citations.length}</span>}
          <ChevronRight size={14}/>
        </button>
      </div> : turn.error ? <p className="error answer-error" role="alert">{turn.error}</p> :
        <div className="answer answer-pending" aria-busy="true">
          <div className="pending" role="status">
            <span className="progress-dot" aria-hidden="true"/>
            <span><strong>{turn.answerDraft ? '正在发送回答' : (progress?.title ?? '正在理解问题')}</strong>
              {!turn.answerDraft && progress?.detail && <small>{progress.detail}</small>}
            </span>
          </div>
          {turn.answerDraft && <div className="markdown"><Reading text={turn.answerDraft} citations={turn.draftCitations ?? []}/></div>}
          {turn.trace.length > 0 && <button className="evidence-link" onClick={() => onInspect()}>
            <ScanText size={16}/>查看处理进度<ChevronRight size={14}/>
          </button>}
        </div>}
    </div>
  </article>;
}

function Composer({busy, question, onChange, onSend, editor}: {
  busy: boolean; question: string; onChange: (question: string) => void;
  onSend: (question: string) => void; editor: React.RefObject<HTMLTextAreaElement | null>;
}) {
  return <form className="composer" onSubmit={e => {e.preventDefault(); onSend(question);}}>
    <textarea ref={editor} value={question} aria-label="输入业务问题" placeholder="输入你的业务问题…" rows={2} maxLength={3600}
      onChange={e => onChange(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
          e.preventDefault();
          onSend(question);
        }
      }}/>
    <footer><small><kbd>Enter</kbd> 发送 · <kbd>Shift + Enter</kbd> 换行</small>
      <button className="send solid" disabled={busy || !question.trim()} aria-label={busy ? '生成中' : '发送'}><ArrowUp size={23}/></button>
    </footer>
  </form>;
}

function App() {
  const [preferences, setPreferences] = useState(readPreferences);
  const {role, screen} = preferences;
  const filter = preferences.filters[role] ?? 'all';
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [emptyConversation, setEmptyConversation] = useState(() => createConversation(role, filter, preferences.active[role]));
  const [loading, setLoading] = useState(true);
  const [storageError, setStorageError] = useState(false);
  const [question, setQuestion] = useState('');
  const [liveTurn, setLiveTurn] = useState<Turn | null>(null);
  const [scenario, setScenario] = useState(0);
  const [selection, setSelection] = useState<EvidenceSelection | null>(null);
  const [busy, setBusy] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const menuDialog = useRef<HTMLDialogElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement>(null);
  const active = useRef(false);
  const locked = loading || busy || updateBusy;
  const visibleConversations = conversations.filter(item => item.role === role && inProject(item, filter));
  const conversation = visibleConversations.find(item => item.id === preferences.active[role]) ?? emptyConversation;
  const turns = liveTurn
    ? conversation.turns.map(turn => turn.id === liveTurn.id ? liveTurn : turn)
    : conversation.turns;

  useEffect(() => {
    let disposed = false;
    loadConversations().then(items => {
      if (!disposed) setConversations(items);
    }, () => {
      if (!disposed) setStorageError(true);
    }).finally(() => {
      if (!disposed) setLoading(false);
    });
    return () => {disposed = true;};
  }, []);

  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [conversation.id, loading, screen]);

  function updatePreferences(next: typeof preferences) {
    setPreferences(next);
    try {
      writePreferences(next);
    } catch {
      setStorageError(true);
    }
  }

  function recordConversation(next: Conversation, move = false) {
    setConversations(items => [next, ...items.filter(item => item.id !== next.id)]);
    void saveConversation(next, move).catch(() => setStorageError(true));
  }

  useEffect(() => {
    const compact = window.matchMedia('(max-width: 730px)');
    function dismissOnDesktop() {
      if (!compact.matches) menuDialog.current?.close();
    }
    compact.addEventListener('change', dismissOnDesktop);
    return () => compact.removeEventListener('change', dismissOnDesktop);
  }, []);

  function closeEvidence() {
    setSelection(null);
    requestAnimationFrame(() => returnFocus.current?.focus({preventScroll: true}));
  }

  function inspect(turn: number, doc?: string) {
    const nextAnchor = document.activeElement as HTMLElement | null;
    if (nextAnchor && !nextAnchor.closest('.inspector-drawer')) returnFocus.current = nextAnchor;
    setSelection({turn, doc});
  }

  function openConversation(nextRole: UserRole, nextFilter: ProjectFilter, existing: Conversation | undefined, nextScreen: Screen) {
    if (locked || active.current) return;
    const next = existing ?? createConversation(nextRole, nextFilter);
    closeMenu();
    setSelection(null);
    setQuestion('');
    if (!existing) setEmptyConversation(next);
    updatePreferences({
      role: nextRole, screen: nextScreen,
      filters: {...preferences.filters, [nextRole]: nextFilter},
      active: {...preferences.active, [nextRole]: next.id},
    });
  }

  function closeMenu() {
    menuDialog.current?.close();
  }

  function navigate(next: Screen) {
    if ((next === 'updates' && busy) || (next === 'chat' && updateBusy)) return;
    closeMenu();
    if (next !== screen) setSelection(null);
    updatePreferences({...preferences, screen: next});
  }

  async function send(value: string) {
    const query = value.trim();
    if (!query || active.current || locked) return;
    const initial: Turn = {id: crypto.randomUUID(), question: query, trace: []};
    const started = {...conversation, updatedAt: Date.now(), turns: [...conversation.turns, initial]};
    let progress = initial;
    function advance(fields: Partial<Turn>) {
      progress = {...progress, ...fields};
      setLiveTurn(progress);
    }
    active.current = true;
    setBusy(true);
    setQuestion('');
    recordConversation(started);
    if (preferences.active[role] !== conversation.id) {
      updatePreferences({...preferences, active: {...preferences.active, [role]: conversation.id}});
    }
    try {
      const result = await ask(query, role, conversation.id,
        event => advance({trace: [...progress.trace, event]}),
        (text, citations) => advance({answerDraft: (progress.answerDraft ?? '') + text, draftCitations: citations}));
      recordConversation({...started, turns: [...conversation.turns, {...initial, result}]});
    } catch (error) {
      recordConversation({...started, turns: [...conversation.turns, {
        ...initial, trace: progress.trace, error: error instanceof Error ? error.message : '请求失败，请重试。'
      }]});
      setQuestion(current => current || query);
    } finally {
      setLiveTurn(null);
      active.current = false;
      setBusy(false);
    }
  }

  const navigation = {
    screen, role, filter, selected: conversation.id, conversations: visibleConversations, storageError,
    locked, busy, updating: updateBusy, onNavigate: navigate,
    onNew: () => {
      openConversation(role, filter, undefined, 'chat');
      requestAnimationFrame(() => editor.current?.focus());
    },
    onRole: (next: UserRole) => {
      const nextFilter = preferences.filters[next] ?? 'all';
      const choices = conversations.filter(item => item.role === next && inProject(item, nextFilter));
      openConversation(next, nextFilter, choices.find(item => item.id === preferences.active[next]) ?? choices[0], screen);
    },
    onFilter: (next: ProjectFilter) => {
      if (next === filter) {
        navigate('chat');
        return;
      }
      const existing = inProject(conversation, next) && conversation.turns.length ? conversation
        : conversations.find(item => item.role === role && inProject(item, next));
      openConversation(role, next, existing, 'chat');
    },
    onOpen: (id: string) => openConversation(role, filter, visibleConversations.find(item => item.id === id), 'chat'),
  };
  const composer = <Composer busy={locked} question={question} onChange={setQuestion} onSend={send} editor={editor}/>;

  function moveConversation(project: string) {
    if (locked || active.current || project === conversation.project) return;
    recordConversation({...conversation, project}, true);
    if (filter !== 'all' && filter !== project) {
      updatePreferences({...preferences, filters: {...preferences.filters, [role]: project}});
    }
  }

  return <div className="app-shell">
    <aside className="sidebar" aria-label="侧栏"><Navigation {...navigation}/></aside>
    <dialog ref={menuDialog} className="mobile-navigation" aria-label="工作台导航"><Navigation {...navigation} onClose={closeMenu}/></dialog>
    <main className="app-main" id="workspace">
      <header className="topbar">
        <div className="breadcrumb">
          <button className="icon-button menu-toggle" aria-label="打开导航" onClick={() => menuDialog.current?.showModal()}><Menu size={21}/></button>
          <span className="breadcrumb-root">工作台</span><ChevronRight className="breadcrumb-divider" size={15} aria-hidden="true"/>
          <strong>{screen === 'chat' ? '知识问答' : '知识更新'}</strong>
        </div>
        {screen === 'chat' && turns.length > 0 && <select className="thread-project-select" aria-label="对话所属项目"
          title="将当前对话归档到项目" disabled={locked} value={conversation.project} onChange={e => moveConversation(e.target.value)}>
          {projectGroups.slice(1).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>}
        {screen === 'chat' && turns.length > 0 && <button className="top-evidence outline" aria-expanded={Boolean(selection)} aria-controls="evidence-drawer" onClick={() => {
          if (selection) closeEvidence();
          else inspect(turns.length - 1);
        }}><PanelRight size={17}/><span>证据与轨迹</span></button>}
      </header>
      {screen === 'chat' ? <div className="chat-layout">
        <section className="chat" aria-label="知识问答">
          {turns.length === 0 ? <div className="home-scroll">
            <div className="home">
              <div className="home-heading"><Brand large/><h1>今天想查什么？</h1><p>查询业务规则，核对原文依据。</p></div>
              {composer}
              <div className="prompt-library">
                <h2>示例问题</h2>
                <div className="starters">
                  {starters.map(({icon: Icon, label, query}) => <button key={label} disabled={locked} onClick={() => send(query)}>
                    <span className="starter-icon"><Icon size={17}/></span>
                    <span className="prompt-text"><strong>{label}</strong><small>{query}</small></span><ArrowUpRight size={17}/>
                  </button>)}
                </div>
              </div>
            </div>
          </div> : <>
            <div className="transcript" ref={transcript}>
              <div className="reading">
                {turns.map((turn, i) => <Answer key={turn.id} turn={turn} active={busy && i === turns.length - 1}
                  onClarify={i === turns.length - 1 && !locked ? send : undefined} onInspect={doc => inspect(i, doc)}/>)}
              </div>
            </div>
            <div className="composer-dock">{composer}</div>
          </>}
        </section>
        <Inspector turn={selection ? turns[selection.turn] : undefined} selection={selection} onClose={closeEvidence}/>
      </div> : <Updates key={role} role={role} index={scenario} onScenario={setScenario} onBusy={setUpdateBusy}/>}
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<App/>);
