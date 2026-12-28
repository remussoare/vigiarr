import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api';
import { Button, Card, ErrorText, Field, useConfirm } from '../../ui/kit';

interface OnvifMotionStatus {
  state: 'connecting' | 'listening' | 'error' | 'disabled';
  active: boolean;
  kind: 'person' | 'vehicle' | 'line' | 'intrusion' | 'tamper' | 'motion' | null;
  lastEventAt: number | null;
  lastEventKind: 'person' | 'vehicle' | 'line' | 'intrusion' | 'tamper' | 'motion' | null;
  lastTopic: string | null;
  rawEventsCount?: number;
  lastRawTopic?: string | null;
  lastError: string | null;
}

interface OnvifCameraItem {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  zone: string | null;
  outdoor: boolean;
  manufacturer: string | null;
  model: string | null;
  profileToken: string | null;
  rtspMain: string | null;
  rtspSub: string | null;
  snapshotUri: string | null;
  ptzUri: string | null;
  ptzSupported: boolean;
  eventsUri: string | null;
  motionAlerts: boolean;
  motionStatus?: OnvifMotionStatus | null;
  enabled: boolean;
}

interface DiscoveredCam {
  host: string;
  port: number;
  xaddr: string;
  name: string;
  hardware: string | null;
}

interface ProbeRes {
  ok: true;
  manufacturer: string | null;
  model: string | null;
  profileToken: string;
  rtspMain: string | null;
  rtspSub: string | null;
  snapshotUri: string | null;
  ptzUri: string | null;
  ptzSupported: boolean;
  zoomSupported?: boolean;
  eventsUri?: string | null;
  profileGSupported?: boolean;
}

