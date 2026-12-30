import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../../../i18n';
import type { AlertLevel, ButtonDo, CasaAction, NotificationButton, RuleAction } from '@vigiarr/shared';
import { climateModeLabel, deviceActionChips, hvacLabel, type DeviceActionId } from './catalog';
import { DevicePicker } from './DevicePicker';
import { useEditorData } from './editor-data';
import { actionKey, CAMERA_KINDS, CONTROL_KINDS } from './model';
import { CheckBox, Chips, Field, IconBtn, NumberBox, Select, Stepper, TextBox } from './ui';


/** Waits between messages (the rule's `cooldownMinutes`). The previous one, if not in the list, is kept. */
const WAIT_VALUES = [0, 1, 5, 10, 30, 60, 360, 1440];
const waitLabel = (m: number) => (m < 60 ? `${m} min` : m % 60 === 0 ? `${m / 60} h` : `${m} min`);
/** Name of one of the waits in the list (those not in it, `waitLabel`). */
const waitName = (m: number) => (m === 0 ? i18n.t('automations:action.wait.none') : m < 60 ? `${m} min` : i18n.t('automations:action.wait.hours', { count: m / 60 }));

function Wait({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  useTranslation('automations');
  const waits = WAIT_VALUES.map((v) => ({ value: v, label: waitName(v) }));
  const opts = WAIT_VALUES.includes(value) ? waits : [...waits, { value, label: waitLabel(value) }].sort((a, b) => a.value - b.value);
  return <Select label={label} value={String(value)} onChange={(v) => onChange(Number(v))} options={opts.map((o) => ({ value: String(o.value), label: o.label }))} />;
}

/** Message with the {{…}} variables highlighted (the text below is a transparent textarea). */
function MessageBox({ value, onChange, vars, label }: { value: string; onChange: (v: string) => void; vars: { v: string; label: string }[]; label?: string }) {
  const { t } = useTranslation('automations');
  const ta = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const insert = (v: string) => {
    const el = ta.current;
    const at = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? at;
    const next = `${value.slice(0, at)}${v}${value.slice(end)}`;
    caret.current = at + v.length;
    onChange(next);
  };
  // The cursor is placed after the variable as soon as the text changes (without waiting for another frame).
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current === null || !ta.current) return;
    ta.current.focus();
    ta.current.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [value]);
  const parts = value.split(/(\{\{[^}]*\}\})/g);
  return (
    <>
      <Field label={label ?? t('action.message')} htmlFor={id}>
        <div className="sel msg">
          <div className="msg-view" aria-hidden>
            {parts.map((p, i) => (p.startsWith('{{') ? <b key={i}>{p}</b> : <span key={i}>{p}</span>))}
            {'\n'}
          </div>
          <textarea id={id} ref={ta} value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} rows={1} />
        </div>
      </Field>
      <div className="chips" role="group" aria-label={t('action.insertVariable')}>
        {vars.map(({ v, label: what }) => (
          <button key={v} type="button" className="chip" aria-label={t('action.insert', { variable: v })} title={what} onClick={() => insert(v)}>
            <span aria-hidden className="ms">add</span>
            {v}
            <small className="chip-hint">{what}</small>
          </button>
        ))}
      </div>
    </>
  );
}

const LEVELS: AlertLevel[] = ['info', 'aviso', 'grave', 'critico'];

