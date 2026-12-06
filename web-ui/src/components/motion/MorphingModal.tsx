import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { EASE_OUT, useMotionSafe } from './physics';
import './motion.css';

export interface MorphingModalProps {
  open: boolean;
  onClose: () => void;
  viewKey: string | number;
  maxWidth?: number;
  ariaLabel: string;
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** 高度无缝变形弹窗：通过 ResizeObserver 实时测量视图高度并弹簧插值 */
export function MorphingModal({
  open,
  onClose,
  viewKey,
  maxWidth = 600,
  ariaLabel,
  header,
  footer,
  children,
  className = '',
}: MorphingModalProps) {
  const { reduced, springLayout, springSheet, easeOut } = useMotionSafe();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [contentHeight, setContentHeight] = useState<number | 'auto'>('auto');

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      dialogRef.current?.focus({ preventScroll: true });
    } else {
      setContentHeight('auto');
    }
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const node = contentRef.current;
    if (!node) return;

    const updateHeight = () => {
      const next = Math.ceil(node.getBoundingClientRect().height);
      if (next > 0) {
        setContentHeight(next);
      }
    };

    updateHeight();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, viewKey]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          className="bm-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={easeOut(0.18)}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              onClose();
            }
          }}
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel}
            tabIndex={-1}
            className={`bm-modal-surface ${className}`.trim()}
            style={{ maxWidth }}
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 10 }}
            animate={reduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
            transition={springSheet}
          >
            {header ? <div className="bm-modal-header">{header}</div> : null}

            <motion.div
              className="bm-modal-body-shell"
              animate={contentHeight === 'auto' ? undefined : { height: contentHeight }}
              transition={springLayout}
            >
              <div ref={contentRef} className="bm-modal-body-measure">
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.div
                    key={String(viewKey)}
                    className="bm-modal-view"
                    initial={
                      reduced
                        ? { opacity: 0 }
                        : { opacity: 0, y: 6, filter: 'blur(4px)' }
                    }
                    animate={
                      reduced
                        ? { opacity: 1 }
                        : { opacity: 1, y: 0, filter: 'blur(0px)' }
                    }
                    exit={
                      reduced
                        ? { opacity: 0 }
                        : { opacity: 0, y: -6, filter: 'blur(4px)' }
                    }
                    transition={
                      reduced ? { duration: 0 } : { duration: 0.2, ease: EASE_OUT }
                    }
                  >
                    {children}
                  </motion.div>
                </AnimatePresence>
              </div>
            </motion.div>

            {footer ? <div className="bm-modal-footer">{footer}</div> : null}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body
  );
}
