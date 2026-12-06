import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { AnimatePresence, motion, useMotionValue, useSpring } from 'motion/react';
import { ChevronRight, Copy, RefreshCw } from 'lucide-react';
import { EASE_OUT, useMotionSafe } from './physics';
import './motion.css';

/* ==================== StatusIcon ==================== */

export type StatusIconState = 'idle' | 'loading' | 'success' | 'warning' | 'error';

export interface StatusIconProps {
  status: StatusIconState;
  size?: number;
  className?: string;
}

/** 同圆环形态演进状态图标：呼吸旋转弧平滑闭合后以 pathLength 绘制对勾/叹号/叉 */
export function StatusIcon({ status, size = 18, className = '' }: StatusIconProps) {
  const { reduced, springPress } = useMotionSafe();

  return (
    <span
      className={`bm-status-icon bm-status-icon--${status} ${className}`.trim()}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 20 20" width={size} height={size} className="bm-status-svg">
        {status === 'idle' ? (
          <circle
            cx="10"
            cy="10"
            r="7.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            opacity="0.45"
          />
        ) : null}

        {status === 'loading' ? (
          <>
            <circle
              cx="10"
              cy="10"
              r="7.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              opacity="0.18"
            />
            <motion.circle
              cx="10"
              cy="10"
              r="7.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeDasharray="24 24"
              animate={reduced ? undefined : { rotate: 360 }}
              transition={
                reduced
                  ? { duration: 0 }
                  : { repeat: Infinity, duration: 0.9, ease: 'linear' }
              }
              style={{ transformOrigin: '10px 10px' }}
            />
          </>
        ) : null}

        {status === 'success' || status === 'warning' || status === 'error' ? (
          <motion.circle
            cx="10"
            cy="10"
            r="8.5"
            fill="currentColor"
            initial={reduced ? { scale: 1 } : { scale: 0.72, opacity: 0.4 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={springPress}
            style={{ transformOrigin: '10px 10px' }}
          />
        ) : null}

        {status === 'success' ? (
          <motion.path
            key="status-ok"
            d="M6.2 10.3L8.8 12.9L14.1 7.4"
            fill="none"
            stroke="#ffffff"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={{ pathLength: reduced ? 1 : 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: reduced ? 0 : 0.24, delay: reduced ? 0 : 0.06, ease: EASE_OUT }}
          />
        ) : null}

        {status === 'warning' ? (
          <g key="status-warn">
            <motion.path
              d="M10 6.2V10.6"
              fill="none"
              stroke="#ffffff"
              strokeWidth="2"
              strokeLinecap="round"
              initial={{ pathLength: reduced ? 1 : 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: reduced ? 0 : 0.18, delay: reduced ? 0 : 0.05, ease: EASE_OUT }}
            />
            <motion.circle
              cx="10"
              cy="13.8"
              r="1.1"
              fill="#ffffff"
              initial={{ scale: reduced ? 1 : 0 }}
              animate={{ scale: 1 }}
              transition={{ duration: reduced ? 0 : 0.14, delay: reduced ? 0 : 0.14 }}
            />
          </g>
        ) : null}

        {status === 'error' ? (
          <g key="status-err">
            <motion.path
              d="M7.1 7.1L12.9 12.9"
              fill="none"
              stroke="#ffffff"
              strokeWidth="2"
              strokeLinecap="round"
              initial={{ pathLength: reduced ? 1 : 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: reduced ? 0 : 0.18, delay: reduced ? 0 : 0.05, ease: EASE_OUT }}
            />
            <motion.path
              d="M12.9 7.1L7.1 12.9"
              fill="none"
              stroke="#ffffff"
              strokeWidth="2"
              strokeLinecap="round"
              initial={{ pathLength: reduced ? 1 : 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: reduced ? 0 : 0.18, delay: reduced ? 0 : 0.12, ease: EASE_OUT }}
            />
          </g>
        ) : null}
      </svg>
    </span>
  );
}

/* ==================== RefreshButton ==================== */

export interface RefreshButtonProps {
  loading: boolean;
  done?: boolean;
  onClick: () => void;
  label?: string;
  doneLabel?: string;
  size?: 'sm' | 'md';
  disabled?: boolean;
  className?: string;
}

/** 刷新按钮：点击回拉旋转，完成后平滑模糊变形为手绘对勾与「已同步」 */
export function RefreshButton({
  loading,
  done = false,
  onClick,
  label = '刷新',
  doneLabel = '已同步',
  size = 'md',
  disabled = false,
  className = '',
}: RefreshButtonProps) {
  const { reduced, springPress } = useMotionSafe();
  const isBlocked = disabled || loading;
  const phase = loading ? 'loading' : done ? 'done' : 'idle';
  const iconSize = size === 'sm' ? 13 : 14;

  return (
    <motion.button
      type="button"
      disabled={isBlocked}
      whileTap={!isBlocked && !reduced ? { scale: 0.96 } : undefined}
      transition={springPress}
      className={`bm-micro-btn bm-micro-btn--${size} ${phase === 'done' ? 'is-done' : ''} ${className}`.trim()}
      onClick={onClick}
    >
      <span className="bm-micro-icon-slot" aria-hidden="true">
        <AnimatePresence mode="wait" initial={false}>
          {phase === 'done' ? (
            <motion.svg
              key="done-check"
              viewBox="0 0 16 16"
              width={iconSize}
              height={iconSize}
              initial={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.8, filter: 'blur(2px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.8, filter: 'blur(2px)' }}
              transition={{ duration: reduced ? 0 : 0.18, ease: EASE_OUT }}
            >
              <motion.path
                d="M3.2 8.4L6.5 11.6L13 4.8"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={{ pathLength: reduced ? 1 : 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: reduced ? 0 : 0.22, ease: EASE_OUT }}
              />
            </motion.svg>
          ) : (
            <motion.span
              key="refresh-ico"
              className="bm-inline-flex"
              initial={reduced ? { opacity: 1 } : { opacity: 0, filter: 'blur(2px)' }}
              animate={
                loading && !reduced
                  ? { opacity: 1, filter: 'blur(0px)', rotate: [0, -32, 360] }
                  : { opacity: 1, filter: 'blur(0px)', rotate: 0 }
              }
              exit={reduced ? { opacity: 0 } : { opacity: 0, filter: 'blur(2px)' }}
              transition={
                loading && !reduced
                  ? {
                      rotate: { repeat: Infinity, duration: 0.95, ease: 'linear' },
                      opacity: { duration: 0.15 },
                    }
                  : { duration: reduced ? 0 : 0.18, ease: EASE_OUT }
              }
            >
              <RefreshCw size={iconSize} strokeWidth={2} />
            </motion.span>
          )}
        </AnimatePresence>
      </span>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={phase === 'done' ? 'done-text' : 'idle-text'}
          className="bm-micro-label"
          initial={reduced ? { opacity: 1 } : { opacity: 0, y: 4, filter: 'blur(2px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4, filter: 'blur(2px)' }}
          transition={{ duration: reduced ? 0 : 0.16, ease: EASE_OUT }}
        >
          {phase === 'done' ? doneLabel : label}
        </motion.span>
      </AnimatePresence>
    </motion.button>
  );
}

/* ==================== CopyButton ==================== */

export interface CopyButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  size?: 'sm' | 'md';
  className?: string;
}

/** 一键复制按钮：图标模糊交叉切换并绘制成功对勾 */
export function CopyButton({
  text,
  label = '复制',
  copiedLabel = '已复制',
  size = 'sm',
  className = '',
}: CopyButtonProps) {
  const { reduced, springPress } = useMotionSafe();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const iconSize = size === 'sm' ? 13 : 14;

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const helper = document.createElement('textarea');
        helper.value = text;
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        document.execCommand('copy');
        document.body.removeChild(helper);
      }
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <motion.button
      type="button"
      whileTap={!reduced ? { scale: 0.95 } : undefined}
      transition={springPress}
      className={`bm-micro-btn bm-micro-btn--${size} ${copied ? 'is-done' : ''} ${className}`.trim()}
      onClick={handleCopy}
      aria-label={copied ? copiedLabel : label}
    >
      <span className="bm-micro-icon-slot" aria-hidden="true">
        <AnimatePresence mode="wait" initial={false}>
          {copied ? (
            <motion.svg
              key="copied"
              viewBox="0 0 16 16"
              width={iconSize}
              height={iconSize}
              initial={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.78, filter: 'blur(2px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.78, filter: 'blur(2px)' }}
              transition={{ duration: reduced ? 0 : 0.16, ease: EASE_OUT }}
            >
              <motion.path
                d="M3.2 8.4L6.5 11.6L13 4.8"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={{ pathLength: reduced ? 1 : 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: reduced ? 0 : 0.2, ease: EASE_OUT }}
              />
            </motion.svg>
          ) : (
            <motion.span
              key="copy"
              className="bm-inline-flex"
              initial={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.85, filter: 'blur(2px)' }}
              animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.85, filter: 'blur(2px)' }}
              transition={{ duration: reduced ? 0 : 0.15, ease: EASE_OUT }}
            >
              <Copy size={iconSize} strokeWidth={2} />
            </motion.span>
          )}
        </AnimatePresence>
      </span>
      {label || copiedLabel ? (
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={copied ? 'copied-label' : 'copy-label'}
            className="bm-micro-label"
            initial={reduced ? { opacity: 1 } : { opacity: 0, y: 4, filter: 'blur(2px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4, filter: 'blur(2px)' }}
            transition={{ duration: reduced ? 0 : 0.15, ease: EASE_OUT }}
          >
            {copied ? copiedLabel : label}
          </motion.span>
        </AnimatePresence>
      ) : null}
    </motion.button>
  );
}

/* ==================== StatefulButton ==================== */

export interface StatefulButtonProps {
  state: 'idle' | 'loading' | 'success';
  idleLabel: string;
  loadingLabel?: string;
  successLabel?: string;
  icon?: ReactNode;
  variant?: 'dark' | 'blue' | 'outline' | 'danger';
  size?: 'sm' | 'md';
  disabled?: boolean;
  onClick?: () => void;
  type?: 'button' | 'submit' | 'reset';
  className?: string;
}

/** 三态流转主按钮：垂直模糊淡换文案与图标，带弹簧按压反馈 */
export function StatefulButton({
  state,
  idleLabel,
  loadingLabel = '处理中…',
  successLabel = '已完成',
  icon,
  variant = 'dark',
  size = 'md',
  disabled = false,
  onClick,
  type = 'button',
  className = '',
}: StatefulButtonProps) {
  const { reduced, springPress } = useMotionSafe();
  const isBlocked = disabled || state === 'loading';

  return (
    <motion.button
      type={type}
      disabled={isBlocked}
      whileTap={!isBlocked && !reduced ? { scale: 0.97 } : undefined}
      transition={springPress}
      className={`bm-stateful-btn bm-stateful-btn--${variant} bm-stateful-btn--${size} is-${state} ${className}`.trim()}
      onClick={onClick}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={state}
          className="bm-stateful-inner"
          initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8, filter: 'blur(3px)' }}
          animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, filter: 'blur(0px)' }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: -8, filter: 'blur(3px)' }}
          transition={{ duration: reduced ? 0 : 0.18, ease: EASE_OUT }}
        >
          {state === 'loading' ? (
            <svg viewBox="0 0 16 16" width={14} height={14} className="bm-spin-svg" aria-hidden="true">
              <circle
                cx="8"
                cy="8"
                r="5.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeDasharray="21 15"
              />
            </svg>
          ) : state === 'success' ? (
            <svg viewBox="0 0 16 16" width={14} height={14} aria-hidden="true">
              <motion.path
                d="M3.2 8.4L6.5 11.6L13 4.8"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={{ pathLength: reduced ? 1 : 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: reduced ? 0 : 0.22, ease: EASE_OUT }}
              />
            </svg>
          ) : icon ? (
            <span className="bm-inline-flex" aria-hidden="true">
              {icon}
            </span>
          ) : null}
          <span>
            {state === 'loading'
              ? loadingLabel
              : state === 'success'
                ? successLabel
                : idleLabel}
          </span>
        </motion.span>
      </AnimatePresence>
    </motion.button>
  );
}

