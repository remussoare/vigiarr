import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AI_SERVICES, type ServiceId } from '@vigiarr/shared';
import { api, ApiError } from '../../api';
import { Button, Card, ErrorText, Field, errorText } from '../../ui/kit';
import { AiConnections } from './AiConnections';
import i18n from '../../i18n';

export interface ConnectionView {
  service: ServiceId;
  url: string;
  apiKeyHint: string | null;
  lastStatus: 'ok' | 'error' | 'unset';
  lastError: string | null;
  lastCheckedAt: number | null;
  detectedUrl?: string | null;
  hostMetricsActive?: boolean;
}

/** `hint: null` = "http://IP:port" translated; `nameKey` and `keyLabel` are keys of `settings-connections`. */
const META: Record<ServiceId, { name: string; nameKey?: string; hint: string | null; keyLabel?: string }> = {
  seerr: { name: 'Seerr', hint: null, keyLabel: 'keyLabels.apiKey' },
  radarr: { name: 'Radarr', hint: null, keyLabel: 'keyLabels.apiKey' },
  sonarr: { name: 'Sonarr', hint: null, keyLabel: 'keyLabels.apiKey' },
  prowlarr: { name: 'Prowlarr', hint: 'http://IP:9696', keyLabel: 'keyLabels.apiKey' },
  cleanuparr: { name: 'Cleanuparr', hint: null, keyLabel: 'keyLabels.cleanuparr' },
  jellyfin: { name: 'Jellyfin', hint: null, keyLabel: 'keyLabels.apiKey' },
  plex: { name: 'Plex', hint: null, keyLabel: 'keyLabels.plex' },
  glances: { name: 'Glances', hint: null },
  docker: { name: 'Docker', hint: '' },
  transmission: { name: 'Transmission', hint: null, keyLabel: 'keyLabels.transmission' },
  qbittorrent: { name: 'qBittorrent', hint: 'http://IP:8080', keyLabel: 'keyLabels.qbittorrent' },
  sabnzbd: { name: 'SABnzbd', hint: 'http://IP:8080', keyLabel: 'keyLabels.apiKey' },
  homeassistant: { name: 'Home Assistant', hint: 'http://IP:8123', keyLabel: 'keyLabels.homeassistant' },
  mqtt: { name: 'MQTT / Zigbee2MQTT', hint: 'mqtt://IP:1883', keyLabel: 'keyLabels.mqtt' },
  adguard: { name: 'AdGuard Home', hint: 'http://IP:3000', keyLabel: 'keyLabels.adguard' },
  pihole: { name: 'Pi-hole', hint: 'http://IP:80', keyLabel: 'keyLabels.pihole' },
  wg_easy: { name: 'wg-easy (WireGuard)', hint: 'http://IP:51821', keyLabel: 'keyLabels.wgEasy' },
  tailscale: { name: 'Tailscale / Headscale', hint: 'https://api.tailscale.com', keyLabel: 'keyLabels.tailscale' },
  ollama: { name: 'Ollama', nameKey: 'names.ollama', hint: 'http://localhost:11434', keyLabel: 'keyLabels.apiKeyOptional' },
  openai: { name: 'OpenAI', nameKey: 'names.openai', hint: 'https://api.openai.com/v1', keyLabel: 'keyLabels.openai' },
  claude: { name: 'Anthropic Claude', hint: 'https://api.anthropic.com/v1', keyLabel: 'keyLabels.apiKey' },
  gemini: { name: 'Google Gemini', hint: 'https://generativelanguage.googleapis.com/v1beta', keyLabel: 'keyLabels.apiKey' },
  openrouter: { name: 'OpenRouter', hint: 'https://openrouter.ai/api/v1', keyLabel: 'keyLabels.apiKey' },
  opencode: { name: 'OpenCode Go', hint: 'https://opencode.ai/zen/go/v1', keyLabel: 'keyLabels.apiKey' },
};

