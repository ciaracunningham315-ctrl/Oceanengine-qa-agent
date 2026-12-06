import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpRight } from 'lucide-react';
import { useMotionSafe } from './physics';
import './motion.css';

/* ==================== 原创几何品牌标：好有效（双层折页棱镜） ==================== */

export interface BrandLogoProps {
  size?: number;
  className?: string;
}

/** 好有效—广告知识Agent 原创几何品牌标：双层折页棱镜 + 信号聚焦点 */
export function BrandLogo({ size = 22, className }: BrandLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="2" y="2" width="24" height="24" rx="7.5" fill="#18181b" />
      <path
        d="M8.2 10.2C8.2 9.1 9.1 8.2 10.2 8.2H15.6C16.7 8.2 17.6 9.1 17.6 10.2V12.2H12.4C11.1 12.2 10.2 13.1 10.2 14.4V17.8H10.2C9.1 17.8 8.2 16.9 8.2 15.8V10.2Z"
        fill="#ffffff"
        fillOpacity="0.92"
      />
      <path
        d="M11.6 14.2C11.6 13.2 12.4 12.4 13.4 12.4H18.2C19.2 12.4 20 13.2 20 14.2V18.2C20 19.2 19.2 20 18.2 20H13.4C12.4 20 11.6 19.2 11.6 18.2V14.2Z"
        fill="#60a5fa"
      />
      <circle cx="17.8" cy="10.1" r="1.7" fill="#93c5fd" />
    </svg>
  );
}

/* ==================== 呼吸感动效加载器（dot-matrix / comet / pulse-ring） ==================== */

export interface BreathingLoaderProps {
  variant?: 'dot-matrix' | 'comet' | 'pulse-ring';
  size?: number;
  className?: string;
}

const MATRIX_DELAYS = [0, 0.14, 0.28, 0.14, 0.28, 0.42, 0.28, 0.42, 0.56];

export function BreathingLoader({
  variant = 'dot-matrix',
  size = 16,
  className,
}: BreathingLoaderProps) {
  const { reduced } = useMotionSafe();

  if (variant === 'pulse-ring') {
    return (
      <span
        className={['bm-pulse-ring', className].filter(Boolean).join(' ')}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        {!reduced && (
          <motion.span
            className="bm-pulse-ring-halo"
            animate={{ scale: [0.85, 1.55, 0.85], opacity: [0.55, 0, 0.55] }}
            transition={{ duration: 2.1, repeat: Infinity, ease: 'easeInOut' }}
          />
        )}
        <span className="bm-pulse-ring-core" />
      </span>
    );
  }

  if (variant === 'comet') {
    return (
      <span
        className={['bm-comet', className].filter(Boolean).join(' ')}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <motion.svg
          viewBox="0 0 24 24"
          width={size}
          height={size}
          fill="none"
          animate={reduced ? { opacity: [0.55, 1, 0.55] } : { rotate: 360 }}
          transition={
            reduced
              ? { duration: 1.8, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 1.05, repeat: Infinity, ease: 'linear' }
          }
        >
          <circle
            cx="12"
            cy="12"
            r="9"
            stroke="currentColor"
            strokeOpacity="0.16"
            strokeWidth="2.2"
          />
          <path
            d="M12 3a9 9 0 0 1 8.4 5.8"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </motion.svg>
      </span>
    );
  }

  // dot-matrix：3×3 呼吸点阵，极简且富有生命力
  return (
    <span
      className={['bm-dot-matrix', className].filter(Boolean).join(' ')}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {MATRIX_DELAYS.map((delay, index) => (
        <motion.span
          key={index}
          className="bm-dot-matrix-cell"
          animate={
            reduced
              ? { opacity: [0.35, 0.9, 0.35] }
              : { opacity: [0.22, 1, 0.22], scale: [0.78, 1.08, 0.78] }
          }
          transition={{
            duration: 1.35,
            repeat: Infinity,
            ease: 'easeInOut',
            delay,
          }}
        />
      ))}
    </span>
  );
}

/* ==================== 呼吸感扫光文本（零渐变字风险，采用柔和呼吸律动） ==================== */

export interface TextShimmerProps {
  children: ReactNode;
  active?: boolean;
  className?: string;
}

export function TextShimmer({ children, active = true, className }: TextShimmerProps) {
  const { reduced } = useMotionSafe();

  if (!active) {
    return <span className={['bm-shimmer-text', className].filter(Boolean).join(' ')}>{children}</span>;
  }

  return (
    <motion.span
      className={['bm-shimmer-text is-active', className].filter(Boolean).join(' ')}
      animate={{ opacity: reduced ? [0.7, 1, 0.7] : [0.52, 1, 0.52] }}
      transition={{ duration: 1.9, repeat: Infinity, ease: 'easeInOut' }}
    >
      {children}
    </motion.span>
  );
}

/* ==================== 弹簧展开收起容器 ==================== */

export interface AnimatedCollapsibleProps {
  open: boolean;
  children: ReactNode;
  className?: string;
}

