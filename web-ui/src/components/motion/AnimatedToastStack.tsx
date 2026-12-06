import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Info, X } from 'lucide-react';
import { StatusIcon } from './MicroInteractions';
import { useMotionSafe } from './physics';
import './motion.css';

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone?: 'success' | 'info' | 'warning' | 'error';
  action?: {
    label: string;
    onClick: () => void;
  };
}

export interface AnimatedToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  position?: 'top-center' | 'top-right' | 'bottom-right';
  autoDismissMs?: number;
}

/** 灵动岛式高质感通知栈：自动层叠、悬停展开、支持交互操作按钮 */
export function AnimatedToastStack({
  toasts,
  onDismiss,
  position = 'top-center',
  autoDismissMs = 5200,
}: AnimatedToastStackProps) {
  const { reduced, springSheet, springLayout } = useMotionSafe();
  const [expanded, setExpanded] = useState(false);

  const visibleToasts = toasts.slice(-4).reverse();

  useEffect(() => {
    if (expanded || autoDismissMs <= 0 || toasts.length === 0) return;
    const timers = toasts.map((toast) =>
      window.setTimeout(() => {
        onDismiss(toast.id);
      }, autoDismissMs)
    );
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [toasts, expanded, autoDismissMs, onDismiss]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className={`bm-toast-region bm-toast-region--${position} ${expanded ? 'is-expanded' : ''}`}
      role="region"
      aria-label="系统通知"
      aria-live="polite"
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={() => setExpanded(false)}
    >
      <AnimatePresence initial={false} mode="popLayout">
        {visibleToasts.map((toast, idx) => {
          const isCollapsedStack = !expanded && idx > 0;
          const tone = toast.tone ?? 'info';
          const scale = isCollapsedStack ? Math.max(0.88, 1 - idx * 0.045) : 1;
          const opacity = isCollapsedStack ? Math.max(0.45, 1 - idx * 0.22) : 1;

          return (
            <motion.div
              key={toast.id}
              layout={!reduced}
              className={`bm-toast-pill bm-toast-pill--${tone} ${isCollapsedStack ? 'is-stacked' : ''}`}
              style={{
                zIndex: 40 - idx,
                marginTop: !expanded && idx > 0 ? -42 : idx > 0 ? 8 : 0,
              }}
              initial={
                reduced
                  ? { opacity: 0 }
                  : { opacity: 0, y: -18, scale: 0.92, filter: 'blur(4px)' }
              }
              animate={{
                opacity,
                y: 0,
                scale,
                filter: 'blur(0px)',
              }}
              exit={
                reduced
                  ? { opacity: 0 }
                  : { opacity: 0, y: -12, scale: 0.94, filter: 'blur(3px)' }
              }
              transition={expanded ? springLayout : springSheet}
            >
              <span className={`bm-toast-icon bm-toast-icon--${tone}`} aria-hidden="true">
                {tone === 'info' ? (
                  <Info size={16} strokeWidth={2} />
                ) : (
                  <StatusIcon status={tone} size={17} />
                )}
              </span>

              <div className="bm-toast-copy">
                <div className="bm-toast-title">{toast.title}</div>
                {toast.description ? (
                  <div className="bm-toast-desc">{toast.description}</div>
                ) : null}
              </div>

              {toast.action ? (
                <button
                  type="button"
                  className="bm-toast-action"
                  onClick={() => {
                    toast.action?.onClick();
                    onDismiss(toast.id);
                  }}
                >
                  {toast.action.label}
                </button>
              ) : null}

              <button
                type="button"
                className="bm-toast-close"
                aria-label="关闭通知"
                onClick={() => onDismiss(toast.id)}
              >
                <X size={13} strokeWidth={2.2} />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>,
    document.body
  );
}
