import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Briefcase,
  Check,
  Folder,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {ActiveUpdate} from '../../shared/types';
import {
  SOURCE_TYPE_META,
  applyFeedbackScenario,
  fetchFeedbackStatus,
  rollbackFeedbackScenario,
  scenarios,
  type CatalogResponse,
  type SourceType,
} from './api';
import {
  AnimatedCollapsible,
  MorphingModal,
  MotionSelect,
  NumberTicker,
  RefreshButton,
  StatefulButton,
  StatusBar,
  StatusIcon,
  StatusTag,
  useMotionSafe,
  type MotionSelectOption,
  type StatusBarItem,
  type StatusTagTone,
  type ToastItem,
} from './components/motion';
import './modules.css';

export interface SyncWorkersViewProps {
  accountId?: string;
  catalog: CatalogResponse | null;
  onOpenIngest: (opts?: {categoryId?: string; projectId?: string}) => void;
  onRefreshCatalog?: () => Promise<void> | void;
  onAskQuestion?: (question: string) => void;
  onNotify?: (toast: Omit<ToastItem, 'id'>) => void;
}

type SyncFrequency = 'realtime' | 'every_15m' | 'hourly' | 'daily';
type DefaultPolicy = 'active' | 'pending_confirmation';

interface SyncWorkerItem {
  id: string;
  sourceType: SourceType;
  name: string;
  channelShort: string;
  endpoint: string;
  categoryId: string;
  projectId: string;
  frequency: SyncFrequency;
  policy: DefaultPolicy;
  enabled: boolean;
  totalSynced: number;
  todayDelta: number;
  pendingCount: number;
  lastSyncedAt: string;
  history: StatusBarItem[];
}

interface SyncLogItem {
  id: string;
  time: string;
  sourceType: SourceType;
  workerName: string;
  targetPath: string;
  summary: string;
  policy: DefaultPolicy;
  statusLabel?: string;
  statusTone?: StatusTagTone;
  fresh?: boolean;
}

interface EvolutionSourceSpec {
  id: 'CL01' | 'CL02' | 'CL03';
  sourceLabel: '权威公告' | '正式公告' | '正式通知';
  sourceType: SourceType;
  projectId: string;
  projectName: string;
  title: string;
  summary: string;
  question: string;
}

const EVOLUTION_SOURCES: EvolutionSourceSpec[] = [
  {
    id: 'CL01',
    sourceLabel: '权威公告',
    sourceType: 'product_doc',
    projectId: 'ocean_ad',
    projectName: '巨量广告',
    title: '线索代投调价红线调整公告',
    summary: '每日 2 次 → 每日 1 次且幅度 ≤ 15%，自动归档旧版周会纪要',
    question: scenarios[0].question,
  },
  {
    id: 'CL02',
    sourceLabel: '正式公告',
    sourceType: 'project_plan',
    projectId: 'qianchuan',
    projectName: '巨量千川',
    title: '全域放量门槛与 ROI 红线正式确认公告',
    summary: '驳回 5 倍传言，新增 4,200 元预警线，自动核销未确认群聊线索',
    question: scenarios[1].question,
  },
  {
    id: 'CL03',
    sourceLabel: '正式通知',
    sourceType: 'product_doc',
    projectId: 'local_ads',
    projectName: '巨量本地推',
    title: '异常拒赔复核工单时效调整通知',
    summary: '内部复核时效由 7 自然日缩短为 5 自然日，自动归档旧版口径',
    question: scenarios[2].question,
  },
];

const SOURCE_ICON: Record<SourceType, typeof BookOpen> = {
  product_doc: BookOpen,
  project_plan: Briefcase,
  meeting_minutes: Users,
  group_chat: MessageSquare,
  case_study: Archive,
};

const FREQ_LABEL: Record<SyncFrequency, string> = {
  realtime: '实时监听',
  every_15m: '每 15 分钟',
  hourly: '每小时增量',
  daily: '每日定时',
};

const SAMPLE_TITLES: Record<SourceType, string[]> = {
  product_doc: [
    '《平台投放规则中心：新建计划冷启保护期说明》增量更新 2 处条款',
    '《官方赔付标准与申诉材料清单》同步 1 篇正式版本',
    '《预算平滑分配与出价上限规范》更新表格字段',
  ],
  project_plan: [
    '《618 大促投放专项执行方案》同步第 3 版策略章节',
    '《行业大客户起量护航方案》新增素材审核清单',
    '《季度投放返点与激励政策手册》更新执行口径',
  ],
  meeting_minutes: [
    '《周一投放策略同步会》沉淀 3 条未确认线索',
    '《跨团队拒赔复核评审纪要》抽取 2 项时效约定',
    '《千川全域放量双周例会》同步 1 条 ROI 预警线讨论',
  ],
  group_chat: [
    '【业务答疑群】捕获「大促期首投调价频次临时调整」讨论片段',
    '【运营协同群】抽取「新店拒赔材料补充口径」答疑记录',
    '【千川策略群】识别「冷启消耗门槛例外审批」临时口径',
  ],
  case_study: [
    '《异常拒赔申诉成功复盘 #2026-041》归档为标准案例',
    '《美妆直播间全域起量翻倍实操复盘》切分 5 个经验片段',
    '《本地推餐饮连锁赔付争议处理记录》沉淀至案例库',
  ],
};

function nowTimeStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function buildSeedHistory(
  times: string[],
  deltas: number[],
  policy: DefaultPolicy,
  warnIdx?: number,
): StatusBarItem[] {
  return times.map((time, idx) => {
    const delta = deltas[idx] ?? 0;
    const isWarn = warnIdx === idx;
    const status: StatusBarItem['status'] = isWarn
      ? 'warn'
      : policy === 'pending_confirmation' && delta > 0
        ? 'pending'
        : 'ok';
    const detail = isWarn
      ? '拉取重试 1 次后成功'
      : delta === 0
        ? '无新增变更'
        : policy === 'pending_confirmation'
          ? `+${delta} 条未确认线索`
          : `+${delta} 篇已生效`;
    return {status, label: time, detail};
  });
}

