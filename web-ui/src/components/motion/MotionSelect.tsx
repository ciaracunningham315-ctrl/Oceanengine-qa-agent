import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronDown } from 'lucide-react';
import { useMotionSafe } from './physics';
import './motion.css';

export interface MotionSelectOption {
  value: string;
  label: string;
  description?: string;
  badge?: string;
}

export interface MotionSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: MotionSelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

interface PopoverCoords {
  left: number;
  top: number;
  minWidth: number;
  placement: 'bottom' | 'top';
}

/** 物理弹簧下拉选择器：Portal 定位防裁切，支持键盘导航与平滑悬停高亮 */
export function MotionSelect({
  value,
  onChange,
  options,
  placeholder = '请选择',
  ariaLabel,
  disabled = false,
  size = 'md',
  className = '',
}: MotionSelectProps) {
  const uid = useId();
  const { reduced, springPress, springLayout } = useMotionSafe();
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selectedIndex = options.findIndex((opt) => opt.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const updatePosition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const estimatedHeight = Math.min(options.length * 42 + 12, 288);
    const gap = 6;
    const margin = 8;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const placement: 'bottom' | 'top' =
      spaceBelow < estimatedHeight && spaceAbove > spaceBelow ? 'top' : 'bottom';

    const menuWidth = Math.max(rect.width, 168);
    const maxLeft = Math.max(margin, window.innerWidth - menuWidth - margin);
    const left = Math.min(Math.max(rect.left, margin), maxLeft);
    const top = placement === 'bottom' ? rect.bottom + gap : rect.top - gap;

    setCoords({ left, top, minWidth: rect.width, placement });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const onScrollOrResize = () => updatePosition();
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    setHighlightedIndex(selectedIndex >= 0 ? selectedIndex : 0);

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setHighlightedIndex((prev) =>
          options.length === 0 ? -1 : (prev + 1 + options.length) % options.length
        );
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setHighlightedIndex((prev) =>
          options.length === 0 ? -1 : (prev - 1 + options.length) % options.length
        );
      } else if (event.key === 'Home') {
        event.preventDefault();
        if (options.length > 0) setHighlightedIndex(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        if (options.length > 0) setHighlightedIndex(options.length - 1);
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (highlightedIndex >= 0 && options[highlightedIndex]) {
          onChange(options[highlightedIndex].value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      } else if (event.key === 'Tab') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, options, highlightedIndex, onChange, selectedIndex]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      setOpen(true);
    }
  };

  const listboxId = `bm-select-list-${uid}`;

  return (
    <>
      <motion.button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        whileTap={!disabled && !reduced ? { scale: 0.985 } : undefined}
        transition={springPress}
        className={`bm-select-trigger bm-select-trigger--${size} ${open ? 'is-open' : ''} ${className}`.trim()}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className={`bm-select-value ${selectedOption ? '' : 'is-placeholder'}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        {selectedOption?.badge ? (
          <span className="bm-select-trigger-badge">{selectedOption.badge}</span>
        ) : null}
        <motion.span
          className="bm-select-chevron"
          animate={{ rotate: open ? 180 : 0 }}
          transition={springPress}
          aria-hidden="true"
        >
          <ChevronDown size={size === 'sm' ? 14 : 15} strokeWidth={2} />
        </motion.span>
      </motion.button>

      {typeof document !== 'undefined'
        ? createPortal(
            <AnimatePresence>
              {open && coords ? (
                <div
                  className="bm-portal-anchor"
                  style={{
                    left: coords.left,
                    top: coords.top,
                    minWidth: coords.minWidth,
                    transform: coords.placement === 'top' ? 'translateY(-100%)' : undefined,
                  }}
                >
                  <motion.div
                    ref={menuRef}
                    id={listboxId}
                    role="listbox"
                    aria-label={ariaLabel}
                    className={`bm-select-menu bm-select-menu--${coords.placement}`}
                    initial={
                      reduced
                        ? { opacity: 0 }
                        : {
                            opacity: 0,
                            scale: 0.96,
                            y: coords.placement === 'bottom' ? -4 : 4,
                          }
                    }
                    animate={reduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
                    exit={
                      reduced
                        ? { opacity: 0 }
                        : {
                            opacity: 0,
                            scale: 0.96,
                            y: coords.placement === 'bottom' ? -4 : 4,
                          }
                    }
                    transition={springPress}
                  >
                    {options.map((opt, index) => {
                      const isSelected = opt.value === value;
                      const isHighlighted = index === highlightedIndex;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`bm-select-option ${isSelected ? 'is-selected' : ''}`}
                          onMouseEnter={() => setHighlightedIndex(index)}
                          onClick={() => {
                            onChange(opt.value);
                            setOpen(false);
                            triggerRef.current?.focus();
                          }}
                        >
                          {isHighlighted ? (
                            <motion.span
                              layoutId={`bm-select-hl-${uid}`}
                              className="bm-select-highlight"
                              transition={springLayout}
                              aria-hidden="true"
                            />
                          ) : null}
                          <span className="bm-select-option-body">
                            <span className="bm-select-option-main">
                              <span className="bm-select-option-label">{opt.label}</span>
                              {opt.badge ? (
                                <span className="bm-select-option-badge">{opt.badge}</span>
                              ) : null}
                            </span>
                            {opt.description ? (
                              <span className="bm-select-option-desc">{opt.description}</span>
                            ) : null}
                          </span>
                          <span className="bm-select-check" aria-hidden="true">
                            {isSelected ? <Check size={14} strokeWidth={2.4} /> : null}
                          </span>
                        </button>
                      );
                    })}
                  </motion.div>
                </div>
              ) : null}
            </AnimatePresence>,
            document.body
          )
        : null}
    </>
  );
}
