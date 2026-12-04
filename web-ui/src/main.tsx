import {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowUp, ArrowUpRight, BookOpen, ChevronDown, ChevronRight, FileText, GitBranch,
  History, Layers3, ListTree, Menu, MessageCircle, PanelRight, Plus, ScanText, ShieldCheck, UserRound, X
} from 'lucide-react';
import type {ChatResult, TraceEvent, UserRole} from '../../shared/types';
import {ask, projects, roles} from './client';
import {Updates} from './Updates';
import './style.css';

type Screen = 'chat' | 'updates';
type Turn = {question: string; result?: ChatResult; error?: string; trace: TraceEvent[]};
type EvidenceSelection = {turn: number; doc?: string};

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
const stageNames: Record<string, string> = {
  route: '识别项目', ambiguity: '判断歧义', retrieval: '检索证据', evidence: '核验证据', post_check: '回答校验'
};
const evidenceStatuses: Record<string, string> = {active: '现行', deprecated: '已废止', pending_confirmation: '待确认'};
const backendNames = {llm: '语言模型', extractive: '原文摘录', deterministic: '规则判断'};

function Brand({large = false}: {large?: boolean}) {
  return <span className={large ? 'brand-mark brand-mark-large' : 'brand-mark'} aria-hidden="true">
    <Layers3 size={large ? 31 : 19} strokeWidth={large ? 1.7 : 1.9}/>
  </span>;
}

function Navigation({screen, role, label, locked, busy, updating, onNavigate, onNew, onRole, onClose}: {
  screen: Screen; role: UserRole; label?: string; locked: boolean; busy: boolean; updating: boolean;
  onNavigate: (screen: Screen) => void; onNew: () => void; onRole: (role: UserRole) => void; onClose?: () => void;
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
    {label && <div className="current-session">
      <h2>当前会话</h2>
      <button className="session-link" title={label} disabled={updating} onClick={() => onNavigate('chat')}>
        <MessageCircle size={15}/><span>{label}</span>
      </button>
    </div>}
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
  const title = result && (actionNames[result.action] ?? result.action);
  const questionId = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) questionId.current?.scrollIntoView({block: 'start'});
  }, [active]);
  const linkedAnswer = result?.answer.replace(/\[([a-z_]+:[a-zA-Z0-9_:./-]+)\](?!\()/g, (label, id: string) => {
    const index = result.citations.findIndex(c => c.doc_id === id);
    return index >= 0 ? `[${index + 1}](#doc-${encodeURIComponent(id)})` : label;
  });
  const stage = turn.trace.at(-1)?.stage;
  return <article className="turn" ref={questionId}>
    <div className="user-line"><div className="user-question">{turn.question}</div></div>
    <div className="answer-line">
      <Brand/>
      {result ? <div className="answer">
        <div className="answer-head">
          <strong>知序</strong><span className={result.action === 'acl_deny_no_leak' || result.action === 'surface_conflict_and_escalate' ? 'answer-state attention' : 'answer-state'}>{title}</span>
        </div>
        <div className="markdown">
          <Markdown remarkPlugins={[remarkGfm]} components={{
            a: ({href, children}) => href?.startsWith('#doc-')
              ? <button className="inline-citation" aria-label={`查看引用 ${children}`} onClick={() => onInspect(decodeURIComponent(href.slice(5)))}>{children}</button>
              : <span>{children}</span>,
            img: ({alt}) => <span>{alt}</span>
          }}>{linkedAnswer}</Markdown>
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
        <div className="pending" role="status"><span className="progress-dot"/>{stage ? (stageNames[stage] ?? stage) + '…' : '正在核验回答…'}</div>}
    </div>
  </article>;
}

