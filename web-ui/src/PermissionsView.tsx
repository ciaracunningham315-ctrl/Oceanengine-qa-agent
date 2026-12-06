import {useEffect, useMemo, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ClipboardCheck,
  Clock,
  Folder,
  Plus,
  Send,
  Shield,
  ShieldCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  createAccessRequest,
  createAccount,
  reviewAccessRequest,
  updateAccount,
  type AccessRequestRecord,
  type AccountRecord,
  type AclScopeInfo,
  type CatalogResponse,
} from './api';
import {
  MorphingModal,
  MotionCheckbox,
  MotionSelect,
  MotionTabs,
  StatefulButton,
  StatusTag,
  getAvatarTone,
  useMotionSafe,
  type MotionSelectOption,
  type StatusTagTone,
  type ToastItem,
} from './components/motion';
import './modules.css';

export interface PermissionsViewProps {
  accountId: string;
  accounts: AccountRecord[];
  aclScopes: AclScopeInfo[];
  catalog: CatalogResponse | null;
  requests: AccessRequestRecord[];
  initialTab?: 'accounts' | 'approvals';
  prefillRequest?: {categoryGroup?: string; projectId?: string; reason?: string} | null;
  onClearPrefill?: () => void;
  onRefreshAuth: () => Promise<void> | void;
  onSwitchAccount: (accountId: string) => void;
  onNotify?: (toast: Omit<ToastItem, 'id'>) => void;
}

type ApprovalFilter = 'pending_me' | 'processed' | 'mine';

const REASON_SAMPLES = [
  '本季度承接该业务线投放复盘与规则核对工作，需查阅项目内部规则与历史案例。',
  '大促期间需跨项目支援排期与异常赔付处理，申请临时访问项目内部知识库。',
];

const DURATION_OPTIONS: MotionSelectOption[] = [
  {value: '7', label: '7 天临时访问', description: '适合短期支援或临时核对'},
  {value: '30', label: '30 天项目协作', description: '适合阶段性跨项目合作'},
  {value: 'permanent', label: '长期有效', description: '适合常驻该业务线成员'},
];

function formatDateTime(raw?: string | null): string {
  if (!raw) return '—';
  return raw.replace('T', ' ').slice(0, 16);
}

function formatQueueTime(raw?: string | null): string {
  if (!raw) return '—';
  return raw.replace('T', ' ').slice(5, 16);
}

function requestStatusMeta(status: AccessRequestRecord['status']): {
  label: string;
  tone: StatusTagTone;
} {
  if (status === 'approved') return {label: '已同意', tone: 'success'};
  if (status === 'rejected') return {label: '已驳回', tone: 'danger'};
  return {label: '待审批', tone: 'warning'};
}

function durationText(days: number | null): string {
  if (days === null || days === undefined) return '长期有效';
  return `${days} 天`;
}

function scopeLevelLabel(level: AclScopeInfo['level']): string {
  if (level === 'public') return '公开域';
  if (level === 'admin') return '机密域';
  return '项目内部';
}

function cleanScopeLabel(label: string): string {
  return label.replace(/[（(][^）)]*[）)]/g, '').trim() || label;
}

function formatPrimaryScopeTitle(req: AccessRequestRecord): string {
  const rawLabels = req.requested_labels.length ? req.requested_labels : req.requested_acl;
  const cleaned = rawLabels.map(cleanScopeLabel);
  if (cleaned.length === 1) {
    const label = cleaned[0];
    if (/\s+内部$/.test(label)) {
      return `${label.replace(/\s+内部$/, '')} · 内部权限`;
    }
    if (req.project_name) {
      const proj = cleanScopeLabel(req.project_name);
      if (label.includes(proj)) return `${proj} · 内部权限`;
      return `${proj} · ${label}`;
    }
    return label;
  }
  return cleaned.join('、');
}