const ICONS = '/icons/services';
const ICON: Record<ServiceId, string> = {
  seerr: 'jellyseerr',
  radarr: 'radarr',
  sonarr: 'sonarr',
  prowlarr: 'prowlarr',
  cleanuparr: 'cleanuparr',
  jellyfin: 'jellyfin',
  plex: 'plex',
  glances: 'glances',
  docker: 'docker',
  transmission: 'transmission',
  qbittorrent: 'qbittorrent',
  sabnzbd: 'sabnzbd',
  homeassistant: 'homeassistant',
  mqtt: 'mosquitto',
  adguard: 'adguard-home',
  pihole: 'pi-hole',
  wg_easy: 'wireguard',
  tailscale: 'tailscale',
  ollama: 'ollama',
  openai: 'openai',
  claude: 'claude',
  gemini: 'gemini',
  openrouter: 'openrouter',
  opencode: 'opencode',
};

/** `detailKey`: reason generated on the client (key of `settings-connections:test.*`); `detail` comes from the server. */
export type Test = { ok: boolean; detail: string; detailKey?: string };
const configured = (c: ConnectionView) => c.service === 'docker' || !!c.url;

export function statusOf(c: ConnectionView, test?: Test): { tone: 'ok' | 'bad' | 'off'; text: string } {
  const t = (k: string, o?: Record<string, unknown>) => i18n.t(`settings-connections:${k}`, o) as string;
  if (test) {
    const detail = test.detailKey ? t(`testDetail.${test.detailKey}`) : test.detail;
    return test.ok ? { tone: 'ok', text: detail && detail !== 'OK' ? t('status.connectedDetail', { detail }) : t('status.connected') } : { tone: 'bad', text: t('status.error', { detail }) };
  }
  if (c.lastStatus === 'ok') return { tone: 'ok', text: t('status.connected') };
  if (c.lastStatus === 'error') return { tone: 'bad', text: t('status.error', { detail: c.lastError ?? t('status.noResponse') }) };
  if (c.service === 'glances' && c.hostMetricsActive && !c.url) return { tone: 'ok', text: t('status.hostDirect') };
  if (c.detectedUrl && !c.url) return { tone: 'ok', text: t('status.detected') };
  return { tone: 'off', text: configured(c) ? t('status.untested') : t('status.unset') };
}

export function ServiceIcon({ service }: { service: ServiceId }) {
  const [broken, setBroken] = useState(false);
  return broken ? (
    <span className="w-[30px] h-[30px] rounded-lg grid place-items-center font-bold text-sm bg-[var(--track)]">{META[service].name[0]}</span>
  ) : (
    <img src={`${ICONS}/${ICON[service]}.svg`} alt="" className="w-[30px] h-[30px] object-contain" onError={() => setBroken(true)} />
  );
}

