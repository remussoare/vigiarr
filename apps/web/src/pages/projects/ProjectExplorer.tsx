import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { FileEntry } from './types';

export interface TreeNode {
  name: string;
  path: string;
  dir: boolean;
  children: TreeNode[];
}

export function buildTree(entries: FileEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  const map = new Map<string, TreeNode>();

  // Sort by path length to make sure parents are processed first
  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));

  for (const entry of sorted) {
    const parts = entry.path.split('/');
    const name = parts[parts.length - 1];
    const parentPath = parts.slice(0, -1).join('/');

    const node: TreeNode = {
      name,
      path: entry.path,
      dir: entry.dir,
      children: [],
    };
    map.set(entry.path, node);

    if (parentPath && map.has(parentPath)) {
      map.get(parentPath)!.children.push(node);
    } else {
      root.push(node);
    }
  }

  // Sort at each level: folders first, then files, both alphabetically
  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.children.length > 0) sortNodes(n.children);
    }
  };
  sortNodes(root);

  return root;
}

export function fileIcon(name: string, dir: boolean, expanded: boolean): string {
  if (dir) return expanded ? 'folder_open' : 'folder';
  if (name.endsWith('.sh') || name.endsWith('.bash')) return 'terminal';
  if (name.startsWith('.env')) return 'lock';
  if (name.includes('compose') || name.endsWith('.yml') || name.endsWith('.yaml')) return 'description';
  return 'description';
}

interface ProjectExplorerProps {
  tree: FileEntry[];
  activeFile: string | null;
  errorFiles?: Map<string, number> | Record<string, number>;
  onSelectFile: (path: string) => void;
  onCreateFile: (path: string) => void;
  onCreateDir: (path: string) => void;
  onDelete: (path: string, dir: boolean) => void;
  isOpen: boolean;
  onToggleOpen: () => void;
}

