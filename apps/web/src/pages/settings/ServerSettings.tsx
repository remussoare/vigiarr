import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api';
import { Button, Card, ErrorText, Field } from '../../ui/kit';
import { useMaintenance, type MaintenanceSchedule } from '../server/Maintenance';
import type { ServerNow } from '../server/types';

const BackupsCard = lazy(() => import('../server/BackupsCard').then((m) => ({ default: m.BackupsCard })));

function ScheduleForm() {
  const { t } = useTranslation('settings-server');
  const qc = useQueryClient();
  const m = useMaintenance();
  const [s, setS] = useState<MaintenanceSchedule>();
  const [msg, setMsg] = useState<string>();
  useEffect(() => setS((cur) => cur ?? m.data?.schedule), [m.data]);
  if (!s) return null;
  const sel = 'h-10 rounded-xl bg-surface-2 border border-border px-3 text-sm';
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/admin/disks/schedule', { method: 'PUT', json: s });
      setMsg(t('saved'));
    } catch (err) {
      setMsg(t('error', { code: (err as ApiError).code }));
      return;
    }
    qc.invalidateQueries({ queryKey: ['server', 'maintenance'] });
  }
  const row = (icon: string, title: string, sub: string, ctl: React.ReactNode) => (
    <div className="s-row">
      <span aria-hidden className="ms s-ico">{icon}</span>
      <div className="min-w-0 flex-1"><b className="text-[13.5px]">{title}</b><div className="c-sub !text-[11px]">{sub}</div></div>
      <span className="flex gap-1.5">{ctl}</span>
    </div>
  );
  const dd = 's-dd !pr-2 cursor-pointer';
  return (
    <Card className="!p-4">
      <b className="text-[15px] block mb-2.5">{t('schedule.title')}</b>
      <form onSubmit={save} className="flex flex-col gap-1.5">
        {row('bolt', t('schedule.smartShort.title'), t('schedule.smartShort.sub'), (
          <select aria-label={t('schedule.smartShort.title')} className={dd} value={s.smartShort} onChange={(e) => setS({ ...s, smartShort: e.target.value as MaintenanceSchedule['smartShort'] })}>
            <option value="daily">{t('schedule.optDaily')}</option><option value="off">{t('schedule.optOff')}</option>
          </select>
        ))}
        {row('hourglass_bottom', t('schedule.smartLong.title'), t('schedule.smartLong.sub'), (
          <select aria-label={t('schedule.smartLong.title')} className={dd} value={s.smartLong} onChange={(e) => setS({ ...s, smartLong: e.target.value as MaintenanceSchedule['smartLong'] })}>
            <option value="weekly">{t('schedule.optWeekly')}</option><option value="monthly">{t('schedule.optMonthly')}</option><option value="off">{t('schedule.optOff')}</option>
          </select>
        ))}
        {row('fact_check', t('schedule.raid.title'), t('schedule.raid.sub'), (
          <select aria-label={t('schedule.raid.aria')} className={dd} value={s.raidCheck} onChange={(e) => setS({ ...s, raidCheck: e.target.value as MaintenanceSchedule['raidCheck'] })}>
            <option value="off">{t('schedule.optOffF')}</option><option value="monthly">{t('schedule.optMonthly')}</option>
          </select>
        ))}
        {row('schedule', t('schedule.when.title'), t('schedule.when.sub'), (
          <>
            <select aria-label={t('schedule.when.day')} className={dd} value={s.weekday} onChange={(e) => setS({ ...s, weekday: Number(e.target.value) })}>
              {[0, 1, 2, 3, 4, 5, 6].map((i) => <option key={i} value={i}>{t(`days.${i}`)}</option>)}
            </select>
            <select aria-label={t('schedule.when.hour')} className={dd} value={s.hour} onChange={(e) => setS({ ...s, hour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{h}:00</option>)}
            </select>
          </>
        ))}
        <div className="flex gap-3 items-center mt-1.5"><Button size="sm">{t('save')}</Button>{msg && <span role="status" className="c-sub">{msg}</span>}</div>
      </form>
    </Card>
  );
}

