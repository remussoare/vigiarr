import React, { useState, useEffect } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api.js';
import { Card, Switch } from '../../ui/kit.js';

interface SettingsData {
  mediaServer: 'jellyfin' | 'plex';
  autoPlayTrailers?: boolean;
  trailerLanguage?: 'es' | 'en' | 'all';
  trailerProvider?: 'auto' | 'youtube' | 'seerr';
  discoverExcludedKeywords?: string;
  hideCalendar?: boolean;
  hideDownloads?: boolean;
  calendarShowPastDays?: boolean;
  calendarPastDays?: number;
}

function SettingRow({
  icon,
  title,
  sub,
  children,
}: {
  icon: string;
  title: string;
  sub: string;
  children: React.ReactNode;
}) {
  return (
    <div className="s-row flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl hover:bg-surface-2 transition-colors">
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <span aria-hidden className="ms s-ico text-xl text-[var(--accent)] shrink-0">
          {icon}
        </span>
        <div className="min-w-0">
          <b className="text-[13.5px] text-ink block">{title}</b>
          <div className="c-sub !text-[11.5px] text-muted mt-0.5">{sub}</div>
        </div>
      </div>
      <div className="shrink-0 max-w-full">{children}</div>
    </div>
  );
}

export function MediaSettings() {
  const { t } = useTranslation('settings-media');
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () => api<SettingsData>('/admin/settings'),
  });

  const [excludedKeywords, setExcludedKeywords] = useState('');
  const [savedSuccess, setSavedSuccess] = useState(false);

  useEffect(() => {
    if (data?.discoverExcludedKeywords !== undefined) {
      setExcludedKeywords(data.discoverExcludedKeywords);
    }
  }, [data?.discoverExcludedKeywords]);

  const mutation = useMutation({
    mutationFn: (patch: Partial<SettingsData>) =>
      api('/admin/settings', { method: 'PUT', json: patch }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'settings'] });
      qc.invalidateQueries({ queryKey: ['ui-defaults'] });
      qc.invalidateQueries({ queryKey: ['media', 'overview'] });
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 2500);
    },
  });

  const handleSaveKeywords = () => {
    mutation.mutate({ discoverExcludedKeywords: excludedKeywords });
  };

  const sel = 's-dd !pr-2 appearance-none cursor-pointer h-9 px-3 rounded-xl bg-surface-2 border border-border text-xs font-semibold text-ink';

  if (isLoading) {
    return <div className="p-4 text-xs text-muted">{t('loading')}</div>;
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr] items-start">
      <Card className="!p-4 flex flex-col gap-2">
        <b className="text-[15px] text-ink mb-1">{t('trailers.title')}</b>

        <SettingRow
          icon="play_circle"
          title={t('trailers.autoplay.title')}
          sub={t('trailers.autoplay.sub')}
        >
          <Switch
            ariaLabel={t('trailers.autoplay.title')}
            checked={data?.autoPlayTrailers ?? false}
            onChange={(v) => mutation.mutate({ autoPlayTrailers: v })}
          />
        </SettingRow>

        <SettingRow
          icon="language"
          title={t('trailers.language.title')}
          sub={t('trailers.language.sub')}
        >
          <select
            aria-label={t('trailers.language.aria')}
            className={sel}
            value={data?.trailerLanguage ?? 'es'}
            onChange={(e) =>
              mutation.mutate({ trailerLanguage: e.target.value as SettingsData['trailerLanguage'] })
            }
          >
            <option value="es">{t('trailers.language.es')}</option>
            <option value="en">{t('trailers.language.en')}</option>
            <option value="all">{t('trailers.language.all')}</option>
          </select>
        </SettingRow>

        <SettingRow
          icon="travel_explore"
          title={t('trailers.provider.title')}
          sub={t('trailers.provider.sub')}
        >
          <select
            aria-label={t('trailers.provider.aria')}
            className={sel}
            value={data?.trailerProvider ?? 'auto'}
            onChange={(e) =>
              mutation.mutate({ trailerProvider: e.target.value as SettingsData['trailerProvider'] })
            }
          >
            <option value="auto">{t('trailers.provider.auto')}</option>
            <option value="youtube">{t('trailers.provider.youtube')}</option>
            <option value="seerr">{t('trailers.provider.seerr')}</option>
          </select>
        </SettingRow>

        <SettingRow
          icon="filter_alt"
          title={t('discover.title')}
          sub={t('discover.sub')}
        >
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full sm:w-auto">
            <input
              type="text"
              aria-label={t('discover.title')}
              className="h-9 px-3 rounded-xl bg-surface-2 border border-border text-xs text-ink placeholder:text-muted w-full sm:w-56 md:w-64 min-w-0 flex-1 focus:outline-none focus:border-[var(--accent)]"
              placeholder={t('discover.placeholder')}
              value={excludedKeywords}
              onChange={(e) => setExcludedKeywords(e.target.value)}
              onBlur={handleSaveKeywords}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  handleSaveKeywords();
                }
              }}
            />
            <button
              type="button"
              onClick={handleSaveKeywords}
              disabled={mutation.isPending}
              className={`h-9 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer shrink-0 ${
                savedSuccess
                  ? 'bg-emerald-600 text-white'
                  : 'bg-selected-bg text-selected-ink hover:opacity-90 active:scale-95'
              }`}
            >
              {savedSuccess ? t('savedCheck') : t('save')}
            </button>
          </div>
        </SettingRow>
      </Card>

      <Card className="!p-4 flex flex-col gap-2">
        <b className="text-[15px] text-ink mb-1">{t('server.title')}</b>

        <SettingRow
          icon="download_for_offline"
          title={t('server.hideDownloads.title')}
          sub={t('server.hideDownloads.sub')}
        >
          <Switch
            ariaLabel={t('server.hideDownloads.title')}
            checked={data?.hideDownloads ?? false}
            onChange={(v) => mutation.mutate({ hideDownloads: v })}
          />
        </SettingRow>

        <SettingRow
          icon="calendar_month"
          title={t('server.hideCalendar.title')}
          sub={t('server.hideCalendar.sub')}
        >
          <Switch
            ariaLabel={t('server.hideCalendar.title')}
            checked={data?.hideCalendar ?? false}
            onChange={(v) => mutation.mutate({ hideCalendar: v })}
          />
        </SettingRow>

        <SettingRow
          icon="history"
          title={t('server.pastDays.title')}
          sub={t('server.pastDays.sub')}
        >
          <div className="flex items-center gap-2">
            {data?.calendarShowPastDays && (
              <select
                aria-label={t('server.pastDays.aria')}
                className={sel}
                value={data?.calendarPastDays ?? 7}
                onChange={(e) =>
                  mutation.mutate({ calendarPastDays: Number(e.target.value) })
                }
              >
                <option value={3}>{t('server.pastDays.d3')}</option>
                <option value={7}>{t('server.pastDays.d7')}</option>
                <option value={14}>{t('server.pastDays.d14')}</option>
                <option value={30}>{t('server.pastDays.d30')}</option>
              </select>
            )}
            <Switch
              ariaLabel={t('server.pastDays.title')}
              checked={data?.calendarShowPastDays ?? false}
              onChange={(v) => mutation.mutate({ calendarShowPastDays: v })}
            />
          </div>
        </SettingRow>

        <div className="p-3 rounded-xl bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] border border-[color-mix(in_srgb,var(--accent)_25%,transparent)] text-xs text-[var(--ink)] mt-2 flex items-start gap-2.5">
          <span className="material-symbols-rounded text-base text-[var(--accent)] shrink-0 mt-0.5">
            lightbulb
          </span>
          <div className="leading-relaxed">
            <Trans i18nKey="tip" ns="settings-media" components={{ b: <b />, i: <i /> }} />
          </div>
        </div>
      </Card>
    </div>
  );
}