export function ProjectExplorer({
  tree,
  activeFile,
  errorFiles,
  onSelectFile,
  onCreateFile,
  onCreateDir,
  onDelete,
  isOpen,
  onToggleOpen,
}: ProjectExplorerProps) {
  const { t } = useTranslation('projects');
  const rootNodes = useMemo(() => buildTree(tree), [tree]);

  const totalErrors = useMemo(() => {
    if (!errorFiles) return 0;
    if (errorFiles instanceof Map) {
      let sum = 0;
      for (const count of errorFiles.values()) sum += count;
      return sum;
    }
    return Object.values(errorFiles as Record<string, number>).reduce((a, b) => a + b, 0);
  }, [errorFiles]);

  // Initialize first-level folders as expanded
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (const e of tree) {
      if (e.dir && !e.path.includes('/')) initial.add(e.path);
    }
    return initial;
  });

  const [createPrompt, setCreatePrompt] = useState<{ type: 'file' | 'dir'; targetParent?: string } | null>(null);
  const [createName, setCreateName] = useState('');

  const toggleExpand = (dirPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const submitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = createName.trim();
    if (!trimmed || !createPrompt) return;
    const fullPath = createPrompt.targetParent ? `${createPrompt.targetParent}/${trimmed}` : trimmed;
    if (createPrompt.type === 'file') onCreateFile(fullPath);
    else onCreateDir(fullPath);
    setCreatePrompt(null);
    setCreateName('');
  };

  if (!isOpen) {
    return (
      <div className="flex flex-col items-center py-2">
        <button
          type="button"
          onClick={onToggleOpen}
          className="kit-btn bg-surface-2 text-ink h-9 w-9 p-0 rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-2)]"
          title={t('explorer.show')}
        >
          <span className="ms text-[18px]">dock_to_right</span>
        </button>
      </div>
    );
  }

  const getErrorCount = (path: string): number => {
    if (!errorFiles) return 0;
    if (errorFiles instanceof Map) return errorFiles.get(path) ?? 0;
    return (errorFiles as Record<string, number>)[path] ?? 0;
  };

  const renderNodes = (nodes: TreeNode[], depth = 0) => {
    return nodes.map((node) => {
      const isDir = node.dir;
      const isExpanded = expanded.has(node.path);
      const isActive = activeFile === node.path;
      const errorCount = getErrorCount(node.path);
      const icon = fileIcon(node.name, isDir, isExpanded);

      return (
        <div key={node.path} className="flex flex-col select-none">
          <div
            onClick={() => {
              if (isDir) toggleExpand(node.path);
              else onSelectFile(node.path);
            }}
            style={{ paddingLeft: `${depth * 14 + 10}px` }}
            className={`group flex items-center gap-1.5 py-1.5 pr-2 rounded-lg cursor-pointer text-xs transition-colors ${
              isActive
                ? 'bg-selected-bg text-selected-ink font-semibold'
                : errorCount > 0
                ? 'bg-error/10 text-error font-semibold border-l-2 border-error'
                : 'text-ink hover:bg-surface-2'
            }`}
          >
            {isDir ? (
              <span className={`ms text-[16px] shrink-0 ${isActive ? 'text-selected-ink' : 'text-muted'}`}>
                {isExpanded ? 'expand_more' : 'chevron_right'}
              </span>
            ) : (
              <span className="w-4 shrink-0" />
            )}

            <span className={`ms text-[17px] shrink-0 ${isActive ? 'text-selected-ink' : errorCount > 0 ? 'text-error' : 'text-muted'}`}>
              {icon}
            </span>

            <span className="truncate flex-1 font-mono text-[12px]">{node.name}</span>

            {errorCount > 0 && (
              <span className="bg-error text-white font-sans text-[10px] px-1.5 py-0.5 rounded-full font-bold">
                {t('explorer.errors', { count: errorCount })}
              </span>
            )}

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDelete(node.path, isDir);
              }}
              title={isDir ? t('explorer.deleteFolder') : t('explorer.deleteFile')}
              className="opacity-70 md:opacity-0 md:group-hover:opacity-100 hover:text-error p-1.5 md:p-0.5 rounded transition-opacity"
            >
              <span className="ms text-[15px]">delete</span>
            </button>
          </div>

          {isDir && isExpanded && node.children.length > 0 && (
            <div className="flex flex-col">{renderNodes(node.children, depth + 1)}</div>
          )}
        </div>
      );
    });
  };

  return (
    <div className="w-60 bg-surface-2 border border-border rounded-2xl p-3 flex flex-col shrink-0 min-h-0">
      {/* Explorer header */}
      <div className="flex items-center justify-between pb-2 mb-2 border-b border-border">
        <span className="text-[11px] font-bold tracking-wider uppercase text-muted">{t('explorer.title')}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setCreatePrompt({ type: 'file' })}
            title={t('explorer.newFile')}
            className="kit-btn bg-surface text-ink h-7 w-7 p-0 rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-2)]"
          >
            <span className="ms text-[15px]">note_add</span>
          </button>
          <button
            type="button"
            onClick={() => setCreatePrompt({ type: 'dir' })}
            title={t('explorer.newFolder')}
            className="kit-btn bg-surface text-ink h-7 w-7 p-0 rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-2)]"
          >
            <span className="ms text-[15px]">create_new_folder</span>
          </button>
          <button
            type="button"
            onClick={onToggleOpen}
            title={t('explorer.hide')}
            className="kit-btn bg-surface text-muted h-7 w-7 p-0 rounded-full inline-flex items-center justify-center hover:bg-[var(--surface-2)]"
          >
            <span className="ms text-[15px]">dock_to_right</span>
          </button>
        </div>
      </div>

      {/* Quick-create form */}
      {createPrompt && (
        <form onSubmit={submitCreate} className="mb-2 p-2 bg-surface rounded-xl border border-border flex flex-col gap-1.5">
          <div className="text-[11px] font-semibold text-muted">
            {createPrompt.type === 'file' ? t('explorer.newFile') : t('explorer.newFolder')}
          </div>
          <input
            type="text"
            autoFocus
            value={createName}
            onChange={(e) => setCreateName(e.target.value)}
            placeholder={createPrompt.type === 'file' ? t('explorer.filePlaceholder') : t('explorer.folderPlaceholder')}
            className="h-8 px-2 rounded-lg bg-surface-2 border border-border text-xs font-mono outline-none text-ink"
          />
          <div className="flex gap-1 justify-end">
            <button
              type="button"
              onClick={() => {
                setCreatePrompt(null);
                setCreateName('');
              }}
              className="kit-btn bg-surface-2 text-ink h-6 px-2 text-[11px] rounded-full"
            >
              {t('explorer.cancel')}
            </button>
            <button
              type="submit"
              className="kit-btn bg-selected-bg text-selected-ink h-6 px-2.5 text-[11px] rounded-full font-semibold"
            >
              {t('explorer.create')}
            </button>
          </div>
        </form>
      )}

      {/* Interactive tree */}
      <div className="flex-1 overflow-y-auto flex flex-col gap-0.5 pr-1">{renderNodes(rootNodes)}</div>

      {/* Explorer footer */}
      <div className="pt-2 mt-2 border-t border-border flex items-center justify-between text-[11px] text-muted">
        <span>{t('explorer.items', { count: tree.length })}</span>
        {totalErrors > 0 && (
          <span className="text-error font-semibold">● {t('explorer.errorsDetected', { count: totalErrors })}</span>
        )}
      </div>
    </div>
  );
}
