import { useEffect, useState, useMemo, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_MEDIA_ALERTS, type NotificationSettings, type NotificationCategories, type AlertLevel, type MediaAlertType, type PriorityLevel } from '@vigiarr/shared';
import { api, ApiError } from '../../api';
import { Button, Card } from '../../ui/kit';

/**
 * Two sections with the same saved settings:
 * "alerts" decides which alerts exist (thresholds, grace periods, per-item exceptions);
 * "notifications" decides which ones reach the phone (channels, what is sent, quiet hours).
 * It saves by itself when something changes.
 */
/** Guide elements with links and code (the texts are in `settings-notifications:*.guide`). */
const CODE = <code className="text-[11px] bg-surface-2 px-1.5 py-0.5 rounded font-mono" />;
const LINK = (cls: string, href: string) => <a href={href} target="_blank" rel="noreferrer" className={`${cls} underline font-medium`} />;

export function NotificationSettingsPage({ section: fixedSection }: { section?: 'avisos' | 'notificaciones' } = {}) {
  const { t } = useTranslation('settings-notifications');
  const [searchParams, setSearchParams] = useSearchParams();
  const section: 'avisos' | 'notificaciones' =
    fixedSection ?? (searchParams.get('tab') === 'canales' ? 'notificaciones' : 'avisos');
  const setTab = (next: 'avisos' | 'notificaciones') => {
    const sp = new URLSearchParams(searchParams);
    if (next === 'notificaciones') sp.set('tab', 'canales');
    else sp.delete('tab');
    setSearchParams(sp, { replace: true });
  };
  const qc = useQueryClient();
  const q = useQuery<NotificationSettings>({
    queryKey: ['settings', 'notifications'],
    queryFn: () => api('/admin/notifications'),
  });

  const containersQuery = useQuery<{ available?: boolean; containers?: { name: string; image: string; state: string }[] }>({
    queryKey: ['server', 'containers'],
    queryFn: () => api('/server/containers'),
  });

  const casaQuery = useQuery<{ status?: string; devices?: Record<string, { id: string; name: string; kind?: string; zone?: string; attrs?: any }> }>({
    queryKey: ['casa'],
    queryFn: () => api('/casa'),
  });

  const serverQuery = useQuery<{ glances?: { available?: boolean; snapshot?: { fs?: { mount: string; size: number }[] } }; disks?: { device: string; model?: string }[] }>({
    queryKey: ['server', 'now'],
    queryFn: () => api('/server/now'),
  });

  const caps = useQuery<{ cleanuparr?: boolean }>({ queryKey: ['admin', 'rules', 'capabilities'], queryFn: () => api('/admin/rules/capabilities'), staleTime: 30_000 });
  const [form, setForm] = useState<NotificationSettings>();
  const [saveStatus, setSaveStatus] = useState<{ text: string; error?: boolean }>();
  const [overrideTab, setOverrideTab] = useState<'docker' | 'casa' | 'servidor'>('docker');
  const [overrideSearch, setOverrideSearch] = useState('');

  const [ntfyTestStatus, setNtfyTestStatus] = useState<{ status: 'idle' | 'testing' | 'success' | 'error'; message?: string }>({
    status: 'idle',
  });
  const [ntfyCasaTestStatus, setNtfyCasaTestStatus] = useState<{ status: 'idle' | 'testing' | 'success' | 'error'; message?: string }>({
    status: 'idle',
  });
  const [telegramTestStatus, setTelegramTestStatus] = useState<{ status: 'idle' | 'testing' | 'success' | 'error'; message?: string }>({
    status: 'idle',
  });
  const [telegramCasaTestStatus, setTelegramCasaTestStatus] = useState<{ status: 'idle' | 'testing' | 'success' | 'error'; message?: string }>({
    status: 'idle',
  });

  // The last saved (or received): if the form changes, it saves by itself after a moment.
  const [lastSaved, setLastSaved] = useState<string>();
  useEffect(() => {
    if (q.data && !form) {
      setForm(q.data);
      setLastSaved(JSON.stringify(q.data));
    }
  }, [q.data, form]);

  const saveMutation = useMutation({
    mutationFn: (data: NotificationSettings) =>
      api<NotificationSettings>('/admin/notifications', { method: 'PUT', json: data }),
    onSuccess: (_updated, sent) => {
      // The form is not overwritten: the user can keep typing while it saves.
      setLastSaved(JSON.stringify(sent));
      setSaveStatus({ text: t('save.saved') });
      qc.invalidateQueries({ queryKey: ['settings', 'notifications'] });
      setTimeout(() => setSaveStatus(undefined), 2500);
    },
    onError: (err) => {
      setSaveStatus({ text: t('save.error', { message: (err as ApiError).message || t('save.checkData') }), error: true });
    },
  });

  async function handleTestNtfy(target: 'server' | 'casa' = 'server') {
    if (!form) return;
    const isCasa = target === 'casa';
    const setter = isCasa ? setNtfyCasaTestStatus : setNtfyTestStatus;
    const topic = isCasa ? form.ntfy.casaTopic : form.ntfy.topic;
    if (!topic) return;

    setter({ status: 'testing' });
    try {
      await api('/admin/notifications/test', {
        method: 'POST',
        json: { channel: 'ntfy', target, ntfy: form.ntfy },
      });
      setter({
        status: 'success',
        message: isCasa ? t('test.ntfyCasaOk') : t('test.ntfyServerOk'),
      });
      setTimeout(() => setter({ status: 'idle' }), 5000);
    } catch (e) {
      setter({
        status: 'error',
        message: t('test.failed', { message: (e as ApiError).message || t('test.checkNtfy') }),
      });
    }
  }

  async function handleTestTelegram(target: 'server' | 'casa' = 'server') {
    if (!form) return;
    const isCasa = target === 'casa';
    const setter = isCasa ? setTelegramCasaTestStatus : setTelegramTestStatus;
    const chatId = isCasa ? form.telegram.casaChatId : form.telegram.chatId;
    if (!form.telegram.botToken || !chatId) return;

    setter({ status: 'testing' });
    try {
      await api('/admin/notifications/test', {
        method: 'POST',
        json: { channel: 'telegram', target, telegram: form.telegram },
      });
      setter({
        status: 'success',
        message: isCasa ? t('test.telegramCasaOk') : t('test.telegramServerOk'),
      });
      setTimeout(() => setter({ status: 'idle' }), 5000);
    } catch (e) {
      setter({
        status: 'error',
        message: t('test.failed', { message: (e as ApiError).message || t('test.checkTelegram') }),
      });
    }
  }

  useEffect(() => {
    if (!form || lastSaved === undefined || JSON.stringify(form) === lastSaved) return;
    const t = setTimeout(() => saveMutation.mutate(form), 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, lastSaved]);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
  }

  const dd = 'h-10 rounded-xl bg-surface-2 border border-border px-3 text-sm text-ink cursor-pointer';
  const inp = 'h-10 rounded-xl bg-surface-2 border border-border px-3 text-sm text-ink w-full focus:outline-none focus:border-[var(--accent)]';

  const categories: NotificationCategories = form?.categories ?? {
    seguridadCasa: true,
    mantenimientoCasa: false,
    docker: true,
    servidor: true,
    actualizaciones: false,
    multimedia: false,
  };

  const overrides = form?.overrides ?? {
    containers: {},
    devices: {},
    disks: {},
  };

  const thresholds = form?.thresholds ?? {
    diskWarningPercent: 85,
    diskCriticalPercent: 95,
    batteryWarningPercent: 15,
    batteryCriticalPercent: 5,
    ramCriticalPercent: 95,
    cpuWarningPercent: 92,
  };

  const gracePeriods = form?.gracePeriods ?? {
    containerDowntimeMinutes: 2,
    resourceSpikeMinutes: 3,
  };

  const updateCategory = (key: keyof NotificationCategories, val: boolean) => {
    if (!form) return;
    setForm({
      ...form,
      categories: {
        ...categories,
        [key]: val,
      },
    });
  };

  const setContainerOverride = (name: string, level: PriorityLevel) => {
    if (!form) return;
    const next = { ...(overrides.containers ?? {}) };
    if (level === 'estandar') {
      delete next[name];
    } else {
      next[name] = level;
    }
    setForm({
      ...form,
      overrides: {
        ...overrides,
        containers: next,
      },
    });
  };

  const setDeviceOverride = (id: string, level: PriorityLevel) => {
    if (!form) return;
    const next = { ...(overrides.devices ?? {}) };
    if (level === 'estandar') {
      delete next[id];
    } else {
      next[id] = level;
    }
    setForm({
      ...form,
      overrides: {
        ...overrides,
        devices: next,
      },
    });
  };

  const setDiskOverride = (target: string, level: PriorityLevel) => {
    if (!form) return;
    const next = { ...(overrides.disks ?? {}) };
    if (level === 'estandar') {
      delete next[target];
    } else {
      next[target] = level;
    }
    setForm({
      ...form,
      overrides: {
        ...overrides,
        disks: next,
      },
    });
  };

  // The field can be emptied to type another number: while empty, nothing is changed.
  const numberOr = (raw: string, apply: (v: number) => void) => {
    const v = parseInt(raw, 10);
    if (!Number.isNaN(v)) apply(v);
  };

  const updateThreshold = (key: keyof typeof thresholds, val: number) => {
    if (!form) return;
    setForm({
      ...form,
      thresholds: {
        ...thresholds,
        [key]: val,
      },
    });
  };

  const updateGracePeriod = (key: keyof typeof gracePeriods, val: number) => {
    if (!form) return;
    setForm({
      ...form,
      gracePeriods: {
        ...gracePeriods,
        [key]: val,
      },
    });
  };

  // Filtered lists for the exceptions section
  const containersList = useMemo(() => {
    const list = containersQuery.data?.containers ?? [];
    if (!overrideSearch.trim()) return list;
    const q = overrideSearch.toLowerCase();
    return list.filter((c) => c.name.toLowerCase().includes(q) || (c.image ?? '').toLowerCase().includes(q));
  }, [containersQuery.data, overrideSearch]);

  const devicesList = useMemo(() => {
    const devs = Object.values(casaQuery.data?.devices ?? {});
    if (!overrideSearch.trim()) return devs;
    const q = overrideSearch.toLowerCase();
    return devs.filter((d) => d.name.toLowerCase().includes(q) || (d.zone ?? '').toLowerCase().includes(q) || d.id.toLowerCase().includes(q));
  }, [casaQuery.data, overrideSearch]);

  const disksList = useMemo(() => {
    const fsList = (serverQuery.data?.glances?.snapshot?.fs ?? []).map((f) => ({ id: f.mount, name: f.mount, type: t('exceptions.mountPoint') }));
    const physDisks = (serverQuery.data?.disks ?? []).map((d) => ({ id: d.device, name: d.device, type: d.model || t('exceptions.physicalDisk') }));
    const combined = [...fsList, ...physDisks];
    if (!overrideSearch.trim()) return combined;
    const q = overrideSearch.toLowerCase();
    return combined.filter((d) => d.name.toLowerCase().includes(q) || d.id.toLowerCase().includes(q));
  }, [serverQuery.data, overrideSearch, t]);

  const totalOverridesCount = Object.keys(overrides.containers ?? {}).length +
    Object.keys(overrides.devices ?? {}).length +
    Object.keys(overrides.disks ?? {}).length;

  if (q.isLoading || !form) {
    return (
      <Card className="!p-6 flex items-center justify-center py-12 text-muted">
        <span className="ms text-[24px] animate-spin mr-2">progress_activity</span>
        <span>{t('loading')}</span>
      </Card>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5 w-full max-w-3xl mx-auto">
      {!fixedSection && (
        <div
          className="inline-flex self-start items-center gap-1 p-1 rounded-xl bg-surface-2 border border-border"
          role="tablist"
          aria-label={t('tabs.aria')}
        >
          <button
            type="button"
            role="tab"
            aria-selected={section === 'avisos'}
            onClick={() => setTab('avisos')}
            className={`h-8 px-3.5 rounded-[9px] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              section === 'avisos' ? 'bg-accent text-white shadow-sm' : 'text-muted hover:text-ink'
            }`}
          >
            <span className="ms text-[16px]" aria-hidden="true">tune</span>
            {t('tabs.avisos')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={section === 'notificaciones'}
            onClick={() => setTab('notificaciones')}
            className={`h-8 px-3.5 rounded-[9px] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              section === 'notificaciones' ? 'bg-accent text-white shadow-sm' : 'text-muted hover:text-ink'
            }`}
          >
            <span className="ms text-[16px]" aria-hidden="true">notifications_active</span>
            {t('tabs.notificaciones')}
          </button>
        </div>
      )}
      <div className="flex items-center gap-2 min-h-[20px] -mb-2" role="status" aria-live="polite">
        <span className="c-sub !text-[12.5px]">
          {section === 'avisos'
            ? t('intro.avisos')
            : t('intro.notificaciones')}
        </span>
        <span className="ml-auto text-xs font-semibold" style={{ color: saveStatus?.error ? 'var(--bad-ink)' : 'var(--ok)' }}>
          {saveMutation.isPending ? t('save.saving') : saveStatus?.text}
        </span>
      </div>

      {section === 'avisos' && (
        <>

      {/* Grace Periods and Anti-Noise Thresholds */}
      <Card className="!p-5 flex flex-col gap-4">
        <div className="border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <span className="ms text-[22px] text-emerald-500">hourglass_top</span>
            <h2 className="text-base font-bold text-ink">{t('grace.title')}</h2>
          </div>
          <p className="c-sub text-xs mt-1">
            {t('grace.hint')}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Container-down delay */}
          <div className="rounded-xl border border-border bg-surface p-3.5 flex flex-col gap-2">
            <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
              <span className="ms text-[16px] text-emerald-500">timer</span>
              <span>{t('grace.container.title')}</span>
            </div>
            <p className="text-[11px] text-muted leading-tight">
              {t('grace.container.hint')}
            </p>
            <div className="flex items-center gap-2 mt-1">
              <input
                type="number"
                min={0}
                max={30}
                className={`${inp} !w-24 text-center font-bold`}
                value={gracePeriods.containerDowntimeMinutes}
                onChange={(e) => updateGracePeriod('containerDowntimeMinutes', Math.max(0, parseInt(e.target.value) || 0))}
              />
              <span className="text-xs text-muted font-medium">{t('grace.container.unit')}</span>
            </div>
          </div>

          {/* CPU / RAM spike persistence */}
          <div className="rounded-xl border border-border bg-surface p-3.5 flex flex-col gap-2">
            <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
              <span className="ms text-[16px] text-blue-500">speed</span>
              <span>{t('grace.spike.title')}</span>
            </div>
            <p className="text-[11px] text-muted leading-tight">
              {t('grace.spike.hint')}
            </p>
            <div className="flex items-center gap-2 mt-1">
              <input
                type="number"
                min={0}
                max={30}
                className={`${inp} !w-24 text-center font-bold`}
                value={gracePeriods.resourceSpikeMinutes}
                onChange={(e) => updateGracePeriod('resourceSpikeMinutes', Math.max(0, parseInt(e.target.value) || 0))}
              />
              <span className="text-xs text-muted font-medium">{t('grace.spike.unit')}</span>
            </div>
          </div>

          {/* Disk thresholds */}
          <div className="rounded-xl border border-border bg-surface p-3.5 flex flex-col gap-2">
            <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
              <span className="ms text-[16px] text-amber-500">storage</span>
              <span>{t('grace.disk.title')}</span>
            </div>
            <p className="text-[11px] text-muted leading-tight">
              {t('grace.disk.hint')}
            </p>
            <div className="grid grid-cols-2 gap-2 mt-1">
              <div>
                <label className="block text-[10.5px] text-muted font-semibold mb-0.5">{t('grace.disk.warning')}</label>
                <input
                  type="number"
                  min={50}
                  max={99}
                  className={`${inp} font-bold text-center`}
                  defaultValue={thresholds.diskWarningPercent}
                  onChange={(e) => numberOr(e.target.value, (v) => updateThreshold('diskWarningPercent', v))}
                />
              </div>
              <div>
                <label className="block text-[10.5px] text-red-400 font-semibold mb-0.5">{t('grace.disk.critical')}</label>
                <input
                  type="number"
                  min={60}
                  max={100}
                  className={`${inp} font-bold text-center text-red-400`}
                  defaultValue={thresholds.diskCriticalPercent}
                  onChange={(e) => numberOr(e.target.value, (v) => updateThreshold('diskCriticalPercent', v))}
                />
              </div>
            </div>
          </div>

          {/* Battery thresholds */}
          <div className="rounded-xl border border-border bg-surface p-3.5 flex flex-col gap-2">
            <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
              <span className="ms text-[16px] text-amber-500">battery_alert</span>
              <span>{t('grace.battery.title')}</span>
            </div>
            <p className="text-[11px] text-muted leading-tight">
              {t('grace.battery.hint')}
            </p>
            <div className="grid grid-cols-2 gap-2 mt-1">
              <div>
                <label className="block text-[10.5px] text-muted font-semibold mb-0.5">{t('grace.battery.low')}</label>
                <input
                  type="number"
                  min={5}
                  max={50}
                  className={`${inp} font-bold text-center`}
                  defaultValue={thresholds.batteryWarningPercent}
                  onChange={(e) => numberOr(e.target.value, (v) => updateThreshold('batteryWarningPercent', v))}
                />
              </div>
              <div>
                <label className="block text-[10.5px] text-red-400 font-semibold mb-0.5">{t('grace.battery.critical')}</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  className={`${inp} font-bold text-center text-red-400`}
                  defaultValue={thresholds.batteryCriticalPercent}
                  onChange={(e) => numberOr(e.target.value, (v) => updateThreshold('batteryCriticalPercent', v))}
                />
              </div>
            </div>
          </div>

          {/* Server RAM and CPU thresholds */}
          <div className="rounded-xl border border-border bg-surface p-3.5 flex flex-col gap-2">
            <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
              <span className="ms text-[16px] text-[var(--accent)]">memory</span>
              <span>{t('grace.resources.title')}</span>
            </div>
            <p className="text-[11px] text-muted leading-tight">
              {t('grace.resources.hint')}
            </p>
            <div className="grid grid-cols-2 gap-2 mt-1">
              <div>
                <label htmlFor="th-ram" className="block text-[10.5px] text-muted font-semibold mb-0.5">{t('grace.resources.ram')}</label>
                <input
                  id="th-ram"
                  type="number"
                  min={50}
                  max={100}
                  className={`${inp} font-bold text-center`}
                  defaultValue={thresholds.ramCriticalPercent}
                  onChange={(e) => numberOr(e.target.value, (v) => updateThreshold('ramCriticalPercent', v))}
                />
              </div>
              <div>
                <label htmlFor="th-cpu" className="block text-[10.5px] text-muted font-semibold mb-0.5">{t('grace.resources.cpu')}</label>
                <input
                  id="th-cpu"
                  type="number"
                  min={50}
                  max={100}
                  className={`${inp} font-bold text-center`}
                  defaultValue={thresholds.cpuWarningPercent}
                  onChange={(e) => numberOr(e.target.value, (v) => updateThreshold('cpuWarningPercent', v))}
                />
              </div>
            </div>
          </div>
        </div>
      </Card>

      {/* Custom Exceptions and Priorities */}
      <Card className="!p-5 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-4 border-b border-border pb-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="ms text-[22px] text-amber-500">star</span>
              <h2 className="text-base font-bold text-ink">{t('exceptions.title')}</h2>
              {totalOverridesCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-500 border border-amber-500/30">
                  {t('exceptions.count', { count: totalOverridesCount })}
                </span>
              )}
            </div>
            <p className="c-sub text-xs mt-1">
              <Trans i18nKey="exceptions.hint" ns="settings-notifications" components={{ b: <b /> }} />
            </p>
          </div>
        </div>

        {/* Priorities Guide and Instructions */}
        <details className="group rounded-xl bg-surface border border-border p-3 text-xs text-muted transition-all">
          <summary className="flex items-center justify-between font-semibold text-ink select-none cursor-pointer list-none">
            <div className="flex items-center gap-2">
              <span className="ms text-[18px] text-[var(--accent)]">menu_book</span>
              <span>{t('exceptions.guide.title')}</span>
            </div>
            <span className="ms text-[18px] transition-transform group-open:rotate-180 text-muted">expand_more</span>
          </summary>
          <div className="mt-2.5 pt-2.5 border-t border-border flex flex-col gap-2 text-[12px] leading-relaxed">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="p-2.5 rounded-lg bg-surface-2 border border-border">
                <span className="font-bold text-amber-500 flex items-center gap-1">
                  <span className="ms text-[15px]">star</span> {t('exceptions.guide.vital.title')}
                </span>
                <span className="text-[11px] text-muted block mt-0.5">
                  <Trans i18nKey="exceptions.guide.vital.text" ns="settings-notifications" components={{ b: <b />, i: <i /> }} />
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-surface-2 border border-border">
                <span className="font-bold text-ink flex items-center gap-1">
                  <span className="ms text-[15px]">check</span> {t('exceptions.guide.standard.title')}
                </span>
                <span className="text-[11px] text-muted block mt-0.5">
                  {t('exceptions.guide.standard.text')}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-surface-2 border border-border">
                <span className="font-bold text-red-400 flex items-center gap-1">
                  <span className="ms text-[15px]">volume_off</span> {t('exceptions.guide.muted.title')}
                </span>
                <span className="text-[11px] text-muted block mt-0.5">
                  <Trans i18nKey="exceptions.guide.muted.text" ns="settings-notifications" components={{ b: <b />, i: <i /> }} />
                </span>
              </div>
            </div>
          </div>
        </details>

        {/* Tab Selector and Search */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-1.5 p-1 rounded-xl bg-surface-2 border border-border w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setOverrideTab('docker')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 ${
                overrideTab === 'docker' ? 'bg-[var(--accent)] text-white shadow-sm' : 'text-muted hover:text-ink'
              }`}
            >
              <span className="ms text-[16px]">deployed_code</span>
              <span>{t('exceptions.tabs.docker', { n: containersList.length })}</span>
            </button>
            <button
              type="button"
              onClick={() => setOverrideTab('casa')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 ${
                overrideTab === 'casa' ? 'bg-[var(--accent)] text-white shadow-sm' : 'text-muted hover:text-ink'
              }`}
            >
              <span className="ms text-[16px]">home</span>
              <span>{t('exceptions.tabs.casa', { n: devicesList.length })}</span>
            </button>
            <button
              type="button"
              onClick={() => setOverrideTab('servidor')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 ${
                overrideTab === 'servidor' ? 'bg-[var(--accent)] text-white shadow-sm' : 'text-muted hover:text-ink'
              }`}
            >
              <span className="ms text-[16px]">dns</span>
              <span>{t('exceptions.tabs.server', { n: disksList.length })}</span>
            </button>
          </div>

          <div className="relative w-full sm:w-64">
            <span className="ms text-[18px] text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">search</span>
            <input
              type="text"
              placeholder={t('exceptions.search')}
              className={`${inp} !pl-9 !h-9 text-xs`}
              value={overrideSearch}
              onChange={(e) => setOverrideSearch(e.target.value)}
            />
          </div>
        </div>

        {/* List of items according to the active tab */}
        <div className="flex flex-col gap-2 max-h-80 overflow-y-auto pr-1">
          {/* Docker tab */}
          {overrideTab === 'docker' && (
            containersList.length === 0 ? (
              <span className="text-xs text-muted py-6 text-center">{t('exceptions.emptyContainers')}</span>
            ) : (
              containersList.map((c) => {
                const currentLevel: PriorityLevel = overrides.containers?.[c.name] ?? 'estandar';
                return (
                  <div
                    key={c.name}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl border border-border bg-surface hover:bg-surface-2 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="ms text-[18px] text-emerald-500 shrink-0">deployed_code</span>
                      <div className="flex flex-col min-w-0">
                        <span className="text-xs font-bold text-ink truncate">{c.name}</span>
                        <span className="text-[11px] text-muted truncate">{c.image}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0 bg-surface-2 p-0.5 rounded-lg border border-border self-end sm:self-auto">
                      <button
                        type="button"
                        onClick={() => setContainerOverride(c.name, 'vital')}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all ${
                          currentLevel === 'vital'
                            ? 'bg-amber-500 text-white shadow-sm'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span className="ms text-[14px]">star</span>
                        <span>{t('levels.vital')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setContainerOverride(c.name, 'estandar')}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium transition-all ${
                          currentLevel === 'estandar'
                            ? 'bg-surface-3 text-ink font-bold shadow-sm'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span>{t('levels.estandar')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setContainerOverride(c.name, 'silenciado')}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all ${
                          currentLevel === 'silenciado'
                            ? 'bg-red-500 text-white shadow-sm'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span className="ms text-[14px]">volume_off</span>
                        <span>{t('levels.silenciado')}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )
          )}

          {/* Home tab */}
          {overrideTab === 'casa' && (
            devicesList.length === 0 ? (
              <span className="text-xs text-muted py-6 text-center">{t('exceptions.emptyDevices')}</span>
            ) : (
              devicesList.map((d) => {
                const currentLevel: PriorityLevel = overrides.devices?.[d.id] ?? 'estandar';
                return (
                  <div
                    key={d.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl border border-border bg-surface hover:bg-surface-2 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="ms text-[18px] text-amber-500 shrink-0">home</span>
                      <div className="flex flex-col min-w-0">
                        <span className="text-xs font-bold text-ink truncate">{d.name}</span>
                        <span className="text-[11px] text-muted truncate">{d.zone ? `${d.zone} · ` : ''}{d.id}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0 bg-surface-2 p-0.5 rounded-lg border border-border self-end sm:self-auto">
                      <button
                        type="button"
                        onClick={() => setDeviceOverride(d.id, 'vital')}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all ${
                          currentLevel === 'vital'
                            ? 'bg-amber-500 text-white shadow-sm'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span className="ms text-[14px]">star</span>
                        <span>{t('levels.vital')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeviceOverride(d.id, 'estandar')}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium transition-all ${
                          currentLevel === 'estandar'
                            ? 'bg-surface-3 text-ink font-bold shadow-sm'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span>{t('levels.estandar')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeviceOverride(d.id, 'silenciado')}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all ${
                          currentLevel === 'silenciado'
                            ? 'bg-red-500 text-white shadow-sm'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span className="ms text-[14px]">volume_off</span>
                        <span>{t('levels.silenciado')}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )
          )}

          {/* Server tab */}
          {overrideTab === 'servidor' && (
            disksList.length === 0 ? (
              <span className="text-xs text-muted py-6 text-center">{t('exceptions.emptyDisks')}</span>
            ) : (
              disksList.map((d) => {
                const currentLevel: PriorityLevel = overrides.disks?.[d.id] ?? 'estandar';
                return (
                  <div
                    key={d.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl border border-border bg-surface hover:bg-surface-2 transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="ms text-[18px] text-blue-500 shrink-0">storage</span>
                      <div className="flex flex-col min-w-0">
                        <span className="text-xs font-bold text-ink truncate">{d.name}</span>
                        <span className="text-[11px] text-muted truncate">{d.type}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0 bg-surface-2 p-0.5 rounded-lg border border-border self-end sm:self-auto">
                      <button
                        type="button"
                        onClick={() => setDiskOverride(d.id, 'vital')}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all ${
                          currentLevel === 'vital'
                            ? 'bg-amber-500 text-white shadow-sm'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span className="ms text-[14px]">star</span>
                        <span>{t('levels.vital')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDiskOverride(d.id, 'estandar')}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium transition-all ${
                          currentLevel === 'estandar'
                            ? 'bg-surface-3 text-ink font-bold shadow-sm'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span>{t('levels.estandar')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDiskOverride(d.id, 'silenciado')}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all ${
                          currentLevel === 'silenciado'
                            ? 'bg-red-500 text-white shadow-sm'
                            : 'text-muted hover:text-ink'
                        }`}
                      >
                        <span className="ms text-[14px]">volume_off</span>
                        <span>{t('levels.silenciado')}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )
          )}
        </div>
      </Card>

      </>
      )}

      {section === 'notificaciones' && (
        <>
      {/* NTFY section */}
      <Card className="!p-5 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-4 border-b border-border pb-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="ms text-[22px] text-[var(--accent)]">notifications_active</span>
              <h2 className="text-base font-bold text-ink">{t('ntfy.title')}</h2>
            </div>
            <p className="c-sub text-xs mt-1">
              {t('ntfy.hint')}
            </p>
          </div>
          <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-0.5">
            <input
              type="checkbox"
              className="sr-only peer"
              checked={form.ntfy.enabled}
              onChange={(e) =>
                setForm({
                  ...form,
                  ntfy: { ...form.ntfy, enabled: e.target.checked },
                })
              }
            />
            <div className="w-11 h-6 bg-surface-2 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[var(--accent)]" />
          </label>
        </div>

        {form.ntfy.enabled && (
          <div className="flex flex-col gap-3.5 pt-1">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-muted mb-1">
                  {t('ntfy.url.label')}
                </label>
                <input
                  type="text"
                  className={inp}
                  placeholder={t('ntfy.url.placeholder')}
                  value={form.ntfy.url}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      ntfy: { ...form.ntfy, url: e.target.value },
                    })
                  }
                  required
                />
                <span className="text-[11px] text-muted block mt-1">
                  <Trans i18nKey="ntfy.url.hint" ns="settings-notifications" components={{ code: <code className="text-xs" /> }} />
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted mb-1">
                  {t('ntfy.topic.label')}
                </label>
                <input
                  type="text"
                  className={inp}
                  placeholder="vigiarr-servidor"
                  value={form.ntfy.topic}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      ntfy: { ...form.ntfy, topic: e.target.value },
                    })
                  }
                  required
                />
                <span className="text-[11px] text-muted block mt-1">
                  {t('ntfy.topic.hint')}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-muted mb-1">
                  {t('ntfy.casaTopic.label')}
                </label>
                <input
                  type="text"
                  className={inp}
                  placeholder="vigiarr-familia-casa"
                  value={form.ntfy.casaTopic || ''}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      ntfy: { ...form.ntfy, casaTopic: e.target.value || undefined },
                    })
                  }
                />
                <span className="text-[11px] text-muted block mt-1">
                  {t('ntfy.casaTopic.hint')}
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted mb-1">
                  {t('ntfy.token.label')}
                </label>
                <input
                  type="password"
                  className={inp}
                  placeholder={t('ntfy.token.placeholder')}
                  value={form.ntfy.token || ''}
                  // The saved value shows as ••••1234: on focus it is fully selected so the new one can be typed over it.
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      ntfy: { ...form.ntfy, token: e.target.value || undefined },
                    })
                  }
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-muted mb-1">
                {t('ntfy.minLevel')}
              </label>
              <select
                aria-label={t('ntfy.minLevelAria')}
                className={`${dd} w-full md:w-1/2`}
                value={form.ntfy.minLevel}
                onChange={(e) =>
                  setForm({
                    ...form,
                    ntfy: { ...form.ntfy, minLevel: e.target.value as AlertLevel },
                  })
                }
              >
                <option value="critico">{t('minLevel.critico')}</option>
                <option value="grave">{t('minLevel.graveNtfy')}</option>
                <option value="aviso">{t('minLevel.aviso')}</option>
                <option value="info">{t('minLevel.info')}</option>
              </select>
            </div>

            {/* ntfy step-by-step guide */}
            <details className="group rounded-xl bg-surface border border-border p-3 text-xs text-muted transition-all">
              <summary className="flex items-center justify-between font-semibold text-ink select-none cursor-pointer list-none">
                <div className="flex items-center gap-2">
                  <span className="ms text-[18px] text-[var(--accent)]">help_outline</span>
                  <span>{t('ntfy.guide.title')}</span>
                </div>
                <span className="ms text-[18px] transition-transform group-open:rotate-180 text-muted">expand_more</span>
              </summary>
              <div className="mt-2.5 pt-2.5 border-t border-border flex flex-col gap-1.5 text-[12px] leading-relaxed">
                <ol className="list-decimal list-inside flex flex-col gap-1 pl-1">
                  <li><Trans i18nKey="ntfy.guide.install" ns="settings-notifications" components={{ b: <b />, i: <i />, play: LINK('text-[var(--accent)]', 'https://play.google.com/store/apps/details?id=io.heckel.ntfy'), fdroid: LINK('text-[var(--accent)]', 'https://f-droid.org/packages/io.heckel.ntfy/'), appstore: LINK('text-[var(--accent)]', 'https://apps.apple.com/app/ntfy/id1625396347'), web: LINK('text-[var(--accent)]', 'https://ntfy.sh') }} /></li>
                  <li><Trans i18nKey="ntfy.guide.subscribe" ns="settings-notifications" components={{ b: <b />, c: CODE }} /></li>
                  <li><Trans i18nKey="ntfy.guide.server" ns="settings-notifications" components={{ b: <b />, c: CODE }} /></li>
                  <li><Trans i18nKey="ntfy.guide.check" ns="settings-notifications" components={{ b: <b /> }} /></li>
                </ol>
              </div>
            </details>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleTestNtfy('server')}
                disabled={ntfyTestStatus.status === 'testing' || !form.ntfy.topic}
                className="gap-1.5"
              >
                <span className={`ms text-[18px] ${ntfyTestStatus.status === 'testing' ? 'animate-spin' : ''}`}>
                  {ntfyTestStatus.status === 'testing' ? 'progress_activity' : 'send'}
                </span>
                <span>{t('ntfy.testServer')}</span>
              </Button>

              {form.ntfy.casaTopic && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => handleTestNtfy('casa')}
                  disabled={ntfyCasaTestStatus.status === 'testing' || !form.ntfy.casaTopic}
                  className="gap-1.5"
                >
                  <span className={`ms text-[18px] ${ntfyCasaTestStatus.status === 'testing' ? 'animate-spin' : ''}`}>
                    {ntfyCasaTestStatus.status === 'testing' ? 'progress_activity' : 'home'}
                  </span>
                  <span>{t('ntfy.testCasa')}</span>
                </Button>
              )}

              {ntfyTestStatus.status === 'success' && (
                <span className="text-xs font-semibold text-emerald-500 flex items-center gap-1">
                  <span className="ms text-[16px]">check_circle</span>
                  {ntfyTestStatus.message}
                </span>
              )}
              {ntfyTestStatus.status === 'error' && (
                <span className="text-xs font-semibold text-red-500 flex items-center gap-1">
                  <span className="ms text-[16px]">error</span>
                  {ntfyTestStatus.message}
                </span>
              )}
              {ntfyCasaTestStatus.status === 'success' && (
                <span className="text-xs font-semibold text-emerald-500 flex items-center gap-1">
                  <span className="ms text-[16px]">check_circle</span>
                  {ntfyCasaTestStatus.message}
                </span>
              )}
              {ntfyCasaTestStatus.status === 'error' && (
                <span className="text-xs font-semibold text-red-500 flex items-center gap-1">
                  <span className="ms text-[16px]">error</span>
                  {ntfyCasaTestStatus.message}
                </span>
              )}
            </div>
          </div>
        )}
      </Card>

      {/* Telegram section */}
      <Card className="!p-5 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-4 border-b border-border pb-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="ms text-[22px] text-sky-500">send</span>
              <h2 className="text-base font-bold text-ink">{t('telegram.title')}</h2>
            </div>
            <p className="c-sub text-xs mt-1">
              {t('telegram.hint')}
            </p>
          </div>
          <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-0.5">
            <input
              type="checkbox"
              className="sr-only peer"
              checked={form.telegram.enabled}
              onChange={(e) =>
                setForm({
                  ...form,
                  telegram: { ...form.telegram, enabled: e.target.checked },
                })
              }
            />
            <div className="w-11 h-6 bg-surface-2 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[var(--accent)]" />
          </label>
        </div>

        {form.telegram.enabled && (
          <div className="flex flex-col gap-3.5 pt-1">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-muted mb-1">
                  {t('telegram.token.label')}
                </label>
                <input
                  type="password"
                  className={inp}
                  placeholder="123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ"
                  value={form.telegram.botToken}
                  // The saved value shows as ••••1234: on focus it is fully selected so the new one can be typed over it.
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      telegram: { ...form.telegram, botToken: e.target.value },
                    })
                  }
                  required
                />
                <span className="text-[11px] text-muted block mt-1">
                  <Trans i18nKey="telegram.token.hint" ns="settings-notifications" components={{ code: <code className="text-xs" /> }} />
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted mb-1">
                  {t('telegram.chatId.label')}
                </label>
                <input
                  type="text"
                  className={inp}
                  placeholder={t('telegram.chatId.placeholder')}
                  value={form.telegram.chatId}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      telegram: { ...form.telegram, chatId: e.target.value },
                    })
                  }
                  required
                />
                <span className="text-[11px] text-muted block mt-1">
                  {t('telegram.chatId.hint')}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-muted mb-1">
                  {t('telegram.casaChatId.label')}
                </label>
                <input
                  type="text"
                  className={inp}
                  placeholder={t('telegram.casaChatId.placeholder')}
                  value={form.telegram.casaChatId || ''}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      telegram: { ...form.telegram, casaChatId: e.target.value || undefined },
                    })
                  }
                />
                <span className="text-[11px] text-muted block mt-1">
                  {t('telegram.casaChatId.hint')}
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-muted mb-1">
                  {t('telegram.minLevel')}
                </label>
                <select
                  aria-label={t('telegram.minLevelAria')}
                  className={`${dd} w-full`}
                  value={form.telegram.minLevel}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      telegram: { ...form.telegram, minLevel: e.target.value as AlertLevel },
                    })
                  }
                >
                  <option value="critico">{t('minLevel.critico')}</option>
                  <option value="grave">{t('minLevel.graveTelegram')}</option>
                  <option value="aviso">{t('minLevel.aviso')}</option>
                  <option value="info">{t('minLevel.info')}</option>
                </select>
              </div>
            </div>

            {/* Telegram step-by-step guide */}
            <details className="group rounded-xl bg-surface border border-border p-3 text-xs text-muted transition-all">
              <summary className="flex items-center justify-between font-semibold text-ink select-none cursor-pointer list-none">
                <div className="flex items-center gap-2">
                  <span className="ms text-[18px] text-sky-500">help_outline</span>
                  <span>{t('telegram.guide.title')}</span>
                </div>
                <span className="ms text-[18px] transition-transform group-open:rotate-180 text-muted">expand_more</span>
              </summary>
              <div className="mt-2.5 pt-2.5 border-t border-border flex flex-col gap-1.5 text-[12px] leading-relaxed">
                <ol className="list-decimal list-inside flex flex-col gap-1 pl-1">
                  <li><Trans i18nKey="telegram.guide.create" ns="settings-notifications" components={{ b: <b />, c: CODE, botfather: LINK('text-sky-500', 'https://t.me/BotFather') }} /></li>
                  <li><Trans i18nKey="telegram.guide.start" ns="settings-notifications" components={{ b: <b />, c: CODE }} /></li>
                  <li><Trans i18nKey="telegram.guide.chatId" ns="settings-notifications" components={{ b: <b />, c: CODE, userinfo: LINK('text-sky-500', 'https://t.me/userinfobot') }} /></li>
                  <li><Trans i18nKey="telegram.guide.check" ns="settings-notifications" components={{ b: <b /> }} /></li>
                </ol>
              </div>
            </details>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleTestTelegram('server')}
                disabled={telegramTestStatus.status === 'testing' || !form.telegram.botToken || !form.telegram.chatId}
                className="gap-1.5"
              >
                <span className={`ms text-[18px] ${telegramTestStatus.status === 'testing' ? 'animate-spin' : ''}`}>
                  {telegramTestStatus.status === 'testing' ? 'progress_activity' : 'send'}
                </span>
                <span>{t('telegram.testServer')}</span>
              </Button>

              {form.telegram.casaChatId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => handleTestTelegram('casa')}
                  disabled={telegramCasaTestStatus.status === 'testing' || !form.telegram.botToken || !form.telegram.casaChatId}
                  className="gap-1.5"
                >
                  <span className={`ms text-[18px] ${telegramCasaTestStatus.status === 'testing' ? 'animate-spin' : ''}`}>
                    {telegramCasaTestStatus.status === 'testing' ? 'progress_activity' : 'home'}
                  </span>
                  <span>{t('telegram.testCasa')}</span>
                </Button>
              )}

              {telegramTestStatus.status === 'success' && (
                <span className="text-xs font-semibold text-emerald-500 flex items-center gap-1">
                  <span className="ms text-[16px]">check_circle</span>
                  {telegramTestStatus.message}
                </span>
              )}
              {telegramTestStatus.status === 'error' && (
                <span className="text-xs font-semibold text-red-500 flex items-center gap-1">
                  <span className="ms text-[16px]">error</span>
                  {telegramTestStatus.message}
                </span>
              )}
              {telegramCasaTestStatus.status === 'success' && (
                <span className="text-xs font-semibold text-emerald-500 flex items-center gap-1">
                  <span className="ms text-[16px]">check_circle</span>
                  {telegramCasaTestStatus.message}
                </span>
              )}
              {telegramCasaTestStatus.status === 'error' && (
                <span className="text-xs font-semibold text-red-500 flex items-center gap-1">
                  <span className="ms text-[16px]">error</span>
                  {telegramCasaTestStatus.message}
                </span>
              )}
            </div>
          </div>
        )}
      </Card>

      {/* Quiet Hours section */}
      <Card className="!p-5 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-4 border-b border-border pb-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="ms text-[22px] text-amber-500">bedtime</span>
              <h2 className="text-base font-bold text-ink">{t('quiet.title')}</h2>
            </div>
            <p className="c-sub text-xs mt-1">
              {t('quiet.hint')}
            </p>
          </div>
          <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-0.5">
            <input
              type="checkbox"
              className="sr-only peer"
              checked={form.quietHoursEnabled}
              onChange={(e) =>
                setForm({
                  ...form,
                  quietHoursEnabled: e.target.checked,
                })
              }
            />
            <div className="w-11 h-6 bg-surface-2 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[var(--accent)]" />
          </label>
        </div>

        {form.quietHoursEnabled && (
          <div className="flex flex-col gap-3 pt-1">
            <div className="grid grid-cols-2 gap-3 max-w-sm">
              <div>
                <label className="block text-xs font-semibold text-muted mb-1">{t('quiet.from')}</label>
                <input
                  type="time"
                  className={inp}
                  value={form.quietHoursStart}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      quietHoursStart: e.target.value,
                    })
                  }
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-muted mb-1">{t('quiet.to')}</label>
                <input
                  type="time"
                  className={inp}
                  value={form.quietHoursEnd}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      quietHoursEnd: e.target.value,
                    })
                  }
                />
              </div>
            </div>

            <label className="flex items-center gap-2.5 cursor-pointer mt-1">
              <input
                type="checkbox"
                className="w-4 h-4 rounded text-[var(--accent)] border-border bg-surface-2 focus:ring-0"
                checked={form.bypassQuietForCritical}
                onChange={(e) =>
                  setForm({
                    ...form,
                    bypassQuietForCritical: e.target.checked,
                  })
                }
              />
              <span className="text-xs text-ink font-medium">
                {t('quiet.bypass')}
              </span>
            </label>
          </div>
        )}
      </Card>

      {/* Resolution notifications */}
      <Card className="!p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center shrink-0 text-emerald-500">
              <span className="ms text-[20px]">check_circle</span>
            </div>
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-bold text-ink">{t('resolution.title')}</span>
              <span className="text-xs text-muted leading-relaxed">
                {t('resolution.hint')}
              </span>
            </div>
          </div>
          <label className="relative inline-flex items-center cursor-pointer shrink-0">
            <input
              type="checkbox"
              className="sr-only peer"
              checked={form.notifyResolution ?? true}
              onChange={(e) => setForm({ ...form, notifyResolution: e.target.checked })}
            />
            <div className="w-11 h-6 bg-surface-2 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[var(--accent)]" />
          </label>
        </div>
      </Card>
      {/* Notification and Event Categories */}
      <Card className="!p-5 flex flex-col gap-4">
        <div className="border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <span className="ms text-[22px] text-[var(--accent)]">tune</span>
            <h2 className="text-base font-bold text-ink">{t('categories.title')}</h2>
          </div>
          <p className="c-sub text-xs mt-1">
            {t('categories.hint')}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          {/* Home Security */}
          <label className="flex items-start gap-3 p-3 rounded-xl border border-border bg-surface hover:bg-surface-2 cursor-pointer transition-colors">
            <input
              type="checkbox"
              className="mt-0.5 w-4 h-4 rounded text-[var(--accent)] border-border bg-surface-2 focus:ring-0 shrink-0"
              checked={categories.seguridadCasa}
              onChange={(e) => updateCategory('seguridadCasa', e.target.checked)}
            />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
                <span className="ms text-[16px] text-amber-500">security</span>
                <span>{t('categories.seguridadCasa.title')}</span>
              </div>
              <span className="text-[11px] text-muted leading-snug">
                {t('categories.seguridadCasa.hint')}
              </span>
            </div>
          </label>

          {/* Home Maintenance */}
          <label className="flex items-start gap-3 p-3 rounded-xl border border-border bg-surface hover:bg-surface-2 cursor-pointer transition-colors">
            <input
              type="checkbox"
              className="mt-0.5 w-4 h-4 rounded text-[var(--accent)] border-border bg-surface-2 focus:ring-0 shrink-0"
              checked={categories.mantenimientoCasa}
              onChange={(e) => updateCategory('mantenimientoCasa', e.target.checked)}
            />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
                <span className="ms text-[16px] text-amber-500">battery_alert</span>
                <span>{t('categories.mantenimientoCasa.title')}</span>
              </div>
              <span className="text-[11px] text-muted leading-snug">
                {t('categories.mantenimientoCasa.hint')}
              </span>
            </div>
          </label>

          {/* Docker */}
          <label className="flex items-start gap-3 p-3 rounded-xl border border-border bg-surface hover:bg-surface-2 cursor-pointer transition-colors">
            <input
              type="checkbox"
              className="mt-0.5 w-4 h-4 rounded text-[var(--accent)] border-border bg-surface-2 focus:ring-0 shrink-0"
              checked={categories.docker}
              onChange={(e) => updateCategory('docker', e.target.checked)}
            />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
                <span className="ms text-[16px] text-emerald-500">deployed_code</span>
                <span>{t('categories.docker.title')}</span>
              </div>
              <span className="text-[11px] text-muted leading-snug">
                {t('categories.docker.hint')}
              </span>
            </div>
          </label>

          {/* Server */}
          <label className="flex items-start gap-3 p-3 rounded-xl border border-border bg-surface hover:bg-surface-2 cursor-pointer transition-colors">
            <input
              type="checkbox"
              className="mt-0.5 w-4 h-4 rounded text-[var(--accent)] border-border bg-surface-2 focus:ring-0 shrink-0"
              checked={categories.servidor}
              onChange={(e) => updateCategory('servidor', e.target.checked)}
            />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
                <span className="ms text-[16px] text-blue-500">dns</span>
                <span>{t('categories.servidor.title')}</span>
              </div>
              <span className="text-[11px] text-muted leading-snug">
                {t('categories.servidor.hint')}
              </span>
            </div>
          </label>

          {/* Updates */}
          <label className="flex items-start gap-3 p-3 rounded-xl border border-border bg-surface hover:bg-surface-2 cursor-pointer transition-colors">
            <input
              type="checkbox"
              className="mt-0.5 w-4 h-4 rounded text-[var(--accent)] border-border bg-surface-2 focus:ring-0 shrink-0"
              checked={categories.actualizaciones}
              onChange={(e) => updateCategory('actualizaciones', e.target.checked)}
            />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
                <span className="ms text-[16px] text-cyan-500">upgrade</span>
                <span>{t('categories.actualizaciones.title')}</span>
              </div>
              <span className="text-[11px] text-muted leading-snug">
                {t('categories.actualizaciones.hint')}
              </span>
            </div>
          </label>

          {/* Media */}
          <label className="flex items-start gap-3 p-3 rounded-xl border border-border bg-surface hover:bg-surface-2 cursor-pointer transition-colors">
            <input
              type="checkbox"
              className="mt-0.5 w-4 h-4 rounded text-[var(--accent)] border-border bg-surface-2 focus:ring-0 shrink-0"
              checked={categories.multimedia}
              onChange={(e) => updateCategory('multimedia', e.target.checked)}
            />
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 font-bold text-xs text-ink">
                <span className="ms text-[16px] text-purple-500">movie</span>
                <span>{t('categories.multimedia.title')}</span>
              </div>
              <span className="text-[11px] text-muted leading-snug">
                {t('categories.multimedia.hint')}
              </span>
            </div>
          </label>
        </div>
      </Card>

      <DailySummaryCard
        value={
          form?.dailySummary ?? {
            enabled: false,
            time: '21:00',
            includeEnergy: true,
            includeServer: true,
            includeDocker: true,
            includeCameras: true,
            includeUptime: true,
          }
        }
        onChange={(dailySummary) => form && setForm({ ...form, dailySummary })}
      />

      <MediaAlertsCard
        value={form?.mediaAlerts ?? DEFAULT_MEDIA_ALERTS}
        cleanuparr={caps.data?.cleanuparr === true}
        onChange={(mediaAlerts) => form && setForm({ ...form, mediaAlerts })}
      />
      </>
      )}

    </form>
  );
}


