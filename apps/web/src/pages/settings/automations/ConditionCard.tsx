import { useTranslation } from 'react-i18next';
import type { RuleCondition } from '@vigiarr/shared';
import { ANY } from './catalog';
import { DevicePicker } from './DevicePicker';
import { useEditorData } from './editor-data';
import { StateChips } from './TriggerCard';
import { WeekdayChips } from './fields';
import { CONDITION_TYPES, conditionLabel } from './model';
import { Chips, NumberBox, Select, TextBox, TimeBox } from './ui';
import { SensorPicker } from './SensorPicker';

const WATCH = ['light', 'appliance', 'blind', 'garage', 'climate', 'sensor', 'person', 'media'] as const;

/** Body of an open condition. */
export function ConditionBody({ condition: c, onChange }: { condition: RuleCondition; onChange: (c: RuleCondition) => void }) {
  const { t } = useTranslation('automations');
  const data = useEditorData();
  const set = (p: Partial<RuleCondition>) => onChange({ ...c, ...p });

  if (c.type === 'presence') {
    return (
      <div className="row2">
        <Select label={t('condition.presence.label')} icon="group" value={c.operator === 'is_false' ? 'home' : 'away'} onChange={(v) => set({ operator: v === 'home' ? 'is_false' : 'is_true' })} options={[{ value: 'home', label: t('condition.presence.home') }, { value: 'away', label: t('condition.presence.away') }]} />
      </div>
    );
  }
  if (c.type === 'device_state') {
    const dev = data.device(c.target);
    return (
      <>
        <div className="row2">
          <DevicePicker label={t('common.device')} value={c.target} kinds={[...WATCH]} onChange={(id) => set({ target: id, value: 'on' })} />
          <Select label={t('condition.device.label')} value={c.operator === '!=' ? '!=' : '=='} onChange={(v) => set({ operator: v })} options={[{ value: '==', label: t('condition.device.is') }, { value: '!=', label: t('condition.device.isNot') }]} />
        </div>
        <StateChips label={t('common.state')} device={dev} value={String(c.value ?? ANY)} onChange={(v) => set({ value: v })} />
      </>
    );
  }
  if (c.type === 'sun') {
    return <Chips label={t('common.when')} value={c.value === 'day' ? 'day' : 'night'} onChange={(v) => set({ value: v })} options={[{ value: 'day', label: t('condition.sun.day') }, { value: 'night', label: t('condition.sun.night') }]} />;
  }
  if (c.type === 'numeric_state') {
    const unit = data.sensors.find((x) => x.id === c.target)?.unit ?? undefined;
    return (
      <>
        <SensorPicker label={t('common.sensor')} value={c.target} onChange={(id) => set({ target: id })} />
        <div className="row2">
          <NumberBox label={t('common.above')} value={c.above} step={0.1} suffix={unit} hint={t('common.optional')} onChange={(n) => set({ above: n })} />
          <NumberBox label={t('common.below')} value={c.below} step={0.1} suffix={unit} hint={t('common.optional')} onChange={(n) => set({ below: n })} />
        </div>
      </>
    );
  }
  if (c.type === 'time_range') {
    return (
      <>
        <div className="row2">
          <TimeBox label={t('condition.timeRange.from')} value={c.after} onChange={(v) => set({ after: v })} />
          <TimeBox label={t('condition.timeRange.to')} value={c.before} onChange={(v) => set({ before: v })} />
        </div>
        <WeekdayChips label={t('common.days')} value={c.weekdays} onChange={(w) => set({ weekdays: w })} />
      </>
    );
  }
  if (c.type === 'disk_percent') {
    return (
      <>
        <div className="row2">
          <Select label={t('condition.disk.label')} value={c.operator === '<' ? '<' : '>='} onChange={(v) => set({ operator: v })} options={[{ value: '>=', label: t('condition.disk.atLeast') }, { value: '<', label: t('condition.disk.below') }]} />
          <NumberBox label={t('condition.disk.percent')} value={typeof c.value === 'number' ? c.value : undefined} min={1} max={100} suffix="%" onChange={(n) => set({ value: n })} />
        </div>
        <TextBox className="narrow" label={t('trigger.disk.mount')} icon="hard_drive" value={c.target ?? ''} placeholder={t('catalog.any')} onChange={(v) => set({ target: v || undefined })} />
      </>
    );
  }
  const type = CONDITION_TYPES.find((x) => x.key === c.type);
  return <p className="hint">{type ? conditionLabel(type.key) : c.type}</p>;
}
