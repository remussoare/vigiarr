import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api';
import { Button, Card, ErrorText, useConfirm } from '../../ui/kit';
import { fmtBytes } from '../../ui/format';
import { useFormat } from '../../i18n/useFormat';

export type BackupKind = 'local' | 'webdav' | 's3';

export interface BackupTargetItem {
  id: string;
  name: string;
  kind: BackupKind;
  config: {
    path?: string;
    url?: string;
    username?: string;
    hasPassword?: boolean;
    endpoint?: string;
    bucket?: string;
    region?: string;
    accessKeyId?: string;
    hasSecretAccessKey?: boolean;
    prefix?: string;
    hasBackupPassword?: boolean;
  };
  includeDb: boolean;
  includeStacks: boolean;
  volumes: string[];
  encryptArchive: boolean;
  scheduleHours: number | null;
  retentionCount: number;
  enabled: boolean;
  lastRunAt: number | null;
  lastStatus: 'ok' | 'error' | null;
  lastError: string | null;
  createdAt: number;
}

export interface BackupRunItem {
  id: number;
  targetId: string;
  targetName: string;
  status: 'running' | 'passed' | 'failed';
  filename: string | null;
  sizeBytes: number | null;
  encrypted: boolean;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
}

interface TargetsResponse {
  targets: BackupTargetItem[];
  runs: BackupRunItem[];
  volumes: string[];
}

interface VerifyResponse {
  valid: boolean;
  encrypted: boolean;
  manifest: {
    version: number;
    vigiarrVersion: string;
    createdAt: string;
    includes: { db: boolean; stacks: boolean; volumes: string[] };
    volumes: string[];
    filesCount: number;
  };
  entries: Array<{ name: string; kind: string; size: number }>;
}

const inp = 'h-9 rounded-xl bg-surface-2 border border-border px-3 text-sm text-ink min-w-0';
const sel = 'h-9 rounded-xl bg-surface-2 border border-border px-2.5 text-sm text-ink';

