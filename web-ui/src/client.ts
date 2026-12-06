import type {ChatResult, TraceEvent, UserRole} from '../../shared/types';

async function checked(response: Response) {
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const message = body.message ?? body.error?.message ?? body.detail ?? body.error;
    throw new Error(typeof message === 'string' ? message : `请求失败（HTTP ${response.status}）`);
  }
  return response;
}

export async function api<T>(path: string, data?: object): Promise<T> {
  const result = await fetch(
    '/api/' + path,
    data === undefined
      ? {cache: 'no-store'}
      : {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(data),
        },
  );
  return (await checked(result)).json();
}

// 发起知识问答并消费 SSE 实时轨迹与流式正文（支持 AbortSignal 随时中断）
export async function ask(
  query: string,
  role: UserRole | (string & {}),
  session: string,
  onTrace: (trace: TraceEvent) => void,
  onAnswerDelta?: (text: string, citations: ChatResult['citations']) => void,
  signal?: AbortSignal,
): Promise<ChatResult> {
  const response = await checked(
    await fetch('/api/chat', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Accept: 'text/event-stream'},
      body: JSON.stringify({query, user_role: role, session_id: session, stream: true}),
      signal,
    }),
  );
  if (!response.headers.get('content-type')?.includes('text/event-stream')) return response.json();
  if (!response.body) throw new Error('服务未返回事件流，请重试。');

  let buffer = '';
  let final: ChatResult | undefined;
  let citations: ChatResult['citations'] = [];

  function consume(block: string) {
    const lines = block.split(/\r?\n/);
    const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
    const data = lines
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n');
    if (!data) return;
    const payload = JSON.parse(data);
    if (event === 'trace') onTrace(payload);
    if (event === 'answer_start' && Array.isArray(payload.citations)) citations = payload.citations;
    if (event === 'answer_delta' && typeof payload.text === 'string') onAnswerDelta?.(payload.text, citations);
    if (event === 'final') final = payload;
    if (event === 'error') throw new Error(payload.message ?? '回答中断，请重试。');
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const handleAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', handleAbort, {once: true});
  try {
    for (;;) {
      if (signal?.aborted) throw new DOMException('已停止本次思考', 'AbortError');
      const {done, value} = await reader.read();
      if (signal?.aborted) throw new DOMException('已停止本次思考', 'AbortError');
      buffer += value ?? '';
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        consume(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
      }
      if (done) break;
    }
    if (buffer.trim()) consume(buffer);
  } finally {
    signal?.removeEventListener('abort', handleAbort);
    reader.releaseLock();
  }
  if (!final) throw new Error('连接已结束，尚未收到完整回答。');
  return final;
}

export const roles: Record<UserRole, string> = {
  general_ops: '通用运营',
  ocean_ad_ops: '巨量广告运营',
  qianchuan_ops: '千川运营',
  local_ads_ops: '本地推运营',
  finance_admin: '财务管理员',
};

export const projects: Record<string, string> = {
  global: '通用规则',
  ocean_ad: '巨量广告',
  qianchuan: '巨量千川',
  local_ads: '巨量本地推',
};

export const scenarios = [
  {
    id: 'CL01',
    name: '巨量广告调价规则',
    owner: 'ocean_ad_ops',
    question: '巨量广告新计划首投前三天，团队内部每天最多申请几次调价？单次调价幅度有什么限制？平台官方上限是多少？',
  },
  {
    id: 'CL02',
    name: '千川全域门槛与 ROI',
    owner: 'qianchuan_ops',
    question: '千川全域放量的消耗门槛和 ROI 修改红线是否已经确认？有哪些内部预警线？',
  },
  {
    id: 'CL03',
    name: '本地推拒赔复核时效',
    owner: 'local_ads_ops',
    question: '本地推代运营团队收到平台异常拒赔通知后，团队要求几个自然日内发起内部复核工单？',
  },
] as const;