function ConnectionRow({
  c,
  test,
  setTest,
}: {
  c: ConnectionView;
  test?: Test;
  setTest: (t: Test) => void;
}) {
  const { t } = useTranslation('settings-connections');
  const qc = useQueryClient();
  const meta = META[c.service];
  const name = meta.nameKey ? t(meta.nameKey) : meta.name;
  const hint = meta.hint ?? t('hintIpPort');
  const isDocker = c.service === 'docker';
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState(c.url);
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string>();
  useEffect(() => setUrl(c.url), [c.url]);
  const st = statusOf(c, test);

  const save = useMutation({
    // The key is only sent if something has been typed: that way the saved one is not erased.
    mutationFn: async () => {
      const res = await api<ConnectionView>(`/admin/connections/${c.service}`, {
        method: 'PUT',
        json: apiKey ? { url, apiKey } : { url },
      });
      return res;
    },
    onSuccess: () => {
      setApiKey('');
      setError(undefined);
      qc.invalidateQueries({ queryKey: ['admin', 'connections'] });
      qc.invalidateQueries({ queryKey: ['features'] });
    },
    onError: (e: ApiError) => setError(e.code === 'invalid_body' ? t('invalidUrl') : errorText(e.code)),
  });
  const probe = useMutation({
    mutationFn: () =>
      api<Test>(`/admin/connections/${c.service}/test`, {
        method: 'POST',
        json: url.trim() ? { url: url.trim(), apiKey: apiKey.trim() || undefined } : undefined,
      }),
    onSuccess: setTest,
    onError: (e: ApiError) =>
      setTest({
        ok: false,
        detail: e.code,
        detailKey: e.code === 'not_configured' ? 'saveFirst' : e.code === 'network_error' ? 'unavailable' : undefined,
      }),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    save.mutate();
  }

  return (
    <section aria-label={name} className={`item rounded-2xl mb-1.5 ${open ? 'ring-2 ring-[color-mix(in_srgb,var(--accent)_35%,transparent)]' : ''}`}>
      <div className="grid grid-cols-[30px_minmax(0,1fr)_auto] md:grid-cols-[30px_minmax(160px,1fr)_240px_auto] gap-3 items-center px-2.5 py-2">
        <ServiceIcon service={c.service} />
        <div className="min-w-0">
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="name-link c-name text-left">{name}</button>
          <div className="c-sub font-mono !text-[11.5px] truncate">{isDocker ? '/var/run/docker.sock' : c.url || (c.detectedUrl ? t('detectedSuffix', { url: c.detectedUrl }) : '—')}</div>
          <div className="md:hidden mt-1"><span className={`d-chip d-chip-${st.tone === 'ok' ? 'ok' : st.tone === 'bad' ? 'bad' : 'skip'}`}>{st.text}</span></div>
        </div>
        <span className="hidden md:block">
          <span className={`d-chip d-chip-${st.tone === 'ok' ? 'ok' : st.tone === 'bad' ? 'bad' : 'skip'}`}>
            {st.tone === 'ok' && <span aria-hidden className="ms text-[15px] text-[var(--accent)]">check_circle</span>}
            {st.tone === 'bad' && <i className="w-[7px] h-[7px] rounded-full inline-block bg-[var(--bad-ink)]" />}
            {st.text}
          </span>
        </span>
        <span className="flex items-center gap-1 justify-end">
          {configured(c) && <button type="button" className="kit-btn h-8 px-2.5 text-xs sm:h-9 sm:px-3 sm:text-sm rounded-full bg-surface-2 font-semibold" disabled={probe.isPending} onClick={() => probe.mutate()}>{t('test')}</button>}
          <button type="button" aria-label={open ? t('hide') : t('edit')} onClick={() => setOpen((o) => !o)} className="c-act w-8 h-8 rounded-[10px] grid place-items-center hover:bg-surface-2">
            <span aria-hidden className="ms text-[19px]">{open ? 'expand_less' : 'expand_more'}</span>
          </button>
        </span>
      </div>
      {open && (
        <div className="px-3 pb-3 flex flex-col gap-3">
          {isDocker ? (
            <p className="c-sub">{t('dockerSocket')}</p>
          ) : (
            <form onSubmit={submit} className="flex flex-col gap-3">
              <Field label="URL" placeholder={c.detectedUrl || hint} value={url} onChange={(e) => setUrl(e.target.value)} required />
              {c.detectedUrl && c.detectedUrl !== url && (
                <div className="flex items-center gap-1.5 -mt-1 text-xs">
                  <span className="c-sub">{t('status.detected')}:</span>
                  <button
                    type="button"
                    onClick={() => setUrl(c.detectedUrl!)}
                    className="font-mono text-[var(--accent)] hover:underline"
                  >
                    {t('useDetected', { url: c.detectedUrl })}
                  </button>
                </div>
              )}
              {c.service === 'glances' && c.hostMetricsActive && (
                <div className="d-note">
                  <span aria-hidden className="ms text-[18px]">check_circle</span>
                  <div className="c-sub">{t('glancesDirectNote')}</div>
                </div>
              )}
              {meta.keyLabel && (
                <Field label={t(meta.keyLabel)} type="password" autoComplete="off" placeholder={c.apiKeyHint ?? t('noKey')} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
              )}
              {st.tone === 'bad' && (
                <div className="d-why !bg-[var(--bad-bg)]">
                  <span aria-hidden className="ms" style={{ color: 'var(--bad-ink)' }}>error</span>
                  <div><b className="text-[13px]">{st.text}</b><div className="c-sub !text-[11.5px]">{t('checkHint')}</div></div>
                </div>
              )}
              <ErrorText>{error}</ErrorText>
              <div className="flex gap-2 flex-wrap items-center">
                <Button size="sm" disabled={save.isPending}>{t('save')}</Button>
                <Button type="button" variant="ghost" size="sm" disabled={probe.isPending} onClick={() => probe.mutate()}>{t('testConnection')}</Button>
                <span className="c-sub ml-auto">{t('keysEncrypted')}</span>
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}

interface WeatherLoc {
  name: string;
  lat: number;
  lon: number;
  country?: string;
  admin1?: string;
}

function WeatherConnectionCard({
  provider,
  location,
}: {
  provider: 'ha' | 'open-meteo';
  location: WeatherLoc | null;
}) {
  const { t } = useTranslation('settings-casa');
  const qc = useQueryClient();
  const [cityQuery, setCityQuery] = useState('');
  const [cityResults, setCityResults] = useState<WeatherLoc[]>([]);
  const [citySearching, setCitySearching] = useState(false);

  const save = useMutation({
    mutationFn: (patch: { weatherProvider?: 'ha' | 'open-meteo'; weatherLocation?: WeatherLoc | null }) =>
      api('/admin/settings', { method: 'PUT', json: patch }),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ['admin', 'settings'] }),
        qc.invalidateQueries({ queryKey: ['ui-defaults'] }),
        qc.invalidateQueries({ queryKey: ['casa', 'weather'] }),
      ]),
  });

  useEffect(() => {
    const q = cityQuery.trim();
    if (provider !== 'open-meteo' || q.length < 2) {
      setCityResults([]);
      setCitySearching(false);
      return;
    }
    let cancelled = false;
    setCitySearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await api<{ results: WeatherLoc[] }>(`/casa/weather/search?q=${encodeURIComponent(q)}`);
        if (!cancelled) setCityResults(res.results ?? []);
      } catch {
        if (!cancelled) setCityResults([]);
      } finally {
        if (!cancelled) setCitySearching(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cityQuery, provider]);

  return (
    <Card className="!p-4 flex flex-col gap-3">
      <div className="flex items-center gap-3 flex-wrap">
        <span className="ms text-[20px] text-[#e9d27a]" aria-hidden="true">partly_cloudy_day</span>
        <b className="text-[15px]">{t('options.weather.title')}</b>
        <div className="c-seg" role="radiogroup" aria-label={t('options.weather.title')}>
          {(['ha', 'open-meteo'] as const).map((prov) => (
            <button
              key={prov}
              type="button"
              role="radio"
              aria-checked={provider === prov}
              onClick={() => save.mutate({ weatherProvider: prov })}
            >
              {t(`options.weather.providers.${prov}`)}
            </button>
          ))}
        </div>
        <span className="c-sub md:ml-auto">{t('options.weather.hint')}</span>
      </div>

      {provider === 'open-meteo' && (
        <div className="flex flex-col gap-2 pt-1">
          {location && (
            <div className="inline-flex items-center gap-2 self-start px-3 py-1.5 rounded-xl bg-surface-2 border border-border text-xs">
              <span className="ms text-[16px] text-accent" aria-hidden="true">location_on</span>
              <span className="font-semibold text-ink">
                {[location.name, location.admin1, location.country].filter(Boolean).join(', ')}
              </span>
              <span className="text-muted font-mono text-[11px]">
                ({location.lat.toFixed(2)}, {location.lon.toFixed(2)})
              </span>
            </div>
          )}
          <div className="relative max-w-sm">
            <input
              type="search"
              value={cityQuery}
              onChange={(e) => setCityQuery(e.target.value)}
              placeholder={t('options.weather.searchPlaceholder')}
              aria-label={t('options.weather.searchPlaceholder')}
              className="h-9 w-full rounded-xl bg-surface-2 border border-border px-3 text-sm text-ink placeholder:text-muted focus:outline-none focus:border-[var(--selected-bg)]"
            />
            {citySearching && (
              <span className="text-[11px] text-muted mt-1 block">{t('options.weather.searching')}</span>
            )}
            {cityResults.length > 0 && (
              <ul className="mt-1.5 rounded-xl bg-surface-2 border border-border divide-y divide-border overflow-hidden shadow-lg">
                {cityResults.map((loc) => (
                  <li key={`${loc.lat}-${loc.lon}-${loc.name}`}>
                    <button
                      type="button"
                      onClick={() => {
                        setCityQuery('');
                        setCityResults([]);
                        save.mutate({ weatherProvider: 'open-meteo', weatherLocation: loc });
                      }}
                      className="w-full text-left px-3 py-2 text-xs hover:bg-surface flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="font-semibold text-ink truncate">
                        {[loc.name, loc.admin1, loc.country].filter(Boolean).join(', ')}
                      </span>
                      <span className="text-[10.5px] font-mono text-muted shrink-0">
                        {loc.lat.toFixed(2)}, {loc.lon.toFixed(2)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

export function Connections() {
  const { t } = useTranslation('settings-connections');
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['admin', 'connections'], queryFn: () => api<ConnectionView[]>('/admin/connections') });
  const settings = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () =>
      api<{
        mediaServer: 'jellyfin' | 'plex';
        weatherProvider?: 'ha' | 'open-meteo';
        weatherLocation?: WeatherLoc | null;
      }>('/admin/settings'),
  });
  const [tests, setTests] = useState<Partial<Record<ServiceId, Test>>>({});
  const [testingAll, setTestingAll] = useState(false);
  const setMedia = useMutation({
    mutationFn: (mediaServer: 'jellyfin' | 'plex') => api('/admin/settings', { method: 'PUT', json: { mediaServer } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'settings'] }),
  });
  const media = settings.data?.mediaServer ?? 'jellyfin';
  const rows = (list.data ?? [])
    .filter((c) => !(c.service === 'plex' && media === 'jellyfin') && !(c.service === 'jellyfin' && media === 'plex'))
    .filter((c) => !(AI_SERVICES as readonly string[]).includes(c.service))
    .filter((c) => c.service !== 'tailscale');
  const sts = rows.map((c) => statusOf(c, tests[c.service]));
  const ok = sts.filter((x) => x.tone === 'ok').length;
  const bad = sts.filter((x) => x.tone === 'bad').length;
  const unset = rows.filter((c) => !configured(c)).length;
  async function testAll() {
    if (testingAll) return;
    setTestingAll(true);
    try {
      await Promise.all(
        rows.filter(configured).map(async (c) => {
          try {
            const r = await api<Test>(`/admin/connections/${c.service}/test`, { method: 'POST' });
            setTests((prev) => ({ ...prev, [c.service]: r }));
          } catch (e) {
            setTests((prev) => ({ ...prev, [c.service]: { ok: false, detail: (e as ApiError).code } }));
          }
        }),
      );
    } finally {
      setTestingAll(false);
    }
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-1.5 justify-end -mt-1">
        {ok > 0 && <span className="s-pill"><span aria-hidden className="ms text-[16px] text-[var(--accent)]">check_circle</span>{t('summary.connected', { count: ok })}</span>}
        {bad > 0 && <span className="s-pill s-pill-bad"><span aria-hidden className="ms text-[16px]">error</span>{t('summary.withError', { count: bad })}</span>}
        {unset > 0 && <span className="s-pill">{t('summary.unset', { count: unset })}</span>}
      </div>
      <Card className="!p-4 flex items-center gap-3 flex-wrap">
        <b className="text-[15px]">{t('mediaServer.title')}</b>
        <div className="c-seg" role="radiogroup" aria-label={t('mediaServer.title')}>
          {(['jellyfin', 'plex'] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={media === m} onClick={() => setMedia.mutate(m)}>
              <img src={`${ICONS}/${m}.svg`} alt="" className="w-4 h-4" />
              {m === 'jellyfin' ? 'Jellyfin' : 'Plex'}
            </button>
          ))}
        </div>
        <span className="c-sub md:ml-auto">{t('mediaServer.hint')}</span>
      </Card>
      <Card className="!p-4">
        <div className="flex items-center gap-2 mb-2 flex-wrap">
          <b className="text-[15px]">{t('services.title')}</b>
          <span className="c-sub">{t('services.hint')}</span>
          <Button variant="ghost" size="sm" className="ml-auto" disabled={testingAll} onClick={testAll}>
            <span aria-hidden className={`ms text-[18px] ${testingAll ? 'animate-spin' : ''}`}>
              {testingAll ? 'progress_activity' : 'refresh'}
            </span>
            {t('services.testAll')}
          </Button>
        </div>
        {rows.map((c) => (
          <ConnectionRow
            key={c.service}
            c={c}
            test={tests[c.service]}
            setTest={(r) => setTests((x) => ({ ...x, [c.service]: r }))}
          />
        ))}
      </Card>

      <WeatherConnectionCard
        provider={settings.data?.weatherProvider ?? 'ha'}
        location={settings.data?.weatherLocation ?? null}
      />

      <AiConnections conns={list.data ?? []} />
    </div>
  );
}
