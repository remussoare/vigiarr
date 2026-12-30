import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import type { PublicUser } from '@vigiarr/shared';
import { NAV_ITEMS, visibleItems } from './nav';
import { useFeatures } from '../ui/features';
import { NavIcon } from '../ui/DockerIcon';

interface Entry {
  id: string;
  label: string;
  group: string;
  icon: string;
  action: () => void;
}

/** Global Command Palette (⌘K / Ctrl+K) to jump to any page, sub-tab, container or action. */
export function CommandPalette({
  user,
  onOpenActivity,
}: {
  user: PublicUser;
  onOpenActivity: () => void;
}) {
  const { t } = useTranslation('nav');
  const nav = useNavigate();
  const qc = useQueryClient();
  const features = useFeatures();
  const isAdmin = user.role === 'admin';

  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!open) {
      setQ('');
      setIdx(0);
      return;
    }
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  const entries = useMemo<Entry[]>(() => {
    if (!open) return [];
    const list: Entry[] = [];
    const vis = visibleItems(isAdmin, 'rail', features, user.permissions);
    for (const item of vis) {
      const target = item.to ?? item.path;
      list.push({
        id: `nav:${item.id}`,
        label: t(item.labelKey),
        group: t('menu'),
        icon: item.icon,
        action: () => nav(target),
      });
      if (item.children) {
        for (const ch of item.children) {
          if (ch.adminOnly && !isAdmin) continue;
          list.push({
            id: `sub:${ch.path}`,
            label: `${t(item.labelKey)} › ${t(ch.labelKey)}`,
            group: t(item.labelKey),
            icon: ch.icon,
            action: () => nav(ch.path),
          });
        }
      }
    }
    list.push({
      id: 'account',
      label: t('myAccount'),
      group: t('menu'),
      icon: 'person',
      action: () => nav('/cuenta'),
    });
    list.push({
      id: 'activity',
      label: t('activity'),
      group: t('menu'),
      icon: 'vital_signs',
      action: () => onOpenActivity(),
    });

    // Cached containers (zero extra network requests)
    const cached = qc.getQueryData<{ containers?: { name: string }[] }>(['server', 'containers']);
    if (cached?.containers?.length) {
      for (const c of cached.containers) {
        list.push({
          id: `ctr:${c.name}`,
          label: c.name,
          group: 'Docker',
          icon: 'deployed_code',
          action: () => nav(`/docker/contenedores/${encodeURIComponent(c.name)}`),
        });
      }
    }
    return list;
  }, [open, isAdmin, features, t, nav, onOpenActivity, qc]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return entries.slice(0, 12);
    return entries.filter((e) => e.label.toLowerCase().includes(term) || e.group.toLowerCase().includes(term)).slice(0, 14);
  }, [entries, q]);

  useEffect(() => {
    setIdx(0);
  }, [q]);

  if (!open || typeof document === 'undefined') return null;

  const run = (entry?: Entry) => {
    if (!entry) return;
    setOpen(false);
    entry.action();
  };

  // Avoid unused import warning if NAV_ITEMS isn't referenced directly
  void NAV_ITEMS;

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-start justify-center pt-[14vh] px-4"
      onClick={() => setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('commandPalette.aria')}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-surface border border-border shadow-2xl overflow-hidden flex flex-col"
        style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}
      >
        <div className="flex items-center gap-2.5 px-4 h-12 border-b border-border">
          <span aria-hidden className="ms text-[20px] text-muted">search</span>
          <input
            ref={inputRef}
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                run(filtered[idx]);
              }
            }}
            placeholder={t('commandPalette.placeholder')}
            className="flex-1 bg-transparent border-0 outline-none text-sm text-ink placeholder:text-muted"
          />
          <kbd className="text-[11px] font-mono text-muted px-1.5 py-0.5 rounded bg-surface-2 border border-border">ESC</kbd>
        </div>
        <div className="max-h-[50vh] overflow-y-auto py-1.5">
          {filtered.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-muted">{t('commandPalette.empty')}</p>
          ) : (
            filtered.map((entry, i) => (
              <button
                key={entry.id}
                type="button"
                onMouseEnter={() => setIdx(i)}
                onClick={() => run(entry)}
                className={`w-full flex items-center gap-3 px-4 py-2.5 text-left text-sm transition-colors ${
                  i === idx ? 'bg-surface-2 text-ink font-semibold' : 'text-ink/85 hover:bg-surface-2/60'
                }`}
              >
                <NavIcon icon={entry.icon} className="text-[19px] text-muted shrink-0" />
                <span className="flex-1 truncate">{entry.label}</span>
                <span className="text-[11px] text-muted shrink-0">{entry.group}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
