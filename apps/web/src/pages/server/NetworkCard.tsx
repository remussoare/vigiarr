import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { WolDevice } from '@vigiarr/shared';
import { api, type ApiError } from '../../api';
import { Button, ErrorText, Field } from '../../ui/kit';
import { useFormat } from '../../i18n/useFormat';

interface DnsOverview {
  provider: 'adguard' | 'pihole';
  configured: true;
  available: boolean;
  error?: string;
  protectionEnabled: boolean;
  pausedUntil: number | null;
  queriesToday: number;
  blockedToday: number;
  blockedPercent: number;
}

interface VpnPeer {
  id?: string;
  name: string;
  ip: string;
  online: boolean;
  lastSeen: number | null;
}

interface VpnOverview {
  provider: 'tailscale' | 'wg_easy';
  source?: 'api' | 'docker';
  containerName?: string;
  configured: true;
  available: boolean;
  error?: string;
  onlinePeers: number;
  totalPeers: number;
  peers: VpnPeer[];
}

interface NetworkOverview {
  dns: DnsOverview | null;
  vpn: VpnOverview | null;
  wolDevices: WolDevice[];
  updatedAt: number;
}

export function NetworkCard({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useTranslation('server');
  const fmt = useFormat();
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ['server', 'network'],
    queryFn: () => api<NetworkOverview>('/server/network'),
    refetchInterval: 30_000,
  });

  const [showWolModal, setShowWolModal] = useState(false);
  const [wolName, setWolName] = useState('');
  const [wolMac, setWolMac] = useState('');
  const [wolBroadcast, setWolBroadcast] = useState('');
  const [wolPort, setWolPort] = useState('9');
  const [wolErr, setWolErr] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [wakingId, setWakingId] = useState<string | null>(null);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['server', 'network'] });

  const dnsToggle = useMutation({
    mutationFn: (payload: { enabled: boolean; pauseMinutes?: number }) =>
      api<{ ok: boolean }>('/admin/network/dns/protection', { method: 'POST', json: payload }),
    onSuccess: (_res, vars) => {
      setFeedback({
        tone: 'ok',
        text: vars.enabled
          ? t('summary.network.dnsResumed')
          : t('summary.network.dnsPausedToast', { minutes: vars.pauseMinutes ?? 5 }),
      });
      void invalidate();
    },
    onError: (e: ApiError) => setFeedback({ tone: 'bad', text: e.detail || t('summary.network.actionError') }),
  });

  const wakeDevice = useMutation({
    mutationFn: async (dev: WolDevice) => {
      setWakingId(dev.id);
      try {
        return await api<{ ok: boolean }>(`/admin/network/wol/${encodeURIComponent(dev.id)}/wake`, { method: 'POST' });
      } finally {
        setWakingId((cur) => (cur === dev.id ? null : cur));
      }
    },
    onSuccess: (_res, dev) => {
      setFeedback({ tone: 'ok', text: t('summary.network.wolSent', { name: dev.name }) });
    },
    onError: (e: ApiError) => setFeedback({ tone: 'bad', text: e.detail || t('summary.network.actionError') }),
  });

  const saveWol = useMutation({
    mutationFn: () =>
      api<WolDevice>('/admin/network/wol', {
        method: 'POST',
        json: {
          name: wolName.trim(),
          mac: wolMac.trim(),
          ...(wolBroadcast.trim() ? { broadcastIp: wolBroadcast.trim() } : {}),
          ...(Number(wolPort) ? { port: Number(wolPort) } : {}),
        },
      }),
    onSuccess: () => {
      setShowWolModal(false);
      setWolName('');
      setWolMac('');
      setWolBroadcast('');
      setWolPort('9');
      setWolErr(null);
      void invalidate();
    },
    onError: (e: ApiError) => setWolErr(e.code === 'invalid_body' ? t('summary.network.wolInvalidMac') : e.detail || t('summary.network.actionError')),
  });

  const deleteWol = useMutation({
    mutationFn: (id: string) => api(`/admin/network/wol/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => void invalidate(),
  });

  const data = q.data;
  const hasAny = Boolean(data && (data.dns || data.vpn || data.wolDevices.length > 0));

  if (!data) return null;

  if (!hasAny && !isAdmin) return null;

  const openModal = () => {
    setWolErr(null);
    setShowWolModal(true);
  };

  const onWolSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!wolName.trim() || !wolMac.trim()) return;
    setWolErr(null);
    saveWol.mutate();
  };

  const wolModal = showWolModal ? (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wol-modal-title"
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-[2px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setShowWolModal(false);
      }}
    >
      <div className="w-full max-w-md rounded-2xl bg-surface border border-border shadow-2xl p-4 sm:p-5">
        <form onSubmit={onWolSubmit} className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 id="wol-modal-title" className="text-base font-bold text-ink m-0">
              {t('summary.network.wolAddTitle')}
            </h3>
            <button
              type="button"
              aria-label={t('summary.network.cancel')}
              onClick={() => setShowWolModal(false)}
              className="w-8 h-8 rounded-lg grid place-items-center text-muted hover:text-ink hover:bg-surface-2 cursor-pointer"
            >
              <span aria-hidden className="ms text-[18px]">close</span>
            </button>
          </div>
          <Field
            label={t('summary.network.wolNameLabel')}
            placeholder={t('summary.network.wolNamePlaceholder')}
            value={wolName}
            onChange={(e) => setWolName(e.target.value)}
            required
          />
          <Field
            label={t('summary.network.wolMacLabel')}
            placeholder="AA:BB:CC:DD:EE:FF"
            value={wolMac}
            onChange={(e) => setWolMac(e.target.value)}
            required
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Field
              label={t('summary.network.wolBroadcastLabel')}
              placeholder="255.255.255.255"
              value={wolBroadcast}
              onChange={(e) => setWolBroadcast(e.target.value)}
            />
            <Field
              label={t('summary.network.wolPortLabel')}
              type="number"
              min={1}
              max={65535}
              value={wolPort}
              onChange={(e) => setWolPort(e.target.value)}
            />
          </div>
          {wolErr && <ErrorText>{wolErr}</ErrorText>}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowWolModal(false)}>
              {t('summary.network.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={saveWol.isPending}>
              {t('summary.network.save')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  ) : null;

  if (!hasAny) {
    return (
      <>
        {wolModal}
        <section
          aria-label={t('summary.network.title')}
          className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-4 py-3"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span aria-hidden className="ms text-[20px] text-[var(--accent)]">router</span>
            <div className="min-w-0">
              <b className="text-[13.5px] block">{t('summary.network.title')}</b>
              <span className="c-sub !text-[11.5px]">{t('summary.network.emptyAdminHint')}</span>
            </div>
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={openModal}>
            <span aria-hidden className="ms text-[17px]">power_settings_new</span>
            {t('summary.network.addWol')}
          </Button>
        </section>
      </>
    );
  }

  const dns = data.dns;
  const vpn = data.vpn;
  const wolDevices = data.wolDevices;

  return (
    <>
      {wolModal}
      <section
        aria-label={t('summary.network.title')}
        className="bg-surface border border-border rounded-card p-3 sm:p-4 flex flex-col gap-3.5"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <span aria-hidden className="ms text-[20px] text-[var(--accent)]">router</span>
            <b className="text-[15px]">{t('summary.network.title')}</b>
          </div>
          {isAdmin && (
            <Button type="button" size="sm" variant="ghost" onClick={openModal}>
              <span aria-hidden className="ms text-[16px]">add</span>
              {t('summary.network.addWol')}
            </Button>
          )}
        </div>

        {feedback && (
          <div
            className={`text-xs font-medium px-3 py-2 rounded-xl border ${
              feedback.tone === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                : 'bg-red-500/10 border-red-500/30 text-red-400'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="grid gap-3 lg:grid-cols-3">
          {/* DNS AdBlock block */}
          {dns && (
            <div className="rounded-2xl bg-surface-2/60 border border-border p-3 flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span aria-hidden className="ms text-[18px] text-[var(--accent)]">shield</span>
                  <b className="text-[13.5px]">{dns.provider === 'adguard' ? 'AdGuard Home' : 'Pi-hole'}</b>
                </div>
                <span
                  className={`d-chip ${
                    !dns.available ? 'd-chip-bad' : dns.protectionEnabled ? 'd-chip-ok' : 'd-chip-skip'
                  }`}
                >
                  {!dns.available
                    ? t('summary.network.unavailable')
                    : dns.protectionEnabled
                      ? t('summary.network.dnsActive')
                      : t('summary.network.dnsPaused')}
                </span>
              </div>

              {dns.available ? (
                <>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-xl bg-surface border border-border px-2 py-1.5">
                      <div className="text-[10.5px] text-muted">{t('summary.network.dnsQueries')}</div>
                      <b className="text-[14px] tabular-nums">{fmt.number(dns.queriesToday)}</b>
                    </div>
                    <div className="rounded-xl bg-surface border border-border px-2 py-1.5">
                      <div className="text-[10.5px] text-muted">{t('summary.network.dnsBlocked')}</div>
                      <b className="text-[14px] tabular-nums">{fmt.number(dns.blockedToday)}</b>
                    </div>
                    <div className="rounded-xl bg-surface border border-border px-2 py-1.5">
                      <div className="text-[10.5px] text-muted">%</div>
                      <b className="text-[14px] tabular-nums text-[var(--accent)]">{dns.blockedPercent}%</b>
                    </div>
                  </div>
                  {isAdmin && (
                    <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                      {dns.protectionEnabled ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={dnsToggle.isPending}
                            onClick={() => dnsToggle.mutate({ enabled: false, pauseMinutes: 5 })}
                          >
                            {t('summary.network.pause5m')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={dnsToggle.isPending}
                            onClick={() => dnsToggle.mutate({ enabled: false, pauseMinutes: 15 })}
                          >
                            {t('summary.network.pause15m')}
                          </Button>
                        </>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          disabled={dnsToggle.isPending}
                          onClick={() => dnsToggle.mutate({ enabled: true })}
                        >
                          {t('summary.network.resumeDns')}
                        </Button>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <p className="c-sub text-xs m-0">{dns.error || t('summary.network.unavailable')}</p>
              )}
            </div>
          )}

          {/* VPN peers block */}
          {vpn && (
            <div className="rounded-2xl bg-surface-2/60 border border-border p-3 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span aria-hidden className="ms text-[18px] text-[var(--accent)]">vpn_key</span>
                  <b className="text-[13.5px]">{vpn.provider === 'tailscale' ? 'Tailscale' : 'wg-easy'}</b>
                  {vpn.source === 'docker' && (
                    <span
                      title={vpn.containerName}
                      className="text-[10px] font-mono text-muted px-1.5 py-0.5 rounded-md bg-surface border border-border"
                    >
                      Docker
                    </span>
                  )}
                </div>
                <span className={`d-chip ${vpn.available ? 'd-chip-ok' : 'd-chip-bad'}`}>
                  {vpn.available
                    ? t('summary.network.vpnPeersCount', { online: vpn.onlinePeers, total: vpn.totalPeers })
                    : t('summary.network.unavailable')}
                </span>
              </div>

              {vpn.available ? (
                vpn.peers.length === 0 ? (
                  <p className="c-sub text-xs m-0">{t('summary.network.vpnEmpty')}</p>
                ) : (
                  <ul className="flex flex-col gap-1.5 m-0 p-0 list-none">
                    {vpn.peers.slice(0, 6).map((p) => (
                      <li key={`${p.id ?? p.name}-${p.ip}`} className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <i
                            className="w-2 h-2 rounded-full shrink-0 inline-block"
                            style={{ background: p.online ? 'var(--ok, #10b981)' : 'var(--muted)' }}
                          />
                          <span className="font-semibold text-ink truncate">{p.name}</span>
                        </span>
                        <span className="font-mono text-[11px] text-muted shrink-0">{p.ip || '—'}</span>
                      </li>
                    ))}
                  </ul>
                )
              ) : (
                <p className="c-sub text-xs m-0">{vpn.error || t('summary.network.unavailable')}</p>
              )}
            </div>
          )}

          {/* Wake-on-LAN block */}
          {(wolDevices.length > 0 || isAdmin) && (
            <div className="rounded-2xl bg-surface-2/60 border border-border p-3 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span aria-hidden className="ms text-[18px] text-[var(--accent)]">power_settings_new</span>
                  <b className="text-[13.5px]">{t('summary.network.wolTitle')}</b>
                </div>
                <span className="c-sub !text-[11px]">{wolDevices.length}</span>
              </div>

              {wolDevices.length === 0 ? (
                <p className="c-sub text-xs m-0">{t('summary.network.wolEmpty')}</p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {wolDevices.map((dev) => (
                    <div
                      key={dev.id}
                      className="flex items-center justify-between gap-2 rounded-xl bg-surface border border-border px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-ink truncate">{dev.name}</div>
                        <div className="text-[10.5px] font-mono text-muted truncate">{dev.mac}</div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {isAdmin && (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={wakingId === dev.id}
                              onClick={() => wakeDevice.mutate(dev)}
                            >
                              <span aria-hidden className="ms text-[15px]">bolt</span>
                              {t('summary.network.wolWake')}
                            </Button>
                            <button
                              type="button"
                              aria-label={t('summary.network.wolDelete', { name: dev.name })}
                              onClick={() => deleteWol.mutate(dev.id)}
                              className="w-7 h-7 rounded-lg grid place-items-center text-muted hover:text-red-400 hover:bg-surface-2 cursor-pointer"
                            >
                              <span aria-hidden className="ms text-[16px]">delete</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
