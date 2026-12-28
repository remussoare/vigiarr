import { useTranslation } from 'react-i18next';
import { Chips } from './ui';

const DAYS = ['1', '2', '3', '4', '5', '6', '7'];

/** Days of the week (1 = Monday … 7 = Sunday); with none chosen, every day. */
export function WeekdayChips({ label, value, onChange }: { label: string; value: number[] | undefined; onChange: (v: number[] | undefined) => void }) {
  const { t } = useTranslation('automations');
  const sel = (value ?? []).map(String);
  return (
    <Chips
      label={label}
      multi
      value={sel}
      options={DAYS.map((d) => ({ value: d, label: t(`fields.weekdays.short.${d}`), aria: t(`fields.weekdays.full.${d}`) }))}
      hint={sel.length ? undefined : t('fields.weekdays.hint')}
      onChange={(v) => {
        const next = sel.includes(v) ? sel.filter((x) => x !== v) : [...sel, v];
        onChange(next.length ? next.map(Number).sort((a, b) => a - b) : undefined);
      }}
    />
  );
}
