import { AnimatePresence, motion } from 'motion/react';
import { EASE_OUT, useMotionSafe } from './physics';
import './motion.css';

export interface MotionCheckboxProps {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  loading?: boolean;
  ariaLabel?: string;
  size?: 'sm' | 'md';
  className?: string;
}

/** 物理按压与 SVG 手绘描边复选框，支持加载旋转弧状态 */
export function MotionCheckbox({
  checked,
  onChange,
  disabled = false,
  loading = false,
  ariaLabel,
  size = 'md',
  className = '',
}: MotionCheckboxProps) {
  const { reduced, springPress } = useMotionSafe();
  const isBlocked = disabled || loading;

  return (
    <motion.button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-busy={loading || undefined}
      aria-label={ariaLabel}
      disabled={isBlocked}
      whileTap={!isBlocked && !reduced ? { scale: 0.9 } : undefined}
      transition={springPress}
      className={`bm-checkbox bm-checkbox--${size} ${checked ? 'is-checked' : ''} ${loading ? 'is-loading' : ''} ${className}`.trim()}
      onClick={(event) => {
        event.stopPropagation();
        if (!isBlocked) {
          onChange?.(!checked);
        }
      }}
    >
      <AnimatePresence mode="wait" initial={false}>
        {loading ? (
          <motion.svg
            key="loading"
            viewBox="0 0 16 16"
            className="bm-checkbox-svg bm-spin-svg"
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.8 }}
            transition={{ duration: reduced ? 0 : 0.14 }}
            aria-hidden="true"
          >
            <circle
              cx="8"
              cy="8"
              r="5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeDasharray="19 14"
            />
          </motion.svg>
        ) : checked ? (
          <motion.svg
            key="checked"
            viewBox="0 0 16 16"
            className="bm-checkbox-svg"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.12 }}
            aria-hidden="true"
          >
            <motion.path
              d="M3.6 8.3L6.6 11.3L12.6 5.1"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: reduced ? 1 : 0 }}
              animate={{ pathLength: 1 }}
              exit={{ pathLength: 0 }}
              transition={{ duration: reduced ? 0 : 0.2, ease: EASE_OUT }}
            />
          </motion.svg>
        ) : null}
      </AnimatePresence>
    </motion.button>
  );
}
