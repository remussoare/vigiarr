import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { PublicUser } from '@vigiarr/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { CasaScope } from './CasaScope';
import { EmptyCasa } from './Empty';
import { Presence } from './Presence';
import { HouseFlow } from './HouseFlow';
import { BatteryPane, EvPane, NowPane, OriginPane, TempsPane, TodayPane, WeekPane } from './EnergyBlocks';
import { useCasa, useEnergyDay, useEnergyNow } from './useCasa';
import { useTick } from './CameraGrid';
import i18n from '../../i18n';
import { power } from './format';
import type { EnergyBattery, EnergyEv, EnergyTemps, EnergyWeek } from './types';

function statusLine(n?: { active: Record<string, boolean>; gridW: number | null; flows: { gridToInv: number } }): string {
  if (!n) return i18n.t('energy:status.waiting');
  const a = n.active;
  if (a.gridToInv) return i18n.t('energy:status.buying', { power: power(n.flows.gridToInv) });
  if (a.batToInv && !a.gridToInv) return i18n.t('energy:status.battery');
  if (a.pvToInv) return i18n.t('energy:status.solar');
  return i18n.t('energy:status.idle');
}

/** Energy page: the house with its flows and the blocks for the day, the week, the battery, the temperatures and car charging. */
export function Energia({ user }: { user: PublicUser }) {
  const { t } = useTranslation('energy');
  const { state } = useCasa();
  const connected = !!state && state.status !== 'unset';
  const now = useEnergyNow(connected);
  const day = useEnergyDay(connected);
  const week = useQuery({ queryKey: ['casa', 'energy', 'week'], queryFn: () => api<EnergyWeek>('/casa/energy/week'), enabled: connected, refetchInterval: 10 * 60_000 }).data;
  const battery = useQuery({ queryKey: ['casa', 'energy', 'battery'], queryFn: () => api<EnergyBattery>('/casa/energy/battery'), enabled: connected, refetchInterval: 5 * 60_000 }).data;
  const temps = useQuery({ queryKey: ['casa', 'energy', 'temps'], queryFn: () => api<EnergyTemps>('/casa/energy/temps'), enabled: connected, refetchInterval: 5 * 60_000 }).data;
  const [range, setRange] = useState<'month' | 'year'>('month');
  const [searchParams, setSearchParams] = useSearchParams();
  const ev = useQuery({ queryKey: ['casa', 'energy', 'ev', range], queryFn: () => api<EnergyEv>(`/casa/energy/ev?range=${range}`), enabled: connected }).data;
  const tick = useTick(5000);
  const ago = now ? Math.max(0, Math.round((tick - now.at) / 1000)) : null;
  const evConfigured = !!ev && ev.configured;
  const rawTab = searchParams.get('tab');
  const mobTab: 'resumen' | 'hoy' | 'bateria' | 'coche' =
    rawTab === 'hoy' || rawTab === 'bateria' || (rawTab === 'coche' && evConfigured) ? rawTab : 'resumen';
  const setMobTab = (next: 'resumen' | 'hoy' | 'bateria' | 'coche') => {
    setSearchParams(next === 'resumen' ? {} : { tab: next }, { replace: true });
  };

  return (
    <CasaScope>
      <header className="hd">
        <div><h1>{t('title')}</h1><p>{ago == null ? t('subtitle') : ago < 60 ? t('subtitleSeconds', { value: ago }) : t('subtitleMinutes', { value: Math.round(ago / 60) })}</p></div>
        {connected && <Presence people={state!.people} />}
      </header>
      {state && state.status === 'unset' && <EmptyCasa admin={user.role === 'admin'} />}
      {connected && (
        <div className="energy-wrap" data-etab={mobTab}>
          {(state!.status === 'down' || state!.status === 'connecting') && <div className="down" role="status"><span className="ms" aria-hidden="true">cloud_off</span>{t('haDown')}</div>}
          <div className="eg">
            <section className="pane hs" aria-label={t('solar.title')}>
              <div className="ph"><h2>{t('solar.title')}</h2><p><i className="ok" />{statusLine(now)}</p><span className="inv">{t('solar.inverter', { power: power(now?.invW) })}</span></div>
              <HouseFlow now={now} evConfigured={evConfigured} />
            </section>
            <div className="e-mob-tabs" role="tablist" aria-label={t('mobileTabs.aria')}>
              {(
                [
                  { id: 'resumen', label: t('mobileTabs.summary') },
                  { id: 'hoy', label: t('mobileTabs.today') },
                  { id: 'bateria', label: t('mobileTabs.battery') },
                  ...(evConfigured ? [{ id: 'coche' as const, label: t('mobileTabs.car') }] : []),
                ] as const
              ).map((tb) => (
                <button
                  key={tb.id}
                  type="button"
                  role="tab"
                  aria-selected={mobTab === tb.id}
                  className={mobTab === tb.id ? 'on' : ''}
                  onClick={() => setMobTab(tb.id)}
                >
                  {tb.label}
                </button>
              ))}
            </div>
            <div className="ecol e-pane-resumen">
              <OriginPane day={day} />
              <WeekPane week={week} />
            </div>
          </div>
          <div className="eg2 e-pane-hoy">
            <TodayPane now={now} day={day} temps={temps} />
            <NowPane now={now} />
          </div>
          <div className="eg2 e-pane-bateria">
            <BatteryPane battery={battery} day={day} />
            <TempsPane temps={temps} />
          </div>
          <div className="e-pane-coche">
            <EvPane ev={ev} range={range} onRange={setRange} />
          </div>
        </div>
      )}
    </CasaScope>
  );
}
