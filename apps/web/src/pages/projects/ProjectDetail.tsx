import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../api';
import { Button, Card, ErrorText, Field, errorText, useConfirm } from '../../ui/kit';
import { subscribe } from '../../live/useLive';
import { useActivityFeed, type ActivityItem } from '../../activity/useActivity';
import type { FileContent, ProjectDetail as Detail } from './types';
import { ProjectExplorer } from './ProjectExplorer';
import { ProjectGitDeployModal } from './ProjectGitDeployModal';

function ago(ts: number) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return i18n.t('projects:detail.ago.seconds');
  if (s < 3600) return i18n.t('projects:detail.ago.min', { count: Math.round(s / 60) });
  if (s < 86400) return i18n.t('projects:detail.ago.hours', { count: Math.round(s / 3600) });
  return i18n.t('projects:detail.ago.days', { count: Math.round(s / 86400) });
}

function projectStatusInfo(status: Detail['status']) {
  const label = (k: string) => i18n.t(`projects:detail.projectState.${k}`);
  switch (status) {
    case 'running':
      return { label: label('running'), color: 'var(--ok)' };
    case 'stopped':
      return { label: label('stopped'), color: 'var(--muted)' };
    case 'partial':
      return { label: label('partial'), color: 'var(--warn)' };
    case 'unlinked':
      return { label: label('unlinked'), color: 'var(--muted)' };
    default:
      return { label: label('unknown'), color: 'var(--muted)' };
  }
}

function containerStateInfo(state?: string) {
  const label = (k: string) => i18n.t(`projects:detail.containerState.${k}`);
  switch (state?.toLowerCase()) {
    case 'running':
      return { label: label('running'), color: 'var(--ok)' };
    case 'restarting':
      return { label: label('restarting'), color: 'var(--warn)' };
    case 'paused':
      return { label: label('paused'), color: 'var(--muted)' };
    case 'dead':
      return { label: label('dead'), color: 'var(--error)' };
    case 'exited':
    case 'stopped':
      return { label: label('exited'), color: 'var(--muted)' };
    case 'created':
      return { label: label('created'), color: 'var(--muted)' };
    default:
      return { label: state ?? label('none'), color: 'var(--muted)' };
  }
}

function ContainerStateBadge({ state }: { state?: string }) {
  const info = containerStateInfo(state);
  return (
    <span className="inline-flex items-center gap-1.5 text-xs">
      <span className="w-2 h-2 rounded-full shrink-0" style={{ background: info.color }} />
      <span>{info.label}</span>
    </span>
  );
}

interface EditorState {
  path: string;
  content: string;
  mtime: number;
  dirty: boolean;
}

interface LiveResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

const cursorPos = (el: HTMLTextAreaElement | null): [number, number] => {
  if (!el) return [1, 1];
  const upto = el.value.slice(0, el.selectionStart ?? 0).split('\n');
  return [upto.length, (upto[upto.length - 1] ?? '').length + 1];
};

type LoadedFile = FileContent | { missing: boolean; mtime?: number; content?: string };

function useEditor(name: string, path: string | null, revealEnv: boolean) {
  const [ed, setEd] = useState<EditorState | null>(null);
  const [cursor, setCursor] = useState<[number, number]>([1, 1]);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const q = useQuery<LoadedFile>({
    queryKey: ['admin', 'projects', name, 'file', path ?? '', revealEnv ? 'reveal' : ''],
    queryFn: async (): Promise<LoadedFile> => {
      if (!path) throw new Error('sin fichero');
      if (path === '.env' && revealEnv) {
        return api<{ missing: boolean; mtime?: number; content?: string }>(`/admin/projects/${encodeURIComponent(name)}/env?reveal=1`);
      }
      return api<FileContent>(`/admin/projects/${encodeURIComponent(name)}/files?path=${encodeURIComponent(path)}`);
    },
    enabled: !!path,
    retry: false,
    staleTime: 0,
  });
  useEffect(() => {
    if (!path) {
      setEd(null);
      return;
    }
    const d = q.data;
    if (d && 'content' in d && typeof d.content === 'string') {
      const mtime = 'mtime' in d && typeof d.mtime === 'number' ? d.mtime : 0;
      setEd((prev) => (prev && prev.path === path ? prev : { path, content: d.content as string, mtime, dirty: false }));
    } else if (d && 'missing' in d && d.missing) {
      setEd((prev) => (prev && prev.path === path ? prev : { path, content: '', mtime: 0, dirty: false }));
    }
  }, [q.data, path]);
  const syncScroll = () => {
    if (areaRef.current && gutterRef.current) gutterRef.current.scrollTop = areaRef.current.scrollTop;
  };
  const track = () => {
    syncScroll();
    setCursor(cursorPos(areaRef.current));
  };
  return { ed, setEd, cursor, areaRef, gutterRef, track, syncScroll, query: q };
}

export interface ResolvedComposeError {
  message: string;
  line: number | null;
}

/**
 * Finds the 1-based line number of a dotted YAML path (e.g. `services.web.ports.0` or
 * `services.db.extra_key`) by walking the indentation hierarchy of a Compose file.
 */
function findYamlPathLine(content: string, segments: string[]): number | null {
  if (!segments.length || !content) return null;
  const rawLines = content.split('\n');
  const stack: Array<{ indent: number; key: string }> = [];
  let bestLine: number | null = null;
  let bestDepth = 0;
  let seqIndex = -1;
  let seqParentDepth = -1;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;

    // Pop keys with indent >= current
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }

    // List item under currently matched parent (e.g. `services.web.ports.0`)
    if (trimmed.startsWith('- ') || trimmed === '-') {
      const parentMatches =
        stack.length > 0 &&
        stack.length < segments.length &&
        stack.every((s, idx) => s.key === segments[idx]);
      if (parentMatches) {
        if (seqParentDepth !== stack.length) {
          seqParentDepth = stack.length;
          seqIndex = 0;
        } else {
          seqIndex += 1;
        }
        const wantedIdx = Number(segments[stack.length]);
        if (Number.isInteger(wantedIdx) && seqIndex === wantedIdx) {
          return i + 1;
        }
      }
      continue;
    }

    const keyMatch = /^["']?([^"':#\s][^"':#]*?)["']?\s*:/.exec(trimmed);
    if (!keyMatch) continue;
    const key = keyMatch[1].trim();
    stack.push({ indent, key });
    seqParentDepth = -1;
    seqIndex = -1;

    // Check how many leading segments match the current stack
    if (stack.length <= segments.length && stack.every((s, idx) => s.key === segments[idx])) {
      if (stack.length > bestDepth) {
        bestDepth = stack.length;
        bestLine = i + 1;
      }
      if (stack.length === segments.length) {
        return i + 1;
      }
    }
  }
  return bestLine;
}

function cleanComposeError(err: string): string {
  return err.replace(/^validating\s+\S+:\s*/i, '').trim() || err.trim();
}