export function OnvifCamerasSettings() {
  const { t } = useTranslation('settings-casa');
  const qc = useQueryClient();
  const { ask, dlg } = useConfirm();
  const q = useQuery({
    queryKey: ['admin', 'casa', 'onvif'],
    queryFn: () => api<{ cameras: OnvifCameraItem[]; go2rtcAvailable: boolean }>('/admin/casa/onvif'),
    refetchInterval: 5000,
  });
  const zonesQ = useQuery({
    queryKey: ['admin', 'casa', 'zones'],
    queryFn: () => api<{ floors: Array<{ id: string; name: string; outdoor: boolean }>; zones: Array<{ id: string; name: string; floor: string; mergedInto: string | null }> }>('/admin/casa/zones'),
  });
  const settingsQ = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () =>
      api<{
        onvifEventsRetentionDays?: number;
        onvifEventsMaxCount?: number;
        onvifEventsRecordClip?: boolean;
      }>('/admin/settings'),
  });
  const saveHistorySettings = useMutation({
    mutationFn: (patch: {
      onvifEventsRetentionDays?: number;
      onvifEventsMaxCount?: number;
      onvifEventsRecordClip?: boolean;
    }) => api('/admin/settings', { method: 'PUT', json: patch }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'settings'] }),
  });

  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('80');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [zone, setZone] = useState('');
  const [outdoor, setOutdoor] = useState(false);
  const [motionAlerts, setMotionAlerts] = useState(true);
  const [subnets, setSubnets] = useState(() => {
    try {
      return localStorage.getItem('vigiarr.onvif.subnets') ?? '';
    } catch {
      return '';
    }
  });
  const [probed, setProbed] = useState<ProbeRes | null>(null);
  const [discovered, setDiscovered] = useState<DiscoveredCam[]>([]);
  const [msg, setMsg] = useState<{ ok?: string; err?: string }>({});

  const invalidate = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['admin', 'casa', 'onvif'] }),
      qc.invalidateQueries({ queryKey: ['admin', 'casa', 'devices'] }),
      qc.invalidateQueries({ queryKey: ['casa'] }),
    ]);

  const discover = useMutation({
    mutationFn: () => {
      const trimmed = subnets.trim();
      try {
        localStorage.setItem('vigiarr.onvif.subnets', trimmed);
      } catch {
        /* ignore */
      }
      return api<{ cameras: DiscoveredCam[] }>('/admin/casa/onvif/discover', {
        method: 'POST',
        json: trimmed ? { subnets: trimmed } : {},
      });
    },
    onSuccess: (res) => {
      setDiscovered(res.cameras);
      if (res.cameras.length === 0) setMsg({ ok: t('onvif.discoverEmpty') });
      else setMsg({});
    },
    onError: (err) => setMsg({ err: (err as ApiError).detail || (err as ApiError).message || t('onvif.error') }),
  });

  const probe = useMutation({
    mutationFn: () =>
      api<ProbeRes>('/admin/casa/onvif/probe', {
        method: 'POST',
        json: { host: host.trim(), port: Number(port) || 80, username, password },
      }),
    onSuccess: (res) => {
      setProbed(res);
      if (!name.trim() && (res.model || res.manufacturer)) {
        setName([res.manufacturer, res.model].filter(Boolean).join(' '));
      }
      setMsg({ ok: t('onvif.probeOk') });
    },
    onError: (err) => {
      setProbed(null);
      setMsg({ err: (err as ApiError).detail || (err as ApiError).message || t('onvif.probeError') });
    },
  });

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        name: name.trim(),
        host: host.trim(),
        port: Number(port) || 80,
        username,
        zone: zone || null,
        outdoor,
        motionAlerts,
        enabled: true,
        ...(probed
          ? {
              manufacturer: probed.manufacturer,
              model: probed.model,
              profileToken: probed.profileToken,
              rtspMain: probed.rtspMain,
              rtspSub: probed.rtspSub,
              snapshotUri: probed.snapshotUri,
              ptzUri: probed.ptzUri,
              ptzSupported: probed.ptzSupported,
              eventsUri: probed.eventsUri ?? null,
            }
          : {}),
      };
      if (password || !editingId) body.password = password;
      if (editingId) {
        return api<OnvifCameraItem>(`/admin/casa/onvif/${encodeURIComponent(editingId)}`, { method: 'PUT', json: body });
      }
      return api<OnvifCameraItem>('/admin/casa/onvif', { method: 'POST', json: body });
    },
    onSuccess: async () => {
      await invalidate();
      resetForm();
      setMsg({ ok: t('onvif.saved') });
    },
    onError: (err) => setMsg({ err: (err as ApiError).detail || (err as ApiError).message || t('onvif.error') }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/admin/casa/onvif/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => invalidate(),
  });

  const reboot = useMutation({
    mutationFn: (id: string) => api<{ ok: true; message?: string }>(`/admin/casa/onvif/${encodeURIComponent(id)}/reboot`, { method: 'POST' }),
    onSuccess: () => setMsg({ ok: t('onvif.rebootOk') }),
    onError: (err) => setMsg({ err: (err as ApiError).detail || (err as ApiError).message || t('onvif.error') }),
  });

  const swapStreams = useMutation({
    mutationFn: (cam: OnvifCameraItem) =>
      api<OnvifCameraItem>(`/admin/casa/onvif/${encodeURIComponent(cam.id)}`, {
        method: 'PUT',
        json: {
          name: cam.name,
          host: cam.host,
          port: cam.port,
          username: cam.username,
          zone: cam.zone,
          outdoor: cam.outdoor,
          motionAlerts: cam.motionAlerts,
          enabled: cam.enabled,
          rtspMain: cam.rtspSub,
          rtspSub: cam.rtspMain,
        },
      }),
    onSuccess: async () => {
      await invalidate();
      setMsg({ ok: t('onvif.swappedOk') });
    },
    onError: (err) => setMsg({ err: (err as ApiError).detail || (err as ApiError).message || t('onvif.error') }),
  });

  function resetForm() {
    setEditingId(null);
    setName('');
    setHost('');
    setPort('80');
    setUsername('');
    setPassword('');
    setZone('');
    setOutdoor(false);
    setMotionAlerts(true);
    setProbed(null);
  }

  function startEdit(cam: OnvifCameraItem) {
    setEditingId(cam.id);
    setName(cam.name);
    setHost(cam.host);
    setPort(String(cam.port));
    setUsername(cam.username);
    setPassword('');
    setZone(cam.zone ?? '');
    setOutdoor(cam.outdoor);
    setMotionAlerts(cam.motionAlerts);
    setProbed(null);
    setMsg({});
  }

  function applyDiscovered(d: DiscoveredCam) {
    setEditingId(null);
    setName(d.name);
    setHost(d.host);
    setPort(String(d.port));
    setProbed(null);
    setMsg({});
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !host.trim()) return;
    setMsg({});
    save.mutate();
  }

  const cameras = q.data?.cameras ?? [];
  const go2rtcOk = q.data?.go2rtcAvailable ?? false;
  const availableZones = (zonesQ.data?.zones ?? []).filter((z) => !z.mergedInto);
  const zoneNameById = new Map(availableZones.map((z) => [z.id, z.name]));

  return (
    <div className="flex flex-col gap-4">
      <Card className="!p-4 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          {dlg}
          <div>
            <b className="text-[15px]">{t('onvif.title')}</b>
            <p className="c-sub mt-0.5">{t('onvif.hint')}</p>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
                go2rtcOk
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-500'
                  : 'bg-amber-500/10 border-amber-500/30 text-amber-500'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${go2rtcOk ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              {go2rtcOk ? t('onvif.go2rtcReady') : t('onvif.go2rtcOffline')}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap rounded-xl bg-surface-2 border border-border p-2.5">
          <input
            type="text"
            aria-label={t('onvif.subnetsAria')}
            placeholder={t('onvif.subnetsPlaceholder')}
            value={subnets}
            onChange={(e) => setSubnets(e.target.value)}
            className="flex-1 min-w-[220px] h-9 rounded-lg bg-surface border border-border px-3 text-xs font-mono text-ink"
          />
          <Button type="button" size="sm" variant="ghost" disabled={discover.isPending} onClick={() => discover.mutate()}>
            <span aria-hidden className={`ms text-[17px] ${discover.isPending ? 'animate-spin' : ''}`}>radar</span>
            {discover.isPending ? t('onvif.discovering') : t('onvif.discover')}
          </Button>
        </div>

        {discovered.length > 0 && (
          <div className="rounded-xl bg-surface-2 border border-border p-3 flex flex-col gap-2">
            <span className="text-xs font-semibold text-ink">{t('onvif.discoveredTitle', { count: discovered.length })}</span>
            <div className="flex flex-wrap gap-2">
              {discovered.map((d) => (
                <button
                  key={`${d.host}:${d.port}`}
                  type="button"
                  onClick={() => applyDiscovered(d)}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface border border-border hover:border-[var(--selected-bg)] text-xs transition-colors"
                >
                  <span aria-hidden className="ms text-[16px] text-[var(--accent)]">videocam</span>
                  <span className="font-medium text-ink">{d.name}</span>
                  <span className="text-muted font-mono">{d.host}:{d.port}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <form onSubmit={onSubmit} className="flex flex-col gap-3 pt-1">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={t('onvif.name')} placeholder={t('onvif.namePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} required />
            <Field label={t('onvif.host')} placeholder="192.168.1.50" value={host} onChange={(e) => { setHost(e.target.value); setProbed(null); }} required />
            <Field label={t('onvif.port')} type="number" min={1} max={65535} value={port} onChange={(e) => { setPort(e.target.value); setProbed(null); }} />
            <Field label={t('onvif.username')} placeholder="admin" value={username} onChange={(e) => { setUsername(e.target.value); setProbed(null); }} />
            <Field
              label={t('onvif.password')}
              type="password"
              placeholder={editingId ? t('onvif.passwordKeep') : '••••••••'}
              value={password}
              onChange={(e) => { setPassword(e.target.value); setProbed(null); }}
            />
            <label className="flex flex-col gap-1 text-xs text-muted">
              <span>{t('onvif.zone')}</span>
              <select
                className="h-10 rounded-xl bg-surface-2 border border-border px-3 text-sm text-ink"
                value={zone}
                onChange={(e) => setZone(e.target.value)}
              >
                <option value="">{t('onvif.zoneNone')}</option>
                {availableZones.map((z) => (
                  <option key={z.id} value={z.id}>{z.name}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-4 flex-wrap">
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input type="checkbox" checked={outdoor} onChange={(e) => setOutdoor(e.target.checked)} className="accent-[var(--selected-bg)]" />
                <span>{t('onvif.outdoor')}</span>
              </label>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input type="checkbox" checked={motionAlerts} onChange={(e) => setMotionAlerts(e.target.checked)} className="accent-[var(--selected-bg)]" />
                <span>{t('onvif.motionAlerts')}</span>
              </label>
            </div>
            <span className="text-[11.5px] text-muted">{t('onvif.portHint')}</span>
          </div>

          {probed && (
            <div className="rounded-xl bg-surface-2 border border-border p-3 text-xs flex flex-wrap items-center gap-x-4 gap-y-1">
              {(probed.manufacturer || probed.model) && (
                <span><b className="text-ink">{t('onvif.model')}:</b> {[probed.manufacturer, probed.model].filter(Boolean).join(' ')}</span>
              )}
              <span><b className="text-ink">RTSP:</b> {probed.rtspMain ? 'OK' : '—'}</span>
              <span><b className="text-ink">PTZ:</b> {probed.ptzSupported ? t('onvif.yes') : t('onvif.no')}</span>
              {probed.ptzSupported && (
                <span><b className="text-ink">Zoom:</b> {probed.zoomSupported ? t('onvif.yes') : t('onvif.no')}</span>
              )}
              <span><b className="text-ink">SD (Profile G):</b> {probed.profileGSupported ? t('onvif.yes') : t('onvif.no')}</span>
            </div>
          )}

          <div className="flex items-center gap-2 flex-wrap">
            <Button type="button" size="sm" variant="ghost" disabled={!host.trim() || probe.isPending} onClick={() => probe.mutate()}>
              {probe.isPending ? t('onvif.probing') : t('onvif.probe')}
            </Button>
            <Button type="submit" size="sm" disabled={!name.trim() || !host.trim() || save.isPending}>
              {editingId ? t('onvif.update') : t('onvif.add')}
            </Button>
            {editingId && (
              <Button type="button" size="sm" variant="ghost" onClick={resetForm}>
                {t('onvif.cancel')}
              </Button>
            )}
            {msg.ok && <span role="status" className="c-sub">{msg.ok}</span>}
            <ErrorText>{msg.err}</ErrorText>
          </div>
        </form>
      </Card>

      <Card className="!p-4 flex flex-col gap-3">
        <b className="text-[15px]">{t('onvif.listTitle', { count: cameras.length })}</b>
        {cameras.length === 0 ? (
          <p className="c-sub">{t('onvif.empty')}</p>
        ) : (
          <div className="flex flex-col gap-2">
            {cameras.map((cam) => (
              <div key={cam.id} className="item rounded-2xl px-3.5 py-2.5 flex items-center gap-3 text-sm flex-wrap">
                <span aria-hidden className="ms text-[20px] text-[var(--accent)]">videocam</span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <b className="truncate">{cam.name}</b>
                    {cam.ptzSupported && (
                      <span className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-sky-500/15 text-sky-500">PTZ</span>
                    )}
                    {cam.motionAlerts && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-sky-500/10 text-sky-400">
                        <span aria-hidden className="ms text-[12px]">notifications_active</span>
                        {t('onvif.motionBadge')}
                      </span>
                    )}
                    {cam.motionStatus?.active && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-amber-500/25 text-amber-400 animate-pulse">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                        {t(`onvif.eventKind.${cam.motionStatus.kind ?? 'motion'}`)}
                      </span>
                    )}
                    {!cam.motionStatus?.active && cam.motionStatus?.state === 'listening' && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-emerald-500/10 text-emerald-500">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        {t('onvif.eventsListening')}
                      </span>
                    )}
                    {cam.motionStatus?.state === 'error' && (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-red-500/10 text-red-400"
                        title={cam.motionStatus.lastError ?? undefined}
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-red-400" />
                        {t('onvif.eventsError')}
                      </span>
                    )}
                    {cam.zone && zoneNameById.get(cam.zone) && (
                      <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-surface-3 text-ink">{zoneNameById.get(cam.zone)}</span>
                    )}
                    {cam.outdoor && (
                      <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-surface-3 text-muted">{t('onvif.outdoorBadge')}</span>
                    )}
                  </div>
                  <div className="c-sub truncate">
                    {cam.host}:{cam.port}
                    {(cam.manufacturer || cam.model) ? ` · ${[cam.manufacturer, cam.model].filter(Boolean).join(' ')}` : ''}
                    {cam.motionStatus?.lastEventAt ? (
                      <> · {t('onvif.lastEvent', {
                        kind: t(`onvif.eventKind.${cam.motionStatus.lastEventKind ?? 'motion'}`),
                        time: new Date(cam.motionStatus.lastEventAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                      })}</>
                    ) : cam.motionStatus?.rawEventsCount ? (
                      <> · ONVIF: {cam.motionStatus.rawEventsCount} ({cam.motionStatus.lastRawTopic ?? '—'})</>
                    ) : null}
                  </div>
                  {cam.rtspMain && cam.rtspSub && (() => {
                    const shortPath = (u: string) => {
                      try {
                        const parsed = new URL(u);
                        return `${parsed.pathname}${parsed.search}`.replace(/^\/+/, '') || u;
                      } catch {
                        return u;
                      }
                    };
                    return (
                      <div className="flex items-center gap-2 flex-wrap mt-1 text-[11px] font-mono text-muted">
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface-2 border border-border">
                          <b className="text-ink">HD</b> {shortPath(cam.rtspMain)}
                        </span>
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface-2 border border-border">
                          <b className="text-ink">SD</b> {shortPath(cam.rtspSub)}
                        </span>
                      </div>
                    );
                  })()}
                  {cam.motionStatus?.state === 'error' && cam.motionStatus.lastError && (
                    <div className="text-[11px] text-red-400 truncate mt-0.5">{cam.motionStatus.lastError}</div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {cam.rtspMain && cam.rtspSub && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      title={t('onvif.swapHdSd')}
                      disabled={swapStreams.isPending}
                      onClick={() => swapStreams.mutate(cam)}
                    >
                      <span aria-hidden className="ms text-[16px]">swap_horiz</span>
                      <span className="text-[11px] font-mono">HD/SD</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    title={t('onvif.reboot')}
                    disabled={reboot.isPending}
                    onClick={() =>
                      ask({
                        title: t('onvif.reboot'),
                        message: t('onvif.rebootConfirm', { name: cam.name }),
                        confirmLabel: t('onvif.reboot'),
                        run: () => reboot.mutate(cam.id),
                      })
                    }
                  >
                    <span aria-hidden className="ms text-[17px]">restart_alt</span>
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => startEdit(cam)}>
                    <span aria-hidden className="ms text-[17px]">edit</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      ask({
                        title: t('onvif.deleteConfirmTitle', { name: cam.name }),
                        confirmLabel: t('onvif.delete'),
                        danger: true,
                        run: () => remove.mutate(cam.id),
                      })
                    }
                  >
                    <span aria-hidden className="ms text-[17px] text-error">delete</span>
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="!p-4 flex flex-col gap-3">
        <div>
          <b className="text-[15px]">{t('options.cameras.historyTitle')}</b>
          <p className="c-sub mt-0.5">{t('options.cameras.historyHint')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-muted">
            <span>{t('options.cameras.retentionDays')}</span>
            <select
              aria-label={t('options.cameras.retentionDays')}
              className="h-9 rounded-xl bg-surface-2 border border-border px-2.5 text-sm text-ink"
              value={settingsQ.data?.onvifEventsRetentionDays ?? 7}
              onChange={(e) => saveHistorySettings.mutate({ onvifEventsRetentionDays: Number(e.target.value) })}
            >
              {[1, 3, 7, 14, 30, 60, 90].map((d) => (
                <option key={d} value={d}>{t('options.cameras.days', { count: d })}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs text-muted">
            <span>{t('options.cameras.maxEvents')}</span>
            <select
              aria-label={t('options.cameras.maxEvents')}
              className="h-9 rounded-xl bg-surface-2 border border-border px-2.5 text-sm text-ink"
              value={settingsQ.data?.onvifEventsMaxCount ?? 200}
              onChange={(e) => saveHistorySettings.mutate({ onvifEventsMaxCount: Number(e.target.value) })}
            >
              {[50, 100, 200, 500, 1000, 2000].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs text-muted cursor-pointer ml-auto">
            <span>{t('options.cameras.recordClip')}</span>
            <span className="c-tog shrink-0">
              <input
                type="checkbox"
                checked={settingsQ.data?.onvifEventsRecordClip !== false}
                onChange={(e) => saveHistorySettings.mutate({ onvifEventsRecordClip: e.target.checked })}
              />
              <span className="c-sw" />
            </span>
          </label>
        </div>
      </Card>
    </div>
  );
}
