import { useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { motion } from 'motion/react';
import { useMotionSafe } from './physics';
import './motion.css';

export interface MotionTabItem {
  id: string;
  label: string;
  icon?: ReactNode;
  badge?: number | string;
}

export interface MotionTabsProps {
  items: MotionTabItem[];
  value: string;
  onChange: (id: string) => void;
  layoutId: string;
  variant?: 'pill' | 'segment' | 'underline';
  size?: 'sm' | 'md';
  ariaLabel?: string;
  className?: string;
}

/** 带 layoutId 物理弹簧滑块的选项卡组件 */
export function MotionTabs({
  items,
  value,
  onChange,
  layoutId,
  variant = 'segment',
  size = 'md',
  ariaLabel,
  className = '',
}: MotionTabsProps) {
  const { springLayout } = useMotionSafe();
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (items.length === 0) return;
    let nextIndex = -1;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % items.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + items.length) % items.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = items.length - 1;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      onChange(items[nextIndex].id);
      buttonRefs.current[nextIndex]?.focus();
    }
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={`bm-tabs bm-tabs--${variant} bm-tabs--${size} ${className}`.trim()}
    >
      {items.map((item, index) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className={`bm-tab ${active ? 'is-active' : ''}`}
            onClick={() => onChange(item.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {active ? (
              <motion.span
                layoutId={layoutId}
                className={`bm-tab-indicator bm-tab-indicator--${variant}`}
                transition={springLayout}
                aria-hidden="true"
              />
            ) : null}
            <span className="bm-tab-content">
              {item.icon ? <span className="bm-tab-icon">{item.icon}</span> : null}
              <span className="bm-tab-label">{item.label}</span>
              {item.badge !== undefined && item.badge !== '' ? (
                <span className="bm-tab-badge">{item.badge}</span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