/** What is reported about Cleanuparr and failed downloads, without creating rules: a switch and a level for each type. Texts in `settings-notifications:media.rows.<type>`. */
const MEDIA_ALERT_ROWS: { type: MediaAlertType; icon: string }[] = [
  { type: 'removed', icon: 'delete_sweep' },
  { type: 'cleaned', icon: 'cleaning_services' },
  { type: 'strikes', icon: 'gavel' },
  { type: 'failed', icon: 'error' },
  { type: 'unhealthy', icon: 'monitor_heart' },
  { type: 'job', icon: 'work_history' },
  { type: 'orphans', icon: 'folder_off' },
];
const LEVELS: PriorityLevel[] = ['vital', 'estandar', 'silenciado'];

function MediaAlertsCard({ value, cleanuparr, onChange }: { value: NotificationSettings['mediaAlerts']; cleanuparr: boolean; onChange: (v: NotificationSettings['mediaAlerts']) => void }) {
  const { t } = useTranslation('settings-notifications');
  const set = (type: MediaAlertType, patch: Partial<{ enabled: boolean; level: PriorityLevel }>) => onChange({ ...value, [type]: { ...value[type], ...patch } });
  return (
    <Card className="!p-4 flex flex-col gap-3">
      <section aria-label={t('media.aria')}>
        <div className="flex items-center gap-2 flex-wrap mb-1">
          <span aria-hidden className="ms text-[20px] text-[var(--accent)]">cleaning_services</span>
          <b className="text-[15px]">{t('media.title')}</b>
          {cleanuparr ? <span className="d-chip d-chip-ok">{t('media.connected')}</span> : <span className="c-sub">{t('media.disconnected')}</span>}
        </div>
        <p className="c-sub !text-[12px] mb-3">
          {t('media.hint')}
        </p>
        <ul className="flex flex-col gap-1.5">
          {MEDIA_ALERT_ROWS.map((row) => {
            const cur = value[row.type];
            return (
              <li key={row.type} className="flex flex-col sm:flex-row sm:items-center gap-2 p-2.5 rounded-xl border border-border bg-surface">
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span aria-hidden className="ms text-[18px] text-[var(--muted)] shrink-0">{row.icon}</span>
                  <div className="flex flex-col min-w-0">
                    <span className="text-xs font-bold text-ink">{t(`media.rows.${row.type}.title`)}</span>
                    <span className="text-[11px] text-muted">{t(`media.rows.${row.type}.example`)}</span>
                  </div>
                </div>
                <div role="radiogroup" aria-label={t('media.levelAria', { title: t(`media.rows.${row.type}.title`) })} className="flex items-center gap-1 shrink-0 bg-surface-2 p-0.5 rounded-lg border border-border self-end sm:self-auto">
                  {LEVELS.map((level) => (
                    <button
                      key={level}
                      type="button"
                      role="radio"
                      aria-checked={cur.level === level}
                      disabled={!cur.enabled}
                      onClick={() => set(row.type, { level })}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold transition-all disabled:opacity-40 ${cur.level === level ? (level === 'vital' ? 'bg-amber-500 text-white shadow-sm' : level === 'silenciado' ? 'bg-red-500 text-white shadow-sm' : 'bg-surface-3 text-ink shadow-sm') : 'text-muted hover:text-ink'}`}
                    >
                      {t(`levels.${level}`)}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={cur.enabled}
                  aria-label={t('media.switchAria', { title: t(`media.rows.${row.type}.title`) })}
                  onClick={() => set(row.type, { enabled: !cur.enabled })}
                  className={`w-10 h-6 rounded-full relative transition-colors shrink-0 self-end sm:self-auto ${cur.enabled ? 'bg-[var(--toggle,var(--accent))]' : 'bg-surface-2 border border-border'}`}
                >
                  <span className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${cur.enabled ? 'left-5' : 'left-1'}`} />
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </Card>
  );
}

function DailySummaryCard({
  value,
  onChange,
}: {
  value: NonNullable<NotificationSettings['dailySummary']>;
  onChange: (v: NonNullable<NotificationSettings['dailySummary']>) => void;
}) {
  const { t } = useTranslation('settings-notifications');
  const [status, setStatus] = useState<{ ok?: string; err?: string } | null>(null);
  const sendNow = useMutation({
    mutationFn: () => api<{ ok: boolean; channels: string[] }>('/admin/notifications/daily-summary/test', { method: 'POST' }),
    onSuccess: (res) => setStatus({ ok: t('dailySummary.sentOk', { channels: res.channels.join(', ') }) }),
    onError: (e) => setStatus({ err: (e as ApiError).message || t('dailySummary.sentError') }),
  });

  const sections: Array<{ key: 'includeEnergy' | 'includeServer' | 'includeDocker' | 'includeCameras' | 'includeUptime'; icon: string }> = [
    { key: 'includeEnergy', icon: 'bolt' },
    { key: 'includeServer', icon: 'dns' },
    { key: 'includeDocker', icon: 'deployed_code' },
    { key: 'includeCameras', icon: 'videocam' },
    { key: 'includeUptime', icon: 'language' },
  ];

  return (
    <Card className="!p-5 flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="ms text-[22px] text-[var(--accent)]" aria-hidden="true">summarize</span>
            <h2 className="text-base font-bold text-ink">{t('dailySummary.title')}</h2>
          </div>
          <p className="c-sub text-xs mt-1">{t('dailySummary.hint')}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={value.enabled}
          aria-label={t('dailySummary.title')}
          onClick={() => onChange({ ...value, enabled: !value.enabled })}
          className={`w-11 h-6 rounded-full relative transition-colors shrink-0 cursor-pointer ${
            value.enabled ? 'bg-[var(--toggle,var(--accent))]' : 'bg-surface-2 border border-border'
          }`}
        >
          <span className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-all ${value.enabled ? 'left-6' : 'left-1'}`} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs font-semibold text-ink">
          <span>{t('dailySummary.time')}</span>
          <input
            type="time"
            value={value.time}
            onChange={(e) => onChange({ ...value, time: e.target.value || '21:00' })}
            className="h-9 rounded-xl bg-surface-2 border border-border px-2.5 text-sm font-mono text-ink"
          />
        </label>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={sendNow.isPending}
          onClick={() => {
            setStatus(null);
            sendNow.mutate();
          }}
        >
          <span className="ms text-[17px]" aria-hidden="true">send</span>
          {sendNow.isPending ? t('dailySummary.sending') : t('dailySummary.sendNow')}
        </Button>
        {status?.ok && <span className="text-xs font-semibold text-emerald-400">{status.ok}</span>}
        {status?.err && <span className="text-xs font-semibold text-red-400">{status.err}</span>}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {sections.map((s) => (
          <label
            key={s.key}
            className="flex items-center gap-2 px-3 py-2 rounded-xl border border-border bg-surface-2/60 hover:bg-surface-2 cursor-pointer text-xs font-medium text-ink"
          >
            <input
              type="checkbox"
              checked={value[s.key]}
              onChange={(e) => onChange({ ...value, [s.key]: e.target.checked })}
              className="w-4 h-4 rounded text-[var(--accent)]"
            />
            <span className="ms text-[16px] text-muted" aria-hidden="true">{s.icon}</span>
            <span>{t(`dailySummary.sections.${s.key}`)}</span>
          </label>
        ))}
      </div>
    </Card>
  );
}
