import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, type ApiError } from '../../api';
import { Button, Card, ErrorText } from '../../ui/kit';
import { fmtBytes } from '../../ui/format';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

interface MountInfo {
  target: string;
  source: string;
  type: string;
  readOnly: boolean;
  name?: string;
}

interface FileEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file' | 'symlink';
  size: number;
}

function fileIcon(entry: FileEntry): string {
  if (entry.kind === 'dir') return 'folder';
  if (entry.kind === 'symlink') return 'link';
  const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
  if (['yml', 'yaml', 'json', 'toml', 'ini', 'conf', 'cfg', 'env', 'xml'].includes(ext) || entry.name.startsWith('.env')) {
    return 'settings';
  }
  if (['js', 'ts', 'tsx', 'jsx', 'py', 'sh', 'bash', 'css', 'html', 'sql'].includes(ext)) {
    return 'code';
  }
  if (['log', 'txt', 'md'].includes(ext)) return 'description';
  return 'draft';
}

export function ContainerFilesTab({ name }: { name: string }) {
  const { t } = useTranslation('containers');
  const qc = useQueryClient();
  const base = `/admin/docker/containers/${encodeURIComponent(name)}/files`;

  const mountsQ = useQuery({
    queryKey: ['admin', 'docker', 'mounts', name],
    queryFn: () => api<{ running: boolean; mounts: MountInfo[] }>(`${base}/mounts`),
  });

  const [selectedMount, setSelectedMount] = useState<string>('');
  const [dirPath, setDirPath] = useState<string>('');
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState<string>('');
  const [dirty, setDirty] = useState(false);
  const [creating, setCreating] = useState<'file' | 'dir' | null>(null);
  const [newItemName, setNewItemName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok?: string; err?: string }>({});
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const mounts = mountsQ.data?.mounts ?? [];
  const running = mountsQ.data?.running ?? false;
  const activeMount = mounts.find((m) => m.target === selectedMount) ?? mounts[0];

  useEffect(() => {
    if (!selectedMount && mounts.length > 0) {
      setSelectedMount(mounts[0].target);
    }
  }, [mounts, selectedMount]);

  const listQ = useQuery({
    queryKey: ['admin', 'docker', 'files-list', name, activeMount?.target, dirPath],
    enabled: !!activeMount,
    queryFn: () =>
      api<{ mount: MountInfo; path: string; entries: FileEntry[] }>(
        `${base}/list?mount=${encodeURIComponent(activeMount!.target)}&path=${encodeURIComponent(dirPath)}`,
      ),
  });

  const readQ = useQuery({
    queryKey: ['admin', 'docker', 'files-read', name, activeMount?.target, selectedFile],
    enabled: !!activeMount && !!selectedFile,
    queryFn: () =>
      api<{ path: string; content: string; size: number; binary: boolean; readOnly: boolean }>(
        `${base}/read?mount=${encodeURIComponent(activeMount!.target)}&path=${encodeURIComponent(selectedFile!)}`,
      ),
  });

  useEffect(() => {
    if (readQ.data && !readQ.data.binary) {
      setEditorContent(readQ.data.content);
      setDirty(false);
      setConfirmDelete(false);
    }
  }, [readQ.data]);

  const saveMut = useMutation({
    mutationFn: () =>
      api<{ path: string; size: number }>(`${base}/write`, {
        method: 'PUT',
        json: { mount: activeMount!.target, path: selectedFile!, content: editorContent },
      }),
    onSuccess: async () => {
      setDirty(false);
      setStatusMsg({ ok: t('detail.files.saved') });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['admin', 'docker', 'files-read', name, activeMount?.target, selectedFile] }),
        qc.invalidateQueries({ queryKey: ['admin', 'docker', 'files-list', name, activeMount?.target, dirPath] }),
      ]);
    },
    onError: (e) => setStatusMsg({ err: (e as ApiError).code || 'error' }),
  });

  const createMut = useMutation({
    mutationFn: async (itemName: string) => {
      const targetPath = dirPath ? `${dirPath}/${itemName}` : itemName;
      if (creating === 'dir') {
        await api(`${base}/mkdir`, { method: 'POST', json: { mount: activeMount!.target, path: targetPath } });
        return { kind: 'dir' as const, path: targetPath };
      }
      await api(`${base}/write`, { method: 'PUT', json: { mount: activeMount!.target, path: targetPath, content: '' } });
      return { kind: 'file' as const, path: targetPath };
    },
    onSuccess: async (res) => {
      setCreating(null);
      setNewItemName('');
      setStatusMsg({ ok: t('detail.files.created') });
      await qc.invalidateQueries({ queryKey: ['admin', 'docker', 'files-list', name, activeMount?.target, dirPath] });
      if (res.kind === 'file') {
        setSelectedFile(res.path);
      }
    },
    onError: (e) => setStatusMsg({ err: (e as ApiError).code || 'error' }),
  });

  const deleteMut = useMutation({
    mutationFn: (targetPath: string) =>
      api(`${base}/delete?mount=${encodeURIComponent(activeMount!.target)}&path=${encodeURIComponent(targetPath)}`, {
        method: 'DELETE',
      }),
    onSuccess: async () => {
      setSelectedFile(null);
      setEditorContent('');
      setDirty(false);
      setConfirmDelete(false);
      setStatusMsg({ ok: t('detail.files.deleted') });
      await qc.invalidateQueries({ queryKey: ['admin', 'docker', 'files-list', name, activeMount?.target, dirPath] });
    },
    onError: (e) => setStatusMsg({ err: (e as ApiError).code || 'error' }),
  });

  const uploadMut = useMutation({
    mutationFn: async (file: File) => {
      const targetPath = dirPath ? `${dirPath}/${file.name}` : file.name;
      const ab = await file.arrayBuffer();
      const contentBase64 = arrayBufferToBase64(ab);
      return api<{ path: string; size: number }>(`${base}/upload`, {
        method: 'POST',
        json: { mount: activeMount!.target, path: targetPath, contentBase64 },
      });
    },
    onSuccess: async (res) => {
      setStatusMsg({ ok: t('detail.files.uploaded') });
      await qc.invalidateQueries({ queryKey: ['admin', 'docker', 'files-list', name, activeMount?.target, dirPath] });
      setSelectedFile(res.path);
    },
    onError: (e) => setStatusMsg({ err: (e as ApiError).code || 'error' }),
  });

  const onFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeMount) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setStatusMsg({ err: t('detail.files.uploadTooLarge') });
      return;
    }
    setStatusMsg({});
    uploadMut.mutate(file);
  };

  const downloadUrl =
    activeMount && selectedFile
      ? `/api${base}/download?mount=${encodeURIComponent(activeMount.target)}&path=${encodeURIComponent(selectedFile)}`
      : null;

  if (mountsQ.isLoading) {
    return <Card><p className="text-sm text-muted">{t('detail.loading')}</p></Card>;
  }

  if (mounts.length === 0) {
    return (
      <Card className="flex flex-col gap-1.5">
        <b className="text-sm">{t('detail.files.noMountsTitle')}</b>
        <p className="text-xs text-muted">{t('detail.files.noMountsNote')}</p>
      </Card>
    );
  }

  const breadcrumbs = dirPath ? dirPath.split('/').filter(Boolean) : [];
  const entries = listQ.data?.entries ?? [];
  const isReadOnly = activeMount?.readOnly ?? false;

  return (
    <div className="flex flex-col gap-3">
      {!running && (
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-3 py-2 flex items-center gap-2 text-xs text-amber-500">
          <span aria-hidden className="ms text-[17px] shrink-0">offline_bolt</span>
          <span>{t('detail.files.offlineNotice')}</span>
        </div>
      )}
      <input
        ref={uploadInputRef}
        type="file"
        className="hidden"
        onChange={onFilePick}
      />
      {/* Mount selector pills */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs font-semibold text-muted">{t('detail.files.mounts')}:</span>
        {mounts.map((m) => {
          const active = activeMount?.target === m.target;
          return (
            <button
              key={m.target}
              type="button"
              onClick={() => {
                setSelectedMount(m.target);
                setDirPath('');
                setSelectedFile(null);
                setDirty(false);
                setStatusMsg({});
              }}
              className={`h-8 px-3 rounded-full text-xs font-mono font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                active
                  ? 'bg-selected-bg text-selected-ink border-[var(--selected-bg)]'
                  : 'bg-surface border-border text-ink hover:bg-surface-2'
              }`}
              title={`${m.source} → ${m.target}`}
            >
              <span aria-hidden className="ms text-[15px]">hard_drive</span>
              <span>{m.target}</span>
              {m.readOnly && <span className="text-[10px] opacity-80">(RO)</span>}
            </button>
          );
        })}
      </div>

      {/* Split explorer + editor */}
      <div className="grid gap-3 lg:grid-cols-[320px_minmax(0,1fr)] items-start">
        {/* Left: directory tree */}
        <Card className="!p-3 flex flex-col gap-2.5 min-w-0">
          {/* Breadcrumbs + actions */}
          <div className="flex items-center gap-1 flex-wrap text-xs border-b border-border pb-2">
            <button
              type="button"
              onClick={() => setDirPath('')}
              className="px-1.5 py-0.5 rounded hover:bg-surface-2 font-mono font-semibold text-[var(--accent)] cursor-pointer"
            >
              {activeMount?.target}
            </button>
            {breadcrumbs.map((seg, i) => {
              const target = breadcrumbs.slice(0, i + 1).join('/');
              return (
                <span key={target} className="inline-flex items-center gap-1">
                  <span className="text-muted">/</span>
                  <button
                    type="button"
                    onClick={() => setDirPath(target)}
                    className="px-1 py-0.5 rounded hover:bg-surface-2 font-mono text-ink cursor-pointer"
                  >
                    {seg}
                  </button>
                </span>
              );
            })}
            <span className="flex-1" />
            <button
              type="button"
              onClick={() => listQ.refetch()}
              title={t('detail.files.refresh')}
              className="w-7 h-7 rounded-lg hover:bg-surface-2 grid place-items-center text-muted hover:text-ink cursor-pointer"
            >
              <span aria-hidden className="ms text-[17px]">refresh</span>
            </button>
            {!isReadOnly && (
              <>
                <button
                  type="button"
                  disabled={uploadMut.isPending}
                  onClick={() => uploadInputRef.current?.click()}
                  title={t('detail.files.upload')}
                  aria-label={t('detail.files.upload')}
                  className="w-7 h-7 rounded-lg hover:bg-surface-2 grid place-items-center text-muted hover:text-ink cursor-pointer disabled:opacity-40"
                >
                  <span aria-hidden className={`ms text-[17px] ${uploadMut.isPending ? 'animate-spin' : ''}`}>
                    {uploadMut.isPending ? 'progress_activity' : 'upload_file'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => { setCreating('file'); setNewItemName(''); }}
                  title={t('detail.files.newFile')}
                  className="w-7 h-7 rounded-lg hover:bg-surface-2 grid place-items-center text-muted hover:text-ink cursor-pointer"
                >
                  <span aria-hidden className="ms text-[17px]">note_add</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setCreating('dir'); setNewItemName(''); }}
                  title={t('detail.files.newFolder')}
                  className="w-7 h-7 rounded-lg hover:bg-surface-2 grid place-items-center text-muted hover:text-ink cursor-pointer"
                >
                  <span aria-hidden className="ms text-[17px]">create_new_folder</span>
                </button>
              </>
            )}
          </div>

          {creating && (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (newItemName.trim()) createMut.mutate(newItemName.trim());
              }}
            >
              <input
                type="text"
                autoFocus
                placeholder={creating === 'dir' ? t('detail.files.folderNamePlaceholder') : t('detail.files.fileNamePlaceholder')}
                value={newItemName}
                onChange={(e) => setNewItemName(e.target.value)}
                className="flex-1 min-w-0 h-8 rounded-lg bg-surface-2 border border-border px-2 text-xs font-mono text-ink"
              />
              <Button size="sm" type="submit" disabled={!newItemName.trim() || createMut.isPending}>
                {t('detail.files.create')}
              </Button>
              <Button size="sm" type="button" variant="ghost" onClick={() => setCreating(null)}>
                ×
              </Button>
            </form>
          )}

          {listQ.isLoading ? (
            <p className="text-xs text-muted py-4 text-center">{t('detail.loading')}</p>
          ) : listQ.isError ? (
            <ErrorText>{(listQ.error as ApiError)?.code || 'error'}</ErrorText>
          ) : (
            <div className="flex flex-col gap-0.5 max-h-[540px] overflow-y-auto">
              {dirPath && (
                <button
                  type="button"
                  onClick={() => setDirPath(breadcrumbs.slice(0, -1).join('/'))}
                  className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-surface-2 text-xs text-muted text-left cursor-pointer"
                >
                  <span aria-hidden className="ms text-[17px]">arrow_upward</span>
                  <span className="font-mono">..</span>
                </button>
              )}
              {entries.length === 0 ? (
                <p className="text-xs text-muted py-6 text-center">{t('detail.files.emptyDir')}</p>
              ) : (
                entries.map((entry) => {
                  const isSel = selectedFile === entry.path;
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      onClick={() => {
                        setStatusMsg({});
                        if (entry.kind === 'dir') {
                          setDirPath(entry.path);
                        } else {
                          setSelectedFile(entry.path);
                        }
                      }}
                      className={`flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs text-left transition-colors cursor-pointer ${
                        isSel
                          ? 'bg-selected-bg text-selected-ink font-semibold'
                          : 'hover:bg-surface-2 text-ink'
                      }`}
                    >
                      <span aria-hidden className={`ms text-[17px] shrink-0 ${entry.kind === 'dir' && !isSel ? 'text-amber-500' : ''}`}>
                        {fileIcon(entry)}
                      </span>
                      <span className="flex-1 min-w-0 truncate font-mono">{entry.name}</span>
                      {entry.kind === 'file' && (
                        <span className={`text-[10.5px] shrink-0 tabular-nums ${isSel ? 'opacity-80' : 'text-muted'}`}>
                          {fmtBytes(entry.size, 0)}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </Card>

        {/* Right: text editor */}
        <Card className="!p-4 flex flex-col gap-3 min-w-0">
          {!selectedFile ? (
            <div className="py-16 text-center flex flex-col items-center gap-2 text-muted">
              <span aria-hidden className="ms text-[32px]">description</span>
              <p className="text-sm">{t('detail.files.pickFile')}</p>
            </div>
          ) : readQ.isLoading ? (
            <p className="text-xs text-muted py-8 text-center">{t('detail.loading')}</p>
          ) : readQ.isError ? (
            <div className="py-8 flex flex-col items-center gap-2 text-center">
              <span aria-hidden className="ms text-[28px] text-amber-500">warning</span>
              <p className="text-sm font-semibold text-ink">
                {(readQ.error as ApiError)?.code === 'file_too_large'
                  ? t('detail.files.tooLarge')
                  : t('detail.files.readError', { code: (readQ.error as ApiError)?.code || 'error' })}
              </p>
            </div>
          ) : readQ.data?.binary ? (
            <div className="py-12 flex flex-col items-center gap-3 text-center text-muted">
              <span aria-hidden className="ms text-[30px]">data_object</span>
              <b className="text-sm text-ink font-mono">{selectedFile}</b>
              <p className="text-xs">{t('detail.files.binaryFile', { size: fmtBytes(readQ.data.size, 1) })}</p>
              {downloadUrl && (
                <a
                  href={downloadUrl}
                  download
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full border border-border bg-surface-2 hover:bg-surface-3 text-xs font-semibold text-ink no-underline"
                >
                  <span aria-hidden className="ms text-[16px]">download</span>
                  {t('detail.files.download')}
                </a>
              )}
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap border-b border-border pb-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono text-xs font-bold text-ink truncate">
                    {activeMount?.target}/{selectedFile}
                  </span>
                  {dirty && <span className="s-pill s-pill-warn">{t('detail.files.unsaved')}</span>}
                  {isReadOnly && <span className="s-pill">{t('detail.config.readOnly')}</span>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {downloadUrl && (
                    <a
                      href={downloadUrl}
                      download
                      title={t('detail.files.download')}
                      className="inline-flex items-center gap-1 h-8 px-2.5 rounded-full border border-border bg-surface-2 hover:bg-surface-3 text-xs font-medium text-ink no-underline"
                    >
                      <span aria-hidden className="ms text-[15px]">download</span>
                      <span className="hidden sm:inline">{t('detail.files.download')}</span>
                    </a>
                  )}
                  {!isReadOnly && (
                    <>
                      <Button
                        size="sm"
                        disabled={!dirty || saveMut.isPending}
                        onClick={() => {
                          setStatusMsg({});
                          saveMut.mutate();
                        }}
                      >
                        <span aria-hidden className="ms text-[16px]">save</span>
                        {t('detail.files.save')}
                      </Button>
                      {running && (
                        !confirmDelete ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirmDelete(true)}
                            title={t('detail.files.delete')}
                          >
                            <span aria-hidden className="ms text-[16px] text-error">delete</span>
                          </Button>
                        ) : (
                          <div className="flex items-center gap-1">
                            <Button
                              size="sm"
                              className="!bg-error !text-white"
                              disabled={deleteMut.isPending}
                              onClick={() => deleteMut.mutate(selectedFile)}
                            >
                              {t('detail.files.confirmDelete')}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                              {t('detail.files.cancel')}
                            </Button>
                          </div>
                        )
                      )}
                    </>
                  )}
                </div>
              </div>

              <textarea
                aria-label={selectedFile}
                spellCheck={false}
                readOnly={isReadOnly}
                value={editorContent}
                onChange={(e) => {
                  setEditorContent(e.target.value);
                  setDirty(true);
                  if (statusMsg.ok || statusMsg.err) setStatusMsg({});
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && !isReadOnly && dirty) {
                    e.preventDefault();
                    saveMut.mutate();
                  }
                }}
                className="w-full min-h-[420px] rounded-xl bg-surface-2 border border-border p-3 font-mono text-xs leading-relaxed text-ink outline-none focus:border-[var(--accent)] resize-y"
              />

              <div className="flex items-center justify-between text-xs">
                <div>
                  {statusMsg.ok && <span className="text-ok font-medium">{statusMsg.ok}</span>}
                  {statusMsg.err && <ErrorText>{statusMsg.err}</ErrorText>}
                </div>
                <span className="text-muted font-mono">{fmtBytes(new Blob([editorContent]).size, 1)}</span>
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
