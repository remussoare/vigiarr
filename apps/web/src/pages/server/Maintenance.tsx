import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api';
import { Button, Card, useConfirm } from '../../ui/kit';
import { useFormat } from '../../i18n/useFormat';

export interface MaintenanceRun {
  id: number;
  task: 'smart_short' | 'smart_long' | 'raid_check';
  target: string;
  startedAt: number;
  finishedAt: number | null;
  status: 'running' | 'passed' | 'failed' | 'aborted' | 'not_started' | 'unknown';
}
export interface MaintenanceSchedule {
  smartShort: 'off' | 'daily';
  smartLong: 'off' | 'weekly' | 'monthly';
  raidCheck: 'off' | 'monthly';
  hour: number;
  weekday: number;
}
const STATUS_COLOR: Record<MaintenanceRun['status'], string> = {
  running: 'var(--warn)',
  passed: 'var(--ok)',
  failed: 'var(--error)',
  aborted: 'var(--muted)',
  not_started: 'var(--warn)',
  unknown: 'var(--muted)',
};

export function useMaintenance() {
  return useQuery({ queryKey: ['server', 'maintenance'], queryFn: () => api<{ schedule: MaintenanceSchedule; runs: MaintenanceRun[]; toolsAvailable: boolean }>('/server/maintenance') });
}

/** Buttons to launch a test or a check (admin only). */
export function MaintenanceButtons({ kind, target }: { kind: 'disk' | 'raid'; target: string }) {
  const { t } = useTranslation('disks');
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string>();
  const { ask, dlg } = useConfirm();
  const run = useMutation({
    mutationFn: (type?: 'short' | 'long') =>
      kind === 'disk'
        ? api(`/admin/disks/${encodeURIComponent(target)}/smart-test`, { method: 'POST', json: { type } })
        : api(`/admin/disks/raid/${encodeURIComponent(target)}/check`, { method: 'POST' }),
    onSuccess: () => {
      setMsg(t('buttons.started'));
      qc.invalidateQueries({ queryKey: ['server', 'maintenance'] });
    },
    onError: (e: ApiError) => setMsg(e.code === 'busy' ? t('buttons.busy') : e.code === 'tools_unavailable' ? t('buttons.toolsUnavailable') : t('buttons.error', { code: e.code })),
  });
  return (
    <div className="flex gap-2 flex-wrap items-center">
      {kind === 'disk' ? (
        <>
          <Button variant="ghost" size="sm" onClick={() => run.mutate('short')}>{t('task.short')}</Button>
          <Button variant="ghost" size="sm" onClick={() => ask({ title: t('buttons.longTitle'), message: t('buttons.longMessage'), confirmLabel: t('buttons.confirm'), run: () => run.mutate('long') })}>{t('task.long')}</Button>
        </>
      ) : (
        <Button variant="ghost" size="sm" onClick={() => ask({ title: t('buttons.raidTitle'), message: t('buttons.raidMessage'), confirmLabel: t('buttons.confirm'), run: () => run.mutate(undefined) })}>{t('buttons.checkNow')}</Button>
      )}
      {msg && <span className="text-xs text-muted">{msg}</span>}
      {dlg}
    </div>
  );
}

export function MaintenanceRuns() {
  const { t } = useTranslation('disks');
  const f = useFormat();
  const m = useMaintenance();
  if (!m.data) return null;
  return (
    <Card>
      <div className="mono-label mb-2">{t('runs.title')}</div>
      {!m.data.toolsAvailable && <p className="text-sm text-muted mb-2">{t('history.dockerUnavailable')}</p>}
      {m.data.runs.length === 0 ? (
        <p className="text-sm text-muted">{t('history.empty')}</p>
      ) : (
        <ul className="text-sm divide-y divide-[var(--border)]">
          {m.data.runs.map((r) => (
            <li key={r.id} className="flex justify-between gap-3 py-1.5">
              <span>{t(`runs.task.${r.task}`)} · {r.target}</span>
              <span className="text-muted">{f.dateTime(r.startedAt)}</span>
              <span style={{ color: STATUS_COLOR[r.status] }}>{t(`runs.status.${r.status}`)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
