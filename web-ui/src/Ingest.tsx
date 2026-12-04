import {useState} from 'react';
import {ChevronDown, FilePlus2} from 'lucide-react';
import type {UserRole} from '../../shared/types';
import {api, projects} from './client';

const projectForRole: Partial<Record<UserRole, string>> = {
  ocean_ad_ops: 'ocean_ad', qianchuan_ops: 'qianchuan', local_ads_ops: 'local_ads'
};

export function Ingest({role, disabled, onBusy}: {role: UserRole; disabled: boolean; onBusy: (busy: boolean) => void}) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{text: string; error?: boolean}>();
  const project = projectForRole[role];
  if (!project) return <p className="ingest-note muted">切换为项目运营角色后，可录入项目会议纪要或讨论记录。</p>;

  async function submit() {
    if (!text.trim() || !title.trim() || busy || disabled) return;
    setBusy(true);
    onBusy(true);
    setNotice(undefined);
    try {
      const result = await api<{doc_id: string; status: string}>('knowledge/ingest', {
        user_role: role, project_id: project, title: title.trim(), raw_text: text.trim()
      });
      setNotice({text: `已录入 ${result.doc_id} · ${result.status === 'active' ? '已生效' : '待确认'}`});
      setTitle('');
      setText('');
    } catch (error) {
      setNotice({text: error instanceof Error ? error.message : '录入失败，请重试。', error: true});
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }

  return <details className="ingest">
    <summary><FilePlus2 size={18}/>录入项目资料<ChevronDown className="ingest-chevron" size={17}/></summary>
    <form onSubmit={e => {e.preventDefault(); void submit();}}>
      <p className="muted">录入至{projects[project]}，供当前项目角色查询。</p>
      <label>资料标题<input value={title} required maxLength={300} onChange={e => setTitle(e.target.value)}/></label>
      <label>纪要或讨论原文<textarea value={text} required maxLength={30000} rows={4} onChange={e => setText(e.target.value)}/></label>
      <button className="solid" disabled={busy || disabled || !text.trim() || !title.trim()}>{busy ? '正在录入…' : '保存资料'}</button>
    </form>
    {notice && <p className={notice.error ? 'error ingest-notice' : 'ingest-notice'} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
  </details>;
}