export function PermissionsView({
  accountId,
  accounts,
  aclScopes,
  catalog,
  requests,
  initialTab,
  prefillRequest,
  onClearPrefill,
  onRefreshAuth,
  onSwitchAccount,
  onNotify,
}: PermissionsViewProps) {
  const {reduced, springLayout, easeOut} = useMotionSafe();

  const currentAccount = useMemo(
    () => accounts.find(a => a.account_id === accountId),
    [accounts, accountId],
  );
  const isAdmin = Boolean(currentAccount?.is_admin);
  const categories = catalog?.categories ?? [];

  const [activeTab, setActiveTab] = useState<'approvals' | 'accounts'>(initialTab ?? 'approvals');
  const [approvalFilter, setApprovalFilter] = useState<ApprovalFilter>(
    isAdmin ? 'pending_me' : 'mine',
  );

  // 双栏选中态与审批操作态
  const [selectedReqId, setSelectedReqId] = useState<string | null>(null);
  const [commentByReq, setCommentByReq] = useState<Record<string, string>>({});
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [approvedIds, setApprovedIds] = useState<Record<string, boolean>>({});

  // 矩阵单元格保存态
  const [savingCell, setSavingCell] = useState<string | null>(null);

  // 发起权限申请（MorphingModal 2 步向导）
  const [applyOpen, setApplyOpen] = useState(false);
  const [applyStep, setApplyStep] = useState<1 | 2>(1);
  const [applyMode, setApplyMode] = useState<'project' | 'special'>('project');
  const [applyCatId, setApplyCatId] = useState('');
  const [applyProjId, setApplyProjId] = useState('');
  const [applySpecialKey, setApplySpecialKey] = useState('finance_admin');
  const [applyReason, setApplyReason] = useState('');
  const [applyDuration, setApplyDuration] = useState<number | null>(30);
  const [applySubmitting, setApplySubmitting] = useState(false);
  const [applyError, setApplyError] = useState('');

  // 新建账号弹窗
  const [acctOpen, setAcctOpen] = useState(false);
  const [acctName, setAcctName] = useState('');
  const [acctTitle, setAcctTitle] = useState('');
  const [acctDept, setAcctDept] = useState('');
  const [acctIsAdmin, setAcctIsAdmin] = useState(false);
  const [acctAcl, setAcctAcl] = useState<string[]>(['public', 'general_ops']);
  const [acctSubmitting, setAcctSubmitting] = useState(false);
  const [acctError, setAcctError] = useState('');

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setApprovalFilter(isAdmin ? 'pending_me' : 'mine');
  }, [isAdmin, accountId]);

  useEffect(() => {
    if (!prefillRequest) return;
    setActiveTab('approvals');
    setApplyStep(1);
    setApplyError('');
    setApplyDuration(30);
    setApplyReason(prefillRequest.reason ?? '');

    let catId = prefillRequest.categoryGroup ?? '';
    let projId = prefillRequest.projectId ?? '';

    if (projId && !catId) {
      const found = categories.find(c => c.projects.some(p => p.project_id === projId));
      if (found) catId = found.category_id;
    }
    if (!catId && categories.length > 0) {
      catId = categories[0].category_id;
    }
    if (catId && !projId) {
      const cat = categories.find(c => c.category_id === catId);
      projId = cat?.projects[0]?.project_id ?? '';
    }

    setApplyMode('project');
    setApplyCatId(catId);
    setApplyProjId(projId);
    setApplyOpen(true);
  }, [prefillRequest, categories]);

  const pendingCount = useMemo(
    () => requests.filter(r => r.status === 'pending').length,
    [requests],
  );
  const processedCount = useMemo(
    () => requests.filter(r => r.status !== 'pending').length,
    [requests],
  );
  const mineCount = useMemo(
    () => requests.filter(r => r.requester_id === accountId).length,
    [requests, accountId],
  );

  const visibleRequests = useMemo(() => {
    if (approvalFilter === 'pending_me') {
      return requests.filter(r => r.status === 'pending');
    }
    if (approvalFilter === 'processed') {
      return requests.filter(r => r.status !== 'pending');
    }
    return requests.filter(r => r.requester_id === accountId);
  }, [requests, approvalFilter, accountId]);

  const activeReq = useMemo(
    () => visibleRequests.find(r => r.request_id === selectedReqId) ?? visibleRequests[0] ?? null,
    [visibleRequests, selectedReqId],
  );

  useEffect(() => {
    if (visibleRequests.length === 0) {
      if (selectedReqId !== null) setSelectedReqId(null);
      return;
    }
    if (!visibleRequests.some(r => r.request_id === selectedReqId)) {
      setSelectedReqId(visibleRequests[0].request_id);
    }
  }, [visibleRequests, selectedReqId]);

  const specialScopes = useMemo(
    () => aclScopes.filter(s => s.level === 'admin'),
    [aclScopes],
  );

  const currentAclSet = useMemo(() => new Set(currentAccount?.acl ?? []), [currentAccount]);

  function resolveProjectAcl(projectId: string): {keys: string[]; label: string} {
    const scopeMatch = aclScopes.find(s => s.project_id === projectId);
    if (scopeMatch) return {keys: [scopeMatch.key], label: cleanScopeLabel(scopeMatch.label)};
    for (const c of categories) {
      const p = c.projects.find(item => item.project_id === projectId);
      if (p) {
        const internalKeys = p.default_acl.filter(k => k !== 'public' && k !== 'general_ops');
        return {
          keys: internalKeys.length ? internalKeys : [`${projectId}_internal`],
          label: `${p.name}内部权限`,
        };
      }
    }
    return {keys: [`${projectId}_internal`], label: '项目内部权限'};
  }

  const selectedApplyCat = categories.find(c => c.category_id === applyCatId);
  const selectedApplyProj = selectedApplyCat?.projects.find(p => p.project_id === applyProjId);

  const applyCatOptions = useMemo<MotionSelectOption[]>(
    () =>
      categories.map(cat => ({
        value: cat.category_id,
        label: cat.name,
        badge: `${cat.projects.length} 项目`,
      })),
    [categories],
  );

  const applyProjOptions = useMemo<MotionSelectOption[]>(() => {
    if (!selectedApplyCat) return [];
    return selectedApplyCat.projects.map(proj => {
      const resolved = resolveProjectAcl(proj.project_id);
      const owned = resolved.keys.every(k => currentAclSet.has(k));
      return {
        value: proj.project_id,
        label: proj.name,
        description: `负责人：${proj.owner} · ${resolved.label}`,
        badge: owned ? '已拥有' : undefined,
      };
    });
  }, [selectedApplyCat, currentAclSet, aclScopes]);

  const specialScopeOptions = useMemo<MotionSelectOption[]>(
    () =>
      specialScopes.map(scope => ({
        value: scope.key,
        label: cleanScopeLabel(scope.label),
        description: '查阅高敏感财务结算、机密规则及全局管理知识',
        badge: currentAclSet.has(scope.key) ? '已拥有' : undefined,
      })),
    [specialScopes, currentAclSet],
  );

  function openApplyModal() {
    setApplyStep(1);
    setApplyMode('project');
    const firstCat = categories[0];
    setApplyCatId(firstCat?.category_id ?? '');
    setApplyProjId(firstCat?.projects[0]?.project_id ?? '');
    setApplySpecialKey(specialScopes[0]?.key ?? 'finance_admin');
    setApplyReason('');
    setApplyDuration(30);
    setApplyError('');
    setApplyOpen(true);
  }

  function closeApplyModal() {
    if (applySubmitting) return;
    setApplyOpen(false);
    onClearPrefill?.();
  }

  async function handleSubmitAccessRequest() {
    if (!applyReason.trim()) {
      setApplyError('请简要填写申请该权限的业务事由。');
      return;
    }
    setApplySubmitting(true);
    setApplyError('');
    try {
      let requestedAcl: string[] = [];
      let catGroup: string | undefined;
      let projId: string | undefined;

      if (applyMode === 'project') {
        const resolved = resolveProjectAcl(applyProjId);
        requestedAcl = resolved.keys;
        catGroup = applyCatId || undefined;
        projId = applyProjId || undefined;
      } else {
        requestedAcl = [applySpecialKey];
      }

      const created = await createAccessRequest({
        requester_id: accountId,
        category_group: catGroup,
        project_id: projId,
        requested_acl: requestedAcl,
        reason: applyReason.trim(),
        duration_days: applyDuration,
      });
      await onRefreshAuth();
      setApplyOpen(false);
      onClearPrefill?.();
      setApprovalFilter(isAdmin ? 'pending_me' : 'mine');
      setSelectedReqId(created.request_id);
      onNotify?.({
        tone: 'success',
        title: '权限申请单已提交',
        description: '管理员审批同意后将自动下发对应知识访问权限',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '提交申请失败，请稍后重试。';
      setApplyError(msg);
      onNotify?.({tone: 'error', title: '提交申请失败', description: msg});
    } finally {
      setApplySubmitting(false);
    }
  }

  async function handleReview(req: AccessRequestRecord, decision: 'approved' | 'rejected') {
    setReviewingId(req.request_id);
    try {
      await reviewAccessRequest(req.request_id, {
        decision,
        reviewer_id: accountId,
        comment:
          commentByReq[req.request_id]?.trim() ||
          (decision === 'approved' ? '同意授权，已即时生效' : '暂不满足当前业务范围，驳回申请'),
      });
      if (decision === 'approved') {
        setApprovedIds(prev => ({...prev, [req.request_id]: true}));
        await new Promise(resolve => window.setTimeout(resolve, 420));
      }
      await onRefreshAuth();
      if (decision === 'approved') {
        onNotify?.({
          tone: 'success',
          title: `已同意「${req.requester_name}」的权限申请`,
          description: '对应知识访问权限已即时生效',
          action:
            req.requester_id !== accountId
              ? {
                  label: `切换至「${req.requester_name}」验证问答 →`,
                  onClick: () => onSwitchAccount(req.requester_id),
                }
              : undefined,
        });
      } else {
        onNotify?.({
          tone: 'info',
          title: `已驳回「${req.requester_name}」的权限申请`,
        });
      }
    } catch (err) {
      onNotify?.({
        tone: 'error',
        title: '审批操作失败',
        description: err instanceof Error ? err.message : '请重试',
      });
    } finally {
      setReviewingId(null);
      setApprovedIds(prev => {
        const next = {...prev};
        delete next[req.request_id];
        return next;
      });
    }
  }

  async function handleToggleAcl(target: AccountRecord, scope: AclScopeInfo) {
    if (!isAdmin) return;
    const cellKey = `${target.account_id}::${scope.key}`;
    if (savingCell) return;
    setSavingCell(cellKey);
    try {
      const has = target.acl.includes(scope.key);
      const nextAcl = has
        ? target.acl.filter(k => k !== scope.key)
        : Array.from(new Set([...target.acl, scope.key]));

      let nextWritable = [...(target.writable_projects ?? [])];
      if (scope.project_id) {
        if (has) {
          nextWritable = nextWritable.filter(id => id !== scope.project_id);
        } else if (!nextWritable.includes(scope.project_id)) {
          nextWritable.push(scope.project_id);
        }
      }

      await updateAccount(target.account_id, {
        acl: nextAcl,
        writable_projects: nextWritable,
        operator_role: accountId,
      });
      await onRefreshAuth();
      onNotify?.({
        tone: 'success',
        title: `已${has ? '回收' : '授予'}「${cleanScopeLabel(scope.label)}」`,
        description: `成员：${target.name}`,
      });
    } catch (err) {
      onNotify?.({
        tone: 'error',
        title: '保存权限失败',
        description: err instanceof Error ? err.message : '请重试',
      });
    } finally {
      setSavingCell(null);
    }
  }

  async function handleCreateAccount() {
    if (!acctName.trim() || !acctTitle.trim()) {
      setAcctError('请填写账号姓名与岗位名称。');
      return;
    }
    setAcctSubmitting(true);
    setAcctError('');
    try {
      const finalAcl = acctIsAdmin
        ? Array.from(new Set([...aclScopes.map(s => s.key), ...acctAcl]))
        : Array.from(new Set(['public', ...acctAcl]));

      const writableProjects = aclScopes
        .filter(s => s.project_id && finalAcl.includes(s.key))
        .map(s => s.project_id as string);

      const created = await createAccount({
        name: acctName.trim(),
        title: acctTitle.trim(),
        department: acctDept.trim() || '运营中心',
        is_admin: acctIsAdmin,
        acl: finalAcl,
        writable_projects: writableProjects,
        operator_role: accountId,
      });
      await onRefreshAuth();
      setAcctOpen(false);
      setAcctName('');
      setAcctTitle('');
      setAcctDept('');
      setAcctIsAdmin(false);
      setAcctAcl(['public', 'general_ops']);
      setActiveTab('accounts');
      onNotify?.({
        tone: 'success',
        title: `已新建账号「${created.name}」`,
        description: `${created.title} · ${created.department}`,
        action: {
          label: `切换至「${created.name}」→`,
          onClick: () => onSwitchAccount(created.account_id),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '创建账号失败，请重试。';
      setAcctError(msg);
      onNotify?.({tone: 'error', title: '创建账号失败', description: msg});
    } finally {
      setAcctSubmitting(false);
    }
  }

  const applySummaryTarget = useMemo(() => {
    if (applyMode === 'special') {
      const found = specialScopes.find(s => s.key === applySpecialKey);
      return found ? cleanScopeLabel(found.label) : '财务与机密权限';
    }
    if (selectedApplyCat && selectedApplyProj) {
      return `${selectedApplyCat.name} / ${selectedApplyProj.name}`;
    }
    return '未选择目标';
  }, [applyMode, applySpecialKey, specialScopes, selectedApplyCat, selectedApplyProj]);

  const durationSelectValue =
    applyDuration === null ? 'permanent' : String(applyDuration);

  return (
    <div className="zx-page">
      {/* 顶部工具栏 */}
      <header className="zx-header">
        <div className="zx-header-left">
          <h1 className="zx-title">权限与审批</h1>
          <MotionTabs
            layoutId="perm-main-tabs"
            variant="segment"
            ariaLabel="权限管理视图"
            value={activeTab}
            onChange={id => setActiveTab(id as 'approvals' | 'accounts')}
            items={[
              {
                id: 'approvals',
                label: '权限审批',
                icon: <ClipboardCheck size={14} />,
                badge: pendingCount > 0 ? pendingCount : undefined,
              },
              {
                id: 'accounts',
                label: '账号与权限矩阵',
                icon: <Shield size={14} />,
                badge: accounts.length,
              },
            ]}
          />
        </div>

        <div className="zx-header-actions">
          {isAdmin && (
            <button
              type="button"
              className="zx-btn zx-btn-secondary"
              onClick={() => {
                setAcctError('');
                setAcctOpen(true);
              }}
            >
              <UserPlus size={14} />
              新建账号
            </button>
          )}
          <button type="button" className="zx-btn zx-btn-primary" onClick={openApplyModal}>
            <Plus size={15} />
            发起权限申请
          </button>
        </div>
      </header>

      {/* Tab 1：企业级主从双栏审批工作台 */}
      {activeTab === 'approvals' ? (
        <div className="zx-perm-workspace">
          <div className="zx-perm-split">
            {/* 左栏：340px 审批队列 */}
            <aside className="zx-perm-queue-panel" aria-label="审批单队列">
              <div className="zx-perm-queue-head">
                <MotionTabs
                  className="zx-queue-tabs"
                  layoutId="perm-filter-tabs"
                  variant="segment"
                  size="sm"
                  ariaLabel="审批单视角筛选"
                  value={approvalFilter}
                  onChange={id => setApprovalFilter(id as ApprovalFilter)}
                  items={[
                    {id: 'pending_me', label: '待我审批', badge: pendingCount},
                    {id: 'processed', label: '已处理', badge: processedCount},
                    {id: 'mine', label: '我发起的', badge: mineCount},
                  ]}
                />
                <div className="zx-perm-queue-meta">
                  <span>
                    {approvalFilter === 'pending_me'
                      ? '待核准队列'
                      : approvalFilter === 'processed'
                        ? '已办结归档'
                        : '本人申请单'}
                  </span>
                  <span className="zx-tabular">共 {visibleRequests.length} 条</span>
                </div>
              </div>

              <div className="zx-perm-queue-list">
                {visibleRequests.length === 0 ? (
                  <div className="zx-queue-empty">
                    {approvalFilter === 'pending_me'
                      ? '当前暂无待审批的申请'
                      : approvalFilter === 'mine'
                        ? '您暂未发起权限申请'
                        : '暂无已处理的历史审批单'}
                  </div>
                ) : (
                  visibleRequests.map(req => {
                    const isSelected = activeReq?.request_id === req.request_id;
                    const meta = requestStatusMeta(req.status);
                    const reqAcc = accounts.find(a => a.account_id === req.requester_id);
                    const tone = getAvatarTone(
                      req.requester_id || req.requester_name,
                      Boolean(reqAcc?.is_admin),
                    );
                    return (
                      <button
                        key={req.request_id}
                        type="button"
                        className={`zx-queue-item ${isSelected ? 'is-selected' : ''}`}
                        onClick={() => setSelectedReqId(req.request_id)}
                      >
                        {isSelected && (
                          <motion.span
                            layoutId="perm-queue-anchor"
                            className="zx-queue-anchor"
                            transition={springLayout}
                            aria-hidden="true"
                          />
                        )}
                        <span
                          className="zx-avatar zx-avatar-sm"
                          style={{
                            background: tone.bg,
                            color: tone.fg,
                            borderColor: tone.border,
                          }}
                        >
                          {req.requester_name.slice(0, 1)}
                        </span>
                        <div className="zx-queue-item-body">
                          <div className="zx-queue-item-top">
                            <span className="zx-queue-item-title">
                              {formatPrimaryScopeTitle(req)}
                            </span>
                            <StatusTag label={meta.label} tone={meta.tone} size="xs" />
                          </div>
                          <div className="zx-queue-item-sub">
                            <span>
                              {req.requester_name} · {formatQueueTime(req.created_at)}
                            </span>
                            <span>{durationText(req.duration_days)}</span>
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              <div className="zx-perm-queue-foot">
                <span>当前：{currentAccount?.name ?? accountId}</span>
                <span>{isAdmin ? '管理员审批视角' : '成员申请视角'}</span>
              </div>
            </aside>

            {/* 右栏：审批详情与批复卷宗 */}
            <section className="zx-perm-dossier-panel" aria-label="审批详情卷宗">
              {!activeReq ? (
                <div className="zx-empty" style={{flex: 1}}>
                  <div className="zx-empty-icon">
                    <ClipboardCheck size={20} />
                  </div>
                  <div style={{fontSize: 14.5, fontWeight: 600, color: 'var(--ink-primary, #18181b)'}}>
                    {approvalFilter === 'pending_me'
                      ? '暂无待审批的权限申请单'
                      : approvalFilter === 'mine'
                        ? '您尚未发起过权限申请'
                        : '暂无已处理的历史审批单'}
                  </div>
                  <span className="zx-hint" style={{maxWidth: 380}}>
                    需要查阅跨项目内部知识或高敏规则时，可发起权限申请；管理员批准后权限将实时生效。
                  </span>
                  <div style={{display: 'flex', gap: 8, marginTop: 6}}>
                    {approvalFilter === 'pending_me' && processedCount > 0 && (
                      <button
                        type="button"
                        className="zx-btn zx-btn-secondary zx-btn-sm"
                        onClick={() => setApprovalFilter('processed')}
                      >
                        查看已处理（{processedCount}）
                      </button>
                    )}
                    <button
                      type="button"
                      className="zx-btn zx-btn-primary zx-btn-sm"
                      onClick={openApplyModal}
                    >
                      <Plus size={14} />
                      发起权限申请
                    </button>
                  </div>
                </div>
              ) : (
                (() => {
                  const isPending = activeReq.status === 'pending';
                  const isApproved = activeReq.status === 'approved';
                  const isRejected = activeReq.status === 'rejected';
                  const busy = reviewingId === activeReq.request_id;
                  const isSuccessFlash = Boolean(approvedIds[activeReq.request_id]);
                  const primaryScope = formatPrimaryScopeTitle(activeReq);
                  const statusMeta = requestStatusMeta(activeReq.status);
                  const targetPath =
                    activeReq.category_name && activeReq.project_name
                      ? `${activeReq.category_name} / ${cleanScopeLabel(activeReq.project_name)}`
                      : cleanScopeLabel(
                          activeReq.project_name || activeReq.category_name || '专项权限域',
                        );
                  const rawLabelsText = (
                    activeReq.requested_labels.length
                      ? activeReq.requested_labels
                      : activeReq.requested_acl
                  )
                    .map(cleanScopeLabel)
                    .join('、');
                  const shortNo = activeReq.request_id
                    .replace(/^req_(?:demo_)?/i, '')
                    .slice(-8)
                    .toUpperCase();
                  const reqAcc = accounts.find(a => a.account_id === activeReq.requester_id);
                  const avatarTone = getAvatarTone(
                    activeReq.requester_id || activeReq.requester_name,
                    Boolean(reqAcc?.is_admin),
                  );

                  return (
                    <>
                      <AnimatePresence mode="wait" initial={false}>
                        <motion.div
                          key={activeReq.request_id}
                          className="zx-dossier-scroll"
                          initial={reduced ? {opacity: 0} : {opacity: 0, y: 6}}
                          animate={{opacity: 1, y: 0}}
                          exit={reduced ? {opacity: 0} : {opacity: 0, y: -4}}
                          transition={easeOut(0.16)}
                        >
                          {/* 页头：权限标题 + StatusTag + 单号 */}
                          <header className="zx-dossier-head">
                            <div style={{minWidth: 0, flex: 1}}>
                              <div className="zx-dossier-title-row">
                                <h2 className="zx-dossier-title">{primaryScope}</h2>
                                <StatusTag
                                  label={statusMeta.label}
                                  tone={statusMeta.tone}
                                  size="sm"
                                />
                              </div>
                              <div className="zx-dossier-sub">
                                <span className="zx-dossier-no">#{shortNo}</span>
                                <span aria-hidden="true">·</span>
                                <span>申请范围：{rawLabelsText}</span>
                              </div>
                            </div>

                            {isApproved && activeReq.requester_id !== accountId && (
                              <button
                                type="button"
                                className="zx-btn zx-btn-secondary zx-btn-sm"
                                onClick={() => onSwitchAccount(activeReq.requester_id)}
                              >
                                切换至「{activeReq.requester_name}」验证问答
                                <ArrowRight size={13} />
                              </button>
                            )}
                          </header>

                          {/* 4 列结构化信息网格 */}
                          <div className="zx-dossier-meta-grid">
                            <div className="zx-kv">
                              <span className="zx-kv-label">申请人与部门</span>
                              <div style={{display: 'flex', alignItems: 'center', gap: 7, minWidth: 0}}>
                                <span
                                  className="zx-avatar zx-avatar-xs"
                                  style={{
                                    background: avatarTone.bg,
                                    color: avatarTone.fg,
                                    borderColor: avatarTone.border,
                                  }}
                                >
                                  {activeReq.requester_name.slice(0, 1)}
                                </span>
                                <span
                                  className="zx-kv-value"
                                  style={{overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}
                                  title={`${activeReq.requester_name} · ${activeReq.requester_department}`}
                                >
                                  {activeReq.requester_name} · {activeReq.requester_department}
                                </span>
                              </div>
                            </div>

                            <div className="zx-kv">
                              <span className="zx-kv-label">申请归属层级</span>
                              <span className="zx-kv-value">{targetPath}</span>
                            </div>

                            <div className="zx-kv">
                              <span className="zx-kv-label">权限有效期</span>
                              <span className="zx-kv-value">
                                {durationText(activeReq.duration_days)}
                              </span>
                            </div>

                            <div className="zx-kv">
                              <span className="zx-kv-label">提交时间</span>
                              <span className="zx-kv-value">
                                {formatDateTime(activeReq.created_at)}
                              </span>
                            </div>
                          </div>

                          {/* 业务申请事由引用区 */}
                          <div className="zx-dossier-section">
                            <span className="zx-dossier-section-label">业务申请事由</span>
                            <div className="zx-dossier-reason">{activeReq.reason}</div>
                          </div>

                          {/* 横向 3 节点审批流程轨道 */}
                          <div className="zx-dossier-section">
                            <span className="zx-dossier-section-label">审批流程</span>
                            <div className="zx-dossier-flow-box">
                              <div className="zx-flow-track" aria-label="审批流程节点">
                                <div className="zx-flow-node is-done">
                                  <span className="zx-flow-dot">
                                    <Check size={11} strokeWidth={2.6} />
                                  </span>
                                  <div style={{minWidth: 0}}>
                                    <div style={{fontSize: 12.5, fontWeight: 500}}>提交申请</div>
                                    <div className="zx-hint zx-tabular">
                                      {activeReq.requester_name} · {formatQueueTime(activeReq.created_at)}
                                    </div>
                                  </div>
                                  <span className="zx-flow-line" />
                                </div>

                                <div
                                  className={`zx-flow-node ${
                                    isPending
                                      ? 'is-current'
                                      : isApproved
                                        ? 'is-done'
                                        : 'is-rejected'
                                  }`}
                                >
                                  <span className="zx-flow-dot">
                                    {isApproved ? (
                                      <Check size={11} strokeWidth={2.6} />
                                    ) : isRejected ? (
                                      <X size={11} strokeWidth={2.6} />
                                    ) : (
                                      <Clock size={11} />
                                    )}
                                  </span>
                                  <div style={{minWidth: 0}}>
                                    <div style={{fontSize: 12.5, fontWeight: 500}}>管理员审批</div>
                                    <div className="zx-hint">
                                      {isPending
                                        ? '等待核准'
                                        : `${activeReq.reviewer_name ?? '管理员'} · ${formatQueueTime(
                                            activeReq.reviewed_at || activeReq.created_at,
                                          )}`}
                                    </div>
                                  </div>
                                  <span className="zx-flow-line" />
                                </div>

                                <div className={`zx-flow-node ${isApproved ? 'is-done' : ''}`}>
                                  <span className="zx-flow-dot">
                                    {isApproved ? <Check size={11} strokeWidth={2.6} /> : '3'}
                                  </span>
                                  <div style={{minWidth: 0}}>
                                    <div style={{fontSize: 12.5, fontWeight: 500}}>自动下发权限</div>
                                    <div className="zx-hint">
                                      {isApproved
                                        ? '已实时生效'
                                        : isRejected
                                          ? '流程终止'
                                          : '批准后即时生效'}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>

                          {/* 已处理批复结论 */}
                          {!isPending && (
                            <div className="zx-dossier-decision">
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                }}
                              >
                                <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
                                  <span className="zx-dossier-section-label">批复结论</span>
                                  <StatusTag
                                    label={statusMeta.label}
                                    tone={statusMeta.tone}
                                    size="xs"
                                  />
                                </div>
                                <span className="zx-hint zx-tabular">
                                  {activeReq.reviewer_name ?? '管理员'} ·{' '}
                                  {formatDateTime(activeReq.reviewed_at || activeReq.created_at)}
                                </span>
                              </div>
                              <div
                                style={{
                                  fontSize: 13,
                                  color: 'var(--ink-primary, #18181b)',
                                  lineHeight: 1.6,
                                }}
                              >
                                {activeReq.review_comment ||
                                  (isApproved
                                    ? '同意授权，已即时生效'
                                    : '暂不满足当前业务范围，驳回申请')}
                              </div>
                            </div>
                          )}
                        </motion.div>
                      </AnimatePresence>

                      {/* 底部固定批复操作栏 */}
                      {isPending && (
                        <footer className="zx-dossier-footer">
                          {isAdmin ? (
                            <>
                              <input
                                className="zx-input zx-dossier-comment-input"
                                placeholder="可选填写审批意见（同意默认「同意授权，已即时生效」）"
                                value={commentByReq[activeReq.request_id] ?? ''}
                                onChange={e =>
                                  setCommentByReq(prev => ({
                                    ...prev,
                                    [activeReq.request_id]: e.target.value,
                                  }))
                                }
                              />
                              <div className="zx-dossier-actions">
                                <button
                                  type="button"
                                  className="zx-btn zx-btn-secondary"
                                  disabled={busy}
                                  onClick={() => void handleReview(activeReq, 'rejected')}
                                >
                                  拒绝申请
                                </button>
                                <StatefulButton
                                  variant="dark"
                                  size="md"
                                  state={isSuccessFlash ? 'success' : busy ? 'loading' : 'idle'}
                                  idleLabel="批准并实时授权"
                                  loadingLabel="授权中…"
                                  successLabel="已实时授权"
                                  icon={<ShieldCheck size={15} />}
                                  onClick={() => void handleReview(activeReq, 'approved')}
                                />
                              </div>
                            </>
                          ) : (
                            <span className="zx-hint">
                              已提交至管理员审批队列，批准后权限将实时同步至问答与知识台账。
                            </span>
                          )}
                        </footer>
                      )}
                    </>
                  );
                })()
              )}
            </section>
          </div>
        </div>
      ) : (
        /* Tab 2：账号与权限矩阵 */
        <div className="zx-scroll-page">
          <div className="zx-content-wrap">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <span className="zx-hint">
                {isAdmin
                  ? '勾选矩阵单元格即可即时授权或回收知识范围。'
                  : '当前为只读预览视角；如需跨项目权限，请发起权限申请。'}
              </span>
              <span className="zx-hint zx-tabular">
                {accounts.length} 个成员账号 · {aclScopes.length} 项权限域
              </span>
            </div>

            <div className="zx-matrix-wrap">
              <table className="zx-matrix-table">
                <thead>
                  <tr>
                    <th>成员账号与岗位</th>
                    {aclScopes.map(scope => (
                      <th key={scope.key} title={scope.label}>
                        <div>{cleanScopeLabel(scope.label)}</div>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 400,
                            color: 'var(--ink-muted, #71717a)',
                            marginTop: 2,
                          }}
                        >
                          {scopeLevelLabel(scope.level)}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {accounts.map(acc => {
                    const isSelf = acc.account_id === accountId;
                    const tone = getAvatarTone(acc.account_id || acc.name, acc.is_admin);
                    return (
                      <tr key={acc.account_id}>
                        <td>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 10,
                            }}
                          >
                            <div style={{display: 'flex', alignItems: 'center', gap: 10, minWidth: 0}}>
                              <span
                                className="zx-avatar"
                                style={{
                                  background: tone.bg,
                                  color: tone.fg,
                                  borderColor: tone.border,
                                }}
                              >
                                {acc.name.slice(0, 1)}
                              </span>
                              <div style={{minWidth: 0}}>
                                <div style={{display: 'flex', alignItems: 'center', gap: 6}}>
                                  <strong style={{fontSize: 13}}>{acc.name}</strong>
                                  {acc.is_admin && (
                                    <StatusTag label="管理员" tone="neutral" size="xs" />
                                  )}
                                  {isSelf && <StatusTag label="当前" tone="info" size="xs" />}
                                </div>
                                <div className="zx-hint" style={{marginTop: 2}}>
                                  {acc.title} · {acc.department}
                                </div>
                              </div>
                            </div>

                            {!isSelf && (
                              <button
                                type="button"
                                className="zx-btn zx-btn-ghost zx-btn-xs"
                                onClick={() => onSwitchAccount(acc.account_id)}
                              >
                                切换
                              </button>
                            )}
                          </div>
                        </td>

                        {aclScopes.map(scope => {
                          const checked = acc.acl.includes(scope.key);
                          const cellKey = `${acc.account_id}::${scope.key}`;
                          const saving = savingCell === cellKey;
                          return (
                            <td key={scope.key}>
                              <MotionCheckbox
                                checked={checked}
                                loading={saving}
                                disabled={!isAdmin || Boolean(savingCell)}
                                ariaLabel={`${acc.name} - ${cleanScopeLabel(scope.label)}${checked ? '已授权' : '未授权'}`}
                                onChange={() => void handleToggleAcl(acc, scope)}
                              />
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MorphingModal：2 步发起权限申请向导 */}
      <MorphingModal
        open={applyOpen}
        onClose={closeApplyModal}
        viewKey={applyStep}
        maxWidth={580}
        ariaLabel="发起知识权限申请"
        className="zx-ingest-modal"
        header={
          <div className="zx-wiz-header-v5">
            <h2 className="zx-wiz-title-v5">
              {applyStep === 1 ? '发起权限申请 · 选择范围' : '发起权限申请 · 事由与期限'}
            </h2>
            <div className="zx-wiz-header-right-v5">
              <div className="zx-wiz-steps-v5" aria-hidden="true">
                {[1, 2].map(n => (
                  <span
                    key={n}
                    className={`zx-wiz-step-seg ${n <= applyStep ? 'is-active' : ''}`}
                  />
                ))}
              </div>
              <span className="zx-wiz-step-count-v5 zx-tabular">{applyStep}/2</span>
              <button
                type="button"
                className="zx-icon-btn"
                aria-label="关闭弹窗"
                disabled={applySubmitting}
                onClick={closeApplyModal}
              >
                <X size={17} />
              </button>
            </div>
          </div>
        }
        footer={
          <div className="zx-mmodal-foot">
            {applyStep === 1 ? (
              <button type="button" className="zx-btn zx-btn-ghost" onClick={closeApplyModal}>
                取消
              </button>
            ) : (
              <button
                type="button"
                className="zx-btn zx-btn-ghost"
                disabled={applySubmitting}
                onClick={() => {
                  setApplyError('');
                  setApplyStep(1);
                }}
              >
                <ArrowLeft size={15} />
                上一步
              </button>
            )}

            <div className="zx-mmodal-foot-right">
              {applyStep === 1 ? (
                <button
                  type="button"
                  className="zx-btn zx-btn-primary"
                  disabled={applyMode === 'project' ? !applyProjId : !applySpecialKey}
                  onClick={() => {
                    setApplyError('');
                    setApplyStep(2);
                  }}
                >
                  下一步：填写事由
                  <ArrowRight size={15} />
                </button>
              ) : (
                <StatefulButton
                  variant="dark"
                  state={applySubmitting ? 'loading' : 'idle'}
                  idleLabel="提交审批单"
                  loadingLabel="提交中…"
                  icon={<Send size={13} />}
                  disabled={!applyReason.trim()}
                  onClick={() => void handleSubmitAccessRequest()}
                />
              )}
            </div>
          </div>
        }
      >
        <div className="zx-mmodal-stack">
          {applyError && <div className="zx-inline-alert zx-inline-alert-error">{applyError}</div>}

          {applyStep === 1 ? (
            <>
              {specialScopes.length > 0 && (
                <div>
                  <MotionTabs
                    layoutId="perm-apply-mode"
                    variant="segment"
                    size="sm"
                    ariaLabel="权限申请方式"
                    value={applyMode}
                    onChange={id => setApplyMode(id as 'project' | 'special')}
                    items={[
                      {id: 'project', label: '按业务大类与项目', icon: <Folder size={13} />},
                      {id: 'special', label: '财务与机密专项域', icon: <Shield size={13} />},
                    ]}
                  />
                </div>
              )}

              {applyMode === 'project' ? (
                <>
                  <div className="zx-inline-row">
                    <div className="zx-field">
                      <label className="zx-label">所属知识大类</label>
                      <MotionSelect
                        ariaLabel="选择知识大类"
                        value={applyCatId}
                        options={applyCatOptions}
                        placeholder="请选择知识大类"
                        onChange={val => {
                          setApplyCatId(val);
                          const cat = categories.find(c => c.category_id === val);
                          setApplyProjId(cat?.projects[0]?.project_id ?? '');
                        }}
                      />
                    </div>

                    <div className="zx-field">
                      <label className="zx-label">目标项目空间</label>
                      <MotionSelect
                        ariaLabel="选择目标项目空间"
                        value={applyProjId}
                        options={applyProjOptions}
                        disabled={applyProjOptions.length === 0}
                        placeholder="请选择具体项目"
                        onChange={val => setApplyProjId(val)}
                      />
                    </div>
                  </div>

                  {selectedApplyProj && (
                    <motion.div
                      key={selectedApplyProj.project_id}
                      initial={reduced ? {opacity: 0} : {opacity: 0, y: 4}}
                      animate={{opacity: 1, y: 0}}
                      transition={easeOut(0.16)}
                      className="zx-summary-bar"
                      style={{justifyContent: 'space-between'}}
                    >
                      <span>
                        目标项目：
                        <strong>
                          {selectedApplyCat?.name} / {selectedApplyProj.name}
                        </strong>
                      </span>
                      <span>
                        负责人：<strong>{selectedApplyProj.owner}</strong>
                      </span>
                    </motion.div>
                  )}
                </>
              ) : (
                <div className="zx-field">
                  <label className="zx-label">专项权限域</label>
                  <MotionSelect
                    ariaLabel="选择专项权限域"
                    value={applySpecialKey}
                    options={specialScopeOptions}
                    placeholder="请选择专项权限域"
                    onChange={val => setApplySpecialKey(val)}
                  />
                </div>
              )}
            </>
          ) : (
            <>
              <div className="zx-field">
                <label className="zx-label">申请有效期</label>
                <MotionSelect
                  ariaLabel="选择申请有效期"
                  value={durationSelectValue}
                  options={DURATION_OPTIONS}
                  onChange={val => setApplyDuration(val === 'permanent' ? null : Number(val))}
                />
              </div>

              <div className="zx-field">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <label className="zx-label" htmlFor="zx-apply-reason">
                    业务事由
                  </label>
                  <div style={{display: 'flex', gap: 6}}>
                    {REASON_SAMPLES.map((sample, i) => (
                      <button
                        key={i}
                        type="button"
                        className="zx-sample-chip"
                        onClick={() => setApplyReason(sample)}
                      >
                        快捷填入 {i + 1}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  id="zx-apply-reason"
                  className="zx-textarea"
                  rows={4}
                  placeholder="说明当前业务背景及需要查阅该知识范围的原因，方便管理员快速审批…"
                  value={applyReason}
                  onChange={e => setApplyReason(e.target.value)}
                />
              </div>

              <div className="zx-summary-bar">
                <span>
                  申请人：<strong>{currentAccount?.name ?? accountId}</strong>
                </span>
                <span>·</span>
                <span>
                  范围：<strong>{applySummaryTarget}</strong>
                </span>
                <span>·</span>
                <span>
                  有效期：<strong>{durationText(applyDuration)}</strong>
                </span>
              </div>
            </>
          )}
        </div>
      </MorphingModal>

      {/* MorphingModal：新建成员账号（管理员） */}
      <MorphingModal
        open={acctOpen}
        onClose={() => {
          if (!acctSubmitting) setAcctOpen(false);
        }}
        viewKey="create-account"
        maxWidth={540}
        ariaLabel="新建成员账号"
        className="zx-ingest-modal"
        header={
          <div className="zx-wiz-header-v5">
            <h2 className="zx-wiz-title-v5">新建成员账号</h2>
            <div className="zx-wiz-header-right-v5">
              <button
                type="button"
                className="zx-icon-btn"
                aria-label="关闭弹窗"
                disabled={acctSubmitting}
                onClick={() => setAcctOpen(false)}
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
              disabled={acctSubmitting}
              onClick={() => setAcctOpen(false)}
            >
              取消
            </button>
            <div className="zx-mmodal-foot-right">
              <StatefulButton
                variant="dark"
                state={acctSubmitting ? 'loading' : 'idle'}
                idleLabel="确认创建账号"
                loadingLabel="创建中…"
                disabled={!acctName.trim() || !acctTitle.trim()}
                onClick={() => void handleCreateAccount()}
              />
            </div>
          </div>
        }
      >
        <div className="zx-mmodal-stack">
          {acctError && <div className="zx-inline-alert zx-inline-alert-error">{acctError}</div>}

          <div className="zx-inline-row">
            <div className="zx-field">
              <label className="zx-label" htmlFor="zx-acct-name">
                成员姓名
              </label>
              <input
                id="zx-acct-name"
                className="zx-input"
                placeholder="例如：苏禾"
                value={acctName}
                onChange={e => setAcctName(e.target.value)}
              />
            </div>
            <div className="zx-field">
              <label className="zx-label" htmlFor="zx-acct-title">
                岗位角色
              </label>
              <input
                id="zx-acct-title"
                className="zx-input"
                placeholder="例如：华东投放顾问"
                value={acctTitle}
                onChange={e => setAcctTitle(e.target.value)}
              />
            </div>
          </div>

          <div className="zx-inline-row">
            <div className="zx-field">
              <label className="zx-label" htmlFor="zx-acct-dept">
                所属部门
              </label>
              <input
                id="zx-acct-dept"
                className="zx-input"
                placeholder="例如：商业化增长部"
                value={acctDept}
                onChange={e => setAcctDept(e.target.value)}
              />
            </div>

            <div className="zx-field">
              <label className="zx-label">管理角色</label>
              <div
                className={`zx-check-row ${acctIsAdmin ? 'is-checked' : ''}`}
                style={{height: 38, padding: '0 12px'}}
                onClick={() => setAcctIsAdmin(v => !v)}
              >
                <MotionCheckbox
                  size="sm"
                  checked={acctIsAdmin}
                  ariaLabel="设为权限管理员"
                  onChange={next => setAcctIsAdmin(next)}
                />
                <span className="zx-check-row-label">设为权限管理员</span>
              </div>
            </div>
          </div>

          <div className="zx-field">
            <label className="zx-label">勾选初始可访问权限域</label>
            <div className="zx-check-grid">
              {aclScopes.map(scope => {
                const selected = acctIsAdmin || acctAcl.includes(scope.key);
                const toggle = () => {
                  if (acctIsAdmin) return;
                  setAcctAcl(prev =>
                    prev.includes(scope.key)
                      ? prev.filter(k => k !== scope.key)
                      : [...prev, scope.key],
                  );
                };
                return (
                  <div
                    key={scope.key}
                    className={`zx-check-row ${selected ? 'is-checked' : ''}`}
                    onClick={toggle}
                  >
                    <MotionCheckbox
                      size="sm"
                      checked={selected}
                      disabled={acctIsAdmin}
                      ariaLabel={`授予${cleanScopeLabel(scope.label)}`}
                      onChange={toggle}
                    />
                    <div className="zx-check-row-text">
                      <span className="zx-check-row-label">{cleanScopeLabel(scope.label)}</span>
                      <span className="zx-check-row-sub">{scopeLevelLabel(scope.level)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
            <span className="zx-hint">
              创建成功后，新账号会立即出现在左下角账号切换器中，可用于现场权限隔离验证。
            </span>
          </div>
        </div>
      </MorphingModal>
    </div>
  );
}
