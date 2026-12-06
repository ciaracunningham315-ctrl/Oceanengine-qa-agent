import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { EASE_OUT, useMotionSafe } from './physics';
import './motion.css';

/* ==================== ShaderHalo ==================== */

export interface ShaderHaloProps {
  className?: string;
}

/** 问答空白首屏呼吸浅蓝流体光晕：纯 GPU 合成漂移，减弱动效时静止 */
export function ShaderHalo({ className = '' }: ShaderHaloProps) {
  const { reduced } = useMotionSafe();

  return (
    <div className={`bm-shader-halo ${className}`.trim()} aria-hidden="true">
      <motion.span
        className="bm-halo-orb bm-halo-orb--primary"
        animate={
          reduced
            ? undefined
            : {
                x: [-18, 22, -10, -18],
                y: [-10, 14, -14, -10],
                scale: [1, 1.07, 0.97, 1],
              }
        }
        transition={
          reduced
            ? { duration: 0 }
            : { duration: 18, repeat: Infinity, ease: 'easeInOut' }
        }
      />
      <motion.span
        className="bm-halo-orb bm-halo-orb--secondary"
        animate={
          reduced
            ? undefined
            : {
                x: [24, -16, 14, 24],
                y: [12, -14, 10, 12],
                scale: [1.02, 0.95, 1.06, 1.02],
              }
        }
        transition={
          reduced
            ? { duration: 0 }
            : { duration: 22, repeat: Infinity, ease: 'easeInOut' }
        }
      />
      <motion.span
        className="bm-halo-orb bm-halo-orb--mist"
        animate={
          reduced
            ? undefined
            : {
                x: [0, 14, -18, 0],
                y: [-8, 12, 4, -8],
                scale: [0.98, 1.05, 0.99, 0.98],
              }
        }
        transition={
          reduced
            ? { duration: 0 }
            : { duration: 26, repeat: Infinity, ease: 'easeInOut' }
        }
      />
    </div>
  );
}

/* ==================== StatusBar ==================== */

export interface StatusBarItem {
  status: 'ok' | 'pending' | 'warn';
  label: string;
  detail: string;
}

export interface StatusBarProps {
  items: StatusBarItem[];
  className?: string;
  ariaLabel?: string;
}

/** 同步健康度圆角竖条图：悬停微微弹高并在顶部浮出轻量信息气泡 */
export function StatusBar({
  items,
  className = '',
  ariaLabel = '近期同步健康度',
}: StatusBarProps) {
  const { reduced, springPress } = useMotionSafe();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const activeItem = hoveredIdx !== null ? items[hoveredIdx] : null;

  return (
    <div
      className={`bm-status-bar ${className}`.trim()}
      role="group"
      aria-label={ariaLabel}
      onMouseLeave={() => setHoveredIdx(null)}
    >
      <AnimatePresence>
        {activeItem && hoveredIdx !== null ? (
          <motion.div
            key={hoveredIdx}
            className="bm-status-bar-tip"
            style={{
              left: `${((hoveredIdx + 0.5) / Math.max(items.length, 1)) * 100}%`,
            }}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 3, scale: 0.97 }}
            transition={{ duration: reduced ? 0 : 0.14, ease: EASE_OUT }}
            role="tooltip"
          >
            <span className={`bm-status-bar-dot is-${activeItem.status}`} />
            <span className="bm-status-bar-tip-label">{activeItem.label}</span>
            <span className="bm-status-bar-tip-detail">{activeItem.detail}</span>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div className="bm-status-bar-track">
        {items.map((item, idx) => {
          const isHovered = hoveredIdx === idx;
          return (
            <motion.button
              key={`${item.label}-${idx}`}
              type="button"
              className={`bm-status-bar-seg is-${item.status} ${isHovered ? 'is-hovered' : ''}`}
              aria-label={`${item.label}：${item.detail}`}
              animate={
                isHovered && !reduced
                  ? { scaleY: 1.24, y: -2 }
                  : { scaleY: 1, y: 0 }
              }
              transition={springPress}
              onMouseEnter={() => setHoveredIdx(idx)}
              onFocus={() => setHoveredIdx(idx)}
              onBlur={() => setHoveredIdx((prev) => (prev === idx ? null : prev))}
            />
          );
        })}
      </div>
    </div>
  );
}

/* ==================== ProjectFolder ==================== */

export interface ProjectFolderProps {
  name: string;
  category: string;
  count: number;
  pendingCount?: number;
  owner?: string;
  active?: boolean;
  onClick?: () => void;
  className?: string;
}

/** 极简项目文件夹微卡：悬停时内部三层文档轻柔扇形微展，克制紧凑 */
export function ProjectFolder({
  name,
  category,
  count,
  pendingCount = 0,
  owner,
  active = false,
  onClick,
  className = '',
}: ProjectFolderProps) {
  const { reduced, springPress } = useMotionSafe();
  const [hovered, setHovered] = useState(false);

  const fanned = hovered || active;

  return (
    <motion.button
      type="button"
      className={`bm-project-folder ${active ? 'is-active' : ''} ${className}`.trim()}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      onClick={onClick}
      whileTap={!reduced ? { scale: 0.985 } : undefined}
      transition={springPress}
      aria-pressed={active}
    >
      <span className="bm-folder-glyph" aria-hidden="true">
        <span className="bm-folder-back" />
        <motion.span
          className="bm-folder-sheet bm-folder-sheet--left"
          animate={
            fanned && !reduced
              ? { y: -6, x: -3, rotate: -8 }
              : { y: 0, x: 0, rotate: -2 }
          }
          transition={springPress}
        />
        <motion.span
          className="bm-folder-sheet bm-folder-sheet--mid"
          animate={
            fanned && !reduced
              ? { y: -8, rotate: 0 }
              : { y: 0, rotate: 0 }
          }
          transition={springPress}
        />
        <motion.span
          className="bm-folder-sheet bm-folder-sheet--right"
          animate={
            fanned && !reduced
              ? { y: -6, x: 3, rotate: 8 }
              : { y: 0, x: 0, rotate: 2 }
          }
          transition={springPress}
        />
        <motion.span
          className="bm-folder-front"
          animate={
            fanned && !reduced
              ? { scaleY: 0.94, y: 1 }
              : { scaleY: 1, y: 0 }
          }
          transition={springPress}
        />
      </span>

      <span className="bm-folder-meta">
        <span className="bm-folder-top">
          <span className="bm-folder-name">{name}</span>
          {pendingCount > 0 ? (
            <span className="bm-folder-pending">{pendingCount} 未确认</span>
          ) : null}
        </span>
        <span className="bm-folder-sub">
          <span className="bm-folder-count">{count} 篇</span>
          {owner ? (
            <>
              <span className="bm-folder-dot" aria-hidden="true">·</span>
              <span>{owner}</span>
            </>
          ) : (
            <>
              <span className="bm-folder-dot" aria-hidden="true">·</span>
              <span>{category}</span>
            </>
          )}
        </span>
      </span>
    </motion.button>
  );
}