function Inspector({turn, selection, onClose}: {turn?: Turn; selection: EvidenceSelection | null; onClose: () => void}) {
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
      if (compact.matches) {
        node?.showModal();
      } else {
        node?.show();
      }
      closeButton.current?.focus({preventScroll: true});
    }
    open();
    compact.addEventListener('change', open);
    return () => {
      compact.removeEventListener('change', open);
      node.close();
    };
  }, [shown]);
  useEffect(() => {
    if (!selection?.doc) return;
    const details = Array.from(evidenceList.current?.querySelectorAll('details') ?? [])
      .find(d => d.dataset.doc === selection.doc);
    if (details) {
      details.open = true;
      details.scrollIntoView({block: 'nearest'});
      details.querySelector('summary')?.focus({preventScroll: true});
    }
  }, [selection]);

  const citations = turn?.result?.citations ?? [];
  const trace = turn?.result?.trace ?? turn?.trace ?? [];
  return <dialog ref={dialog} className="inspector-drawer" id="evidence-drawer" aria-labelledby="evidence-heading"
    onCancel={e => {e.preventDefault(); onClose();}}
    onKeyDown={e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }}>
    {shown && <>
      <div className="drawer-head">
        <h2 id="evidence-heading"><PanelRight size={19}/>证据与轨迹</h2>
        <button ref={closeButton} className="icon-button" aria-label="关闭证据面板" onClick={onClose}><X size={19}/></button>
      </div>
      <div className="inspector" key={selection?.turn}>
        <section ref={evidenceList}>
          <h3><FileText size={16}/>引用原文 <span className="count">{citations.length}</span></h3>
          {!citations.length ? <p className="muted">{turn?.result ? '本轮没有可展示的原文引用。' : '引用将在回答完成后显示。'}</p>
            : citations.map((citation, i) => <details key={citation.doc_id + ':' + i} className="cite" data-doc={citation.doc_id}>
              <summary><span className="citation-no">{i + 1}</span><span>{citation.title || citation.doc_id}</span><ChevronRight size={15}/></summary>
              <div className="citation-body">
                <small>{projects[citation.project_id] ?? citation.project_id} · {citation.doc_id}</small>
                <small>{[evidenceStatuses[citation.status] || citation.status, citation.effective_date, citation.authority_level, citation.owner].filter(Boolean).join(' · ')}</small>
                {(citation.excerpts?.length ? citation.excerpts : [{quote: citation.quote || citation.text, section_path: citation.section_path}]).map((excerpt, j) =>
                  <blockquote className="excerpt" key={j}>
                    {excerpt.section_path && <small>{Array.isArray(excerpt.section_path) ? excerpt.section_path.join(' / ') : excerpt.section_path}</small>}
                    <div className="markdown">
                      <Markdown remarkPlugins={[remarkGfm]} components={{
                        a: ({children}) => <span>{children}</span>,
                        img: ({alt}) => <span>{alt}</span>
                      }}>{excerpt.quote || '此条引用没有附带原文片段。'}</Markdown>
                    </div>
                  </blockquote>)}
              </div>
            </details>)}
        </section>
        <section>
          <h3><ListTree size={16}/>运行轨迹</h3>
          {!trace.length ? <p className="muted">等待问答请求。</p> : <ol className="timeline">
            {trace.map((event, i) => <li key={i}>
              <div><strong>{stageNames[event.stage] ?? event.stage}</strong>
                {event.duration_ms !== undefined && <small>{event.duration_ms} ms</small>}
              </div>
              <p>{event.message}</p>
            </li>)}
          </ol>}
          {turn?.result?.backend && <p className="engine">生成方式 · {[backendNames[turn.result.backend], turn.result.model].filter(Boolean).join(' / ')}</p>}
        </section>
      </div>
    </>}
  </dialog>;
}

function Composer({busy, question, onChange, onSend, editor}: {
  busy: boolean; question: string; onChange: (question: string) => void;
  onSend: (question: string) => void; editor: React.RefObject<HTMLTextAreaElement | null>;
}) {
  return <form className="composer" onSubmit={e => {e.preventDefault(); onSend(question);}}>
    <textarea ref={editor} value={question} aria-label="输入业务问题" placeholder="输入你的业务问题…" rows={2} maxLength={3600}
      onChange={e => onChange(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          onSend(question);
        }
      }}/>
    <footer><small><kbd>⌘ / Ctrl</kbd> + <kbd>Enter</kbd> 发送</small>
      <button className="send solid" disabled={busy || !question.trim()} aria-label={busy ? '生成中' : '发送'}><ArrowUp size={23}/></button>
    </footer>
  </form>;
}

function App() {
  const [role, setRole] = useState<UserRole>('general_ops');
  const [session, setSession] = useState<string>(() => crypto.randomUUID());
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [screen, setScreen] = useState<Screen>('chat');
  const [scenario, setScenario] = useState(0);
  const [selection, setSelection] = useState<EvidenceSelection | null>(null);
  const [busy, setBusy] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const menuDialog = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement>(null);
  const active = useRef(false);
  const locked = busy || updateBusy;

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

  function reset(newRole: UserRole) {
    setSelection(null);
    setRole(newRole);
    setSession(crypto.randomUUID());
    setTurns([]);
    setQuestion('');
  }

  function closeMenu() {
    menuDialog.current?.close();
  }

  function navigate(next: Screen) {
    if ((next === 'updates' && busy) || (next === 'chat' && updateBusy)) return;
    closeMenu();
    if (next !== screen) setSelection(null);
    setScreen(next);
  }

  async function send(value: string) {
    const query = value.trim();
    if (!query || active.current || locked) return;
    active.current = true;
    setBusy(true);
    setQuestion('');
    const index = turns.length;
    setTurns(old => [...old, {question: query, trace: []}]);
    const change = (fn: (turn: Turn) => Turn) => setTurns(old => old.map((turn, i) => i === index ? fn(turn) : turn));
    try {
      const result = await ask(query, role, session, event => change(turn => ({...turn, trace: [...turn.trace, event]})));
      change(turn => ({...turn, result}));
      if (result.session_id) setSession(result.session_id);
    } catch (error) {
      change(turn => ({...turn, error: error instanceof Error ? error.message : '请求失败，请重试。'}));
      setQuestion(current => current || query);
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  const navigation = {
    screen, role, label: turns[0]?.question, locked, busy, updating: updateBusy, onNavigate: navigate,
    onNew: () => {
      closeMenu();
      reset(role);
      setScreen('chat');
      requestAnimationFrame(() => editor.current?.focus());
    },
    onRole: (next: UserRole) => {
      reset(next);
      closeMenu();
    }
  };
  const composer = <Composer busy={locked} question={question} onChange={setQuestion} onSend={send} editor={editor}/>;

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
            <div className="transcript">
              <div className="reading">
                {turns.map((turn, i) => <Answer key={i} turn={turn} active={busy && i === turns.length - 1}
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
