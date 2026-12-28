import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import i18n from '../../i18n';
import { CasaScope } from './CasaScope';
import { useCasa } from './useCasa';
import { useCasaActions } from './actions';
import { LightChip } from './devices/LightChip';
import { BlindRow } from './devices/BlindRow';
import { ClimateCard } from './devices/ClimateCard';
import { GarageSlide } from './devices/GarageSlide';
import { BigCam, CamTile, CameraFilter, useCameras, useTick } from './CameraGrid';
import type { CasaState, Device, FloorId } from './types';

export type PorTipoId = 'luces' | 'persianas' | 'clima' | 'seguridad';

/** Devices of one type grouped by floor (with the name of their zone). */
function byFloor(state: CasaState, kinds: Device['kind'][]): { id: FloorId; name: string; items: { d: Device; zone: string }[] }[] {
  return state.floors
    .map((f) => ({
      id: f.id,
      name: f.name,
      items: f.zones.flatMap((z) => z.devices.map((i) => state.devices[i]).filter((d) => d && kinds.includes(d.kind)).map((d) => ({ d, zone: z.name }))),
    }))
    .filter((f) => f.items.length);
}

function Header({ title, sub, badge, children }: { title: string; sub?: string; badge?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="hd">
      <div>{badge ? <div className="ttl"><h1>{title}</h1>{badge}</div> : <h1>{title}</h1>}{sub && <p>{sub}</p>}</div>
      <div className="acts" style={{ marginLeft: 'auto' }}>{children}</div>
    </header>
  );
}

function Luces({ state }: { state: CasaState }) {
  const { t } = useTranslation('casa');
  const { act, lightsOff } = useCasaActions();
  const all = Object.values(state.devices).filter((d) => d.kind === 'light');
  const lit = all.filter((d) => d.state === 'on');
  const chip = (d: Device, zone?: string) => (
    <LightChip key={d.id} d={d} zone={zone} tile onToggle={() => void act(d, 'toggle')} onBrightness={(v) => void act(d, 'brightness', { value: v })} onColor={(h, s) => void act(d, 'color', { value: { h, s } })} />
  );
  return (
    <>
      <Header
        title={t('types.luces')}
        badge={<span className={`t${lit.length ? ' lit' : ''}`} aria-label={t('byType.lightsOn', { count: lit.length })}><span className="ms f" aria-hidden="true">lightbulb</span>{lit.length}</span>}
      >
        <button type="button" className="btn pri" disabled={lit.length === 0} onClick={() => void lightsOff('/casa/lights/off', all, t('byType.theHouse'))}>
          <span className="ms" aria-hidden="true">power_settings_new</span>{t('byType.turnOffAll')}
        </button>
      </Header>
      {byFloor(state, ['light']).map((f) => (
        <section key={f.id} className="floor" aria-label={f.name}>
          <div className="fh"><h2>{f.name}</h2><span>{t('byType.ofTotal', { n: f.items.filter((i) => i.d.state === 'on').length, total: f.items.length })}</span></div>
          <div className="lts tiles">{f.items.map(({ d, zone }) => chip(d, zone))}</div>
        </section>
      ))}
    </>
  );
}

function Persianas({ state }: { state: CasaState }) {
  const { t } = useTranslation('casa');
  const { act } = useCasaActions();
  const blinds = Object.values(state.devices).filter((d) => d.kind === 'blind');
  const all = (a: 'open' | 'close') => Promise.all(blinds.map((d) => act(d, a)));
  const open = blinds.filter((d) => d.state !== 'closed').length;
  return (
    <>
      <Header title={t('types.persianas')} sub={t('byType.blindsOpen', { n: open, total: blinds.length })}>
        <button type="button" className="btn" onClick={() => void all('open')}><span className="ms" aria-hidden="true">arrow_upward</span>{t('byType.raiseAll')}</button>
        <button type="button" className="btn" onClick={() => void all('close')}><span className="ms" aria-hidden="true">arrow_downward</span>{t('byType.lowerAll')}</button>
      </Header>
      {byFloor(state, ['blind']).map((f) => (
        <section key={f.id} className="floor" aria-label={f.name}>
          <div className="fh"><h2>{f.name}</h2><span>{t('byType.blinds', { count: f.items.length })}</span></div>
          <ul className="list narrow">{f.items.map(({ d, zone }) => <BlindRow key={d.id} d={d} zone={zone} onCmd={(a) => void act(d, a)} onPosition={(v) => void act(d, 'position', { value: v })} />)}</ul>
        </section>
      ))}
    </>
  );
}

function Clima({ state }: { state: CasaState }) {
  const { t: tr } = useTranslation('casa');
  const { act } = useCasaActions();
  const items = Object.values(state.devices).filter((d) => d.kind === 'climate');
  const zoneOf = (id: string) => state.floors.flatMap((f) => f.zones).find((z) => z.devices.includes(id))?.name;
  return (
    <>
      <Header title={tr('types.clima')} sub={tr('byType.units', { count: items.length })} />
      <div className="climas">
        {items.map((d) => (
          <section key={d.id} aria-label={d.name}>
            <h3 className="zlabel" style={{ margin: '0 2px 6px' }}>{zoneOf(d.id) ?? ''}</h3>
            <ClimateCard d={d} onTemperature={(t) => void act(d, 'temperature', { value: t })} onMode={(m) => void act(d, 'mode', { value: m })} onFan={(m) => void act(d, 'fan', { value: m })} onSwing={(m) => void act(d, 'swing', { value: m })} />
          </section>
        ))}
      </div>
    </>
  );
}