/** Configurable Docker leftovers sweep and automatic orphan volume/cache cleanup intervals. */
function DockerLeftoversForm() {
  const { t } = useTranslation('settings-server');
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () => api<{ dockerSweepMinutes?: number; dockerPruneHours?: number }>('/admin/settings'),
  });
  const [sweepMinutes, setSweepMinutes] = useState(60);
  const [pruneHours, setPruneHours] = useState(0);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});

  useEffect(() => {
    if (q.data) {
      if (q.data.dockerSweepMinutes != null) setSweepMinutes(q.data.dockerSweepMinutes);
      if (q.data.dockerPruneHours != null) setPruneHours(q.data.dockerPruneHours);
    }
  }, [q.data]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setMsg({});
    try {
      await api('/admin/settings', { method: 'PUT', json: { dockerSweepMinutes: sweepMinutes, dockerPruneHours: pruneHours } });
      setMsg({ ok: t('saved') });
      qc.invalidateQueries({ queryKey: ['admin', 'settings'] });
    } catch (err) {
      setMsg({ err: t('error', { code: (err as ApiError).code }) });
    }
  }

  const dd = 's-dd !pr-2 cursor-pointer';
  return (
    <Card className="!p-4 flex flex-col gap-3">
      <div>
        <b className="text-[15px]">{t('leftovers.title')}</b>
        <p className="c-sub mt-0.5">{t('leftovers.hint')}</p>
      </div>
      <form onSubmit={save} className="flex flex-col gap-1.5">
        <div className="s-row">
          <span aria-hidden className="ms s-ico">cleaning_services</span>
          <div className="min-w-0 flex-1">
            <b className="text-[13.5px]">{t('leftovers.sweep.title')}</b>
            <div className="c-sub !text-[11px]">{t('leftovers.sweep.sub')}</div>
          </div>
          <select
            aria-label={t('leftovers.sweep.title')}
            className={dd}
            value={sweepMinutes}
            onChange={(e) => setSweepMinutes(Number(e.target.value))}
          >
            <option value={0}>{t('schedule.optOff')}</option>
            <option value={10}>{t('leftovers.sweep.m10')}</option>
            <option value={30}>{t('leftovers.sweep.m30')}</option>
            <option value={60}>{t('leftovers.sweep.h1')}</option>
            <option value={360}>{t('leftovers.sweep.h6')}</option>
            <option value={1440}>{t('leftovers.sweep.h24')}</option>
          </select>
        </div>
        <div className="s-row">
          <span aria-hidden className="ms s-ico">delete_sweep</span>
          <div className="min-w-0 flex-1">
            <b className="text-[13.5px]">{t('leftovers.prune.title')}</b>
            <div className="c-sub !text-[11px]">{t('leftovers.prune.sub')}</div>
          </div>
          <select
            aria-label={t('leftovers.prune.title')}
            className={dd}
            value={pruneHours}
            onChange={(e) => setPruneHours(Number(e.target.value))}
          >
            <option value={0}>{t('schedule.optOff')}</option>
            <option value={24}>{t('leftovers.prune.h24')}</option>
            <option value={72}>{t('leftovers.prune.d3')}</option>
            <option value={168}>{t('leftovers.prune.weekly')}</option>
            <option value={720}>{t('leftovers.prune.monthly')}</option>
          </select>
        </div>
        <div className="flex gap-3 items-center mt-1.5">
          <Button size="sm">{t('save')}</Button>
          {msg.ok && <span role="status" className="c-sub">{msg.ok}</span>}
          <ErrorText>{msg.err}</ErrorText>
        </div>
      </form>
    </Card>
  );
}

function DeployIntervalsForm() {
  const { t } = useTranslation('settings-server');
  const qc = useQueryClient();
  const s = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () => api<{ deployWatchMinutes?: number; deployAutoHours?: number }>('/admin/settings'),
  });
  const [watchMin, setWatchMin] = useState(2);
  const [autoHrs, setAutoHrs] = useState(6);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});

  useEffect(() => {
    if (s.data) {
      setWatchMin(s.data.deployWatchMinutes ?? 2);
      setAutoHrs(s.data.deployAutoHours ?? 6);
    }
  }, [s.data]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setMsg({});
    try {
      await api('/admin/settings', {
        method: 'PUT',
        json: { deployWatchMinutes: watchMin, deployAutoHours: autoHrs },
      });
      setMsg({ ok: t('saved') });
      qc.invalidateQueries({ queryKey: ['admin', 'settings'] });
      qc.invalidateQueries({ queryKey: ['admin', 'projects-deploys'] });
    } catch (err) {
      setMsg({ err: t('error', { code: (err as ApiError).code }) });
    }
  }

  return (
    <Card className="!p-4 flex flex-col gap-3">
      <div>
        <b className="text-[15px]">{t('deploys.title')}</b>
        <p className="c-sub mt-0.5">{t('deploys.hint')}</p>
      </div>
      <form onSubmit={save} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-muted">
            <span>{t('deploys.watchMinutes')}</span>
            <input
              type="number"
              min={1}
              max={60}
              value={watchMin}
              onChange={(e) => setWatchMin(Math.min(60, Math.max(1, Number(e.target.value) || 1)))}
              className="w-20 h-9 rounded-xl bg-surface-2 border border-border px-2.5 text-sm font-mono text-ink"
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-muted">
            <span>{t('deploys.autoHours')}</span>
            <input
              type="number"
              min={1}
              max={168}
              value={autoHrs}
              onChange={(e) => setAutoHrs(Math.min(168, Math.max(1, Number(e.target.value) || 1)))}
              className="w-20 h-9 rounded-xl bg-surface-2 border border-border px-2.5 text-sm font-mono text-ink"
            />
          </label>
        </div>
        <div className="flex gap-3 items-center">
          <Button size="sm">{t('save')}</Button>
          {msg.ok && <span role="status" className="c-sub">{msg.ok}</span>}
          <ErrorText>{msg.err}</ErrorText>
        </div>
      </form>
    </Card>
  );
}