/* ==================== NumberTicker ==================== */

export interface NumberTickerProps {
  value: number;
  prefix?: string;
  suffix?: string;
  className?: string;
}

/** 弹簧插值跳动数字：等宽数字防抖动，遵循系统减弱动效设置 */
export function NumberTicker({
  value,
  prefix = '',
  suffix = '',
  className = '',
}: NumberTickerProps) {
  const { reduced } = useMotionSafe();
  const decimals = Number.isInteger(value) ? 0 : Math.min(2, String(value).split('.')[1]?.length ?? 1);
  const motionVal = useMotionValue(value);
  const springVal = useSpring(motionVal, { stiffness: 190, damping: 28, mass: 0.75 });
  const [display, setDisplay] = useState<string>(() =>
    decimals > 0 ? value.toFixed(decimals) : Math.round(value).toLocaleString('zh-CN')
  );

  useEffect(() => {
    if (reduced) {
      motionVal.jump(value);
      setDisplay(decimals > 0 ? value.toFixed(decimals) : Math.round(value).toLocaleString('zh-CN'));
      return;
    }
    motionVal.set(value);
  }, [value, reduced, decimals, motionVal]);

  useEffect(() => {
    if (reduced) return;
    return springVal.on('change', (latest) => {
      setDisplay(
        decimals > 0
          ? latest.toFixed(decimals)
          : Math.round(latest).toLocaleString('zh-CN')
      );
    });
  }, [springVal, decimals, reduced]);

  return (
    <span className={`bm-number-ticker ${className}`.trim()}>
      {prefix}
      {display}
      {suffix}
    </span>
  );
}

