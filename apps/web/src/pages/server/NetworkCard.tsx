import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { WolDevice } from '@vigiarr/shared';
import { api, type ApiError } from '../../api';
import { Button, ErrorText, Field } from '../../ui/kit';

interface VpnPeer {
  id?: string;
  name: string;
  ip: string;
  online: boolean;
  lastSeen: number | null;
}

interface VpnOverview {
  provider: 'tailscale';
  source: 'docker';
  containerName?: string;
  configured: true;
  available: boolean;
  error?: string;
  onlinePeers: number;
  totalPeers: number;
  peers: VpnPeer[];
}

interface NetworkOverview {
  vpn: VpnOverview | null;
  wolDevices: WolDevice[];
  updatedAt: number;
}

export function NetworkCard({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useTranslation('server');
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
  const hasAny = Boolean(data && (data.vpn || data.wolDevices.length > 0));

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
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-card border border-border bg-surface px-3.5 py-2.5 min-w-0"
        >
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <span aria-hidden className="ms text-[19px] text-[var(--accent)] shrink-0 mt-0.5 sm:mt-0">router</span>
            <div className="min-w-0">
              <b className="text-[13.5px] block sm:truncate">{t('summary.network.title')}</b>
              <span className="c-sub !text-[11.5px] block sm:truncate leading-snug">{t('summary.network.emptyAdminHint')}</span>
            </div>
          </div>
          <Button type="button" size="sm" variant="ghost" className="shrink-0 self-start sm:self-auto" onClick={openModal}>
            <span aria-hidden className="ms text-[16px]">power_settings_new</span>
            {t('summary.network.addWol')}
          </Button>
        </section>
      </>
    );
  }

  const vpn = data.vpn;
  const wolDevices = data.wolDevices;

  return (
    <>
      {wolModal}
      <section
        aria-label={t('summary.network.title')}
        className="bg-surface border border-border rounded-card px-3.5 py-2.5 flex flex-col gap-2 min-w-0"
      >
        <div className="flex items-center gap-2 flex-wrap">
          <span aria-hidden className="ms text-[18px] text-[var(--accent)] shrink-0">router</span>
          <b className="text-[13.5px]">{t('summary.network.title')}</b>
          {vpn && (
            <span
              title={vpn.containerName}
              className={`d-chip !text-[11px] !py-0.5 ${vpn.available ? 'd-chip-ok' : 'd-chip-bad'}`}
            >
              Tailscale ·{' '}
              {vpn.available
                ? t('summary.network.vpnPeersCount', { online: vpn.onlinePeers, total: vpn.totalPeers })
                : t('summary.network.unavailable')}
            </span>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={openModal}
              className="ml-auto inline-flex items-center gap-1 text-[11.5px] font-semibold text-muted hover:text-ink px-2 py-1 rounded-lg hover:bg-surface-2 cursor-pointer transition-colors"
            >
              <span aria-hidden className="ms text-[15px]">add</span>
              {t('summary.network.wolTitle')}
            </button>
          )}
        </div>

        {feedback && (
          <div
            className={`text-[11.5px] font-medium px-2.5 py-1 rounded-lg border ${
              feedback.tone === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                : 'bg-red-500/10 border-red-500/30 text-red-400'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Compact Tailscale peers chips */}
        {vpn && (
          vpn.available ? (
            vpn.peers.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {vpn.peers.slice(0, 8).map((p) => (
                  <span
                    key={`${p.id ?? p.name}-${p.ip}`}
                    title={p.ip || p.name}
                    className="inline-flex items-center gap-1.5 text-[11.5px] px-2 py-0.5 rounded-lg bg-surface-2/80 border border-border max-w-full"
                  >
                    <i
                      className="w-1.5 h-1.5 rounded-full shrink-0 inline-block"
                      style={{ background: p.online ? 'var(--ok, #10b981)' : 'var(--muted)' }}
                    />
                    <span className="font-semibold text-ink truncate max-w-[110px]">{p.name}</span>
                    {p.ip && <span className="font-mono text-[10.5px] text-muted">{p.ip}</span>}
                  </span>
                ))}
              </div>
            ) : (
              <p className="c-sub !text-[11.5px] m-0">{t('summary.network.vpnEmpty')}</p>
            )
          ) : (
            <p className="c-sub !text-[11.5px] m-0">{vpn.error || t('summary.network.unavailable')}</p>
          )
        )}

        {/* Compact Wake-on-LAN pills */}
        {wolDevices.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {wolDevices.map((dev) => (
              <span
                key={dev.id}
                title={dev.mac}
                className="inline-flex items-center gap-1 rounded-lg bg-surface-2/80 border border-border pl-2 pr-1 py-0.5 text-[11.5px]"
              >
                <span className="font-semibold text-ink truncate max-w-[120px]">{dev.name}</span>
                {isAdmin && (
                  <>
                    <button
                      type="button"
                      disabled={wakingId === dev.id}
                      onClick={() => wakeDevice.mutate(dev)}
                      title={t('summary.network.wolWake')}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[11px] font-semibold text-[var(--accent)] hover:bg-surface cursor-pointer disabled:opacity-50"
                    >
                      <span aria-hidden className="ms text-[14px]">bolt</span>
                      {t('summary.network.wolWake')}
                    </button>
                    <button
                      type="button"
                      aria-label={t('summary.network.wolDelete', { name: dev.name })}
                      onClick={() => deleteWol.mutate(dev.id)}
                      className="w-5 h-5 rounded grid place-items-center text-muted hover:text-red-400 hover:bg-surface cursor-pointer"
                    >
                      <span aria-hidden className="ms text-[14px]">close</span>
                    </button>
                  </>
                )}
              </span>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