/** What is chosen for a device action depending on the device: chips for what its type supports and, if needed, the value (brightness, position, mode, temperature). */
function CasaActionFields({ casa: c, onChange }: { casa: CasaAction; onChange: (c: CasaAction) => void }) {
  const { t } = useTranslation('automations');
  const data = useEditorData();
  const dev = data.device(c.entityId);
  const chips = deviceActionChips(dev?.kind, dev?.caps);
  const chipOf = (): DeviceActionId | '' => {
    switch (c.action) {
      case 'turn_on': case 'brightness': return 'on';
      case 'turn_off': return 'off';
      case 'mode': return 'mode';
      case 'temperature': return 'temperature';
      case 'preset': case 'fan': case 'swing': return c.action;
      case 'position': return 'position';
      case 'toggle': case 'open': case 'close': case 'stop': case 'activate': return c.action;
      default: return '';
    }
  };
  const chip = chipOf();
  const setCasa = (p: Partial<CasaAction>, replace = false) => onChange(replace ? ({ entityId: c.entityId, ...p } as CasaAction) : { ...c, ...p });
  const num = typeof c.value === 'number' ? c.value : undefined;

  function pick(id: DeviceActionId) {
    const e = c.entityId;
    switch (id) {
      case 'on': return setCasa({ action: 'turn_on' }, true);
      case 'off': return setCasa({ action: 'turn_off' }, true);
      case 'position': return setCasa({ action: 'position', value: dev?.attrs.position ?? 50 }, true);
      case 'mode': return setCasa({ action: 'mode', value: (dev?.caps.hvacModes ?? []).find((m) => m !== 'off') ?? '' }, true);
      case 'temperature': return setCasa({ action: 'temperature', value: dev?.attrs.target ?? Math.round(((dev?.caps.minTemp ?? 7) + (dev?.caps.maxTemp ?? 35)) / 2) }, true);
      case 'preset': return setCasa({ action: 'preset', value: dev?.caps.presetModes?.[0] ?? '' }, true);
      case 'fan': return setCasa({ action: 'fan', value: dev?.caps.fanModes?.[0] ?? '' }, true);
      case 'swing': return setCasa({ action: 'swing', value: dev?.caps.swingModes?.[0] ?? '' }, true);
      default: return onChange({ entityId: e, action: id });
    }
  }

  return (
    <>
      {chips.length > 0 && <Chips label={t('action.device.what')} value={chip} onChange={(v) => pick(v as DeviceActionId)} options={chips.map((x) => ({ value: x.id, label: x.label }))} />}
      {dev?.kind === 'light' && chip === 'on' && dev.caps.brightness && (
        <NumberBox className="narrow" label={t('action.device.brightness')} value={c.action === 'brightness' ? num : undefined} min={0} max={100} suffix="%" hint={t('common.optional')} placeholder={t('action.device.asBefore')} onChange={(n) => (n === undefined ? setCasa({ action: 'turn_on', value: undefined }) : setCasa({ action: 'brightness', value: Math.min(100, Math.max(0, n)) }))} />
      )}
      {chip === 'position' && <NumberBox className="narrow" label={t('action.device.position')} value={num} min={0} max={100} suffix="%" hint={t('action.device.positionHint')} onChange={(n) => setCasa({ value: n === undefined ? undefined : Math.min(100, Math.max(0, n)) })} />}
      {chip === 'mode' && (
        <div className="row2">
          <Chips label={t('action.device.mode')} value={typeof c.value === 'string' ? c.value : ''} onChange={(v) => setCasa({ value: v })} options={(dev?.caps.hvacModes ?? []).filter((m) => m !== 'off').map((m) => ({ value: m, label: hvacLabel(m) }))} />
          <Stepper label={t('action.device.temperature')} value={c.temperature} min={dev?.caps.minTemp ?? 7} max={dev?.caps.maxTemp ?? 35} step={dev?.caps.step ?? 0.5} unit="°C" onChange={(v) => setCasa({ temperature: v })} />
        </div>
      )}
      {chip === 'preset' && <Chips label={t('action.device.preset')} value={typeof c.value === 'string' ? c.value : ''} onChange={(v) => setCasa({ value: v })} options={(dev?.caps.presetModes ?? []).map((m) => ({ value: m, label: climateModeLabel(m) }))} />}
      {chip === 'fan' && <Chips label={t('action.device.fan')} value={typeof c.value === 'string' ? c.value : ''} onChange={(v) => setCasa({ value: v })} options={(dev?.caps.fanModes ?? []).map((m) => ({ value: m, label: climateModeLabel(m) }))} />}
      {chip === 'swing' && <Chips label={t('action.device.swing')} value={typeof c.value === 'string' ? c.value : ''} onChange={(v) => setCasa({ value: v })} options={(dev?.caps.swingModes ?? []).map((m) => ({ value: m, label: climateModeLabel(m) }))} />}
      {chip === 'temperature' && <Stepper label={t('action.device.temperature')} value={num} min={dev?.caps.minTemp ?? 7} max={dev?.caps.maxTemp ?? 35} step={dev?.caps.step ?? 0.5} unit="°C" onChange={(v) => setCasa({ value: v })} />}
    </>
  );
}

