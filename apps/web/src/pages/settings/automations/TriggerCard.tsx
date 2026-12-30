import { useTranslation } from 'react-i18next';
import type { RuleTrigger } from '@vigiarr/shared';
import { ANY, stateOptions, stateName } from './catalog';
import { DevicePicker } from './DevicePicker';
import { SensorPicker } from './SensorPicker';
import { useEditorData } from './editor-data';
import { GLOBAL_VARS, offeredTriggers, TRIGGER_TYPES, TRIGGER_VARS, triggerKey, triggerLabel, varLabel, type TriggerKey } from './model';
import { Chips, NumberBox, Select, TextBox, TimeBox } from './ui';
import { WeekdayChips } from './fields';


/** State chips according to the device, plus "Any" (and the saved state if it is no longer one of those offered). */
export function StateChips({ label, device, value, onChange, any = true }: { label: string; device: Parameters<typeof stateOptions>[0]; value: string; onChange: (v: string) => void; any?: boolean }) {
  const { t } = useTranslation('automations');
  const opts = stateOptions(device).map((o) => ({ value: o.value, label: o.label }));
  const extra = value && value !== ANY && !opts.some((o) => o.value === value) ? [{ value, label: stateName(device, value) }] : [];
  return <Chips label={label} value={value} onChange={onChange} options={[...(any ? [{ value: ANY, label: t('catalog.any') }] : []), ...opts, ...extra]} />;
}

/** Body of an open trigger: its fields and the data it provides for use in messages. */
export function TriggerBody(props: { trigger: RuleTrigger; onChange: (t: RuleTrigger) => void; onType: (key: TriggerKey) => void }) {
  const { t } = useTranslation('automations');
  const key = triggerKey(props.trigger);
  const vars = [...(key ? TRIGGER_VARS[key] : []), ...GLOBAL_VARS];
  return (
    <>
      <TriggerFields {...props} />
      <p className="vars-hint">
        <span aria-hidden className="ms">data_object</span>
        <span>
          {t('trigger.messageData')}{' '}
          {vars.map((x, i) => (
            <span key={x.v}>
              {i > 0 && ' · '}
              <code>{x.v}</code> {varLabel(x)}
            </span>
          ))}
        </span>
      </p>
    </>
  );
}

