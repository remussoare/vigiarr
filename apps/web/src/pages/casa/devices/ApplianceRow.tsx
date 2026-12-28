import { useTranslation } from 'react-i18next';
import type { Device } from '../types';
import { applianceIcon } from './icons';
import { SwitchTile } from './SwitchTile';

/** Plugged-in appliance (water heater, pool pump, irrigation…): tile that turns on and off, like the lights. */
export function ApplianceTile({ d, onToggle }: { d: Device; onToggle: (on: boolean) => void }) {
  const { t } = useTranslation('casa');
  const on = d.state === 'on';
  return <SwitchTile icon={applianceIcon(d.name, d.attrs.icon)} name={d.name} on={on} available={d.available} onToggle={() => onToggle(!on)} ariaLabel={t(on ? 'appliance.ariaOn' : 'appliance.ariaOff', { name: d.name })} />;
}
