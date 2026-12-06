import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Search, X } from 'lucide-react';
import { useMotionSafe } from './physics';
import './motion.css';

export interface CommandPaletteItem {
  id: string;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  shortcut?: string;
  keywords?: string;
  onSelect: () => void;
}

export interface CommandPaletteGroup {
  id: string;
  label: string;
  items: CommandPaletteItem[];
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  groups: CommandPaletteGroup[];
  placeholder?: string;
}

/** 居中毛玻璃命令面板：支持实时模糊搜索、方向键滑块选择与快捷键执行 */
export function CommandPalette({
  open,
  onClose,
  groups,
  placeholder = '搜索命令、文档、项目或切换视图…',
}: CommandPaletteProps) {
  const uid = useId();
  const { reduced, springSheet, springLayout, easeOut } = useMotionSafe();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const filteredGroups = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return groups.filter((g) => g.items.length > 0);
    const tokens = trimmed.split(/\s+/).filter(Boolean);

    return groups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          const haystack = `${group.label} ${item.title} ${item.subtitle ?? ''} ${item.keywords ?? ''}`.toLowerCase();
          return tokens.every((token) => haystack.includes(token));
        }),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups, query]);

  const flatItems = useMemo(
    () => filteredGroups.flatMap((group) => group.items),
    [filteredGroups]
  );

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      const timer = window.setTimeout(() => {
        inputRef.current?.focus();
      }, 20);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    const active = flatItems[activeIndex];
    if (!active) return;
    itemRefs.current.get(active.id)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, flatItems]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (flatItems.length > 0) {
          setActiveIndex((prev) => (prev + 1) % flatItems.length);
        }
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (flatItems.length > 0) {
          setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
        }
      } else if (event.key === 'Enter') {
        const target = flatItems[activeIndex];
        if (target) {
          event.preventDefault();
          onClose();
          target.onSelect();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, flatItems, activeIndex, onClose]);

  if (typeof document === 'undefined') return null;

  let runningIndex = -1;

  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          className="bm-cmd-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={easeOut(0.16)}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              onClose();
            }
          }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="快捷命令面板"
            className="bm-cmd-surface"
            initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -10 }}
            animate={reduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: -6 }}
            transition={springSheet}
          >
            <div className="bm-cmd-input-row">
              <Search size={17} strokeWidth={2} className="bm-cmd-search-icon" aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={placeholder}
                className="bm-cmd-input"
                aria-label="搜索命令"
              />
              {query ? (
                <button
                  type="button"
                  className="bm-cmd-clear"
                  aria-label="清空搜索"
                  onClick={() => {
                    setQuery('');
                    inputRef.current?.focus();
                  }}
                >
                  <X size={14} strokeWidth={2} />
                </button>
              ) : null}
            </div>

            <div className="bm-cmd-list" role="listbox" aria-label="匹配命令">
              {filteredGroups.length === 0 ? (
                <div className="bm-cmd-empty">未找到与“{query}”匹配的操作</div>
              ) : (
                filteredGroups.map((group) => (
                  <div key={group.id} className="bm-cmd-group">
                    <div className="bm-cmd-group-label">{group.label}</div>
                    {group.items.map((item) => {
                      runningIndex += 1;
                      const currentIdx = runningIndex;
                      const isActive = currentIdx === activeIndex;
                      return (
                        <button
                          key={item.id}
                          ref={(el) => {
                            if (el) {
                              itemRefs.current.set(item.id, el);
                            } else {
                              itemRefs.current.delete(item.id);
                            }
                          }}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          className={`bm-cmd-item ${isActive ? 'is-active' : ''}`}
                          onMouseEnter={() => setActiveIndex(currentIdx)}
                          onClick={() => {
                            onClose();
                            item.onSelect();
                          }}
                        >
                          {isActive ? (
                            <motion.span
                              layoutId={`bm-cmd-hl-${uid}`}
                              className="bm-cmd-highlight"
                              transition={springLayout}
                              aria-hidden="true"
                            />
                          ) : null}
                          {item.icon ? (
                            <span className="bm-cmd-item-icon" aria-hidden="true">
                              {item.icon}
                            </span>
                          ) : null}
                          <span className="bm-cmd-item-text">
                            <span className="bm-cmd-item-title">{item.title}</span>
                            {item.subtitle ? (
                              <span className="bm-cmd-item-subtitle">{item.subtitle}</span>
                            ) : null}
                          </span>
                          {item.shortcut ? (
                            <kbd className="bm-cmd-shortcut">{item.shortcut}</kbd>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            <div className="bm-cmd-footer">
              <span>↑↓ 选择 · ↵ 确认 · Esc 关闭</span>
              {flatItems.length > 0 ? (
                <span className="bm-cmd-count">{flatItems.length} 项可用</span>
              ) : null}
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body
  );
}
