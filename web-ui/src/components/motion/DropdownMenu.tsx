import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Check } from 'lucide-react';
import { useMotionSafe } from './physics';
import './motion.css';

export interface DropdownMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  active?: boolean;
  dividerBefore?: boolean;
  onSelect: () => void;
}

export interface DropdownMenuProps {
  trigger: ReactNode;
  items: DropdownMenuItem[];
  align?: 'left' | 'right';
  side?: 'top' | 'bottom';
  ariaLabel?: string;
  className?: string;
}

interface MenuCoords {
  left: number;
  top: number;
  placement: 'top' | 'bottom';
  align: 'left' | 'right';
}

/** 精致浮动下拉菜单：Portal 定位、弹簧展开与滑块式悬停高亮 */
export function DropdownMenu({
  trigger,
  items,
  align = 'right',
  side = 'bottom',
  ariaLabel = '更多操作',
  className = '',
}: DropdownMenuProps) {
  const uid = useId();
  const { reduced, springPress, springLayout } = useMotionSafe();
  const [open, setOpen] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const triggerWrapRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const updatePosition = () => {
    const el = triggerWrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const gap = 6;
    const margin = 8;
    const estHeight = Math.min(items.length * 38 + 20, 320);
    const estWidth = 196;

    let placement = side;
    if (side === 'bottom' && window.innerHeight - rect.bottom < estHeight && rect.top > estHeight) {
      placement = 'top';
    } else if (side === 'top' && rect.top < estHeight && window.innerHeight - rect.bottom > estHeight) {
      placement = 'bottom';
    }

    let resolvedAlign = align;
    let left = align === 'right' ? rect.right : rect.left;
    if (align === 'right' && rect.right - estWidth < margin) {
      resolvedAlign = 'left';
      left = Math.max(margin, rect.left);
    } else if (align === 'left' && rect.left + estWidth > window.innerWidth - margin) {
      resolvedAlign = 'right';
      left = Math.min(window.innerWidth - margin, rect.right);
    }

    const top = placement === 'bottom' ? rect.bottom + gap : rect.top - gap;
    setCoords({ left, top, placement, align: resolvedAlign });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const refresh = () => updatePosition();
    window.addEventListener('resize', refresh);
    window.addEventListener('scroll', refresh, true);
    return () => {
      window.removeEventListener('resize', refresh);
      window.removeEventListener('scroll', refresh, true);
    };
  }, [open, items.length, align, side]);

  useEffect(() => {
    if (!open) {
      setHoveredId(null);
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        triggerWrapRef.current?.contains(target) ||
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
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (items.length === 0) return;
        const currentIdx = items.findIndex((i) => i.id === hoveredId);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIdx =
          currentIdx < 0
            ? event.key === 'ArrowDown'
              ? 0
              : items.length - 1
            : (currentIdx + delta + items.length) % items.length;
        setHoveredId(items[nextIdx].id);
      } else if (event.key === 'Enter' && hoveredId) {
        const hit = items.find((i) => i.id === hoveredId);
        if (hit) {
          event.preventDefault();
          setOpen(false);
          hit.onSelect();
        }
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, items, hoveredId]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown' && !open) {
      event.preventDefault();
      setOpen(true);
      if (items[0]) setHoveredId(items[0].id);
    }
  };

  const anchorTransform = coords
    ? `${coords.align === 'right' ? 'translateX(-100%)' : 'translateX(0)'} ${
        coords.placement === 'top' ? 'translateY(-100%)' : 'translateY(0)'
      }`
    : undefined;

  return (
    <>
      <div
        ref={triggerWrapRef}
        className={`bm-dropdown-trigger-wrap ${className}`.trim()}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        {trigger}
      </div>

      {typeof document !== 'undefined'
        ? createPortal(
            <AnimatePresence>
              {open && coords ? (
                <div
                  className="bm-portal-anchor"
                  style={{
                    left: coords.left,
                    top: coords.top,
                    transform: anchorTransform,
                  }}
                >
                  <motion.div
                    ref={menuRef}
                    role="menu"
                    aria-label={ariaLabel}
                    className={`bm-dropdown-menu bm-dropdown-menu--${coords.placement}-${coords.align}`}
                    initial={
                      reduced
                        ? { opacity: 0 }
                        : {
                            opacity: 0,
                            scale: 0.95,
                            y: coords.placement === 'bottom' ? -5 : 5,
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
                    onMouseLeave={() => setHoveredId(null)}
                  >
                    {items.map((item) => {
                      const isHovered = hoveredId === item.id;
                      return (
                        <div key={item.id} className="bm-dropdown-entry">
                          {item.dividerBefore ? (
                            <div className="bm-dropdown-divider" role="separator" />
                          ) : null}
                          <button
                            type="button"
                            role="menuitem"
                            className={`bm-dropdown-item ${item.danger ? 'is-danger' : ''} ${item.active ? 'is-active' : ''}`}
                            onMouseEnter={() => setHoveredId(item.id)}
                            onFocus={() => setHoveredId(item.id)}
                            onClick={(event) => {
                              event.stopPropagation();
                              setOpen(false);
                              item.onSelect();
                            }}
                          >
                            {isHovered ? (
                              <motion.span
                                layoutId={`bm-menu-hl-${uid}`}
                                className={`bm-dropdown-highlight ${item.danger ? 'is-danger' : ''}`}
                                transition={springLayout}
                                aria-hidden="true"
                              />
                            ) : null}
                            {item.icon ? (
                              <span className="bm-dropdown-icon" aria-hidden="true">
                                {item.icon}
                              </span>
                            ) : null}
                            <span className="bm-dropdown-label">{item.label}</span>
                            {item.active ? (
                              <span className="bm-dropdown-check" aria-hidden="true">
                                <Check size={14} strokeWidth={2.3} />
                              </span>
                            ) : null}
                          </button>
                        </div>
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