/** Device action: the device and what to do with it. */
function DeviceAction({ action: a, onChange }: { action: RuleAction; onChange: (a: RuleAction) => void }) {
  const { t } = useTranslation('automations');
  const c = a.casa!;
  return (
    <>
      <DevicePicker label={t('common.device')} value={c.entityId} kinds={CONTROL_KINDS} onChange={(id) => onChange({ ...a, casa: { entityId: id, action: 'turn_on' } })} />
      <CasaActionFields casa={c} onChange={(casa) => onChange({ ...a, casa })} />
    </>
  );
}

const LINK = '__link__';

/** "On press": a device and what to do with it (the same list as "Do something with a device"), open a link, or nothing. */
function DoPicker({ value, onChange }: { value: ButtonDo; onChange: (d: ButtonDo) => void }) {
  const { t } = useTranslation('automations');
  const extras = useMemo(() => [{ id: LINK, label: t('action.buttons.openLink'), icon: 'link' }], [t]);
  return (
    <div className="do-col">
      <DevicePicker
        label={t('action.buttons.onPress')}
        value={value.kind === 'casa' ? value.entityId : value.kind === 'link' ? LINK : ''}
        kinds={CONTROL_KINDS}
        clearLabel={t('action.buttons.nothing')}
        extras={extras}
        onChange={(id) => onChange(id === LINK ? { kind: 'link', url: value.kind === 'link' ? value.url : '' } : id ? { kind: 'casa', entityId: id, action: 'turn_on' } : { kind: 'dismiss' })}
      />
      {value.kind === 'link' && <TextBox label={t('action.buttons.link')} value={value.url} placeholder={t('action.buttons.linkPlaceholder')} onChange={(url) => onChange({ kind: 'link', url })} />}
      {value.kind === 'casa' && value.entityId && <CasaActionFields casa={value} onChange={(c) => onChange({ ...c, kind: 'casa' })} />}
    </div>
  );
}

const TTLS = [5, 10, 15, 30, 60];
const DEFAULT_TTL = 10;
const MAX_BUTTONS = 3;

interface NotifyExtras { camera?: string; poster?: boolean; buttons?: NotificationButton[]; buttonTtlMinutes?: number }

type ImageMode = 'none' | 'poster' | 'camera';