const sensorText = (d: Device): string => {
  switch (d.attrs.deviceClass) {
    case 'motion': case 'occupancy': return i18n.t('casa:byType.sensor.motion');
    case 'door': case 'window': case 'garage_door': case 'opening': return i18n.t('casa:byType.sensor.open');
    default: return i18n.t('casa:byType.sensor.active');
  }
};
const sensorIcon = (d: Device) => (d.attrs.deviceClass === 'motion' || d.attrs.deviceClass === 'occupancy' ? 'directions_run' : d.attrs.deviceClass === 'window' ? 'window' : 'door_front');

/** Columns so that all the cameras fit in the available height, without scrolling. */
const camCols = (n: number) => (n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4);

/** Security: the garage and the sensors detecting something now on top (those of a camera go over its image); below, all the cameras filling the rest of the screen. */
function Seguridad({ state }: { state: CasaState }) {
  const { t } = useTranslation('casa');
  const { act } = useCasaActions();
  const [filter, setFilter] = useState<'todas' | 'exterior' | 'interior'>('todas');
  const [big, setBig] = useState<string | null>(null);
  const [live, setLive] = useState<boolean>(() => {
    try {
      return localStorage.getItem('vigiarr.security.live') === '1';
    } catch {
      return false;
    }
  });
  const toggleLive = () => {
    setLive((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('vigiarr.security.live', next ? '1' : '0');
      } catch {
        /* ignore storage errors */
      }
      return next;
    });
  };
  const ts = useTick(10_000);
  const cams = useCameras(state, filter);
  const garages = Object.values(state.devices).filter((d) => d.kind === 'garage');
  const camSensors = new Set(Object.values(state.devices).filter((d) => d.kind === 'camera').map((d) => d.attrs.motionSensor).filter(Boolean));
  const active = Object.values(state.devices).filter((d) => d.kind === 'sensor' && d.available && d.state === 'on' && !camSensors.has(d.id));
  const zoneOf = (id: string) => state.floors.flatMap((f) => f.zones).find((z) => z.devices.includes(id))?.name;
  const cols = camCols(cams.length);
  const rows = Math.max(1, Math.ceil(cams.length / cols));
  const bigDev = big ? state.devices[big] : undefined;
  const hasOnvif = cams.some((d) => d.attrs.source === 'onvif' || d.id.startsWith('onvif:'));
  return (
    <div className="seg-page">
      <Header title={t('types.seguridad')}>
        {hasOnvif && (
          <Link to="/casa/detecciones" className="btn">
            <span className="ms" aria-hidden="true">video_library</span>
            {t('cameras.history.title')}
          </Link>
        )}
        {cams.length > 0 && (
          <button
            type="button"
            aria-pressed={live}
            aria-label={t('cameras.liveToggleAria')}
            onClick={toggleLive}
            className={`btn ${live ? 'pri' : ''}`}
          >
            <span
              aria-hidden="true"
              className={`inline-block w-2 h-2 rounded-full ${live ? 'bg-red-500 animate-pulse' : 'bg-current opacity-50'}`}
            />
            {t('cameras.live')}
          </button>
        )}
        {state.floors.some((f) => f.outdoor) && (
          <div className="inline-flex">
            <CameraFilter value={filter} onChange={setFilter} />
          </div>
        )}
      </Header>
      <section className="now" aria-label={t('byType.now')}>
        {garages.map((d) => <GarageSlide key={d.id} d={d} onComplete={() => void act(d, d.state === 'closed' ? 'open' : 'close', { confirm: true })} />)}
        {active.map((d) => (
          <span key={d.id} className="t lit sens"><span className="ms" aria-hidden="true">{sensorIcon(d)}</span>{d.name}<small>{sensorText(d)}{zoneOf(d.id) ? ` · ${zoneOf(d.id)}` : ''}</small></span>
        ))}
        {active.length === 0 && <span className="zlabel">{t('byType.nothingDetected')}</span>}
      </section>
      <section className="cams camfill" aria-label={t('cameras.title')}>
        <div className="cg" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
          {cams.map((d) => {
            const isOnvif = d.attrs.source === 'onvif' || d.id.startsWith('onvif:');
            return <CamTile key={d.id} d={d} state={state} ts={ts} live={live && (isOnvif || !big)} onClick={() => setBig(d.id)} />;
          })}
        </div>
        {cams.length === 0 && <p className="zlabel">{t('byType.noCameras')}</p>}
      </section>
      {bigDev && <BigCam d={bigDev} state={state} onClose={() => setBig(null)} />}
    </div>
  );
}

/** Views by type: Lights, Blinds, Climate and Security (they reuse the pieces in devices/). */
export function PorTipo({ type }: { type: PorTipoId }) {
  const { t } = useTranslation('casa');
  const { state, loading } = useCasa();
  return (
    <CasaScope>
      {loading && !state && <p className="zlabel" role="status">{t('loading')}</p>}
      {state && state.status === 'unset' && (
        <div className="empty" role="status"><h2>{t('empty.title')}</h2><p>{t('byType.connectToSee', { what: t(`types.${type}`).toLowerCase() })}</p><Link className="btn" to="/">{t('byType.goHome')}</Link></div>
      )}
      {state && state.status !== 'unset' && (
        <>
          {(state.status === 'down' || state.status === 'connecting') && <div className="down" role="status"><span className="ms" aria-hidden="true">cloud_off</span>{t('haDown')}</div>}
          {type === 'luces' && <Luces state={state} />}
          {type === 'persianas' && <Persianas state={state} />}
          {type === 'clima' && <Clima state={state} />}
          {type === 'seguridad' && <Seguridad state={state} />}
        </>
      )}
    </CasaScope>
  );
}