function buildInitialWorkers(catalog: CatalogResponse | null): SyncWorkerItem[] {
  const cats = catalog?.categories ?? [];
  const resolveBinding = (preferProj: string, fallbackIdx: number) => {
    for (const c of cats) {
      const p = c.projects.find(item => item.project_id === preferProj);
      if (p) return {categoryId: c.category_id, projectId: p.project_id};
    }
    const flat = cats.flatMap(c =>
      c.projects.map(p => ({categoryId: c.category_id, projectId: p.project_id})),
    );
    if (flat.length > 0) return flat[fallbackIdx % flat.length];
    return {categoryId: '', projectId: preferProj};
  };

  const b0 = resolveBinding('ocean_ad', 0);
  const b1 = resolveBinding('qianchuan', 1);
  const b2 = resolveBinding('local_ads', 2);
  const b3 = resolveBinding('ocean_ad', 0);
  const b4 = resolveBinding('local_ads', 2);

  const slots15m = [
    '11:30', '11:45', '12:00', '12:15', '12:30', '12:45',
    '13:00', '13:15', '13:30', '13:45', '14:00', '14:15',
  ];
  const slots1h = [
    '03:00', '04:00', '05:00', '06:00', '07:00', '08:00',
    '09:00', '10:00', '11:00', '12:00', '13:00', '14:00',
  ];
  const slotsRt = [
    '13:20', '13:28', '13:35', '13:42', '13:50', '13:56',
    '14:01', '14:06', '14:11', '14:16', '14:19', '14:22',
  ];
  const slotsDaily = [
    '前11日', '前10日', '前9日', '前8日', '前7日', '前6日',
    '前5日', '前4日', '前3日', '前2日', '昨日', '今日',
  ];

  return [
    {
      id: 'wk_product_doc',
      sourceType: 'product_doc',
      name: '产品文档同步通道',
      channelShort: '飞书云文档',
      endpoint: 'feishu://wiki/official-ad-rules',
      categoryId: b0.categoryId,
      projectId: b0.projectId,
      frequency: 'every_15m',
      policy: 'active',
      enabled: true,
      totalSynced: 48,
      todayDelta: 3,
      pendingCount: 0,
      lastSyncedAt: '14:15:02',
      history: buildSeedHistory(slots15m, [0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1], 'active'),
    },
    {
      id: 'wk_project_plan',
      sourceType: 'project_plan',
      name: '项目方案同步通道',
      channelShort: '项目文档空间',
      endpoint: 'space://projects/qianchuan-plans',
      categoryId: b1.categoryId,
      projectId: b1.projectId,
      frequency: 'hourly',
      policy: 'active',
      enabled: true,
      totalSynced: 31,
      todayDelta: 2,
      pendingCount: 0,
      lastSyncedAt: '14:00:11',
      history: buildSeedHistory(slots1h, [0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1], 'active'),
    },
    {
      id: 'wk_meeting_minutes',
      sourceType: 'meeting_minutes',
      name: '会议记录同步通道',
      channelShort: '飞书妙记',
      endpoint: 'minutes://weekly-policy-sync',
      categoryId: b2.categoryId,
      projectId: b2.projectId,
      frequency: 'daily',
      policy: 'pending_confirmation',
      enabled: true,
      totalSynced: 26,
      todayDelta: 2,
      pendingCount: 2,
      lastSyncedAt: '12:30:45',
      history: buildSeedHistory(slotsDaily, [1, 0, 2, 1, 0, 0, 1, 2, 0, 1, 1, 2], 'pending_confirmation', 6),
    },
    {
      id: 'wk_group_chat',
      sourceType: 'group_chat',
      name: '群聊讨论监听通道',
      channelShort: '业务答疑群',
      endpoint: 'im-bot://ops-qa-group-watch',
      categoryId: b3.categoryId,
      projectId: b3.projectId,
      frequency: 'realtime',
      policy: 'pending_confirmation',
      enabled: true,
      totalSynced: 64,
      todayDelta: 5,
      pendingCount: 3,
      lastSyncedAt: '14:22:18',
      history: buildSeedHistory(slotsRt, [0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1], 'pending_confirmation'),
    },
    {
      id: 'wk_case_study',
      sourceType: 'case_study',
      name: '历史案例同步通道',
      channelShort: '复盘工单库',
      endpoint: 'ticket://postmortem-cases',
      categoryId: b4.categoryId,
      projectId: b4.projectId,
      frequency: 'daily',
      policy: 'active',
      enabled: true,
      totalSynced: 19,
      todayDelta: 1,
      pendingCount: 0,
      lastSyncedAt: '09:00:08',
      history: buildSeedHistory(slotsDaily, [1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 1], 'active'),
    },
  ];
}

const INITIAL_LOGS: SyncLogItem[] = [
  {
    id: 'log_init_1',
    time: '14:22:18',
    sourceType: 'group_chat',
    workerName: '群聊讨论监听通道',
    targetPath: '巨量引擎投放 / 巨量广告',
    summary: '【业务答疑群】识别到 1 条大促期调价口径变更讨论，已标记为未确认线索',
    policy: 'pending_confirmation',
  },
  {
    id: 'log_init_2',
    time: '14:15:02',
    sourceType: 'product_doc',
    workerName: '产品文档同步通道',
    targetPath: '巨量引擎投放 / 巨量广告',
    summary: '同步官方帮助中心 2 处赔付条款修订，已更新语义索引并自动生效',
    policy: 'active',
  },
  {
    id: 'log_init_3',
    time: '14:00:11',
    sourceType: 'project_plan',
    workerName: '项目方案同步通道',
    targetPath: '巨量引擎投放 / 巨量千川',
    summary: '拉取《全域放量冷启执行手册》最新修订，生成 4 个知识片段',
    policy: 'active',
  },
];