function BackupCard() {
  const { t } = useTranslation('settings-server');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();

  async function download() {
    setBusy(true);
    setErr(undefined);
    try {
      const res = await fetch('/api/admin/server/backup', { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`http_${res.status}`);
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') ?? '';
      const nameMatch = cd.match(/filename="([^"]+)"/);
      const filename = nameMatch ? nameMatch[1] : `vigiarr-backup-${new Date().toISOString().slice(0, 10)}.db`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setErr(t('error', { code: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="!p-4 flex flex-col gap-3">
      <div>
        <b className="text-[15px]">{t('backup.title')}</b>
        <p className="c-sub mt-0.5">{t('backup.hint')}</p>
      </div>
      <div className="flex items-center gap-3 flex-wrap">
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void download()}>
          <span aria-hidden className="ms text-[17px]">download</span>
          {busy ? t('backup.downloading') : t('backup.download')}
        </Button>
        <Link
          to="/servidor/backups"
          className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl bg-surface-2 border border-border text-xs font-semibold text-ink hover:bg-surface-3"
        >
          <span aria-hidden className="ms text-[16px]">shield_lock</span>
          {t('backup.vaultLink')}
        </Link>
        <ErrorText>{err}</ErrorText>
      </div>
    </Card>
  );
}

function DataSourcesCard() {
  const { t } = useTranslation('settings-server');
  const nowQ = useQuery({
    queryKey: ['server', 'now'],
    queryFn: () => api<ServerNow>('/server/now'),
    staleTime: 30_000,
  });
  const g = nowQ.data?.glances;
  const serverSource = !g
    ? t('sources.loading')
    : !g.available
      ? t('sources.unavailable')
      : g.source === 'host'
        ? t('sources.host')
        : t('sources.glances');
  const isHost = Boolean(g && g.available && g.source === 'host');
  return (
    <Card className="!p-4 flex flex-col gap-2">
      <b className="text-[15px]">{t('sources.title')}</b>
      <div className="flex flex-col gap-1.5">
        <div className="s-row">
          <span aria-hidden className="ms s-ico">memory</span>
          <div className="min-w-0 flex-1">
            <b className="text-[13.5px]">{t('sources.serverTitle')}</b>
            <div className="c-sub !text-[11px]">{isHost ? t('sources.hostHint') : t('sources.glancesHint')}</div>
          </div>
          <span className={`text-[11.5px] font-semibold px-2.5 py-1 rounded-full ${isHost ? 'bg-emerald-500/15 text-emerald-400' : 'bg-surface-2 text-muted'}`}>
            {serverSource}
          </span>
        </div>
        <div className="s-row">
          <span aria-hidden className="ms s-ico">deployed_code</span>
          <div className="min-w-0 flex-1">
            <b className="text-[13.5px]">{t('sources.dockerTitle')}</b>
            <div className="c-sub !text-[11px]">{t('sources.dockerHint')}</div>
          </div>
          <span className="text-[11.5px] font-semibold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-400">
            {t('sources.dockerDirect')}
          </span>
        </div>
      </div>
    </Card>
  );
}

export function ServerSettings() {
  const { t } = useTranslation('settings-server');
  const qc = useQueryClient();
  const s = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api<{ serverLanHost: string }>('/admin/settings') });
  const [host, setHost] = useState('');
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});
  useEffect(() => setHost(s.data?.serverLanHost ?? ''), [s.data]);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api('/admin/settings', { method: 'PUT', json: { serverLanHost: host.trim() } });
      setMsg({ ok: t('saved') });
      qc.invalidateQueries({ queryKey: ['admin', 'settings'] });
      qc.invalidateQueries({ queryKey: ['server', 'containers'] });
    } catch (err) {
      setMsg({ err: (err as ApiError).code === 'invalid_body' ? t('link.invalid') : t('error', { code: (err as ApiError).code }) });
    }
  }
  return (
    <div className="grid gap-4 xl:grid-cols-2 items-start">
      <div className="flex flex-col gap-4">
        <ScheduleForm />
        <DockerLeftoversForm />
        <DeployIntervalsForm />
      </div>
      <div className="flex flex-col gap-4">
        <DataSourcesCard />
        <Card className="!p-4 flex flex-col gap-3">
          <b className="text-[15px]">{t('link.title')}</b>
          <form onSubmit={save} className="flex flex-col gap-3">
            <Field label={t('link.host')} placeholder="192.168.1.2" value={host} onChange={(e) => setHost(e.target.value)} />
            <div className="s-next"><span aria-hidden className="ms">info</span><div className="text-[12px] text-[var(--ink-2)]">{t('link.hint')}</div></div>
            <div className="flex gap-3 items-center"><Button size="sm">{t('save')}</Button>{msg.ok && <span role="status" className="c-sub">{msg.ok}</span>}<ErrorText>{msg.err}</ErrorText></div>
          </form>
        </Card>
        <BackupCard />
      </div>
      <div className="xl:col-span-2">
        <Suspense fallback={null}>
          <BackupsCard />
        </Suspense>
      </div>
    </div>
  );
}