export function resolveComposeErrors(errors: string[], content?: string): ResolvedComposeError[] {
  const maxLine = content ? content.split('\n').length : 0;
  return errors.map((raw) => {
    const message = cleanComposeError(raw);
    let line: number | null = null;

    // 1. Explicit line number: "yaml: line 4:", "on line 12:", "error at :25:"
    const explicit = /(?:line\s*[:\s]?\s*|(?:^|[\s(]):)(\d+)(?::|,|\s|$)/i.exec(raw);
    if (explicit) {
      const n = Number(explicit[1]);
      if (n > 0 && (!maxLine || n <= maxLine)) line = n;
    }

    // 2. Fallback: map Compose schema path (e.g. `services.web.ports.0`, `services.db Additional property foo`)
    if (line === null && content) {
      const addProp = /additional property\s+['"`]?([^\s'"`]+)['"`]?\s+is not allowed/i.exec(message);
      const pathMatch = /\b((?:services|volumes|networks|configs|secrets)(?:\.[A-Za-z0-9_.-]+)*)\b/.exec(message);
      if (pathMatch) {
        const segs = pathMatch[1].split('.').filter(Boolean);
        if (addProp) {
          line = findYamlPathLine(content, [...segs, addProp[1]]) ?? findYamlPathLine(content, segs);
        } else {
          line = findYamlPathLine(content, segs);
        }
      } else if (addProp) {
        line = findYamlPathLine(content, [addProp[1]]);
      }
    }

    return { message, line };
  });
}

export function extractErrorLines(errors: string[], content?: string): Set<number> {
  const set = new Set<number>();
  for (const item of resolveComposeErrors(errors, content)) {
    if (item.line != null && item.line > 0) set.add(item.line);
  }
  return set;
}

function EditorPane({ title, ed, onChange, cursor, areaRef, gutterRef, track, syncScroll, live, children }: {
  title: string;
  ed: EditorState | null;
  onChange: (content: string) => void;
  cursor: [number, number];
  areaRef: React.RefObject<HTMLTextAreaElement | null>;
  gutterRef: React.RefObject<HTMLDivElement | null>;
  track: () => void;
  syncScroll: () => void;
  live: LiveResult | null;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation('projects');
  const highlightRef = useRef<HTMLDivElement>(null);
  const lines = ed ? ed.content.split('\n').length : 0;
  const isEmpty = !ed?.content.trim();
  const resolvedErrors = useMemo(
    () => (live?.errors && !isEmpty ? resolveComposeErrors(live.errors, ed?.content) : []),
    [live?.errors, isEmpty, ed?.content],
  );
  const errorLines = useMemo(() => {
    const s = new Set<number>();
    for (const r of resolvedErrors) if (r.line != null) s.add(r.line);
    return s;
  }, [resolvedErrors]);
  const errorByLine = useMemo(() => {
    const m = new Map<number, string>();
    for (const r of resolvedErrors) {
      if (r.line != null && !m.has(r.line)) m.set(r.line, r.message);
    }
    return m;
  }, [resolvedErrors]);

  if (!ed) return null;

  const handleScroll = () => {
    syncScroll();
    if (areaRef.current && highlightRef.current) {
      highlightRef.current.scrollTop = areaRef.current.scrollTop;
    }
  };

  const jumpToLine = (lineNum: number) => {
    const el = areaRef.current;
    if (!el) return;
    const parts = ed.content.split('\n');
    const clamped = Math.max(1, Math.min(lineNum, parts.length));
    let offset = 0;
    for (let i = 0; i < clamped - 1; i++) offset += parts[i].length + 1;
    const end = offset + (parts[clamped - 1]?.length ?? 0);
    el.focus();
    el.setSelectionRange(offset, end);
    const targetTop = Math.max(0, (clamped - 4) * 21);
    el.scrollTop = targetTop;
    handleScroll();
    track();
  };

  return (
    <div className="min-w-0 flex flex-col flex-1 h-full min-h-0 overflow-hidden">
      <div className="flex items-center gap-2 mb-2 shrink-0">
        <span className="font-mono text-xs font-semibold truncate">{title}</span>
        {live && !live.ok && live.errors.length > 0 && !isEmpty && (
          <button
            type="button"
            onClick={() => {
              const firstLine = resolvedErrors.find((e) => e.line != null)?.line;
              if (firstLine) jumpToLine(firstLine);
            }}
            className="bg-error/15 text-error px-2 py-0.5 rounded-full text-[11px] font-semibold hover:bg-error/25 transition-colors cursor-pointer"
          >
            {errorLines.size > 0 ? t('detail.editor.errorRows', { rows: Array.from(errorLines).join(', ') }) : t('detail.editor.errorCount', { count: live.errors.length })}
          </button>
        )}
        {ed.dirty && <span className="text-xs font-bold text-warn">● {t('detail.unsaved')}</span>}
        {children}
      </div>
      <div className="rounded-2xl rounded-b-none bg-[#11141c] text-[#d7e3f4] overflow-hidden flex-1 min-h-0 flex flex-col border border-[#282e3d]">
        <div className="flex flex-1 min-h-0 overflow-hidden">
          <div ref={gutterRef} className="flex-none w-12 h-full overflow-hidden py-3 text-right pr-2 font-mono text-[11.5px] leading-[21px] text-[#5b6478] select-none bg-[#0a0d14] border-r border-[#1e2330]">
            {Array.from({ length: lines }, (_, i) => {
              const lineNum = i + 1;
              const hasErr = !isEmpty && errorLines.has(lineNum);
              return (
                <div
                  key={lineNum}
                  onClick={hasErr ? () => jumpToLine(lineNum) : undefined}
                  className={hasErr ? 'text-error font-bold bg-error/20 px-0.5 rounded cursor-pointer' : undefined}
                  title={hasErr ? (errorByLine.get(lineNum) ?? t('detail.editor.errorLine', { n: lineNum })) : undefined}
                >
                  {hasErr ? `● ${lineNum}` : lineNum}
                </div>
              );
            })}
          </div>
          <div className="relative flex-1 min-w-0 h-full overflow-hidden">
            <div ref={highlightRef} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden py-3 font-mono text-[12.5px] leading-[21px]">
              {Array.from({ length: lines }, (_, i) => {
                const hasErr = !isEmpty && errorLines.has(i + 1);
                return (
                  <div
                    key={i}
                    className={hasErr ? 'h-[21px] w-full bg-red-500/15 border-l-2 border-red-500' : 'h-[21px] w-full'}
                  />
                );
              })}
            </div>
            <textarea
              ref={areaRef}
              value={ed.content}
              onChange={(e) => { onChange(e.target.value); }}
              onSelect={track}
              onKeyUp={track}
              onClick={track}
              onScroll={handleScroll}
              spellCheck={false}
              aria-label={title}
              className="relative z-10 w-full bg-transparent py-3 pl-2 pr-3 font-mono text-[12.5px] leading-[21px] outline-none resize-none h-full whitespace-pre overflow-y-auto"
            />
          </div>
        </div>
      </div>
      {live && !live.ok && resolvedErrors.length > 0 && !isEmpty && (
        <div role="alert" className="bg-[#1b1116] border-x border-t border-error/30 px-3 py-2 max-h-28 overflow-y-auto flex flex-col gap-1 shrink-0">
          {resolvedErrors.map((err, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => err.line && jumpToLine(err.line)}
              className={`flex items-start gap-2 text-left text-[11.5px] font-mono leading-snug rounded px-1.5 py-0.5 ${
                err.line ? 'hover:bg-error/15 cursor-pointer' : 'cursor-default'
              }`}
            >
              {err.line != null && (
                <span className="shrink-0 px-1.5 py-0.2 rounded bg-error/20 text-[#ff9d9d] font-bold">
                  L{err.line}
                </span>
              )}
              <span className="text-[#ffb4b4] break-words">{err.message}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex gap-3 items-center bg-[#11141c] text-[#8a90a2] font-mono text-[11px] px-3 py-2 rounded-b-2xl border-t border-[#1e2330] shrink-0">
        {isEmpty ? (
          <span className="text-muted">{t('detail.editor.empty')}</span>
        ) : live ? (
          <>
            {live.errors.length ? <span className="text-[#ff9d9d]">● {t('detail.editor.errors', { count: live.errors.length })}</span> : <span className="text-[#9ece8a]">● {t('detail.editor.errors', { count: 0 })}</span>}
            {live.warnings.length > 0 && <span className="text-[#ffd98a]">{t('detail.editor.warnings', { count: live.warnings.length })}</span>}
          </>
        ) : (
          <span>{t('detail.editor.validating')}</span>
        )}
        <span className="flex-1" />
        <span>{t('detail.editor.cursor', { line: cursor[0], col: cursor[1] })}</span>
      </div>
    </div>
  );
}

function DeleteProjectDialog({
  name,
  onClose,
  onConfirm,
  isPending,
}: {
  name: string;
  onClose: () => void;
  onConfirm: (volumes: boolean) => void;
  isPending: boolean;
}) {
  const { t } = useTranslation('projects');
  const [typed, setTyped] = useState('');
  const [volumes, setVolumes] = useState(false);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('detail.delete.aria', { name })}
        onClick={(e) => e.stopPropagation()}
        className="bg-surface text-ink border border-border rounded-2xl p-6 w-full max-w-md flex flex-col gap-4 shadow-2xl"
        style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}
      >
        <div className="flex items-center justify-between pb-2 border-b border-border text-error">
          <div className="flex items-center gap-2">
            <span className="ms text-[22px]">delete_forever</span>
            <h3 className="font-title text-base font-bold text-ink">{t('detail.delete.title', { name })}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('detail.close')}
            className="w-7 h-7 rounded-full grid place-items-center hover:bg-surface-2 text-muted hover:text-ink transition-colors"
          >
            <span className="ms text-[18px]">close</span>
          </button>
        </div>

        <p className="text-xs text-muted leading-relaxed">
          <Trans i18nKey="detail.delete.note" ns="projects" values={{ name }} components={{ code: <code className="font-mono text-xs bg-surface-2 px-1 py-0.5 rounded" /> }} />
        </p>

        <label className="flex items-start gap-2.5 text-xs cursor-pointer p-3 rounded-xl bg-surface-2 border border-border hover:bg-surface-2 transition-colors select-none">
          <input
            type="checkbox"
            checked={volumes}
            onChange={(e) => setVolumes(e.target.checked)}
            className="mt-0.5 rounded border-border"
            aria-label={t('detail.delete.volumesAria')}
          />
          <div className="flex flex-col gap-0.5">
            <span className="font-semibold text-ink"><Trans i18nKey="detail.delete.volumes" ns="projects" components={{ code: <code className="font-mono text-[11px]" /> }} /></span>
            <span className="text-muted leading-normal">{t('detail.delete.volumesNote')}</span>
          </div>
        </label>

        <label className="flex flex-col gap-1.5 text-xs">
          <span className="text-muted"><Trans i18nKey="detail.delete.typeName" ns="projects" values={{ name }} components={{ name: <span className="font-mono font-bold text-ink select-all" /> }} /></span>
          <input
            aria-label={t('detail.delete.typeNameAria')}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={name}
            className="h-10 rounded-xl bg-surface-2 border border-border px-3 font-mono text-sm text-ink outline-none focus:border-error"
            autoFocus
          />
        </label>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border mt-1">
          <Button size="sm" variant="ghost" onClick={onClose} disabled={isPending}>
            {t('detail.cancel')}
          </Button>
          <button
            type="button"
            disabled={typed !== name || isPending}
            onClick={() => onConfirm(volumes)}
            className="kit-btn inline-flex items-center gap-1.5 h-9 px-4 rounded-full font-semibold text-sm disabled:opacity-40 transition-colors"
            style={{ background: 'var(--error)', color: '#ffffff' }}
          >
            {isPending ? (
              <>
                <span className="ms text-[16px] animate-spin">progress_activity</span>
                <span>{t('detail.delete.deleting')}</span>
              </>
            ) : (
              <>
                <span className="ms text-[16px]">delete</span>
                <span>{t('detail.delete.confirm')}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

function RenameProjectDialog({
  name,
  displayName,
  path,
  composeProjectName,
  id,
  onClose,
  onConfirm,
  isPending,
  error,
}: {
  name: string;
  displayName?: string;
  path?: string;
  composeProjectName?: string | null;
  id?: string;
  onClose: () => void;
  onConfirm: (newName: string) => void;
  isPending: boolean;
  error?: string | null;
}) {
  const { t } = useTranslation('projects');
  const initialName = displayName || name;
  const [newName, setNewName] = useState(initialName);
  const trimmed = newName.trim();
  const isValid = trimmed.length >= 1 && trimmed.length <= 128;
  const isChanged = trimmed !== initialName;
  const canSubmit = isValid && isChanged && !isPending;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('detail.rename.aria', { name: displayName || name })}
        onClick={(e) => e.stopPropagation()}
        className="bg-surface text-ink border border-border rounded-2xl p-6 w-full max-w-md flex flex-col gap-4 shadow-2xl"
        style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}
      >
        <div className="flex items-center justify-between pb-2 border-b border-border">
          <div className="flex items-center gap-2">
            <span className="ms text-[22px] text-muted">edit</span>
            <h3 className="font-title text-base font-bold text-ink">{t('detail.rename.title', { name: displayName || name })}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('detail.close')}
            className="w-7 h-7 rounded-full grid place-items-center hover:bg-surface-2 text-muted hover:text-ink transition-colors"
          >
            <span className="ms text-[18px]">close</span>
          </button>
        </div>

        <p className="text-xs text-muted leading-relaxed">
          <Trans i18nKey="detail.rename.note" ns="projects" components={{ strong: <strong /> }} />
        </p>

        <label className="flex flex-col gap-1.5 text-xs">
          <span className="text-muted">{t('detail.rename.newName')}</span>
          <input
            aria-label={t('detail.rename.newNameAria')}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            disabled={isPending}
            className="h-10 rounded-xl bg-surface-2 border border-border px-3 font-medium text-sm text-ink outline-none focus:ring-2 focus:ring-accent"
            autoFocus
          />
        </label>

        <div className="text-xs font-mono text-muted bg-surface-2 p-2.5 rounded-xl border border-border flex flex-col gap-1">
          <div>{t('detail.rename.folder')} <span className="text-ink font-semibold">{path || `/opt/stacks/${name}`}</span></div>
          {composeProjectName && (
            <div>{t('detail.rename.composeProject')} <span className="text-ink">{composeProjectName}</span></div>
          )}
          {id && (
            <div className="text-[11px] opacity-75">{t('detail.rename.internalId', { id })}</div>
          )}
        </div>

        {error && <ErrorText>{error}</ErrorText>}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border mt-1">
          <Button size="sm" variant="ghost" onClick={onClose} disabled={isPending}>
            {t('detail.cancel')}
          </Button>
          <Button
            size="sm"
            disabled={!canSubmit}
            onClick={() => onConfirm(trimmed)}
          >
            {isPending ? t('detail.rename.saving') : t('detail.rename.save')}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function ProjectDetail() {
  return <DetailInner />;
}

function DetailInner() {
  const { t } = useTranslation('projects');
  const { name = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { ask, dlg } = useConfirm();
  const [showTree, setShowTree] = useState(false);
  const [showEnv, setShowEnv] = useState(true);
  const [viewMode, setViewMode] = useState<'grouped' | 'split'>('split');
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [selPath, setSelPath] = useState<string | null>(null);
  const [showDockerModal, setShowDockerModal] = useState(false);
  const [showDeployModal, setShowDeployModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [showGitModal, setShowGitModal] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [pullAndRecreate, setPullAndRecreate] = useState(false);
  const [error, setError] = useState<string>();
  const [newPath, setNewPath] = useState('');
  const [newType, setNewType] = useState<'file' | 'dir'>('file');
  const [logs, setLogs] = useState<string>();
  const logsPreRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (logs && logsPreRef.current) {
      logsPreRef.current.scrollTop = logsPreRef.current.scrollHeight;
    }
  }, [logs]);

  const [composeLive, setComposeLive] = useState<LiveResult | null>(null);

  const [lastOp, setLastOp] = useState<string | null>(null);
  const [successAction, setSuccessAction] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [splitPct, setSplitPct] = useState(65);
  const [isDragging, setIsDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement>(null);

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: MouseEvent) => {
      if (!splitRef.current) return;
      const rect = splitRef.current.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const pct = (offsetX / rect.width) * 100;
      const clamped = Math.min(80, Math.max(20, Math.round(pct)));
      setSplitPct(clamped);
    };
    const onUp = () => setIsDragging(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isDragging]);

  const detailQ = useQuery({
    queryKey: ['admin', 'projects', name],
    queryFn: () => api<Detail>(`/admin/projects/${encodeURIComponent(name)}`),
    retry: false,
    refetchInterval: 4000,
  });

  useEffect(() => {
    const u1 = subscribe('docker.containers', () => qc.invalidateQueries({ queryKey: ['admin', 'projects', name] }));
    const u2 = subscribe('activity.now', () => {
      qc.invalidateQueries({ queryKey: ['admin', 'projects', name] });
      qc.invalidateQueries({ queryKey: ['admin', 'projects-deploys'] });
    });
    return () => {
      u1();
      u2();
    };
  }, [name, qc]);
  const detail = detailQ.data;
  const composeFile = detail?.composeFile ?? null;
  const hasEnv = Boolean(detail?.hasEnv || detail?.tree?.some((t) => t.path === '.env'));
  const isDeployed = detail?.status === 'running' || detail?.status === 'partial';
  const isRunning = isDeployed || (detail?.containers?.running ?? 0) > 0;

  const { running: runningActivities, history: activityHistory } = useActivityFeed();
  const [dismissedFailId, setDismissedFailId] = useState<string | null>(null);
  const [viewLogActivity, setViewLogActivity] = useState<ActivityItem | null>(null);
  const [copiedLog, setCopiedLog] = useState(false);

  const activeActivity = useMemo(() => {
    return runningActivities.find((a) => {
      if (a.target === `project:${name}` || (detail?.id && a.target === `project:${detail.id}`)) return true;
      if (a.target?.startsWith('project:') && a.target.endsWith(`:${name}`)) return true;
      if (a.title && a.title.startsWith(`${name} ·`)) return true;
      return false;
    });
  }, [runningActivities, name, detail?.id]);

  const activeStep = useMemo(() => {
    if (!activeActivity?.steps?.length) return null;
    const inProg = activeActivity.steps.find((s) => s.ok === null);
    return inProg ?? activeActivity.steps[activeActivity.steps.length - 1];
  }, [activeActivity]);

  const recentFailure = useMemo(() => {
    return activityHistory.find((a) => {
      if (a.status !== 'failed') return false;
      const match =
        a.target === `project:${name}` ||
        (detail?.id && a.target === `project:${detail.id}`) ||
        (a.target?.startsWith('project:') && a.target.endsWith(`:${name}`)) ||
        (a.title && a.title.startsWith(`${name} ·`));
      if (!match) return false;
      return Date.now() - (a.finishedAt || a.startedAt) < 15 * 60 * 1000;
    });
  }, [activityHistory, name, detail?.id]);


  useEffect(() => {
    setSelPath(null);
    setOpenTabs([]);
  }, [name]);

  useEffect(() => {
    if (detail && !hasEnv) {
      setViewMode('grouped');
      setShowEnv(false);
      setOpenTabs((prev) => prev.filter((t) => t !== '.env'));
    }
  }, [detail, hasEnv]);

  useEffect(() => {
    if (composeFile && openTabs.length === 0) {
      if (viewMode === 'split' && hasEnv) {
        setOpenTabs([composeFile, '.env']);
      } else {
        setOpenTabs([composeFile]);
      }
    }
  }, [composeFile, viewMode, openTabs.length, hasEnv]);

  const activePath = selPath ?? (openTabs.find((t) => t !== '.env') ?? composeFile);
  const main = useEditor(name, activePath, false);
  const env = useEditor(name, showEnv && hasEnv ? '.env' : null, true);
  const errorFilesMap = useMemo(() => {
    const map = new Map<string, number>();
    if (composeLive && composeLive.errors.length > 0 && composeFile) {
      map.set(composeFile, composeLive.errors.length);
    }
    return map;
  }, [composeLive, composeFile]);
  const envData = env.query.data;
  const envMissing = !!(envData && 'missing' in envData && envData.missing);

  const setMain = (content: string) => main.setEd((e) => (e ? { ...e, content, dirty: true } : e));
  const setEnv = (content: string) => env.setEd((e) => (e ? { ...e, content, dirty: true } : e));

  // Live validation of the compose file while typing (buffer, without touching the project).
  useEffect(() => {
    if (!main.ed || !composeFile || main.ed.path !== composeFile) {
      setComposeLive(null);
      return;
    }
    const content = main.ed.content;
    if (!content.trim()) {
      setComposeLive({ ok: true, errors: [], warnings: [] });
      return;
    }
    const h = setTimeout(async () => {
      try {
        const r = await api<LiveResult>(`/admin/projects/${encodeURIComponent(name)}/validate`, { method: 'POST', json: { content } });
        setComposeLive(r);
      } catch {
        setComposeLive(null);
      }
    }, 800);
    return () => clearTimeout(h);
  }, [main.ed?.content, composeFile, name]);

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ['admin', 'projects'] });
    main.query.refetch();
    env.query.refetch();
  };

  const saveDirty = async (): Promise<{ path: string; content: string; baseMtime?: number }[]> => {
    const out: { path: string; content: string; baseMtime?: number }[] = [];
    if (main.ed?.dirty) {
      const r = await api<{ mtime: number }>(`/admin/projects/${encodeURIComponent(name)}/files?path=${encodeURIComponent(main.ed.path)}`, {
        method: 'PUT', json: { content: main.ed.content, baseMtime: main.ed.mtime },
      });
      main.setEd({ ...main.ed, mtime: r.mtime, dirty: false });
      out.push({ path: main.ed.path, content: main.ed.content });
    }
    if (openTabs.includes('.env') && env.ed?.dirty) {
      const r = await api<{ mtime: number }>(`/admin/projects/${encodeURIComponent(name)}/env`, {
        method: 'PUT', json: { content: env.ed.content, baseMtime: env.ed.mtime || undefined },
      });
      env.setEd({ ...env.ed, mtime: r.mtime, dirty: false });
      out.push({ path: '.env', content: env.ed.content });
    }
    return out;
  };

  const save = useMutation({
    mutationFn: saveDirty,
    onSuccess: () => {
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 2500);
      invalidateAll();
    },
    onError: (e) => setError((e as ApiError).code),
  });
  const deploy = useMutation({
    mutationFn: async (opts?: { pull?: boolean; recreate?: boolean }) => {
      const saved = await saveDirty().catch((e) => {
        throw e;
      });
      return api<{ runId: number }>(`/admin/projects/${encodeURIComponent(name)}/deploy`, {
        method: 'POST',
        json: { save: saved, pull: opts?.pull, recreate: opts?.recreate },
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['server', 'activity'] });
      setSuccessAction('deploy');
      setTimeout(() => setSuccessAction(null), 2500);
      invalidateAll();
    },
    onError: (e) => setError((e as ApiError).code),
  });
  const op = useMutation({
    mutationFn: (o: string) =>
      o === 'build'
        ? api(`/admin/projects/${encodeURIComponent(name)}/build`, { method: 'POST', json: {} })
        : api(`/admin/projects/${encodeURIComponent(name)}/operation`, { method: 'POST', json: { op: o } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['server', 'activity'] });
      if (lastOp) {
        setSuccessAction(lastOp);
        setTimeout(() => setSuccessAction(null), 2500);
      }
    },
    onError: (e) => setError((e as ApiError).code),
  });

  const isDeploying = Boolean(
    deploy.isPending ||
    activeActivity?.kind === 'project_deploy'
  );

  const deployLabel = useMemo(() => {
    if (!isDeploying) return t('detail.deploy.label');
    const stepText = (activeStep?.label || '').toLowerCase();
    if (stepText.includes('recreando') || stepText.includes('recreate')) return t('detail.deploy.recreating');
    if (stepText.includes('descargando') || stepText.includes('pull')) return t('detail.deploy.pulling');
    if (stepText.includes('construyendo') || stepText.includes('build')) return t('detail.deploy.building');
    if (stepText.includes('validando')) return t('detail.deploy.validating');
    if (stepText.includes('guardando')) return t('detail.deploy.saving');
    if (pullAndRecreate) return t('detail.deploy.recreating');
    return t('detail.deploy.deploying');
  }, [isDeploying, isDeployed, activeStep, pullAndRecreate, t]);

  const isBuilding = Boolean(
    (op.isPending && lastOp === 'build') ||
    activeActivity?.kind === 'project_build'
  );

  const isOpRunning = (targetOp: 'start' | 'stop' | 'restart') => {
    if (op.isPending && lastOp === targetOp) return true;
    if (activeActivity?.kind === 'project_operation') {
      const opInDetails = (activeActivity.details as any)?.op;
      if (opInDetails) return opInDetails === targetOp;
      const stepText = (activeStep?.label || '').toLowerCase();
      if (targetOp === 'start' && (stepText.includes('start') || stepText.includes('iniciar'))) return true;
      if (targetOp === 'stop' && (stepText.includes('stop') || stepText.includes('detener'))) return true;
      if (targetOp === 'restart' && (stepText.includes('restart') || stepText.includes('reiniciar'))) return true;
    }
    return false;
  };

  const isBusy = Boolean(activeActivity || deploy.isPending || op.isPending);
  const loadLogs = useMutation({
    mutationFn: () => api<{ logs: string }>(`/admin/projects/${encodeURIComponent(name)}/logs?tail=200`),
    onSuccess: (r) => setLogs(r.logs),
    onError: (e) => setError((e as ApiError).code),
  });
  const createEntry = useMutation({
    mutationFn: (args?: { path?: string; type?: 'file' | 'dir' }) =>
      api(`/admin/projects/${encodeURIComponent(name)}/files`, {
        method: 'POST',
        json: { path: args?.path ?? newPath, type: args?.type ?? newType },
      }),
    onSuccess: () => {
      setNewPath('');
      qc.invalidateQueries({ queryKey: ['admin', 'projects', name] });
    },
    onError: (e) => setError((e as ApiError).code),
  });
  const removeEntry = useMutation({
    mutationFn: ({ path, dir }: { path: string; dir: boolean }) =>
      api(`/admin/projects/${encodeURIComponent(name)}/files?path=${encodeURIComponent(path)}${dir ? `&confirm=${encodeURIComponent(name)}` : ''}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'projects', name] }),
    onError: (e) => setError((e as ApiError).code),
  });
  const deleteProjectMutation = useMutation({
    mutationFn: (withVolumes: boolean) =>
      api(`/admin/projects/${encodeURIComponent(name)}${withVolumes ? '?volumes=1' : ''}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'projects'] });
      navigate('/docker/proyectos');
    },
    onError: (e) => setError((e as ApiError).code),
  });
  const renameProjectMutation = useMutation({
    mutationFn: async (newName: string) => {
      return await api<{ ok: true; id?: string; name: string; displayName?: string }>(
        `/admin/projects/${encodeURIComponent(detail?.id || name)}/rename`,
        { method: 'POST', json: { displayName: newName, newName } }
      );
    },
    onSuccess: () => {
      setShowRenameModal(false);
      setRenameError(null);
      qc.invalidateQueries({ queryKey: ['admin', 'projects'] });
    },
    onError: (e: any) => {
      const code = e?.code || e?.message || 'error';
      if (code === 'invalid_name' || code === 'invalid_body') setRenameError(t('detail.rename.invalid'));
      else setRenameError(t('detail.rename.error'));
    },
  });

  const askDeploy = () => {
    setPullAndRecreate(false);
    setShowDeployModal(true);
  };

  const openFile = (path: string) => {
    if (!openTabs.includes(path)) {
      setOpenTabs((prev) => [...prev, path]);
    }
    setSelPath(path);
    if (path === '.env') {
      setShowEnv(true);
    }
  };

  const closeTab = (path: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const doClose = () => {
      const nextTabs = openTabs.filter((t) => t !== path);
      setOpenTabs(nextTabs);
      if (path === '.env') {
        setShowEnv(false);
        if (viewMode === 'split') {
          setViewMode('grouped');
        }
      }
      if (activePath === path) {
        const remaining = nextTabs.filter((t) => t !== '.env');
        const nextActive = remaining[remaining.length - 1] ?? (nextTabs[0] ?? null);
        setSelPath(nextActive);
      }
    };

    const isDirty = (path === activePath && main.ed?.dirty) || (path === '.env' && env.ed?.dirty);
    if (isDirty) {
      ask({
        title: t('detail.closeTab.title', { path }),
        message: t('detail.closeTab.message'),
        confirmLabel: t('detail.closeTab.confirm'),
        danger: true,
        run: doClose,
      });
    } else {
      doClose();
    }
  };

  const askDelete = (path: string, dir: boolean) =>
    ask({
      title: dir ? t('detail.deleteEntry.folderTitle', { path }) : t('detail.deleteEntry.fileTitle', { path }),
      message: dir ? t('detail.deleteEntry.folderMessage') : undefined,
      confirmLabel: t('detail.deleteEntry.confirm'),
      danger: true,
      run: () => removeEntry.mutate({ path, dir }),
    });

  if (detailQ.isLoading) return <p className="text-muted text-sm">{t('detail.loading')}</p>;
  if (detailQ.isError || !detail) return <ErrorText>{errorText((detailQ.error as ApiError)?.code ?? 'not_found')}</ErrorText>;

  const dirty = !!(main.ed?.dirty || (openTabs.includes('.env') && env.ed?.dirty));
  const needsBuild = detail.services.some((s) => s.build);
  const stInfo = projectStatusInfo(detail.status);

  return (
    <div className="flex flex-col gap-2.5 flex-1 min-h-0 overflow-hidden mb-0 md:-mb-5 pb-1">
      <div className="flex gap-2 items-center flex-wrap shrink-0">
        <Link
          to="/docker/proyectos"
          className="kit-btn inline-flex items-center justify-center gap-1.5 h-[31px] px-3.5 text-xs rounded-full font-semibold bg-surface-2 text-ink hover:opacity-90"
        >
          <span className="ms text-[16px]">arrow_back</span>{t('detail.back')}
        </Link>
        <div className="flex items-center gap-1.5">
          <h2
            className="font-title text-2xl leading-none cursor-pointer select-none"
            onDoubleClick={() => setShowRenameModal(true)}
            title={t('detail.rename.hint')}
          >
            {detail.displayName || detail.name}
          </h2>
          <button
            type="button"
            aria-label={t('detail.rename.button')}
            title={t('detail.rename.button')}
            onClick={() => setShowRenameModal(true)}
            className="w-7 h-7 rounded-lg grid place-items-center text-muted hover:text-ink hover:bg-surface-2 transition-colors"
          >
            <span aria-hidden className="ms text-[16px]">edit</span>
          </button>
        </div>
        <span className="s-pill">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: stInfo.color }} />
          {stInfo.label}{detail.containers.total ? ` ${detail.containers.running}/${detail.containers.total}` : ''}
        </span>
        {detail.drift && (
          <span className="s-pill s-pill-warn">
            <span className="ms text-[16px]">sync_problem</span>{t('list.drift')}
          </span>
        )}
        {detail.valid === false && (
          <span className="s-pill s-pill-bad">
            <span className="ms text-[16px]">error</span>{t('detail.composeInvalid')}
          </span>
        )}
        <span className="flex-1" />
        <div className="flex gap-1.5 items-center flex-wrap">
          <Button
            size="sm"
            variant="ghost"
            className={`!h-[31px] !rounded-full transition-all duration-200 ${
              successAction === (isRunning ? 'stop' : 'start') ? '!text-ok bg-ok/10' : ''
            }`}
            onClick={() => {
              const nextOp = isRunning ? 'stop' : 'start';
              setLastOp(nextOp);
              op.mutate(nextOp);
            }}
            disabled={isBusy}
            title={isRunning ? t('detail.ops.stopTitle') : t('detail.ops.startTitle')}
          >
            <span className={`ms text-[17px] ${
              isOpRunning('start') || isOpRunning('stop')
                ? 'animate-spin'
                : successAction === (isRunning ? 'stop' : 'start')
                ? 'animate-pulse text-ok'
                : ''
            }`}>
              {isOpRunning('start') || isOpRunning('stop')
                ? 'progress_activity'
                : isRunning
                ? 'stop'
                : 'play_arrow'}
            </span>
            {isOpRunning('stop') ? t('detail.ops.stopping') : isOpRunning('start') ? t('detail.ops.starting') : isRunning ? t('detail.ops.stop') : t('detail.ops.start')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={`!h-[31px] !rounded-full transition-all duration-200 ${
              successAction === 'restart' ? '!text-ok bg-ok/10' : ''
            }`}
            onClick={() => {
              setLastOp('restart');
              op.mutate('restart');
            }}
            disabled={isBusy}
            title={t('detail.ops.restartTitle')}
          >
            <span className={`ms text-[17px] ${
              isOpRunning('restart')
                ? 'animate-spin'
                : successAction === 'restart'
                ? 'animate-pulse text-ok'
                : ''
            }`}>
              {isOpRunning('restart') ? 'progress_activity' : 'restart_alt'}
            </span>
            {isOpRunning('restart') ? t('detail.ops.restarting') : t('detail.ops.restart')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="!h-[31px] !rounded-full"
            onClick={() => setShowGitModal(true)}
            title={t('detail.git.buttonTitle')}
          >
            <span aria-hidden className="ms text-[17px]">deployed_code_update</span>
            {t('detail.git.button')}
          </Button>
          {needsBuild && (
            <Button
              size="sm"
              variant="ghost"
              className={`!h-[31px] !rounded-full transition-all duration-200 ${
                successAction === 'build' ? '!text-ok bg-ok/10' : ''
              }`}
              onClick={() => {
                setLastOp('build');
                op.mutate('build');
              }}
              disabled={isBusy}
              title={t('detail.ops.buildTitle')}
            >
              <span className={`ms text-[17px] ${
                isBuilding
                  ? 'animate-spin'
                  : successAction === 'build'
                  ? 'animate-pulse text-ok'
                  : ''
              }`}>
                {isBuilding ? 'progress_activity' : 'construction'}
              </span>
              {isBuilding ? t('detail.deploy.building') : t('detail.ops.build')}
            </Button>
          )}
          <Button
            size="sm"
            className={`!h-[31px] !rounded-full transition-all duration-200 ${
              successAction === 'deploy' ? '!text-ok bg-ok/10' : ''
            }`}
            onClick={askDeploy}
            disabled={!composeFile || isBusy}
            title={isDeployed ? t('detail.deploy.redeployTitle') : t('detail.deploy.deployTitle')}
          >
            <span className={`ms text-[17px] ${
              isDeploying
                ? 'animate-spin'
                : successAction === 'deploy'
                ? 'animate-pulse text-ok'
                : ''
            }`}>
              {isDeploying ? 'progress_activity' : 'rocket_launch'}
            </span>
            {deployLabel}
          </Button>
        </div>
      </div>
      {error && <ErrorText>{errorText(error)}</ErrorText>}

      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 flex-wrap">
          <label className="c-tog inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              className="sr-only"
              checked={showTree}
              onChange={(e) => setShowTree(e.target.checked)}
              aria-label={t('detail.explorer')}
            />
            <span aria-hidden className="c-sw" />
            <span className="text-sm font-medium">{t('detail.explorer')}</span>
          </label>

          <button
            type="button"
            onClick={() => setShowDockerModal(true)}
            className="kit-btn inline-flex items-center gap-1.5 h-[31px] px-3 text-xs font-semibold rounded-full bg-surface-2 text-ink hover:bg-[var(--surface-2)] transition-colors"
            title={t('detail.linked.buttonTitle')}
          >
            <span className="ms text-[16px]">deployed_code</span>
            <span>{t('detail.linked.button', { count: (detail.linkedContainers ?? []).length })}</span>
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          <span className="text-muted text-xs font-mono">
            {detail.path || `/opt/stacks/${detail.name}`}
            {detail.composeProjectName && detail.composeProjectName !== detail.name ? ` · ${t('detail.pathInfo.compose', { name: detail.composeProjectName })}` : ''}
            {detail.displayName && detail.displayName !== detail.name ? ` · ${t('detail.pathInfo.folder', { name: detail.name })}` : ''}
            {` · ${t('detail.pathInfo.files', { count: detail.fileCount })}`}
          </span>
          <button
            type="button"
            onClick={() => setShowDeleteModal(true)}
            className="kit-btn inline-flex items-center gap-1.5 h-[31px] px-3 text-xs font-semibold rounded-full bg-error/10 text-error hover:bg-error/20 transition-colors"
            title={t('detail.delete.buttonTitle')}
          >
            <span className="ms text-[16px]">delete</span>
            <span>{t('detail.delete.button')}</span>
          </button>
        </div>
      </div>

      <div className="flex gap-3 items-stretch flex-1 min-h-0 overflow-hidden">
        {showTree && (
          <ProjectExplorer
            tree={detail.tree ?? []}
            activeFile={viewMode === 'grouped' && activePath === '.env' ? '.env' : (main.ed?.path ?? null)}
            errorFiles={errorFilesMap}
            onSelectFile={(path) => openFile(path)}
            onCreateFile={(path) => createEntry.mutate({ path, type: 'file' })}
            onCreateDir={(path) => createEntry.mutate({ path, type: 'dir' })}
            onDelete={(path, dir) => askDelete(path, dir)}
            isOpen={showTree}
            onToggleOpen={() => setShowTree(false)}
          />
        )}

        <Card className="!p-3.5 flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          <div className="flex gap-2 items-center justify-between flex-wrap mb-2.5 pb-2 border-b border-border shrink-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] font-bold tracking-wider text-muted uppercase mr-1">{t('detail.tabs.title')}</span>

              {openTabs.map((tabPath) => {
                if (tabPath === '.env' && !hasEnv) return null;
                const isActive = viewMode === 'grouped' ? activePath === tabPath : (tabPath !== '.env' ? activePath === tabPath : false);
                const isEnvFile = tabPath === '.env';
                const isCompose = tabPath === composeFile;
                const isDirty = isEnvFile ? env.ed?.dirty : (main.ed?.path === tabPath && main.ed?.dirty);
                const hasErr = isCompose && composeLive && composeLive.errors.length > 0;
                const icon = isEnvFile ? 'lock' : tabPath.endsWith('.sh') ? 'terminal' : 'description';

                return (
                  <div
                    key={tabPath}
                    className={`kit-btn inline-flex items-center gap-1.5 h-7 pl-2.5 pr-1.5 text-[11px] font-semibold rounded-full transition-colors ${
                      isActive || (viewMode === 'split' && isEnvFile && showEnv)
                        ? 'bg-selected-bg text-selected-ink shadow-sm'
                        : 'bg-surface-2 text-ink hover:bg-[var(--surface-2)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelPath(tabPath);
                        if (isEnvFile) setShowEnv(true);
                      }}
                      className="inline-flex items-center gap-1.5 focus:outline-none"
                    >
                      <span className="ms text-[14px]">{icon}</span>
                      <span className="font-mono text-[11px] tracking-tight">{tabPath}</span>
                      {isDirty && <span className="text-warn font-bold text-[9px]">●</span>}
                      {hasErr && (
                        <span className="bg-error text-white text-[9px] px-1.5 py-0.2 rounded-full font-sans font-bold">
                          {t('detail.tabs.errors', { count: composeLive.errors.length })}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => closeTab(tabPath, e)}
                      className="w-4 h-4 rounded-full grid place-items-center hover:bg-black/10 dark:hover:bg-white/20 transition-colors ml-0.5 text-muted hover:text-ink"
                      title={t('detail.tabs.close', { path: tabPath })}
                      aria-label={t('detail.tabs.close', { path: tabPath })}
                    >
                      <span className="ms text-[13px]">close</span>
                    </button>
                  </div>
                );
              })}

              {dirty ? <span className="text-[11px] font-bold text-warn ml-2">● {t('detail.unsaved')}</span> : <span className="text-[11px] text-muted ml-2">{t('detail.noChanges')}</span>}
            </div>

            <div className="flex items-center gap-2">
              {hasEnv && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="!h-8 !rounded-full"
                  onClick={() => {
                    if (viewMode === 'split') {
                      setViewMode('grouped');
                    } else {
                      setViewMode('split');
                      setShowEnv(true);
                      if (!openTabs.includes('.env')) {
                        setOpenTabs((prev) => [...prev, '.env']);
                      }
                    }
                  }}
                  title={viewMode === 'split' ? t('detail.tabs.groupTitle') : t('detail.tabs.splitTitle')}
                >
                  <span className="ms text-[15px]">{viewMode === 'split' ? 'tab' : 'vertical_split'}</span>
                  <span>{viewMode === 'split' ? t('detail.tabs.group') : t('detail.tabs.split')}</span>
                </Button>
              )}
              <Button
                size="sm"
                className={`!h-8 !rounded-full transition-all duration-200 ${
                  saveSuccess ? '!text-ok bg-ok/10' : ''
                }`}
                onClick={() => save.mutate()}
                disabled={!dirty || save.isPending}
              >
                <span className={`ms text-[16px] ${
                  save.isPending
                    ? 'animate-spin'
                    : saveSuccess
                    ? 'animate-pulse text-ok'
                    : ''
                }`}>
                  {save.isPending ? 'progress_activity' : 'save'}
                </span>
                {t('detail.save')}
              </Button>
            </div>
          </div>

          {viewMode === 'grouped' || !hasEnv ? (
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
              {activePath === '.env' && hasEnv ? (
                <EditorPane
                  title={`.env${envMissing ? ` ${t('detail.envNew')}` : ''}`}
                  ed={env.ed}
                  onChange={setEnv}
                  cursor={env.cursor}
                  areaRef={env.areaRef}
                  gutterRef={env.gutterRef}
                  track={env.track}
                  syncScroll={env.syncScroll}
                  live={env.ed ? { ok: true, errors: [], warnings: [] } : null}
                >
                  <span className="text-muted text-[11px]">{t('detail.envAtomic')}</span>
                </EditorPane>
              ) : main.ed ? (
                <EditorPane
                  title={main.ed.path}
                  ed={main.ed}
                  onChange={setMain}
                  cursor={main.cursor}
                  areaRef={main.areaRef}
                  gutterRef={main.gutterRef}
                  track={main.track}
                  syncScroll={main.syncScroll}
                  live={main.ed.path === composeFile ? composeLive : null}
                />
              ) : (
                <div className="flex flex-col items-center justify-center p-8 text-center text-muted gap-3 flex-1">
                  <p className="text-sm">{t('detail.noFileOpen')}</p>
                  {!composeFile && (
                    <Button size="sm" onClick={() => createEntry.mutate({ path: 'compose.yaml', type: 'file' })}>
                      {t('detail.createCompose')}
                    </Button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div
              ref={splitRef}
              className="flex flex-col lg:flex-row items-stretch select-none flex-1 min-h-0 overflow-hidden gap-2 lg:gap-0"
              style={
                {
                  userSelect: isDragging ? 'none' : 'auto',
                  '--split-main': showEnv && hasEnv ? `${splitPct}%` : '100%',
                  '--split-env': `${100 - splitPct}%`,
                } as React.CSSProperties
              }
            >
              <div className="w-full lg:w-[var(--split-main)] flex-1 lg:flex-none min-w-0 pr-0 lg:pr-1 flex flex-col min-h-0 overflow-hidden">
                {main.ed ? (
                  <EditorPane
                    title={main.ed.path}
                    ed={main.ed}
                    onChange={setMain}
                    cursor={main.cursor}
                    areaRef={main.areaRef}
                    gutterRef={main.gutterRef}
                    track={main.track}
                    syncScroll={main.syncScroll}
                    live={main.ed.path === composeFile ? composeLive : null}
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center p-8 text-center text-muted gap-3 flex-1">
                    <p className="text-sm">{t('detail.noFile')}</p>
                    {!composeFile && (
                      <Button size="sm" onClick={() => createEntry.mutate({ path: 'compose.yaml', type: 'file' })}>
                        {t('detail.createCompose')}
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {showEnv && hasEnv && (
                <>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-valuenow={splitPct}
                    aria-valuemin={20}
                    aria-valuemax={80}
                    tabIndex={0}
                    onMouseDown={onMouseDown}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowLeft') setSplitPct((p) => Math.max(20, p - 5));
                      if (e.key === 'ArrowRight') setSplitPct((p) => Math.min(80, p + 5));
                    }}
                    className="hidden lg:flex items-center justify-center w-3 cursor-col-resize hover:bg-surface-2 transition-colors group relative mx-0.5 rounded shrink-0"
                    title={t('detail.resizeHint')}
                  >
                    <div className={`w-1 h-8 rounded-full transition-colors ${isDragging ? 'bg-accent' : 'bg-border group-hover:bg-accent'}`} />
                  </div>
                  <div className="w-full lg:w-[var(--split-env)] flex-1 lg:flex-none min-w-0 pl-0 lg:pl-1 flex flex-col min-h-0 overflow-hidden">
                    <EditorPane
                      title={`.env${envMissing ? ` ${t('detail.envNew')}` : ''}`}
                      ed={env.ed}
                      onChange={setEnv}
                      cursor={env.cursor}
                      areaRef={env.areaRef}
                      gutterRef={env.gutterRef}
                      track={env.track}
                      syncScroll={env.syncScroll}
                      live={env.ed ? { ok: true, errors: [], warnings: [] } : null}
                    >
                      <span className="text-muted text-[11px]">{t('detail.envAtomic')}</span>
                    </EditorPane>
                  </div>
                </>
              )}
            </div>
          )}
        </Card>
      </div>

      {/* Linked Docker modal */}
      {showDockerModal && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-xs" onClick={() => setShowDockerModal(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('detail.linked.title')}
            onClick={(e) => e.stopPropagation()}
            className="bg-surface text-ink border border-border rounded-2xl p-6 w-[80vw] h-[80vh] max-w-6xl max-h-[85vh] flex flex-col gap-3 shadow-2xl overflow-hidden"
            style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}
          >
            <div className="flex items-center justify-between pb-2 border-b border-border shrink-0">
              <div className="flex items-center gap-2">
                <span className="ms text-accent text-[22px]">deployed_code</span>
                <h3 className="font-title text-lg font-bold">{t('detail.linked.title')}</h3>
                <span className="text-xs text-muted">({t('detail.linked.count', { count: (detail.linkedContainers ?? []).length })})</span>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => loadLogs.mutate()} disabled={loadLogs.isPending}>
                  <span className="ms text-[16px] mr-1">terminal</span>{loadLogs.isPending ? t('detail.linked.loadingLogs') : t('detail.linked.logs')}
                </Button>
                <button
                  type="button"
                  onClick={() => setShowDockerModal(false)}
                  aria-label={t('detail.close')}
                  className="w-7 h-7 rounded-full grid place-items-center hover:bg-surface-2 text-muted hover:text-ink transition-colors"
                >
                  <span className="ms text-[18px]">close</span>
                </button>
              </div>
            </div>

            <div className={`flex flex-col gap-2 shrink-0 ${logs ? 'max-h-36 overflow-y-auto pr-1' : 'flex-1 overflow-y-auto min-h-0 pr-1'}`}>
              {(detail.linkedContainers ?? []).length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  {detail.linkedContainers!.map((c) => {
                    const st = containerStateInfo(c.state);
                    return (
                      <div key={c.id} className="flex items-center gap-2.5 py-1.5 px-2.5 rounded-xl bg-surface-2 hover:bg-surface-2 text-sm transition-colors">
                        <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: st.color }} title={st.label} />
                        <Link
                          to={`/docker/contenedores/${encodeURIComponent(c.name)}`}
                          onClick={() => setShowDockerModal(false)}
                          className="font-mono text-xs font-semibold hover:underline"
                        >
                          {c.name}
                        </Link>
                        <span className="text-xs text-muted">· {st.label}</span>
                        {c.status && <span className="text-xs text-muted truncate flex-1">· {c.status}</span>}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-sm text-muted py-2">
                  {detail.containers.total
                    ? t('detail.linked.byLabel', { running: detail.containers.running, total: detail.containers.total })
                    : t('detail.linked.none')}
                </p>
              )}

              {(detail.candidates ?? []).length > 0 && (
                <div className="rounded-xl bg-surface-2 p-3">
                  <p className="text-xs font-semibold text-warn mb-1.5">
                    {t('detail.linked.unverified', { count: (detail.candidates ?? []).length })}
                  </p>
                  {(detail.candidates ?? []).map((c) => (
                    <div key={c.name} className="flex items-center gap-2 py-0.5 text-xs">
                      <ContainerStateBadge state={c.state} />
                      <span className="font-mono text-[11.5px] text-muted truncate flex-1" title={c.workingDir ?? t('detail.linked.noWorkingDir')}>
                        {c.name} · {c.workingDir ?? t('detail.linked.noWorkingDir')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {logs && (
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                <div className="text-xs font-semibold text-muted mb-1.5 flex items-center justify-between shrink-0">
                  <div className="flex items-center gap-2">
                    <span className="ms text-accent text-[15px]">terminal</span>
                    <span className="font-mono text-xs font-semibold">{t('detail.linked.projectLogs')}</span>
                    <span className="text-[11px] text-muted">{t('detail.linked.last200')}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLogs(undefined)}
                    className="text-xs text-muted hover:text-ink px-2 py-0.5 rounded hover:bg-surface-2 transition-colors"
                  >
                    {t('detail.linked.hide')}
                  </button>
                </div>
                <div className="rounded-2xl bg-[#11141c] text-[#d7e3f4] overflow-hidden flex-1 min-h-0 flex flex-col border border-[#282e3d]">
                  <div className="flex flex-1 min-h-0 overflow-hidden">
                    <pre
                      ref={logsPreRef}
                      className="flex-1 w-full h-full p-3 font-mono text-[11.5px] leading-[1.7] text-[#e1e7f5] overflow-auto whitespace-pre-wrap break-words border-none outline-none select-text"
                    >
                      {logs}
                    </pre>
                  </div>
                  <div className="flex items-center justify-between px-3 py-1 bg-[#0a0d14] text-[#8692a6] font-mono text-[11px] border-t border-[#1e2330] shrink-0">
                    <span>{t('detail.lines', { count: logs.trim() ? logs.trim().split('\n').length : 0 })}</span>
                    <span>docker compose logs --tail=200</span>
                  </div>
                </div>
              </div>
            )}

            <div className="pt-2 border-t border-border flex justify-end shrink-0">
              <Button size="sm" variant="ghost" onClick={() => setShowDockerModal(false)}>
                {t('detail.close')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Deploy modal with recreate and pull option */}
      {showDeployModal && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-xs"
          onClick={() => setShowDeployModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="deploy-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="bg-surface text-ink border border-border rounded-2xl w-full max-w-md p-5 flex flex-col gap-4 shadow-xl"
            style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}
          >
            <div className="flex items-center justify-between pb-2 border-b border-border">
              <div className="flex items-center gap-2">
                <span className="ms text-selected-bg text-[22px]">rocket_launch</span>
                <h3 id="deploy-modal-title" className="font-title text-base font-bold text-ink">
                  {isDeployed ? t('detail.deploy.redeployAsk', { name }) : t('detail.deploy.deployAsk', { name })}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowDeployModal(false)}
                aria-label={t('detail.close')}
                className="w-7 h-7 rounded-full grid place-items-center hover:bg-surface-2 text-muted hover:text-ink transition-colors"
              >
                <span className="ms text-[18px]">close</span>
              </button>
            </div>

            <p className="text-xs text-muted leading-relaxed">
              <Trans i18nKey="detail.deploy.chain" ns="projects" components={{ code: <code className="font-mono text-xs bg-surface-2 px-1 py-0.5 rounded" /> }} />
            </p>

            <label className="flex items-start gap-3 p-3 rounded-xl bg-surface-2 border border-border cursor-pointer select-none hover:bg-surface-2 transition-colors">
              <input
                type="checkbox"
                className="mt-0.5 rounded border-border text-selected-bg focus:ring-selected-bg cursor-pointer"
                checked={pullAndRecreate}
                onChange={(e) => setPullAndRecreate(e.target.checked)}
              />
              <div className="flex flex-col gap-0.5 text-xs">
                <span className="font-semibold text-ink">{t('detail.deploy.pullRecreate')}</span>
                <span className="text-muted leading-normal">
                  <Trans i18nKey="detail.deploy.pullRecreateNote" ns="projects" components={{ code: <code className="font-mono text-[11px]" /> }} />
                </span>
              </div>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShowDeployModal(false)}
                disabled={deploy.isPending}
              >
                {t('detail.cancel')}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setShowDeployModal(false);
                  deploy.mutate({ pull: pullAndRecreate, recreate: pullAndRecreate });
                }}
                disabled={deploy.isPending}
                className="gap-1.5"
              >
                <span className="ms text-[17px]">rocket_launch</span>
                {isDeployed ? t('detail.deploy.redeploy') : t('detail.deploy.label')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {showDeleteModal && (
        <DeleteProjectDialog
          name={detail.name}
          onClose={() => setShowDeleteModal(false)}
          onConfirm={(v) => deleteProjectMutation.mutate(v)}
          isPending={deleteProjectMutation.isPending}
        />
      )}

      {showGitModal && (
        <ProjectGitDeployModal
          projectName={detail.name}
          onClose={() => setShowGitModal(false)}
        />
      )}
      {showRenameModal && (
        <RenameProjectDialog
          name={detail.name}
          displayName={detail.displayName}
          path={detail.path}
          composeProjectName={detail.composeProjectName}
          id={detail.id}
          onClose={() => {
            setShowRenameModal(false);
            setRenameError(null);
          }}
          onConfirm={(newName) => renameProjectMutation.mutate(newName)}
          isPending={renameProjectMutation.isPending}
          error={renameError}
        />
      )}

      {/* Floating bottom notice when an operation fails */}
      {recentFailure && recentFailure.id !== dismissedFailId && (
        <div
          role="alert"
          aria-live="assertive"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-xl bg-surface text-ink border border-error rounded-2xl p-4 shadow-2xl backdrop-blur-md flex items-center justify-between gap-3 animate-in fade-in slide-in-from-bottom-5 duration-300"
          style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}
        >
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-error/15 text-error flex items-center justify-center shrink-0 mt-0.5">
              <span className="ms text-[20px]">warning</span>
            </div>
            <div className="flex flex-col min-w-0 gap-0.5">
              <span className="font-semibold text-sm text-ink truncate">
                {t('detail.failure.title', { title: recentFailure.title })}
              </span>
              <p className="text-xs text-error/90 line-clamp-2 leading-relaxed">
                {recentFailure.error || t('detail.failure.fallback')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {Boolean(recentFailure.details?.logTail || recentFailure.error) && (
              <button
                type="button"
                onClick={() => setViewLogActivity(recentFailure)}
                className="kit-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-xs font-semibold bg-surface-2 hover:bg-surface text-ink border border-border shadow-xs transition-colors cursor-pointer"
              >
                <span className="ms text-[15px]">terminal</span>
                <span>{t('detail.failure.viewLog')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setDismissedFailId(recentFailure.id)}
              aria-label={t('detail.failure.dismiss')}
              className="w-7 h-7 rounded-full grid place-items-center hover:bg-surface-2 text-muted hover:text-ink transition-colors"
            >
              <span className="ms text-[18px]">close</span>
            </button>
          </div>
        </div>
      )}

      {/* Docker Compose output / error console modal */}
      {viewLogActivity && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-xs"
          onClick={() => setViewLogActivity(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('detail.failure.logAria')}
            onClick={(e) => e.stopPropagation()}
            className="bg-surface text-ink border border-border rounded-2xl p-5 w-[85vw] max-w-4xl max-h-[85vh] flex flex-col gap-3 shadow-2xl overflow-hidden"
            style={{ background: 'var(--menu-bg, var(--surface))', color: 'var(--ink)' }}
          >
            <div className="flex items-center justify-between pb-2 border-b border-border shrink-0">
              <div className="flex items-center gap-2">
                <span className="ms text-error text-[22px]">error</span>
                <div className="flex flex-col">
                  <h3 className="font-title text-base font-bold text-ink">{t('detail.failure.logTitle', { title: viewLogActivity.title })}</h3>
                  <span className="text-[11px] text-muted">
                    {viewLogActivity.finishedAt ? t('detail.failure.finished', { ago: ago(viewLogActivity.finishedAt) }) : t('detail.failure.running')}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const textToCopy = (viewLogActivity.details?.logTail as string) || viewLogActivity.error || '';
                    navigator.clipboard.writeText(textToCopy);
                    setCopiedLog(true);
                    setTimeout(() => setCopiedLog(false), 2000);
                  }}
                  className="kit-btn inline-flex items-center gap-1.5 h-[30px] px-3 text-xs font-semibold rounded-full bg-surface-2 text-ink hover:opacity-90 border border-border transition-colors cursor-pointer"
                  title={t('detail.failure.copyTitle')}
                >
                  <span className="ms text-[15px]">{copiedLog ? 'check' : 'content_copy'}</span>
                  <span>{copiedLog ? t('detail.failure.copied') : t('detail.failure.copy')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewLogActivity(null)}
                  aria-label={t('detail.close')}
                  className="w-7 h-7 rounded-full grid place-items-center hover:bg-surface-2 text-muted hover:text-ink transition-colors"
                >
                  <span className="ms text-[18px]">close</span>
                </button>
              </div>
            </div>

            {viewLogActivity.error && (
              <div className="p-3 rounded-xl bg-error/10 border border-error/20 text-xs text-error font-medium flex items-center gap-2 shrink-0">
                <span className="ms text-[18px] shrink-0">info</span>
                <span>{viewLogActivity.error}</span>
              </div>
            )}

            <div className="flex-1 min-h-0 flex flex-col rounded-xl bg-[#0d1117] border border-[#30363d] overflow-hidden">
              <div className="flex items-center justify-between px-3 py-1.5 bg-[#161b22] border-b border-[#30363d] text-[11px] font-mono text-neutral-400 shrink-0">
                <span>{t('detail.failure.output')}</span>
                <span>{t('detail.lines', { count: ((viewLogActivity.details?.logTail as string) || '').split('\n').filter(Boolean).length })}</span>
              </div>
              <pre className="flex-1 p-3.5 font-mono text-xs text-neutral-200 overflow-auto whitespace-pre-wrap select-text leading-relaxed">
                {(viewLogActivity.details?.logTail as string) || viewLogActivity.error || t('detail.failure.noOutput')}
              </pre>
            </div>

            <div className="pt-2 border-t border-border flex justify-end shrink-0">
              <Button size="sm" variant="ghost" onClick={() => setViewLogActivity(null)}>
                {t('detail.close')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {dlg}
    </div>
  );
}

