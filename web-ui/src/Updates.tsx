import {useEffect, useState} from 'react';
import {ArrowDown, ArrowRight, ChevronDown, FileText, GitCompareArrows, RotateCcw} from 'lucide-react';
import {Reading, CitationBody} from './Reading';
import {businessText, citationName} from './businessText';
import type {ActiveUpdate, ChatResult, Evidence, UserRole} from '../../shared/types';
import {api, roles, scenarios} from './client';
import {Ingest} from './Ingest';

type Sample = {session: string; answer: string; citations: Evidence[]; version: string};
const errorText = (error: unknown) => error instanceof Error ? error.message : '请求失败，请重试。';

export function Updates({role, index, onScenario, onBusy}: {
  role: UserRole; index: number; onScenario: (index: number) => void; onBusy: (busy: boolean) => void;
}) {
  const [versions, setVersions] = useState<ActiveUpdate[]>([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState('');
  const [ingesting, setIngesting] = useState(false);
  const [error, setError] = useState('');
  const [samples, setSamples] = useState<Sample[]>([]);
  const scenario = scenarios[index];
  const active = versions.find(version => version.scenario_id === scenario.id);
  const unavailable = Boolean(busy) || ingesting || role !== scenario.owner || !ready;

  async function refresh() {
    setReady(false);
    try {
      const data = await api<{active_updates: ActiveUpdate[]}>('feedback/status');
      setVersions(data.active_updates);
      setReady(true);
    } catch (error) {
      setError(errorText(error));
    }
  }

  useEffect(() => {void refresh();}, []);

  async function run(change: boolean) {
    if (unavailable) return;
    onBusy(true);
    setBusy(change ? '正在保存变更' : '正在复问');
    setError('');
    try {
      if (change) {
        if (active) await api('feedback/rollback/' + encodeURIComponent(active.version_tag), {user_role: role});
        else await api('feedback/apply', {scenario_id: scenario.id, user_role: role});
        await refresh();
      } else {
        const data = await api<ChatResult>('chat', {query: scenario.question, user_role: role, session_id: crypto.randomUUID()});
        setSamples(old => [...old.slice(-1), {
          session: data.session_id,
          answer: data.answer,
          citations: data.citations,
          version: active ? businessText(active.version_tag) : '初始版本'
        }]);
      }
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy('');
      onBusy(false);
    }
  }

  return <div className="updates-scroll">
    <div className="update-panel">
      <header className="update-heading"><h1>知识更新</h1><p>对同一问题复问，核对更新前后的回答与引用。</p></header>
      <div className="scenario">
        <div className="scenario-main">
          <label className="scenario-label" htmlFor="scenario">更新场景</label>
          <div className="scenario-select">
            <select id="scenario" value={index} disabled={Boolean(busy) || ingesting} onChange={e => {
              onScenario(Number(e.target.value));
              setSamples([]);
              setError('');
            }}>{scenarios.map((item, i) => <option key={item.id} value={i}>{item.name}</option>)}</select>
            <ChevronDown size={16} aria-hidden="true"/>
          </div>
          <p className="scenario-question"><FileText size={17} aria-hidden="true"/>{scenario.question}</p>
        </div>
        <dl className="scenario-metadata">
          <div><dt>项目角色</dt><dd>{roles[scenario.owner]}</dd></div>
          <div><dt>当前版本</dt><dd><span className={active && ready ? 'version active-version' : 'version'}>
            {ready ? (active ? businessText(active.version_tag) : '初始版本') : (error ? '读取失败' : '正在读取…')}
          </span></dd></div>
        </dl>
      </div>
      <div className="update-actions">
        <div className="update-buttons">
          <button className="solid" disabled={unavailable} onClick={() => run(false)}>复问当前规则 <ArrowRight size={16}/></button>
          <button className="outline" disabled={unavailable} onClick={() => run(true)}>
            {active ? <RotateCcw size={16}/> : <ArrowDown size={16}/>}
            {active ? '回退此更新' : '应用更新'}
          </button>
        </div>
        {role !== scenario.owner && <p className="muted">切换至{roles[scenario.owner]}可演练该项目的更新。</p>}
        {!ready && !busy && error && <button className="plain-button" onClick={() => {setError(''); void refresh();}}>重新读取版本</button>}
        {busy && <p role="status" className="muted">{busy}…</p>}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="comparison">
        <h2><GitCompareArrows size={19}/>回答对比</h2>
        {samples.length === 0 ? <div className="comparison-empty"><p>复问当前规则后，回答和引用会显示在这里。</p></div>
          : <div className={samples.length === 1 ? 'diff single-sample' : 'diff'}>
            {samples.map((sample, i) => <section key={sample.session}>
              <div className="sample-heading">
                <h3>{samples.length === 1 ? '本次回答' : i === 0 ? '上一次回答' : '本次回答'}</h3>
                <span className={sample.version === '初始版本' ? 'version' : 'version active-version'}>{sample.version}</span>
              </div>
              <SampleAnswer sample={sample}/>

            </section>)}
          </div>}
      </div>
      <Ingest role={role} disabled={Boolean(busy)} onBusy={value => {setIngesting(value); onBusy(value);}}/>
    </div>
  </div>;
}

function SampleAnswer({sample}: {sample: Sample}) {
  const [selected, setSelected] = useState<string | null>(null);
  const source = sample.citations.find(item => item.doc_id === selected);
  return <>
    {sample.citations.length > 0 && <div className="sample-references">
      <span><FileText size={14}/>引用资料</span>
      <ul>{sample.citations.map((item, i) => <li key={item.doc_id} data-doc={item.doc_id}>
        <button className="source-title" aria-expanded={selected === item.doc_id}
          onClick={() => setSelected(selected === item.doc_id ? null : item.doc_id)}>
          {i + 1}. {citationName(item, i)}
        </button>
      </li>)}</ul>
      {source && <CitationBody item={source} citations={sample.citations}/>}
    </div>}
    <div className="markdown sample-text"><Reading text={sample.answer} citations={sample.citations} onInspect={doc => {
      setSelected(doc);
      requestAnimationFrame(() => document.activeElement?.closest('section')?.querySelector('.citation-body')?.scrollIntoView({block: 'nearest'}));
    }}/></div>
  </>;
}