/** Vigiarr Vault: Scheduled encrypted backups (Local/NAS, WebDAV, S3/R2/MinIO) and archive integrity verifier. */
export function BackupsCard() {
  const { t } = useTranslation('server');
  const fmt = useFormat();
  const qc = useQueryClient();
  const { ask, dlg } = useConfirm();

  const q = useQuery({
    queryKey: ['admin', 'backups'],
    queryFn: () => api<TargetsResponse>('/admin/backups/targets'),
    refetchInterval: 30_000,
  });

  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<BackupKind>('local');
  const [localPath, setLocalPath] = useState('/backups/vigiarr');
  const [webdavUrl, setWebdavUrl] = useState('');
  const [webdavUser, setWebdavUser] = useState('');
  const [webdavPass, setWebdavPass] = useState('');
  const [s3Endpoint, setS3Endpoint] = useState('');
  const [s3Bucket, setS3Bucket] = useState('');
  const [s3Region, setS3Region] = useState('auto');
  const [s3AccessKey, setS3AccessKey] = useState('');
  const [s3SecretKey, setS3SecretKey] = useState('');
  const [s3Prefix, setS3Prefix] = useState('');
  const [backupPassword, setBackupPassword] = useState('');
  const [includeDb, setIncludeDb] = useState(true);
  const [includeStacks, setIncludeStacks] = useState(true);
  const [selectedVolumes, setSelectedVolumes] = useState<string[]>([]);
  const [encryptArchive, setEncryptArchive] = useState(true);
  const [scheduleHours, setScheduleHours] = useState<string>('24');
  const [retentionCount, setRetentionCount] = useState(7);
  const [err, setErr] = useState<string | null>(null);

  const [runningId, setRunningId] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyResponse | null>(null);
  const [verifyErr, setVerifyErr] = useState<string | null>(null);
  const [verifyPassword, setVerifyPassword] = useState('');
  const [verifying, setVerifying] = useState(false);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['admin', 'backups'] });

  const resetForm = () => {
    setAdding(false);
    setEditingId(null);
    setName('');
    setKind('local');
    setLocalPath('/backups/vigiarr');
    setWebdavUrl('');
    setWebdavUser('');
    setWebdavPass('');
    setS3Endpoint('');
    setS3Bucket('');
    setS3Region('auto');
    setS3AccessKey('');
    setS3SecretKey('');
    setS3Prefix('');
    setBackupPassword('');
    setIncludeDb(true);
    setIncludeStacks(true);
    setSelectedVolumes([]);
    setEncryptArchive(true);
    setScheduleHours('24');
    setRetentionCount(7);
    setErr(null);
  };

  const startEdit = (item: BackupTargetItem) => {
    setEditingId(item.id);
    setAdding(true);
    setName(item.name);
    setKind(item.kind);
    setLocalPath(item.config.path ?? '/backups/vigiarr');
    setWebdavUrl(item.config.url ?? '');
    setWebdavUser(item.config.username ?? '');
    setWebdavPass('');
    setS3Endpoint(item.config.endpoint ?? '');
    setS3Bucket(item.config.bucket ?? '');
    setS3Region(item.config.region ?? 'auto');
    setS3AccessKey(item.config.accessKeyId ?? '');
    setS3SecretKey('');
    setS3Prefix(item.config.prefix ?? '');
    setBackupPassword('');
    setIncludeDb(item.includeDb);
    setIncludeStacks(item.includeStacks);
    setSelectedVolumes(item.volumes ?? []);
    setEncryptArchive(item.encryptArchive);
    setScheduleHours(item.scheduleHours ? String(item.scheduleHours) : 'manual');
    setRetentionCount(item.retentionCount);
    setErr(null);
  };

  const saveMut = useMutation({
    mutationFn: async () => {
      const config =
        kind === 'local'
          ? { path: localPath.trim(), ...(backupPassword ? { backupPassword } : {}) }
          : kind === 'webdav'
            ? {
                url: webdavUrl.trim(),
                username: webdavUser.trim(),
                ...(webdavPass ? { password: webdavPass } : {}),
                ...(backupPassword ? { backupPassword } : {}),
              }
            : {
                endpoint: s3Endpoint.trim(),
                bucket: s3Bucket.trim(),
                region: s3Region.trim() || 'auto',
                accessKeyId: s3AccessKey.trim(),
                ...(s3SecretKey ? { secretAccessKey: s3SecretKey } : {}),
                prefix: s3Prefix.trim(),
                ...(backupPassword ? { backupPassword } : {}),
              };
      const payload = {
        name: name.trim(),
        kind,
        config,
        includeDb,
        includeStacks,
        volumes: selectedVolumes,
        encryptArchive,
        scheduleHours: scheduleHours === 'manual' ? null : Number(scheduleHours),
        retentionCount,
      };
      if (editingId) {
        return api<BackupTargetItem>(`/admin/backups/targets/${encodeURIComponent(editingId)}`, {
          method: 'PUT',
          json: payload,
        });
      }
      return api<BackupTargetItem>('/admin/backups/targets', {
        method: 'POST',
        json: payload,
      });
    },
    onSuccess: () => {
      resetForm();
      void invalidate();
    },
    onError: (e) => {
      const ae = e as ApiError;
      setErr(ae.detail || ae.code || t('backups.saveError'));
    },
  });

  const toggleEnabledMut = useMutation({
    mutationFn: (item: BackupTargetItem) =>
      api(`/admin/backups/targets/${encodeURIComponent(item.id)}`, {
        method: 'PUT',
        json: { enabled: !item.enabled },
      }),
    onSuccess: () => void invalidate(),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => api(`/admin/backups/targets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => void invalidate(),
  });

  const runNow = async (item: BackupTargetItem) => {
    setRunningId(item.id);
    setErr(null);
    try {
      await api<BackupRunItem>(`/admin/backups/targets/${encodeURIComponent(item.id)}/run`, { method: 'POST' });
      void invalidate();
    } catch (e) {
      setErr((e as ApiError).code || t('backups.runError'));
    } finally {
      setRunningId(null);
    }
  };

  const verifyRun = async (runId: number) => {
    setVerifying(true);
    setVerifyErr(null);
    setVerifyResult(null);
    try {
      const res = await api<VerifyResponse>('/admin/backups/verify', {
        method: 'POST',
        json: { runId, ...(verifyPassword ? { backupPassword: verifyPassword } : {}) },
      });
      setVerifyResult(res);
    } catch (e) {
      setVerifyErr((e as ApiError).code || t('backups.verifyError'));
    } finally {
      setVerifying(false);
    }
  };

  const verifyUploadedFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setVerifying(true);
    setVerifyErr(null);
    setVerifyResult(null);
    try {
      const ab = await file.arrayBuffer();
      const bytes = new Uint8Array(ab);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const archiveBase64 = btoa(bin);
      const res = await api<VerifyResponse>('/admin/backups/verify', {
        method: 'POST',
        json: { archiveBase64, ...(verifyPassword ? { backupPassword: verifyPassword } : {}) },
      });
      setVerifyResult(res);
    } catch (err) {
      setVerifyErr((err as ApiError).code || t('backups.verifyError'));
    } finally {
      setVerifying(false);
    }
  };

  const scheduleLabel = (hours: number | null) => {
    if (!hours) return t('backups.schedule.manual');
    if (hours === 12) return t('backups.schedule.h12');
    if (hours === 24) return t('backups.schedule.h24');
    if (hours === 72) return t('backups.schedule.d3');
    if (hours === 168) return t('backups.schedule.weekly');
    return t('backups.schedule.custom', { hours });
  };

  const kindLabel = (k: BackupKind) =>
    k === 'local' ? t('backups.kinds.local') : k === 'webdav' ? t('backups.kinds.webdav') : t('backups.kinds.s3');

  const targets = q.data?.targets ?? [];
  const runs = q.data?.runs ?? [];
  const volumes = q.data?.volumes ?? [];
  const targetKindMap = new Map(targets.map((x) => [x.id, x.kind]));

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    saveMut.mutate();
  };

  const toggleVolume = (v: string) => {
    setSelectedVolumes((cur) => (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]));
  };

  return (
    <div className="flex flex-col gap-4">
      <Card className="!p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <b className="text-[15.5px] flex items-center gap-2">
              <span aria-hidden className="ms text-[20px] text-[var(--accent)]">shield_lock</span>
              {t('backups.title')}
            </b>
            <p className="c-sub mt-0.5">{t('backups.subtitle')}</p>
          </div>
          {!adding && (
            <Button size="sm" onClick={() => setAdding(true)}>
              <span aria-hidden className="ms text-[17px]">add</span>
              {t('backups.addTarget')}
            </Button>
          )}
        </div>

        {adding && (
          <form onSubmit={onSubmit} className="rounded-2xl border border-border bg-surface-2 p-4 flex flex-col gap-3">
            <div className="grid gap-3 md:grid-cols-2">
              <label className="text-xs flex flex-col gap-1">
                <span className="text-muted font-medium">{t('backups.form.name')}</span>
                <input
                  required
                  className={inp}
                  placeholder={t('backups.form.namePlaceholder')}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="text-xs flex flex-col gap-1">
                <span className="text-muted font-medium">{t('backups.form.kind')}</span>
                <select className={sel} value={kind} onChange={(e) => setKind(e.target.value as BackupKind)}>
                  <option value="local">{t('backups.kinds.local')}</option>
                  <option value="webdav">{t('backups.kinds.webdav')}</option>
                  <option value="s3">{t('backups.kinds.s3')}</option>
                </select>
              </label>
            </div>

            {kind === 'local' && (
              <label className="text-xs flex flex-col gap-1">
                <span className="text-muted font-medium">{t('backups.form.localPath')}</span>
                <input
                  required
                  className={`${inp} font-mono`}
                  placeholder="/backups/vigiarr"
                  value={localPath}
                  onChange={(e) => setLocalPath(e.target.value)}
                />
              </label>
            )}

            {kind === 'webdav' && (
              <div className="grid gap-3 md:grid-cols-3">
                <label className="text-xs flex flex-col gap-1 md:col-span-3">
                  <span className="text-muted font-medium">{t('backups.form.webdavUrl')}</span>
                  <input
                    required
                    type="url"
                    className={`${inp} font-mono`}
                    placeholder="https://nas.example.com/remote.php/dav/files/user/vigiarr"
                    value={webdavUrl}
                    onChange={(e) => setWebdavUrl(e.target.value)}
                  />
                </label>
                <label className="text-xs flex flex-col gap-1">
                  <span className="text-muted font-medium">{t('backups.form.username')}</span>
                  <input className={inp} value={webdavUser} onChange={(e) => setWebdavUser(e.target.value)} />
                </label>
                <label className="text-xs flex flex-col gap-1 md:col-span-2">
                  <span className="text-muted font-medium">{t('backups.form.password')}</span>
                  <input
                    type="password"
                    className={inp}
                    placeholder={editingId ? t('backups.form.keepSecretPlaceholder') : ''}
                    value={webdavPass}
                    onChange={(e) => setWebdavPass(e.target.value)}
                  />
                </label>
              </div>
            )}

            {kind === 's3' && (
              <div className="grid gap-3 md:grid-cols-2">
                <label className="text-xs flex flex-col gap-1 md:col-span-2">
                  <span className="text-muted font-medium">{t('backups.form.s3Endpoint')}</span>
                  <input
                    required
                    type="url"
                    className={`${inp} font-mono`}
                    placeholder="https://<account>.r2.cloudflarestorage.com"
                    value={s3Endpoint}
                    onChange={(e) => setS3Endpoint(e.target.value)}
                  />
                </label>
                <label className="text-xs flex flex-col gap-1">
                  <span className="text-muted font-medium">{t('backups.form.s3Bucket')}</span>
                  <input required className={`${inp} font-mono`} value={s3Bucket} onChange={(e) => setS3Bucket(e.target.value)} />
                </label>
                <label className="text-xs flex flex-col gap-1">
                  <span className="text-muted font-medium">{t('backups.form.s3Region')}</span>
                  <input className={`${inp} font-mono`} placeholder="auto" value={s3Region} onChange={(e) => setS3Region(e.target.value)} />
                </label>
                <label className="text-xs flex flex-col gap-1">
                  <span className="text-muted font-medium">{t('backups.form.s3AccessKey')}</span>
                  <input required className={`${inp} font-mono`} value={s3AccessKey} onChange={(e) => setS3AccessKey(e.target.value)} />
                </label>
                <label className="text-xs flex flex-col gap-1">
                  <span className="text-muted font-medium">{t('backups.form.s3SecretKey')}</span>
                  <input
                    required={!editingId}
                    type="password"
                    className={`${inp} font-mono`}
                    placeholder={editingId ? t('backups.form.keepSecretPlaceholder') : ''}
                    value={s3SecretKey}
                    onChange={(e) => setS3SecretKey(e.target.value)}
                  />
                </label>
                <label className="text-xs flex flex-col gap-1 md:col-span-2">
                  <span className="text-muted font-medium">{t('backups.form.s3Prefix')}</span>
                  <input className={`${inp} font-mono`} placeholder="vigiarr/backups" value={s3Prefix} onChange={(e) => setS3Prefix(e.target.value)} />
                </label>
              </div>
            )}

            <div className="grid gap-3 md:grid-cols-3">
              <label className="text-xs flex flex-col gap-1">
                <span className="text-muted font-medium">{t('backups.form.schedule')}</span>
                <select className={sel} value={scheduleHours} onChange={(e) => setScheduleHours(e.target.value)}>
                  <option value="manual">{t('backups.schedule.manual')}</option>
                  <option value="12">{t('backups.schedule.h12')}</option>
                  <option value="24">{t('backups.schedule.h24')}</option>
                  <option value="72">{t('backups.schedule.d3')}</option>
                  <option value="168">{t('backups.schedule.weekly')}</option>
                </select>
              </label>
              <label className="text-xs flex flex-col gap-1">
                <span className="text-muted font-medium">{t('backups.form.retention')}</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  className={`${inp} font-mono`}
                  value={retentionCount}
                  onChange={(e) => setRetentionCount(Math.min(100, Math.max(1, Number(e.target.value) || 1)))}
                />
              </label>
              <label className="text-xs flex flex-col gap-1">
                <span className="text-muted font-medium">{t('backups.form.backupPassword')}</span>
                <input
                  type="password"
                  className={inp}
                  placeholder={t('backups.form.backupPasswordPlaceholder')}
                  value={backupPassword}
                  onChange={(e) => setBackupPassword(e.target.value)}
                />
              </label>
            </div>

            <div className="flex flex-wrap gap-4 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={includeDb} onChange={(e) => setIncludeDb(e.target.checked)} />
                <span>{t('backups.form.includeDb')}</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={includeStacks} onChange={(e) => setIncludeStacks(e.target.checked)} />
                <span>{t('backups.form.includeStacks')}</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={encryptArchive} onChange={(e) => setEncryptArchive(e.target.checked)} />
                <span>{t('backups.form.encryptArchive')}</span>
              </label>
            </div>

            {volumes.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-muted font-medium">{t('backups.form.volumes')}</span>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {volumes.map((v) => {
                    const active = selectedVolumes.includes(v);
                    return (
                      <button
                        key={v}
                        type="button"
                        onClick={() => toggleVolume(v)}
                        className={`px-2 py-0.5 rounded-lg text-[11.5px] font-mono border transition-colors ${
                          active
                            ? 'bg-[var(--accent)]/15 border-[var(--accent)] text-[var(--accent)] font-semibold'
                            : 'bg-surface border-border text-muted hover:text-ink'
                        }`}
                      >
                        {v}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <ErrorText>{err}</ErrorText>
            <div className="flex items-center gap-2">
              <Button size="sm" disabled={saveMut.isPending}>
                {saveMut.isPending ? t('backups.form.saving') : t('backups.form.save')}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={resetForm}>
                {t('backups.form.cancel')}
              </Button>
            </div>
          </form>
        )}

        {targets.length === 0 && !adding ? (
          <p className="c-sub py-2">{t('backups.empty')}</p>
        ) : (
          <div className="flex flex-col gap-2">
            {targets.map((item) => {
              const busy = runningId === item.id;
              return (
                <div
                  key={item.id}
                  className={`rounded-2xl border border-border bg-surface-2/60 px-3.5 py-3 flex flex-col gap-2 ${
                    item.enabled ? '' : 'opacity-65'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0 flex-wrap">
                      <b className="text-[14px] truncate">{item.name}</b>
                      <span className="s-pill">{kindLabel(item.kind)}</span>
                      <span className="s-pill">{scheduleLabel(item.scheduleHours)}</span>
                      {item.encryptArchive && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-500">
                          <span aria-hidden className="ms text-[13px]">lock</span>
                          AES-256
                        </span>
                      )}
                      {item.lastStatus === 'ok' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-500">
                          {t('backups.status.ok')}
                        </span>
                      )}
                      {item.lastStatus === 'error' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-red-500/15 text-red-500">
                          {t('backups.status.error')}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Button size="sm" disabled={busy} onClick={() => void runNow(item)}>
                        <span aria-hidden className="ms text-[16px]">{busy ? 'progress_activity' : 'play_arrow'}</span>
                        {busy ? t('backups.runningNow') : t('backups.runNow')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => startEdit(item)}>
                        {t('backups.edit')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => toggleEnabledMut.mutate(item)}>
                        {item.enabled ? t('backups.pause') : t('backups.resume')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          ask({
                            title: t('backups.deleteConfirmTitle', { name: item.name }),
                            confirmLabel: t('backups.delete'),
                            danger: true,
                            run: () => deleteMut.mutate(item.id),
                          })
                        }
                      >
                        {t('backups.delete')}
                      </Button>
                    </div>
                  </div>
                  <div className="c-sub text-[11.5px] flex items-center gap-3 flex-wrap font-mono">
                    {item.kind === 'local' && item.config.path && <span>{item.config.path}</span>}
                    {item.kind === 'webdav' && item.config.url && <span>{item.config.url}</span>}
                    {item.kind === 's3' && item.config.endpoint && (
                      <span>{item.config.endpoint}/{item.config.bucket}</span>
                    )}
                    <span>· {t('backups.retentionLabel', { count: item.retentionCount })}</span>
                    {item.lastRunAt && <span>· {fmt.dateTime(item.lastRunAt)}</span>}
                  </div>
                  {item.lastStatus === 'error' && item.lastError && (
                    <div className="text-xs text-red-500 font-mono">{item.lastError}</div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card className="!p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <b className="text-[15px]">{t('backups.history.title')}</b>
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="password"
              aria-label={t('backups.verify.passwordAria')}
              placeholder={t('backups.verify.passwordPlaceholder')}
              className={`${inp} !h-8 text-xs w-44`}
              value={verifyPassword}
              onChange={(e) => setVerifyPassword(e.target.value)}
            />
            <label className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-surface-2 border border-border text-xs font-medium cursor-pointer hover:bg-surface-3">
              <span aria-hidden className="ms text-[15px]">verified_user</span>
              {verifying ? t('backups.verify.checking') : t('backups.verify.uploadBtn')}
              <input type="file" accept=".vgbk,.gz,.tar.gz" className="hidden" onChange={(e) => void verifyUploadedFile(e)} />
            </label>
          </div>
        </div>

        <ErrorText>{verifyErr}</ErrorText>
        {verifyResult && (
          <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <b className="text-emerald-500 flex items-center gap-1.5">
                <span aria-hidden className="ms text-[16px]">check_circle</span>
                {t('backups.verify.validTitle')}
              </b>
              <button type="button" className="text-muted hover:text-ink" onClick={() => setVerifyResult(null)}>
                ✕
              </button>
            </div>
            <div className="text-muted font-mono">
              v{verifyResult.manifest.vigiarrVersion} · {verifyResult.manifest.createdAt} ·{' '}
              {t('backups.verify.filesCount', { count: verifyResult.entries.length })}
              {verifyResult.encrypted ? ' · AES-256-GCM' : ''}
            </div>
            <div className="max-h-28 overflow-y-auto font-mono text-[11px] text-muted">
              {verifyResult.entries.slice(0, 20).map((e) => (
                <div key={e.name}>
                  {e.name} ({fmtBytes(e.size, 1)})
                </div>
              ))}
            </div>
          </div>
        )}

        {runs.length === 0 ? (
          <p className="c-sub">{t('backups.history.empty')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {runs.map((run) => {
              const isLocalPassed = run.status === 'passed' && targetKindMap.get(run.targetId) === 'local';
              return (
                <div
                  key={run.id}
                  className="rounded-xl border border-border bg-surface-2/40 px-3 py-2 flex items-center justify-between gap-2 flex-wrap text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        run.status === 'passed'
                          ? 'bg-emerald-500/15 text-emerald-500'
                          : run.status === 'failed'
                            ? 'bg-red-500/15 text-red-500'
                            : 'bg-amber-500/15 text-amber-500'
                      }`}
                    >
                      {t(`backups.runStatus.${run.status}`)}
                    </span>
                    <b className="truncate">{run.targetName}</b>
                    {run.filename && <span className="font-mono text-muted truncate">{run.filename}</span>}
                    {run.sizeBytes != null && <span className="text-muted tabular-nums">{fmtBytes(run.sizeBytes, 1)}</span>}
                    {run.encrypted && <span aria-hidden className="ms text-[14px] text-emerald-500">lock</span>}
                    <span className="text-muted">{fmt.dateTime(run.startedAt)}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {run.error && <span className="text-red-500 font-mono truncate max-w-[240px]">{run.error}</span>}
                    {isLocalPassed && (
                      <>
                        <Button size="sm" variant="ghost" disabled={verifying} onClick={() => void verifyRun(run.id)}>
                          {t('backups.verify.button')}
                        </Button>
                        <a
                          href={`/api/admin/backups/runs/${run.id}/download`}
                          className="inline-flex items-center gap-1 h-8 px-2.5 rounded-xl bg-surface-2 border border-border text-xs font-medium hover:bg-surface-3"
                        >
                          <span aria-hidden className="ms text-[15px]">download</span>
                          {t('backups.download')}
                        </a>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
      {dlg}
    </div>
  );
}