export function AnimatedCollapsible({ open, children, className }: AnimatedCollapsibleProps) {
  const { reduced, easeOut } = useMotionSafe();

  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          className={['bm-collapsible', className].filter(Boolean).join(' ')}
          initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0, filter: 'blur(3px)' }}
          animate={reduced ? { opacity: 1 } : { opacity: 1, height: 'auto', filter: 'blur(0px)' }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0, filter: 'blur(2px)' }}
          transition={easeOut(reduced ? 0.12 : 0.26)}
          style={{ overflow: 'hidden' }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ==================== 行内引用悬浮预览卡（Vercel AI Elements 风格） ==================== */

export interface InlineCitationHoverProps {
  label: string;
  title: string;
  project?: string;
  statusLabel?: string;
  statusTone?: 'active' | 'pending' | 'deprecated';
  date?: string;
  excerpt?: string;
  onOpenDetail: () => void;
}

export function InlineCitationHover({
  label,
  title,
  project,
  statusLabel,
  statusTone = 'active',
  date,
  excerpt,
  onOpenDetail,
}: InlineCitationHoverProps) {
  const { reduced, springPress } = useMotionSafe();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; placement: 'top' | 'bottom' }>({
    left: 0,
    top: 0,
    placement: 'top',
  });

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => setOpen(false), 140);
  }, [cancelClose]);

  useEffect(() => () => cancelClose(), [cancelClose]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const cardWidth = 324;
    const margin = 12;
    const left = Math.min(
      Math.max(margin, rect.left + rect.width / 2 - cardWidth / 2),
      window.innerWidth - cardWidth - margin,
    );
    const placeTop = rect.top > 200;
    const top = placeTop ? rect.top - 10 : rect.bottom + 10;
    setCoords({ left, top, placement: placeTop ? 'top' : 'bottom' });
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="inline-citation"
        aria-label={`查看引用 ${label}：${title}`}
        onMouseEnter={() => {
          cancelClose();
          setOpen(true);
        }}
        onMouseLeave={scheduleClose}
        onFocus={() => {
          cancelClose();
          setOpen(true);
        }}
        onBlur={scheduleClose}
        onClick={() => {
          setOpen(false);
          onOpenDetail();
        }}
      >
        {label}
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {open && (
              <motion.div
                className={`bm-cite-hover bm-cite-hover--${coords.placement}`}
                style={{ left: coords.left, top: coords.top }}
                initial={
                  reduced
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.96, y: coords.placement === 'top' ? 6 : -6 }
                }
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={
                  reduced
                    ? { opacity: 0 }
                    : { opacity: 0, scale: 0.97, y: coords.placement === 'top' ? 4 : -4 }
                }
                transition={springPress}
                onMouseEnter={cancelClose}
                onMouseLeave={scheduleClose}
              >
                <div className="bm-cite-hover-head">
                  <div className="bm-cite-hover-meta">
                    {project && <span className="bm-cite-hover-proj">{project}</span>}
                    {statusLabel && (
                      <span className={`bm-cite-hover-status is-${statusTone}`}>
                        <span className="bm-cite-hover-dot" />
                        {statusLabel}
                      </span>
                    )}
                    {date && <span className="bm-cite-hover-date">{date}</span>}
                  </div>
                  <div className="bm-cite-hover-title">{title}</div>
                </div>
                {excerpt && <p className="bm-cite-hover-excerpt">{excerpt}</p>}
                <button
                  type="button"
                  className="bm-cite-hover-action"
                  onClick={() => {
                    setOpen(false);
                    onOpenDetail();
                  }}
                >
                  <span>在证据抽屉中查看完整上下文</span>
                  <ArrowUpRight size={13} />
                </button>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
}


/* ==================== V4 精准状态标签（去 AI 味儿：极细描边 + 几何微标，告别粉彩药丸） ==================== */

export type StatusTagTone = 'success' | 'warning' | 'info' | 'danger' | 'neutral';

export interface StatusTagProps {
  label: string;
  tone?: StatusTagTone;
  size?: 'xs' | 'sm';
  className?: string;
}

/** 工业级极简状态标签：方圆角微描边 + 2px 精密几何色标，克制无 AI 模板味 */
export function StatusTag({
  label,
  tone = 'neutral',
  size = 'sm',
  className,
}: StatusTagProps) {
  return (
    <span
      className={['bm-stag', `bm-stag--${tone}`, `bm-stag--${size}`, className]
        .filter(Boolean)
        .join(' ')}
    >
      <span className="bm-stag-mark" aria-hidden="true" />
      <span className="bm-stag-text">{label}</span>
    </span>
  );
}

/* ==================== 人物头像温和编辑色调（告别生硬纯黑圆） ==================== */

export interface AvatarToneStyle {
  bg: string;
  fg: string;
  border: string;
}

const AVATAR_PALETTE: AvatarToneStyle[] = [
  { bg: '#eef2ff', fg: '#3730a3', border: 'rgba(55, 48, 163, 0.14)' }, // 雾霭靛蓝
  { bg: '#f4f1ea', fg: '#574636', border: 'rgba(87, 70, 54, 0.15)' },  // 暖砂岩褐
  { bg: '#ecfdf5', fg: '#065f46', border: 'rgba(6, 95, 70, 0.14)' },   // 松针青绿
  { bg: '#fdf2f8', fg: '#831843', border: 'rgba(131, 24, 67, 0.13)' }, // 烟粉梅红
  { bg: '#f3f4f6', fg: '#334155', border: 'rgba(51, 65, 85, 0.15)' },  // 温润岩灰
];

const ADMIN_AVATAR_TONE: AvatarToneStyle = {
  bg: '#ece9f8',
  fg: '#4338ca',
  border: 'rgba(67, 56, 202, 0.18)',
};

export function getAvatarTone(seed: string, isAdmin = false): AvatarToneStyle {
  if (isAdmin) return ADMIN_AVATAR_TONE;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}