export function SyncWorkersView({
  accountId,
  catalog,
  onOpenIngest,
  onRefreshCatalog,
  onAskQuestion,
  onNotify,
}: SyncWorkersViewProps) {
  const {reduced, springPress, easeOut} = useMotionSafe();
  const categories = catalog?.categories ?? [];

  const [workers, setWorkers] = useState<SyncWorkerItem[]>(() => buildInitialWorkers(catalog));
  const [runningStage, setRunningStage] = useState<Record<string, number>>({});
  const [justDoneMap, setJustDoneMap] = useState<Record<string, boolean>>({});
  const [logs, setLogs] = useState<SyncLogItem[]>(INITIAL_LOGS);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncAllDone, setSyncAllDone] = useState(false);

  // 权威信息源自动演进状态（同步后端 /api/feedback/status）
  const [activeUpdates, setActiveUpdates] = useState<ActiveUpdate[]>([]);
  const [evoReady, setEvoReady] = useState(false);
  const [evoError, setEvoError] = useState('');
  const [busyEvoId, setBusyEvoId] = useState<string | null>(null);

  // MorphingModal 3 步新增同步任务状态
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [wizCatId, setWizCatId] = useState('');
  const [wizProjId, setWizProjId] = useState('');
  const [wizSourceType, setWizSourceType] = useState<SourceType>('product_doc');
  const [wizName, setWizName] = useState('');
  const [wizEndpoint, setWizEndpoint] = useState('');
  const [wizFreq, setWizFreq] = useState<SyncFrequency>('every_15m');
  const [wizPolicy, setWizPolicy] = useState<DefaultPolicy>('active');

  const sampleCursorRef = useRef(0);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    if (categories.length === 0) return;
    setWorkers(prev =>
      prev.map(w => {
        const catExists = categories.some(c => c.category_id === w.categoryId);
        if (catExists) {
          const cat = categories.find(c => c.category_id === w.categoryId)!;
          if (cat.projects.some(p => p.project_id === w.projectId)) return w;
          return {...w, projectId: cat.projects[0]?.project_id ?? ''};
        }
        const matchedCat = categories.find(c => c.projects.some(p => p.project_id === w.projectId));
        if (matchedCat) return {...w, categoryId: matchedCat.category_id};
        const firstCat = categories[0];
        return {
          ...w,
          categoryId: firstCat.category_id,
          projectId: firstCat.projects[0]?.project_id ?? '',
        };
      }),
    );
  }, [categories]);

  const loadEvolutionStatus = useCallback(async () => {
    setEvoError('');
    try {
      const data = await fetchFeedbackStatus();
      setActiveUpdates(data.active_updates ?? []);
      setEvoReady(true);
    } catch (err) {
      setEvoError(err instanceof Error ? err.message : '读取权威信息源演进状态失败，请重试。');
    }
  }, []);

  useEffect(() => {
    void loadEvolutionStatus();
  }, [loadEvolutionStatus]);

  useEffect(() => {
    return () => {
      timersRef.current.forEach(t => window.clearTimeout(t));
    };
  }, []);

  const categoryOptions = useMemo<MotionSelectOption[]>(
    () =>
      categories.map(c => ({
        value: c.category_id,
        label: c.name,
      })),
    [categories],
  );

  const getPathLabel = (catId: string, projId: string) => {
    const cat = categories.find(c => c.category_id === catId);
    const proj = cat?.projects.find(p => p.project_id === projId);
    if (cat && proj) return `${cat.name} / ${proj.name}`;
    if (cat) return cat.name;
    return projId || '未指定项目';
  };

  const kpis = useMemo(() => {
    const activeCount = workers.filter(w => w.enabled).length;
    const todayTotal = workers.reduce((s, w) => s + w.todayDelta, 0);
    return {activeCount, total: workers.length, todayTotal};
  }, [workers]);

  // 实时读取知识库目录中真实 pending_confirmation 条数
  const pendingClueCount = useMemo(
    () => (catalog?.documents ?? []).filter(doc => doc.status === 'pending_confirmation').length,
    [catalog],
  );

  const appliedEvoCount = useMemo(
    () => EVOLUTION_SOURCES.filter(item => activeUpdates.some(u => u.scenario_id === item.id)).length,
    [activeUpdates],
  );

  function resolveEvolutionTargetPath(projectId: string, fallbackProjectName: string): string {
    const cat = categories.find(c => c.projects.some(p => p.project_id === projectId));
    const proj = cat?.projects.find(p => p.project_id === projectId);
    if (cat && proj) return `${cat.name} / ${proj.name}`;
    return `巨量引擎投放 / ${fallbackProjectName}`;
  }

  async function handleApplyEvolution(item: EvolutionSourceSpec) {
    if (busyEvoId || !evoReady) return;
    setBusyEvoId(item.id);
    setEvoError('');
    try {
      await applyFeedbackScenario(item.id, accountId || 'finance_admin');
      const nextStatus = await fetchFeedbackStatus();
      setActiveUpdates(nextStatus.active_updates ?? []);
      await onRefreshCatalog?.();

      const ts = nowTimeStr();
      const targetPath = resolveEvolutionTargetPath(item.projectId, item.projectName);
      setLogs(prev => [
        {
          id: `log_evo_apply_${item.id}_${Date.now()}`,
          time: ts,
          sourceType: item.sourceType,
          workerName: '权威信息源自动演进',
          targetPath,
          summary: `捕获《${item.title}》：${item.summary}`,
          policy: 'active',
          statusLabel: '已自动生效',
          statusTone: 'success',
          fresh: true,
        },
        ...prev.map(l => ({...l, fresh: false})).slice(0, 14),
      ]);

      onNotify?.({
        tone: 'success',
        title: `已捕获权威源：${item.title}`,
        description: item.summary,
        action: onAskQuestion
          ? {
              label: '去问答验证 →',
              onClick: () => onAskQuestion(item.question),
            }
          : undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '捕获最新权威源失败，请稍后重试。';
      setEvoError(msg);
      onNotify?.({tone: 'error', title: '权威源同步失败', description: msg});
    } finally {
      setBusyEvoId(null);
    }
  }

  async function handleRollbackEvolution(item: EvolutionSourceSpec, activeUpdate: ActiveUpdate) {
    if (busyEvoId || !evoReady) return;
    setBusyEvoId(item.id);
    setEvoError('');
    try {
      await rollbackFeedbackScenario(activeUpdate.version_tag, accountId || 'finance_admin');
      const nextStatus = await fetchFeedbackStatus();
      setActiveUpdates(nextStatus.active_updates ?? []);
      await onRefreshCatalog?.();

      const ts = nowTimeStr();
      const targetPath = resolveEvolutionTargetPath(item.projectId, item.projectName);
      setLogs(prev => [
        {
          id: `log_evo_rb_${item.id}_${Date.now()}`,
          time: ts,
          sourceType: item.sourceType,
          workerName: '权威信息源自动演进',
          targetPath,
          summary: `已回退《${item.title}》，恢复更新前口径与关联线索状态`,
          policy: 'active',
          statusLabel: '已异常回退',
          statusTone: 'info',
          fresh: true,
        },
        ...prev.map(l => ({...l, fresh: false})).slice(0, 14),
      ]);

      onNotify?.({
        tone: 'info',
        title: `已回退：${item.title}`,
        description: '已恢复旧版生效口径与关联未确认线索',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '异常回退失败，请稍后重试。';
      setEvoError(msg);
      onNotify?.({tone: 'error', title: '异常回退失败', description: msg});
    } finally {
      setBusyEvoId(null);
    }
  }

  function runSingleSync(worker: SyncWorkerItem, silentToast = false): Promise<void> {
    if (runningStage[worker.id]) return Promise.resolve();
    return new Promise(resolve => {
      setJustDoneMap(prev => ({...prev, [worker.id]: false}));
      setRunningStage(prev => ({...prev, [worker.id]: 1}));
      const t1 = window.setTimeout(() => setRunningStage(prev => ({...prev, [worker.id]: 2})), 420);
      const t2 = window.setTimeout(() => setRunningStage(prev => ({...prev, [worker.id]: 3})), 900);
      const t3 = window.setTimeout(() => setRunningStage(prev => ({...prev, [worker.id]: 4})), 1400);
      const t4 = window.setTimeout(() => {
        const delta = worker.sourceType === 'group_chat' ? 2 : 1;
        const ts = nowTimeStr();
        const shortTime = ts.slice(0, 5);
        const pool = SAMPLE_TITLES[worker.sourceType];
        const summary = pool[sampleCursorRef.current % pool.length];
        sampleCursorRef.current += 1;

        const nextBar: StatusBarItem = {
          status: worker.policy === 'pending_confirmation' ? 'pending' : 'ok',
          label: shortTime,
          detail:
            worker.policy === 'pending_confirmation'
              ? `+${delta} 条未确认线索`
              : `+${delta} 篇已生效`,
        };

        setWorkers(prev =>
          prev.map(item =>
            item.id === worker.id
              ? {
                  ...item,
                  totalSynced: item.totalSynced + delta,
                  todayDelta: item.todayDelta + delta,
                  pendingCount:
                    item.policy === 'pending_confirmation'
                      ? item.pendingCount + delta
                      : item.pendingCount,
                  lastSyncedAt: ts,
                  history: [...item.history.slice(-11), nextBar],
                }
              : item,
          ),
        );

        const targetPath = getPathLabel(worker.categoryId, worker.projectId);
        setLogs(prev => [
          {
            id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            time: ts,
            sourceType: worker.sourceType,
            workerName: worker.name,
            targetPath,
            summary,
            policy: worker.policy,
            fresh: true,
          },
          ...prev.map(l => ({...l, fresh: false})).slice(0, 14),
        ]);

        setRunningStage(prev => {
          const next = {...prev};
          delete next[worker.id];
          return next;
        });
        setJustDoneMap(prev => ({...prev, [worker.id]: true}));

        if (!silentToast) {
          onNotify?.({
            tone: 'success',
            title: `${worker.name}已完成同步`,
            description: `${targetPath} · 新增 ${delta} ${worker.policy === 'pending_confirmation' ? '条未确认线索' : '篇生效知识'}`,
          });
        }

        const tReset = window.setTimeout(() => {
          setJustDoneMap(prev => ({...prev, [worker.id]: false}));
        }, 2000);
        timersRef.current.push(tReset);
        resolve();
      }, 1900);
      timersRef.current.push(t1, t2, t3, t4);
    });
  }

  async function handleSyncAll() {
    if (syncingAll) return;
    setSyncingAll(true);
    setSyncAllDone(false);
    const enabledWorkers = workers.filter(w => w.enabled);
    await Promise.all(
      enabledWorkers.map(
        (w, i) =>
          new Promise<void>(resolve => {
            const delay = window.setTimeout(() => {
              void runSingleSync(w, true).then(resolve);
            }, i * 160);
            timersRef.current.push(delay);
          }),
      ),
    );
    setSyncingAll(false);
    setSyncAllDone(true);
    onNotify?.({
      tone: 'success',
      title: `已完成 ${enabledWorkers.length} 条通道全量增量同步`,
      description: '最新知识片段与健康状态已更新',
    });
    const tReset = window.setTimeout(() => setSyncAllDone(false), 2200);
    timersRef.current.push(tReset);
  }

  function handleBindingCategoryChange(workerId: string, nextCatId: string) {
    const cat = categories.find(c => c.category_id === nextCatId);
    const nextProjId = cat?.projects[0]?.project_id ?? '';
    setWorkers(prev =>
      prev.map(w => (w.id === workerId ? {...w, categoryId: nextCatId, projectId: nextProjId} : w)),
    );
    const targetName = getPathLabel(nextCatId, nextProjId);
    onNotify?.({
      tone: 'info',
      title: '已切换落库目标',
      description: `后续增量将自动归档至 ${targetName}`,
    });
  }

  function handleBindingProjectChange(workerId: string, nextProjId: string) {
    const target = workers.find(w => w.id === workerId);
    setWorkers(prev => prev.map(w => (w.id === workerId ? {...w, projectId: nextProjId} : w)));
    if (target) {
      onNotify?.({
        tone: 'info',
        title: '已更新目标项目',
        description: `后续增量将归档至 ${getPathLabel(target.categoryId, nextProjId)}`,
      });
    }
  }

  function handleToggleEnable(workerId: string) {
    const target = workers.find(w => w.id === workerId);
    setWorkers(prev => prev.map(w => (w.id === workerId ? {...w, enabled: !w.enabled} : w)));
    if (target) {
      onNotify?.({
        tone: 'info',
        title: target.enabled ? `已暂停「${target.name}」` : `已恢复「${target.name}」`,
      });
    }
  }

  function openNewTaskWizard() {
    const firstCat = categories[0];
    setWizardStep(1);
    setWizCatId(firstCat?.category_id ?? '');
    setWizProjId(firstCat?.projects[0]?.project_id ?? '');
    setWizSourceType('product_doc');
    setWizName('');
    setWizEndpoint('');
    setWizFreq('every_15m');
    setWizPolicy('active');
    setWizardOpen(true);
  }

  function handleCreateSyncTask() {
    const name = wizName.trim() || `${SOURCE_TYPE_META[wizSourceType].label}增量同步`;
    const created: SyncWorkerItem = {
      id: `wk_custom_${Date.now()}`,
      sourceType: wizSourceType,
      name,
      channelShort: wizEndpoint.trim() ? '自定义连接器' : SOURCE_TYPE_META[wizSourceType].label,
      endpoint: wizEndpoint.trim() || 'connector://workspace/default',
      categoryId: wizCatId,
      projectId: wizProjId,
      frequency: wizFreq,
      policy: wizPolicy,
      enabled: true,
      totalSynced: 0,
      todayDelta: 0,
      pendingCount: 0,
      lastSyncedAt: '刚刚创建',
      history: buildSeedHistory(
        ['-11', '-10', '-9', '-8', '-7', '-6', '-5', '-4', '-3', '-2', '-1', '就绪'],
        [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        wizPolicy,
      ),
    };
    setWorkers(prev => [created, ...prev]);
    setWizardOpen(false);
    onNotify?.({
      tone: 'success',
      title: `已创建同步任务「${name}」`,
      description: `绑定至 ${getPathLabel(wizCatId, wizProjId)}，正在执行首次同步…`,
    });
    const tStart = window.setTimeout(() => {
      void runSingleSync(created, true);
    }, 180);
    timersRef.current.push(tStart);
  }

  const selectedWizCat = categories.find(c => c.category_id === wizCatId);

  return (
    <div className="zx-page">
      {/* 顶部栏 */}
      <header className="zx-header">
        <div className="zx-header-left">
          <h1 className="zx-title">多源自动同步</h1>
        </div>

        <div className="zx-header-actions">
          <RefreshButton
            loading={syncingAll}
            done={syncAllDone}
            label="全部立即同步"
            doneLabel="全部已同步"
            onClick={() => void handleSyncAll()}
          />
          <button type="button" className="zx-btn zx-btn-primary" onClick={openNewTaskWizard}>
            <Plus size={15} />
            新增同步任务
          </button>
        </div>
      </header>

      {/* 紧凑概览条 */}
      <div className="zx-stat-strip">
        <div className="zx-stat-metrics">
          <span className="zx-stat-item">
            运行中{' '}
            <strong>
              <NumberTicker value={kpis.activeCount} /> / {kpis.total}
            </strong>
          </span>
          <span className="zx-stat-divider" aria-hidden="true" />
          <span className="zx-stat-item">
            今日增量{' '}
            <strong>
              <NumberTicker value={kpis.todayTotal} prefix="+" />
            </strong>
          </span>
          <span className="zx-stat-divider" aria-hidden="true" />
          <span className="zx-stat-item">
            未确认线索{' '}
            <strong>
              <NumberTicker value={pendingClueCount} />
            </strong>
          </span>
        </div>
      </div>

      {/* 高信息密度统一同步面板 */}
      <div className="zx-scroll-page">
        <div className="zx-content-wrap">
          <div className="zx-worker-panel" role="region" aria-label="多源同步通道列表">
            <div className="zx-worker-head" role="row">
              <span>同步通道与周期</span>
              <span>落库归属（大类 → 项目）</span>
              <span>近 12 次健康度</span>
              <span>沉淀统计</span>
              <span className="zx-worker-head-right">操作</span>
            </div>

            {workers.map(worker => {
              const Icon = SOURCE_ICON[worker.sourceType];
              const stage = runningStage[worker.id] ?? 0;
              const isRunning = stage > 0;
              const justDone = Boolean(justDoneMap[worker.id]);
              const boundCat = categories.find(c => c.category_id === worker.categoryId);
              const boundProjects = boundCat?.projects ?? [];
              const targetLabel = getPathLabel(worker.categoryId, worker.projectId);

              const projectOptions: MotionSelectOption[] = boundProjects.map(p => ({
                value: p.project_id,
                label: p.name,
              }));

              const statusIconState = isRunning
                ? 'loading'
                : worker.enabled
                  ? 'success'
                  : 'idle';

              const pipelineStages = [
                `定位 ${targetLabel}`,
                '拉取增量变更',
                '清洗与冲突检测',
                '写入知识台账',
              ];

              return (
                <article
                  key={worker.id}
                  className={`zx-worker-row ${isRunning ? 'is-running' : ''}`}
                >
                  <div className="zx-worker-main">
                    {/* 列 1：状态图标 + 两行通道信息 */}
                    <div className="zx-worker-id">
                      <StatusIcon
                        key={`${worker.id}-${justDone ? 'done' : statusIconState}`}
                        status={statusIconState}
                        size={17}
                      />
                      <div className="zx-worker-text">
                        <div className="zx-worker-title-line">
                          <Icon size={13} style={{color: 'var(--ink-muted, #71717a)', flexShrink: 0}} />
                          <span className="zx-worker-name">{worker.name}</span>
                        </div>
                        <div className="zx-worker-sub">
                          {worker.channelShort} · {FREQ_LABEL[worker.frequency]} ·{' '}
                          {worker.policy === 'active' ? '自动生效' : '先标未确认线索'}
                        </div>
                      </div>
                    </div>

                    {/* 列 2：落库归属（大类 → 项目） */}
                    <div className="zx-worker-binding">
                      <div className="zx-binding-selects">
                        <MotionSelect
                          size="sm"
                          className="zx-binding-select"
                          ariaLabel={`${worker.name}归属知识大类`}
                          value={worker.categoryId}
                          disabled={isRunning || categoryOptions.length === 0}
                          options={categoryOptions}
                          placeholder="选择大类"
                          onChange={val => handleBindingCategoryChange(worker.id, val)}
                        />
                        <ArrowRight
                          size={13}
                          style={{color: 'var(--ink-muted, #71717a)', flexShrink: 0}}
                        />
                        <MotionSelect
                          size="sm"
                          className="zx-binding-select"
                          ariaLabel={`${worker.name}归属具体项目`}
                          value={worker.projectId}
                          disabled={isRunning || projectOptions.length === 0}
                          options={projectOptions}
                          placeholder="选择项目"
                          onChange={val => handleBindingProjectChange(worker.id, val)}
                        />
                      </div>
                    </div>

                    {/* 列 3：近 12 次健康度 */}
                    <div className="zx-worker-monitor">
                      <StatusBar
                        items={worker.history}
                        ariaLabel={`${worker.name}近 12 次同步健康度`}
                      />
                    </div>

                    {/* 列 4：沉淀统计 */}
                    <div className="zx-worker-stats">
                      <div className="zx-worker-metrics-line">
                        <span>
                          已沉淀 <strong>{worker.totalSynced}</strong>
                        </span>
                        <span className="zx-worker-delta">+{worker.todayDelta}</span>
                      </div>
                      <div className="zx-worker-stats-sub">
                        最近 {worker.lastSyncedAt.slice(0, 5)}
                        {worker.pendingCount > 0 ? ` · ${worker.pendingCount} 未确认` : ''}
                      </div>
                    </div>

                    {/* 列 5：操作 */}
                    <div className="zx-worker-actions">
                      <RefreshButton
                        size="sm"
                        loading={isRunning}
                        done={justDone}
                        label="同步"
                        doneLabel="已同步"
                        disabled={!worker.enabled}
                        onClick={() => void runSingleSync(worker)}
                      />

                      <button
                        type="button"
                        className="zx-icon-btn"
                        title={worker.enabled ? '暂停自动同步' : '恢复自动同步'}
                        aria-label={worker.enabled ? '暂停自动同步' : '恢复自动同步'}
                        disabled={isRunning}
                        onClick={() => handleToggleEnable(worker.id)}
                      >
                        {worker.enabled ? <Pause size={14} /> : <Play size={14} />}
                      </button>

                      <button
                        type="button"
                        className="zx-btn zx-btn-ghost zx-btn-xs"
                        onClick={() =>
                          onOpenIngest({
                            categoryId: worker.categoryId || undefined,
                            projectId: worker.projectId || undefined,
                          })
                        }
                      >
                        <Upload size={13} />
                        补录
                      </button>
                    </div>
                  </div>

                  {/* 4 阶段实时同步流水线 */}
                  <AnimatedCollapsible open={isRunning}>
                    <div className="zx-pipeline" role="status" aria-live="polite">
                      {pipelineStages.map((label, idx) => {
                        const sNum = idx + 1;
                        const done = stage > sNum;
                        const active = stage === sNum;
                        return (
                          <div
                            key={label}
                            className={`zx-pipe-stage ${done ? 'is-done' : ''} ${active ? 'is-active' : ''}`}
                          >
                            <StatusIcon
                              status={done ? 'success' : active ? 'loading' : 'idle'}
                              size={15}
                            />
                            <span
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </AnimatedCollapsible>
                </article>
              );
            })}
          </div>

          {/* 权威信息源自动演进（连接后端真实规则版本演进接口） */}
          <section className="zx-evo-panel" aria-label="权威信息源自动演进">
            <div className="zx-evo-head">
              <div className="zx-evo-head-copy">
                <h2 className="zx-evo-title">权威信息源自动演进</h2>
                <p className="zx-evo-sub">
                  最新权威源到达时系统自动生效并归档旧版，异常时支持一键回退
                </p>
              </div>
              <span className="zx-count-chip zx-tabular">
                已生效 {appliedEvoCount} / {EVOLUTION_SOURCES.length}
              </span>
            </div>

            {evoError && (
              <div className="zx-evo-error-bar">
                <div className="zx-inline-alert zx-inline-alert-error" role="alert">
                  <span className="zx-alert-body">{evoError}</span>
                  <button
                    type="button"
                    className="zx-btn zx-btn-ghost zx-btn-xs"
                    onClick={() => void loadEvolutionStatus()}
                  >
                    重试
                  </button>
                </div>
              </div>
            )}

            <div className="zx-evo-list">
              {EVOLUTION_SOURCES.map(item => {
                const activeUpdate = activeUpdates.find(u => u.scenario_id === item.id);
                const isApplied = Boolean(activeUpdate);
                const isBusy = busyEvoId === item.id;
                return (
                  <article key={item.id} className="zx-evo-row">
                    <div className="zx-evo-main">
                      <div className="zx-evo-meta">
                        <span className="zx-meta-tag">{item.sourceLabel}</span>
                        <span className="zx-evo-proj">{item.projectName}</span>
                        <span className="zx-evo-doc-title">
                          {item.title.replace(`${item.projectName} · `, '')}
                        </span>
                      </div>
                      <div className="zx-evo-summary">{item.summary}</div>
                    </div>

                    <div className="zx-evo-status">
                      <StatusTag
                        label={!evoReady ? '同步中' : isApplied ? '已自动生效' : '待源同步'}
                        tone={isApplied ? 'success' : 'neutral'}
                        size="xs"
                      />
                    </div>

                    <div className="zx-evo-actions">
                      {!isApplied ? (
                        <StatefulButton
                          variant="dark"
                          size="sm"
                          state={isBusy ? 'loading' : 'idle'}
                          idleLabel="捕获最新源"
                          loadingLabel="同步演进中…"
                          disabled={!evoReady || Boolean(busyEvoId)}
                          onClick={() => void handleApplyEvolution(item)}
                        />
                      ) : (
                        <>
                          <button
                            type="button"
                            className="zx-btn zx-btn-secondary zx-btn-xs"
                            disabled={Boolean(busyEvoId)}
                            onClick={() => onAskQuestion?.(item.question)}
                          >
                            问答验证
                          </button>
                          <button
                            type="button"
                            className="zx-btn zx-btn-ghost zx-btn-xs"
                            disabled={!evoReady || Boolean(busyEvoId) || !activeUpdate}
                            onClick={() =>
                              activeUpdate && void handleRollbackEvolution(item, activeUpdate)
                            }
                          >
                            {isBusy ? (
                              <Loader2 size={12} className="zx-spin" />
                            ) : (
                              <RotateCcw size={12} />
                            )}
                            回退
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          {/* 实时同步动态日志流 */}
          <div>
            <div className="zx-section-head">
              <h2 className="zx-section-title">实时同步动态日志</h2>
              <span className="zx-hint zx-tabular">最近 {logs.length} 条记录</span>
            </div>
            <div className="zx-log-list">
              <AnimatePresence initial={false}>
                {logs.map(log => (
                  <motion.div
                    key={log.id}
                    layout={!reduced}
                    initial={reduced ? {opacity: 0} : {opacity: 0, y: -8}}
                    animate={{opacity: 1, y: 0}}
                    exit={{opacity: 0}}
                    transition={easeOut(0.2)}
                    className={`zx-log-row ${log.fresh ? 'is-fresh' : ''}`}
                  >
                    <span className="zx-hint zx-tabular">{log.time}</span>
                    <span className="zx-meta-tag">
                      {SOURCE_TYPE_META[log.sourceType].short}
                    </span>
                    <span
                      style={{
                        fontWeight: 500,
                        color: 'var(--ink-primary, #18181b)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={log.targetPath}
                    >
                      {log.targetPath}
                    </span>
                    <span style={{color: 'var(--ink-secondary, #444746)'}}>{log.summary}</span>
                    <StatusTag
                      label={
                        log.statusLabel ??
                        (log.policy === 'active' ? '已自动生效' : '未确认线索')
                      }
                      tone={log.statusTone ?? (log.policy === 'active' ? 'success' : 'warning')}
                      size="xs"
                    />
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </div>

      {/* MorphingModal：3 步高度变形新增同步任务向导 */}
      <MorphingModal
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        viewKey={wizardStep}
        maxWidth={600}
        ariaLabel="新增自动同步任务"
        className="zx-ingest-modal"
        header={
          <div className="zx-wiz-header-v5">
            <h2 className="zx-wiz-title-v5">
              {wizardStep === 1
                ? '新增同步任务 · 选择目标'
                : wizardStep === 2
                  ? '新增同步任务 · 配置数据源'
                  : '新增同步任务 · 频率与策略'}
            </h2>
            <div className="zx-wiz-header-right-v5">
              <div className="zx-wiz-steps-v5" aria-hidden="true">
                {[1, 2, 3].map(n => (
                  <span
                    key={n}
                    className={`zx-wiz-step-seg ${n <= wizardStep ? 'is-active' : ''}`}
                  />
                ))}
              </div>
              <span className="zx-wiz-step-count-v5 zx-tabular">{wizardStep}/3</span>
              <button
                type="button"
                className="zx-icon-btn"
                aria-label="关闭弹窗"
                onClick={() => setWizardOpen(false)}
              >
                <X size={17} />
              </button>
            </div>
          </div>
        }
        footer={
          <div className="zx-mmodal-foot">
            {wizardStep === 1 ? (
              <button
                type="button"
                className="zx-btn zx-btn-ghost"
                onClick={() => setWizardOpen(false)}
              >
                取消
              </button>
            ) : (
              <button
                type="button"
                className="zx-btn zx-btn-ghost"
                onClick={() => setWizardStep(prev => (prev === 3 ? 2 : 1))}
              >
                <ArrowLeft size={15} />
                上一步
              </button>
            )}

            <div className="zx-mmodal-foot-right">
              {wizardStep < 3 ? (
                <button
                  type="button"
                  className="zx-btn zx-btn-primary"
                  disabled={wizardStep === 1 && (!wizCatId || !wizProjId)}
                  onClick={() => setWizardStep(prev => (prev === 1 ? 2 : 3))}
                >
                  下一步
                  <ArrowRight size={15} />
                </button>
              ) : (
                <button
                  type="button"
                  className="zx-btn zx-btn-primary"
                  onClick={handleCreateSyncTask}
                >
                  创建并立即同步
                </button>
              )}
            </div>
          </div>
        }
      >
        <div className="zx-mmodal-stack">
          {wizardStep === 1 && (
            <>
              <div>
                <div className="zx-section-head">
                  <h3 className="zx-section-title">选择落库知识大类</h3>
                </div>
                <div className="zx-choice-grid">
                  {categories.map(cat => (
                    <motion.button
                      key={cat.category_id}
                      type="button"
                      whileTap={!reduced ? {scale: 0.985} : undefined}
                      transition={springPress}
                      className={`zx-tile-card ${wizCatId === cat.category_id ? 'is-selected' : ''}`}
                      onClick={() => {
                        setWizCatId(cat.category_id);
                        setWizProjId(cat.projects[0]?.project_id ?? '');
                      }}
                    >
                      <span
                        className="zx-choice-name"
                        style={{display: 'inline-flex', alignItems: 'center', gap: 7}}
                      >
                        <Folder size={15} />
                        {cat.name}
                      </span>
                      <span className="zx-choice-desc">{cat.projects.length} 个项目空间</span>
                    </motion.button>
                  ))}
                </div>
              </div>

              {selectedWizCat && (
                <div>
                  <div className="zx-section-head">
                    <h3 className="zx-section-title">
                      选择「{selectedWizCat.name}」下的目标项目
                    </h3>
                  </div>
                  <div className="zx-choice-grid">
                    {selectedWizCat.projects.map(proj => {
                      const selected = wizProjId === proj.project_id;
                      return (
                        <motion.button
                          key={proj.project_id}
                          type="button"
                          whileTap={!reduced ? {scale: 0.985} : undefined}
                          transition={springPress}
                          className={`zx-tile-card ${selected ? 'is-selected' : ''}`}
                          onClick={() => setWizProjId(proj.project_id)}
                        >
                          <div className="zx-tile-card-top">
                            <span
                              className="zx-choice-name zx-proj-card-title"
                              title={proj.name}
                            >
                              <span className="zx-proj-card-title-text">{proj.name}</span>
                            </span>
                            {selected && (
                              <span className="zx-tile-check" aria-hidden="true">
                                <Check size={11} strokeWidth={2.5} />
                              </span>
                            )}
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
                  </div>
                </div>
              )}
            </>
          )}

          {wizardStep === 2 && (
            <>
              <div className="zx-field">
                <label className="zx-label">信息源类型</label>
                <div className="zx-pill-group">
                  {(Object.keys(SOURCE_TYPE_META) as SourceType[]).map(key => {
                    const Icon = SOURCE_ICON[key];
                    return (
                      <motion.button
                        key={key}
                        type="button"
                        whileTap={!reduced ? {scale: 0.96} : undefined}
                        transition={springPress}
                        className={`zx-pill-option ${wizSourceType === key ? 'is-selected' : ''}`}
                        onClick={() => {
                          setWizSourceType(key);
                          setWizPolicy(
                            SOURCE_TYPE_META[key].defaultConfirmed
                              ? 'active'
                              : 'pending_confirmation',
                          );
                        }}
                      >
                        <Icon size={13} />
                        {SOURCE_TYPE_META[key].label}
                      </motion.button>
                    );
                  })}
                </div>
              </div>

              <div className="zx-field">
                <label className="zx-label" htmlFor="zx-wiz-name">
                  同步任务名称
                </label>
                <input
                  id="zx-wiz-name"
                  className="zx-input"
                  placeholder={`例如：${selectedWizCat?.name ?? '业务线'} · ${SOURCE_TYPE_META[wizSourceType].label}同步`}
                  value={wizName}
                  onChange={e => setWizName(e.target.value)}
                />
              </div>

              <div className="zx-field">
                <label className="zx-label" htmlFor="zx-wiz-endpoint">
                  数据源名称 / 知识空间链接
                </label>
                <input
                  id="zx-wiz-endpoint"
                  className="zx-input"
                  placeholder="例如：https://feishu.cn/wiki/space-ad-ops 或 群聊「大促投放答疑群」"
                  value={wizEndpoint}
                  onChange={e => setWizEndpoint(e.target.value)}
                />
              </div>
            </>
          )}

          {wizardStep === 3 && (
            <>
              <div>
                <div className="zx-section-head">
                  <h3 className="zx-section-title">同步频率</h3>
                </div>
                <div className="zx-choice-grid-3">
                  {(
                    [
                      ['realtime', '实时监听', '消息或文档变更秒级感知'],
                      ['every_15m', '每 15 分钟', '适合高频修订的规则库'],
                      ['daily', '每日定时', '每天固定时段批量汇总'],
                    ] as const
                  ).map(([key, label, desc]) => (
                    <motion.button
                      key={key}
                      type="button"
                      whileTap={!reduced ? {scale: 0.985} : undefined}
                      transition={springPress}
                      className={`zx-tile-card ${wizFreq === key ? 'is-selected' : ''}`}
                      onClick={() => setWizFreq(key)}
                    >
                      <span className="zx-choice-name">{label}</span>
                      <span className="zx-choice-desc">{desc}</span>
                    </motion.button>
                  ))}
                </div>
              </div>

              <div>
                <div className="zx-section-head">
                  <h3 className="zx-section-title">默认入库状态策略</h3>
                </div>
                <div className="zx-choice-grid">
                  <motion.button
                    type="button"
                    whileTap={!reduced ? {scale: 0.985} : undefined}
                    transition={springPress}
                    className={`zx-tile-card ${wizPolicy === 'active' ? 'is-selected' : ''}`}
                    onClick={() => setWizPolicy('active')}
                  >
                    <span className="zx-choice-name">同步后自动生效</span>
                    <span className="zx-choice-desc">适用于权威文档库与定稿方案，立即可检索。</span>
                  </motion.button>
                  <motion.button
                    type="button"
                    whileTap={!reduced ? {scale: 0.985} : undefined}
                    transition={springPress}
                    className={`zx-tile-card ${wizPolicy === 'pending_confirmation' ? 'is-selected' : ''}`}
                    onClick={() => setWizPolicy('pending_confirmation')}
                  >
                    <span className="zx-choice-name">标记为未确认线索</span>
                    <span className="zx-choice-desc">
                      适用于群聊与会议纪要，问答命中时自动提示风险，待权威源同步后自动核销。
                    </span>
                  </motion.button>
                </div>
              </div>

              <div className="zx-summary-bar">
                <span>
                  目标：<strong>{getPathLabel(wizCatId, wizProjId)}</strong>
                </span>
                <span>·</span>
                <span>
                  来源：<strong>{SOURCE_TYPE_META[wizSourceType].label}</strong>
                </span>
                <span>·</span>
                <span>
                  频率：<strong>{FREQ_LABEL[wizFreq]}</strong>
                </span>
                <span>·</span>
                <span>
                  策略：<strong>{wizPolicy === 'active' ? '自动生效' : '标未确认线索'}</strong>
                </span>
              </div>
            </>
          )}
        </div>
      </MorphingModal>
    </div>
  );
}
