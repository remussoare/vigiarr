import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditorData } from './editor-data';
import { Field } from './ui';

const plain = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Numeric Home Assistant sensor: search box and list with its current value and unit. */
export function SensorPicker({ label, value, onChange }: { label: string; value?: string; onChange: (id: string) => void }) {
  const { t } = useTranslation('automations');
  const { sensors, nameOf } = useEditorData();
  const [q, setQ] = useState('');
  const id = useId();
  const words = plain(q).split(/\s+/).filter(Boolean);
  const shown = sensors.filter((x) => words.every((w) => plain(`${x.name} ${x.id}`).includes(w)));
  const current = sensors.find((x) => x.id === value);
  return (
    <Field label={label} htmlFor={id}>
      <div className="sensor-pick">
        <div className="sel">
          <span aria-hidden className="ms">search</span>
          <input aria-label={t('sensorPicker.searchAria', { label: label.toLowerCase() })} placeholder={t('sensorPicker.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="sel">
          <span aria-hidden className="ms">sensors</span>
          <select id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
            <option value="">{shown.length ? t('sensorPicker.choose') : t('sensorPicker.none')}</option>
            {shown.map((x) => (
              <option key={x.id} value={x.id}>{`${x.name} · ${x.state}${x.unit ? ` ${x.unit}` : ''}`}</option>
            ))}
            {value && !shown.some((x) => x.id === value) && <option value={value}>{current ? `${current.name} · ${current.state}${current.unit ? ` ${current.unit}` : ''}` : nameOf(value)}</option>}
          </select>
        </div>
      </div>
    </Field>
  );
}