/** "Type" and the fields of that type. */
function TriggerFields({ trigger: t, onChange, onType }: { trigger: RuleTrigger; onChange: (t: RuleTrigger) => void; onType: (key: TriggerKey) => void }) {
  const { t: tt } = useTranslation('automations');
  const data = useEditorData();
  const key = triggerKey(t);
  const mediaSources = [
    { value: 'jellyfin', label: 'Jellyfin' },
    { value: 'plex', label: 'Plex' },
    { value: 'radarr', label: 'Radarr' },
    { value: 'sonarr', label: 'Sonarr' },
    { value: 'any', label: tt('catalog.any') },
  ];
  const set = (p: Partial<RuleTrigger>) => onChange({ ...t, ...p });
  const dev = data.device(t.entityId);
  const typeSelect = <Select label={tt('trigger.type')} value={key as TriggerKey} icon={TRIGGER_TYPES.find((x) => x.key === key)?.icon} onChange={onType} options={offeredTriggers(data.cleanuparr || Boolean(TRIGGER_TYPES.find((x) => x.key === key)?.needsCleanuparr)).map((x) => ({ value: x.key, label: triggerLabel(x.key) }))} />;

  if (key === 'state') {
    // Old rules: "state" (changes to…) reads as "To".
    const from = t.from ?? ANY;
    const to = t.to ?? t.state ?? ANY;
    const write = (p: { from?: string; to?: string }) => onChange({ ...t, state: undefined, from, to, ...p });
    return (
      <>
        <div className="row2">
          {typeSelect}
          <DevicePicker label={tt('common.device')} value={t.entityId} kinds={[...WATCH]} onChange={(id) => onChange({ ...t, entityId: id || undefined, state: undefined, from: ANY, to: ANY })} />
        </div>
        <div className="row2">
          <StateChips label={tt('trigger.from')} device={dev} value={from} onChange={(v) => write({ from: v })} />
          <StateChips label={tt('trigger.to')} device={dev} value={to} onChange={(v) => write({ to: v })} />
        </div>
        <NumberBox className="narrow" label={tt('trigger.forAtLeast')} value={t.forMinutes ?? 0} min={0} max={1440} suffix="min" hint={tt('common.optional')} onChange={(n) => onChange({ ...t, forMinutes: n && n > 0 ? n : undefined })} />
      </>
    );
  }
  if (key === 'numeric') {
    const unit = data.sensors.find((x) => x.id === t.entityId)?.unit ?? undefined;
    return (
      <>
        <div className="row2">
          {typeSelect}
          <SensorPicker label={tt('common.sensor')} value={t.entityId} onChange={(id) => set({ entityId: id || undefined })} />
        </div>
        <div className="row2">
          <NumberBox label={tt('common.above')} value={t.above} step={0.1} suffix={unit} hint={tt('common.optional')} onChange={(n) => set({ above: n })} />
          <NumberBox label={tt('common.below')} value={t.below} step={0.1} suffix={unit} hint={tt('common.optional')} onChange={(n) => set({ below: n })} />
        </div>
        <NumberBox className="narrow" label={tt('trigger.forAtLeast')} value={t.forMinutes ?? 0} min={0} max={1440} suffix="min" hint={tt('common.optional')} onChange={(n) => set({ forMinutes: n && n > 0 ? n : undefined })} />
      </>
    );
  }
  if (key === 'sun') {
    return (
      <>
        <div className="row2">
          {typeSelect}
          <Chips label={tt('common.when')} value={t.sunEvent ?? 'sunset'} onChange={(v) => set({ sunEvent: v as 'sunrise' | 'sunset' })} options={[{ value: 'sunrise', label: tt('trigger.sun.sunrise') }, { value: 'sunset', label: tt('trigger.sun.sunset') }]} />
        </div>
        <NumberBox className="narrow" label={tt('trigger.sun.offset')} value={t.offsetMinutes ?? 0} min={-720} max={720} suffix="min" hint={tt('trigger.sun.offsetHint')} onChange={(n) => set({ offsetMinutes: n ?? 0 })} />
      </>
    );
  }
  if (key === 'time') {
    return (
      <>
        <div className="row2">
          {typeSelect}
          <TimeBox label={tt('trigger.time.at')} value={t.at} onChange={(v) => set({ at: v })} />
        </div>
        <WeekdayChips label={tt('common.days')} value={t.weekdays} onChange={(w) => set({ weekdays: w })} />
      </>
    );
  }
  if (key === 'interval') {
    const s = t.intervalSeconds ?? (t.intervalMinutes ? t.intervalMinutes * 60 : 3600);
    const unit = s % 3600 === 0 ? 3600 : s % 60 === 0 ? 60 : 1;
    const setEvery = (n: number | undefined, u: number) => n !== undefined && onChange({ ...t, intervalMinutes: undefined, intervalSeconds: Math.max(1, Math.round(n * u)) });
    return (
      <div className="row2">
        {typeSelect}
        <div className="row2 tight">
          <NumberBox label={tt('trigger.interval.every')} value={s / unit} min={1} onChange={(n) => setEvery(n, unit)} />
          <Select label={tt('trigger.interval.unit')} value={String(unit)} onChange={(u) => setEvery(s / unit, Number(u))} options={[{ value: '1', label: tt('trigger.interval.seconds') }, { value: '60', label: tt('trigger.interval.minutes') }, { value: '3600', label: tt('trigger.interval.hours') }]} />
        </div>
      </div>
    );
  }
  if (key === 'away') {
    return (
      <div className="row2">
        {typeSelect}
        <DevicePicker label={tt('trigger.away.onlySensor')} value={t.entityId} kinds={['sensor', 'camera']} clearLabel={tt('trigger.away.anySensor')} onChange={(id) => set({ entityId: id || undefined })} />
      </div>
    );
  }
  if (key === 'camera_detection') {
    const onvifCams = [...data.devices.values()].filter((d) => d.kind === 'camera' && d.id.startsWith('onvif:'));
    const kinds = ['any', 'motion', 'person', 'vehicle', 'line', 'intrusion', 'tamper'] as const;
    return (
      <>
        <div className="row2">
          {typeSelect}
          <Select
            label={tt('trigger.cameraDetection.camera')}
            value={t.entityId ?? ''}
            onChange={(v) => set({ entityId: v || undefined })}
            options={[
              { value: '', label: tt('trigger.cameraDetection.anyCamera') },
              ...onvifCams.map((c) => ({ value: c.id, label: c.name })),
              ...(t.entityId && !onvifCams.some((c) => c.id === t.entityId) ? [{ value: t.entityId, label: t.entityId }] : []),
            ]}
          />
        </div>
        <Select
          className="narrow"
          label={tt('trigger.cameraDetection.kind')}
          value={t.detectionKind ?? 'any'}
          onChange={(v) => set({ detectionKind: v as RuleTrigger['detectionKind'] })}
          options={kinds.map((k) => ({ value: k, label: tt(`trigger.cameraDetection.kinds.${k}`) }))}
        />
      </>
    );
  }
  if (key === 'uptime_down' || key === 'uptime_up') {
    return (
      <div className="row2">
        {typeSelect}
        <TextBox label={tt('trigger.uptime.monitor')} icon="language" value={t.monitorId ?? ''} placeholder={tt('trigger.uptime.anyMonitor')} onChange={(v) => set({ monitorId: v.trim() || undefined })} />
      </div>
    );
  }
  if (key === 'home' || key === 'gone') {
    return (
      <div className="row2">
        {typeSelect}
        <DevicePicker label={tt('trigger.person')} value={t.entityId} kinds={['person']} clearLabel={tt('catalog.any')} onChange={(id) => set({ entityId: id || undefined })} />
      </div>
    );
  }
  if (key === 'disk') {
    return (
      <>
        <div className="row2">
          {typeSelect}
          <NumberBox label={tt('trigger.disk.threshold')} value={t.threshold} min={1} max={100} suffix="%" onChange={(n) => set({ threshold: n })} />
        </div>
        <TextBox className="narrow" label={tt('trigger.disk.mount')} icon="hard_drive" value={t.mount ?? ''} placeholder={tt('catalog.any')} onChange={(v) => set({ mount: v || undefined })} />
      </>
    );
  }
  if (key === 'down') {
    return (
      <div className="row2">
        {typeSelect}
        <Select label={tt('trigger.container')} value={t.containerName ?? ''} onChange={(v) => set({ containerName: v || undefined })} options={[{ value: '', label: tt('catalog.any') }, ...data.containers.map((n) => ({ value: n, label: n })), ...(t.containerName && !data.containers.includes(t.containerName) ? [{ value: t.containerName, label: t.containerName }] : [])]} />
      </div>
    );
  }
  if (key === 'media') {
    return (
      <>
        <div className="row2">
          {typeSelect}
          <Select label={tt('trigger.media.where')} value={t.mediaSource ?? 'jellyfin'} options={mediaSources} onChange={(v) => set({ mediaSource: v as RuleTrigger['mediaSource'], event: v === 'jellyfin' ? 'jellyfin_item_added' : 'media_imported' })} />
        </div>
        <Select className="narrow" label={tt('trigger.media.what')} value={t.mediaType ?? 'all'} options={[{ value: 'all', label: tt('trigger.media.all') }, { value: 'movie', label: tt('trigger.media.movies') }, { value: 'tv', label: tt('trigger.media.series') }]} onChange={(v) => set({ mediaType: v as RuleTrigger['mediaType'] })} />
      </>
    );
  }
  if (key === 'download_failed') {
    return (
      <div className="row2">
        {typeSelect}
        <Select label={tt('trigger.media.where')} value={t.mediaSource ?? 'any'} options={[{ value: 'any', label: tt('trigger.media.radarrOrSonarr') }, { value: 'radarr', label: 'Radarr' }, { value: 'sonarr', label: 'Sonarr' }]} onChange={(v) => set({ mediaSource: v as RuleTrigger['mediaSource'] })} />
      </div>
    );
  }
  return <div className="row2">{typeSelect}</div>;
}

const WATCH = ['light', 'appliance', 'blind', 'garage', 'climate', 'sensor', 'person', 'media'] as const;