/** Image (the poster of the Media title or a camera photo) and single-use buttons, the same in Telegram, ntfy and Alerts. */
function NotifyExtrasFields({ value: x, onChange, hasMedia }: { value: NotifyExtras; onChange: (patch: Partial<NotifyExtras>) => void; hasMedia: boolean }) {
  const { t } = useTranslation('automations');
  // A rule saved with a poster but without a Media trigger still shows it (and the server warns about it on save).
  const mode: ImageMode = x.poster ? 'poster' : x.camera !== undefined ? 'camera' : 'none';
  const setMode = (m: ImageMode) => onChange(m === 'poster' ? { poster: true, camera: undefined } : m === 'camera' ? { poster: undefined, camera: x.camera ?? '' } : { poster: undefined, camera: undefined });
  const buttons = x.buttons ?? [];
  const setButtons = (next: NotificationButton[]) => onChange(next.length ? { buttons: next } : { buttons: undefined, buttonTtlMinutes: undefined });
  const setAt = (i: number, patch: Partial<NotificationButton>) => setButtons(buttons.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const move = (i: number, by: number) => {
    const next = [...buttons];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setButtons(next);
  };
  const ttl = x.buttonTtlMinutes ?? DEFAULT_TTL;
  const ttlOptions = (TTLS.includes(ttl) ? TTLS : [...TTLS, ttl].sort((a, b) => a - b)).map((n) => ({ value: String(n), label: `${n} min` }));
  return (
    <>
      <Select
        label={t('action.image.label')}
        icon="image"
        value={mode}
        onChange={setMode}
        options={[{ value: 'none', label: t('action.image.none') }, { value: 'poster', label: t('action.image.poster'), disabled: !hasMedia && mode !== 'poster' }, { value: 'camera', label: t('action.image.camera') }]}
        hint={hasMedia ? undefined : t('action.image.posterHint')}
      />
      {mode === 'camera' && <DevicePicker label={t('action.image.cameraLabel')} value={x.camera || undefined} kinds={CAMERA_KINDS} clearLabel={t('action.image.none')} onChange={(id) => onChange({ camera: id || '' })} />}
      <div className="subh">{t('action.buttons.title')}</div>
      <div className="btns">
        {buttons.map((b, i) => (
          <div key={i} className="brow">
            <div className="brow-h">
              <TextBox label={t('action.buttons.text')} value={b.label} placeholder={t('action.buttons.textPlaceholder')} onChange={(v) => setAt(i, { label: v })} />
              <DoPicker value={b.do} onChange={(d) => setAt(i, d.kind === 'link' ? { do: d, then: undefined } : { do: d })} />
              <div className="brow-acts">
                <IconBtn icon="arrow_upward" label={t('action.buttons.up')} disabled={i === 0} onClick={() => move(i, -1)} />
                <IconBtn icon="arrow_downward" label={t('action.buttons.down')} disabled={i === buttons.length - 1} onClick={() => move(i, 1)} />
                <IconBtn icon="close" label={t('action.buttons.remove')} onClick={() => setButtons(buttons.filter((_, j) => j !== i))} />
              </div>
            </div>
            {b.do.kind !== 'link' && <CheckBox label={t('action.buttons.then')} checked={!!b.then} onChange={(v) => setAt(i, { then: v ? { label: '', do: b.do } : undefined })} />}
            {b.then && b.do.kind !== 'link' && (
              <div className="after" role="group" aria-label={t('action.buttons.next')}>
                <div className="row2">
                  <TextBox label={t('action.buttons.text')} value={b.then.label} placeholder={t('action.buttons.nextPlaceholder')} onChange={(v) => setAt(i, { then: { ...b.then!, label: v } })} />
                  <DoPicker value={b.then.do} onChange={(d) => setAt(i, { then: { ...b.then!, do: d } })} />
                </div>
                <p className="hint">{t('action.buttons.thenHint')}</p>
              </div>
            )}
          </div>
        ))}
        <div className="btns-foot">
          <button type="button" className="add" disabled={buttons.length >= MAX_BUTTONS} onClick={() => setButtons([...buttons, { label: '', do: { kind: 'dismiss' } }])}>
            <span aria-hidden className="ms">add</span>
            {t('action.buttons.add')}
          </button>
          {buttons.length > 0 && (
            <Select className="ttl" label={t('action.buttons.expire')} value={String(ttl)} onChange={(v) => onChange({ buttonTtlMinutes: Number(v) === DEFAULT_TTL ? undefined : Number(v) })} options={ttlOptions} />
          )}
        </div>
      </div>
    </>
  );
}

/** ntfy tags as comma-separated text (max 5); what is typed is respected while editing. */
function TagsBox({ value, onChange }: { value: string[] | undefined; onChange: (v: string[] | undefined) => void }) {
  const { t } = useTranslation('automations');
  const [text, setText] = useState((value ?? []).join(', '));
  return (
    <TextBox
      label={t('action.ntfy.tags')}
      value={text}
      placeholder={t('action.ntfy.tagsPlaceholder')}
      onChange={(v) => {
        setText(v);
        const tags = v.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 5);
        onChange(tags.length ? tags : undefined);
      }}
    />
  );
}