/* ==================== AnimatedBreadcrumb ==================== */

export interface BreadcrumbItem {
  id: string;
  label: string;
  onClick?: () => void;
}

export interface AnimatedBreadcrumbProps {
  items: BreadcrumbItem[];
  className?: string;
}

/** 层级路径面包屑：节点增减时带柔和水平淡入过渡 */
export function AnimatedBreadcrumb({ items, className = '' }: AnimatedBreadcrumbProps) {
  const { reduced } = useMotionSafe();

  return (
    <nav aria-label="当前位置" className={`bm-breadcrumb ${className}`.trim()}>
      <ol className="bm-breadcrumb-list">
        <AnimatePresence initial={false} mode="popLayout">
          {items.map((item, index) => {
            const isLast = index === items.length - 1;
            return (
              <motion.li
                key={item.id}
                layout={!reduced}
                className="bm-breadcrumb-item"
                initial={reduced ? { opacity: 1 } : { opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, x: -4 }}
                transition={{ duration: reduced ? 0 : 0.18, ease: EASE_OUT }}
              >
                {index > 0 ? (
                  <ChevronRight
                    size={13}
                    strokeWidth={2}
                    className="bm-breadcrumb-sep"
                    aria-hidden="true"
                  />
                ) : null}
                {isLast || !item.onClick ? (
                  <span
                    className={`bm-breadcrumb-text ${isLast ? 'is-current' : ''}`}
                    aria-current={isLast ? 'page' : undefined}
                  >
                    {item.label}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="bm-breadcrumb-link"
                    onClick={item.onClick}
                  >
                    {item.label}
                  </button>
                )}
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ol>
    </nav>
  );
}
