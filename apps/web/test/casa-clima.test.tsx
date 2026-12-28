import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ClimateCard } from '../src/pages/casa/devices/ClimateCard';
import { BlindRow } from '../src/pages/casa/devices/BlindRow';
import type { Device } from '../src/pages/casa/types';

const heat: Device = { id: 'climate.salon', name: 'Calefacción', kind: 'climate', zone: 'salon', available: true, state: 'heat', caps: { hvacModes: ['off', 'heat'], minTemp: 7, maxTemp: 35, step: 0.5 }, attrs: { current: 22.2, target: 20 }, isNew: false } as Device;
const noop = () => {};
const setup = () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
};
const flush = () => act(async () => { vi.advanceTimersByTime(800); });
afterEach(() => vi.useRealTimers());

describe('climate card', () => {
  it('− / + change the target and it is sent only once when the press ends', async () => {
    const user = setup();
    const onTemperature = vi.fn();
    render(<ClimateCard d={heat} onTemperature={onTemperature} onMode={noop} onFan={noop} onSwing={noop} />);
    const slider = screen.getByRole('slider', { name: 'Target temperature of Calefacción' });
    await user.click(screen.getByRole('button', { name: 'Raise temperature of Calefacción' }));
    await user.click(screen.getByRole('button', { name: 'Raise temperature of Calefacción' }));
    expect(slider).toHaveAttribute('aria-valuetext', '21°');
    expect(onTemperature).not.toHaveBeenCalled();
    await flush();
    expect(onTemperature).toHaveBeenCalledTimes(1);
    expect(onTemperature).toHaveBeenCalledWith(21);
    await user.click(screen.getByRole('button', { name: 'Lower temperature of Calefacción' }));
    await flush();
    expect(onTemperature).toHaveBeenLastCalledWith(20.5);
  });

  it('the track also works with the keyboard arrows', async () => {
    const user = setup();
    const onTemperature = vi.fn();
    render(<ClimateCard d={heat} onTemperature={onTemperature} onMode={noop} onFan={noop} onSwing={noop} />);
    screen.getByRole('slider', { name: 'Target temperature of Calefacción' }).focus();
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
    await flush();
    expect(onTemperature).toHaveBeenCalledWith(21.5);
  });

  it('off: shows “—”, + starts from the current temperature and turns it on (it has only one mode)', async () => {
    const user = setup();
    const onTemperature = vi.fn();
    const onMode = vi.fn();
    const off = { ...heat, state: 'off', attrs: { current: 22.2, target: null } } as Device;
    render(<ClimateCard d={off} onTemperature={onTemperature} onMode={onMode} onFan={noop} onSwing={noop} />);
    expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '—');
    await user.click(screen.getByRole('button', { name: 'Raise temperature of Calefacción' }));
    await flush();
    expect(onTemperature).toHaveBeenCalledWith(22.5);
    expect(onMode).toHaveBeenCalledWith('heat');
  });

  it('an A/C that is off does not turn on by itself when the target changes (Cool or Heat must be chosen)', async () => {
    const user = setup();
    const onMode = vi.fn();
    const ac = { ...heat, name: 'A/C', state: 'off', caps: { ...heat.caps, hvacModes: ['off', 'cool', 'heat', 'dry'] }, attrs: { current: 24, target: 25 } } as Device;
    render(<ClimateCard d={ac} onTemperature={noop} onMode={onMode} onFan={noop} onSwing={noop} />);
    await user.click(screen.getByRole('button', { name: 'Raise temperature of A/C' }));
    await flush();
    expect(onMode).not.toHaveBeenCalled();
  });
});

describe('blind', () => {
  const blind: Device = { id: 'cover.tv', name: 'TV', kind: 'blind', zone: 'salon', available: true, state: 'open', caps: { position: true }, attrs: { position: 50 }, isNew: false } as Device;
  it('same track with − / + (in steps of 10) besides ↑ ‖ ↓', async () => {
    const user = setup();
    const onPosition = vi.fn();
    render(<ul><BlindRow d={blind} onCmd={noop} onPosition={onPosition} /></ul>);
    expect(screen.getByRole('slider', { name: 'Position of TV' })).toHaveAttribute('aria-valuetext', '50%');
    await user.click(screen.getByRole('button', { name: 'Raise TV a little' }));
    await flush();
    expect(onPosition).toHaveBeenCalledWith(60);
    expect(screen.getByRole('button', { name: 'Raise TV' })).toBeInTheDocument();
  });
});