/** Body of an open action. `cooldown`: the rule's wait, which is edited from here. */
export function ActionBody({ action: a, onChange, cooldown, onCooldown, fallenOk, vars, hasMedia = false }: { action: RuleAction; onChange: (a: RuleAction) => void; cooldown: number; onCooldown: (n: number) => void; fallenOk: boolean; vars: { v: string; label: string }[]; hasMedia?: boolean }) {
  const { t } = useTranslation('automations');
  const data = useEditorData();
  const key = actionKey(a);

  if (key === 'telegram' && a.telegram) {
    const tg = a.telegram;
    return (
      <>
        <MessageBox value={tg.message} vars={vars} onChange={(v) => onChange({ ...a, telegram: { ...tg, message: v } })} />
        <div className="row2">
          <Select label={t('action.sendTo')} icon="forum" value={tg.target ?? 'avisos'} onChange={(v) => onChange({ ...a, telegram: { ...tg, target: v === 'casa' ? 'casa' : undefined } })} options={[{ value: 'avisos', label: t('action.telegram.chatAlerts') }, { value: 'casa', label: t('action.telegram.chatHome') }]} />
          <Wait label={t('action.waitMessages')} value={cooldown} onChange={onCooldown} />
        </div>
        <CheckBox label={t('action.telegram.silent')} checked={!!tg.silent} onChange={(v) => onChange({ ...a, telegram: { ...tg, silent: v || undefined } })} />
        <NotifyExtrasFields hasMedia={hasMedia} value={tg} onChange={(p) => onChange({ ...a, telegram: { ...tg, ...p } })} />
      </>
    );
  }
  if (key === 'ntfy' && a.ntfy) {
    const n = a.ntfy;
    return (
      <>
        <TextBox label={t('action.ntfy.title')} value={n.title ?? ''} onChange={(v) => onChange({ ...a, ntfy: { ...n, title: v || undefined } })} />
        <MessageBox value={n.message} vars={vars} onChange={(v) => onChange({ ...a, ntfy: { ...n, message: v } })} />
        <div className="row2">
          <Select label={t('action.sendTo')} icon="notifications_active" value={n.target ?? 'avisos'} onChange={(v) => onChange({ ...a, ntfy: { ...n, target: v === 'casa' ? 'casa' : undefined } })} options={[{ value: 'avisos', label: t('action.ntfy.topicAlerts') }, { value: 'casa', label: t('action.ntfy.topicHome') }]} />
          <Select label={t('action.ntfy.priority')} value={n.priority ?? 'default'} onChange={(v) => onChange({ ...a, ntfy: { ...n, priority: v === 'default' ? undefined : (v as 'high') } })} options={(['min', 'low', 'default', 'high', 'urgent'] as const).map((p) => ({ value: p, label: t(`action.ntfy.priorities.${p}`) }))} />
        </div>
        <div className="row2">
          <TagsBox value={n.tags} onChange={(v) => onChange({ ...a, ntfy: { ...n, tags: v } })} />
          <TextBox label={t('action.ntfy.click')} value={n.click ?? ''} placeholder="https://…" onChange={(v) => onChange({ ...a, ntfy: { ...n, click: v || undefined } })} />
        </div>
        <div className="row2">
          <TextBox label={t('action.ntfy.icon')} value={n.icon ?? ''} placeholder="https://…" onChange={(v) => onChange({ ...a, ntfy: { ...n, icon: v || undefined } })} />
          <CheckBox label={t('action.ntfy.markdown')} checked={!!n.markdown} onChange={(v) => onChange({ ...a, ntfy: { ...n, markdown: v || undefined } })} />
        </div>
        <Wait label={t('action.waitMessages')} value={cooldown} onChange={onCooldown} />
        <NotifyExtrasFields hasMedia={hasMedia} value={n} onChange={(p) => onChange({ ...a, ntfy: { ...n, ...p } })} />
      </>
    );
  }
  if (key === 'alert' && a.alert) {
    const al = a.alert;
    return (
      <>
        <div className="row2">
          <TextBox label={t('action.alert.title')} value={al.title} onChange={(v) => onChange({ ...a, alert: { ...al, title: v } })} />
          <Select label={t('action.alert.level')} value={al.level} onChange={(v) => onChange({ ...a, alert: { ...al, level: v as AlertLevel } })} options={LEVELS.map((l) => ({ value: l, label: t(`action.alert.levels.${l}`) }))} />
        </div>
        <MessageBox label={t('action.alert.detail')} value={al.detail} vars={vars} onChange={(v) => onChange({ ...a, alert: { ...al, detail: v } })} />
        <Wait label={t('action.waitAlerts')} value={cooldown} onChange={onCooldown} />
        <NotifyExtrasFields hasMedia={hasMedia} value={al} onChange={(p) => onChange({ ...a, alert: { ...al, ...p } })} />
      </>
    );
  }
  if (key === 'device' && a.casa) return <DeviceAction action={a} onChange={onChange} />;
  if (key === 'camera_motion') {
    const cm = a.cameraMotion ?? { scope: 'indoor' as const, enabled: true };
    const onvifCams = [...data.devices.values()].filter((d) => d.kind === 'camera' && d.id.startsWith('onvif:'));
    const hasSelected = !cm.cameraId || onvifCams.some((c) => c.id === cm.cameraId);
    return (
      <>
        <div className="row2">
          <Chips
            label={t('action.cameraMotion.state')}
            value={cm.enabled ? 'on' : 'off'}
            onChange={(v) => onChange({ ...a, cameraMotion: { ...cm, enabled: v === 'on' } })}
            options={[
              { value: 'on', label: t('action.cameraMotion.enable') },
              { value: 'off', label: t('action.cameraMotion.disable') },
            ]}
          />
          <Select
            label={t('action.cameraMotion.scope')}
            icon="videocam"
            value={cm.scope}
            onChange={(v) =>
              onChange({
                ...a,
                cameraMotion: {
                  ...cm,
                  scope: v as 'indoor' | 'outdoor' | 'all' | 'camera',
                  cameraId: v === 'camera' ? (cm.cameraId ?? '') : undefined,
                },
              })
            }
            options={[
              { value: 'indoor', label: t('action.cameraMotion.scopes.indoor') },
              { value: 'outdoor', label: t('action.cameraMotion.scopes.outdoor') },
              { value: 'all', label: t('action.cameraMotion.scopes.all') },
              { value: 'camera', label: t('action.cameraMotion.scopes.camera') },
            ]}
          />
        </div>
        {cm.scope === 'camera' && (
          <Select
            label={t('action.cameraMotion.camera')}
            className="narrow"
            value={cm.cameraId ?? ''}
            onChange={(v) => onChange({ ...a, cameraMotion: { ...cm, cameraId: v } })}
            options={[
              { value: '', label: t('action.cameraMotion.chooseCamera') },
              ...onvifCams.map((c) => ({ value: c.id, label: c.name })),
              ...(!hasSelected && cm.cameraId ? [{ value: cm.cameraId, label: cm.cameraId }] : []),
            ]}
          />
        )}
        <p className="hint">{t('action.hints.cameraMotion')}</p>
      </>
    );
  }
  if ((key === 'docker_restart' || key === 'docker_start' || key === 'docker_stop') && a.docker) {
    const d = a.docker;
    const known = d.containerName === '{{container}}' || data.containers.includes(d.containerName);
    return (
      <Select
        label={t('action.docker.container')}
        className="narrow"
        value={d.containerName}
        onChange={(v) => onChange({ ...a, docker: { ...d, containerName: v } })}
        options={[
          { value: '', label: t('action.docker.choose') },
          ...(fallenOk ? [{ value: '{{container}}', label: t('action.docker.fallen') }] : []),
          ...data.containers.map((n) => ({ value: n, label: n })),
          ...(d.containerName && !known ? [{ value: d.containerName, label: d.containerName }] : []),
        ]}
      />
    );
  }
  if (key === 'delay') {
    return (
      <>
        <NumberBox
          className="narrow"
          label={t('action.delay.seconds')}
          value={a.seconds ?? 30}
          min={1}
          max={3600}
          suffix="s"
          onChange={(n) => onChange({ ...a, seconds: n ?? 1 })}
        />
        <p className="hint">{t('action.delay.hint')}</p>
      </>
    );
  }
  if (key === 'webhook') {
    return (
      <>
        <div className="row2">
          <TextBox
            label={t('action.webhook.url')}
            value={a.url ?? ''}
            placeholder={t('action.webhook.urlPlaceholder')}
            onChange={(url) => onChange({ ...a, url })}
          />
          <Select
            label={t('action.webhook.method')}
            value={a.method ?? 'POST'}
            onChange={(m) => onChange({ ...a, method: m as 'GET' | 'POST' | 'PUT' })}
            options={[
              { value: 'POST', label: 'POST' },
              { value: 'GET', label: 'GET' },
              { value: 'PUT', label: 'PUT' },
            ]}
          />
        </div>
        {(a.method ?? 'POST') !== 'GET' && (
          <MessageBox
            label={t('action.webhook.body')}
            value={a.body ?? ''}
            vars={vars}
            onChange={(body) => onChange({ ...a, body: body || undefined })}
          />
        )}
      </>
    );
  }
  if (key === 'lights_off') return <p className="hint">{t('action.hints.lightsOff')}</p>;
  if (key === 'media_pause_torrents') return <p className="hint">{t('action.hints.pause')}</p>;
  if (key === 'media_resume_torrents') return <p className="hint">{t('action.hints.resume')}</p>;
  if (key === 'cleanup_run') return <p className="hint">{t('action.hints.cleanup')}</p>;
  return null;
}
