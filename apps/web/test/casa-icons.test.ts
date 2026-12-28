import { applianceIcon, lightIcon, mediaIcon } from '../src/pages/casa/devices/icons';

describe('device icons: the Home Assistant one first, no brands in the code', () => {
  it('uses the icon Home Assistant provides (mdi) if there is one', () => {
    expect(mediaIcon('AVR', 'mdi:speaker')).toBe('speaker');
    expect(lightIcon('Lo que sea', 'mdi:ceiling-light')).toBe('light');
    expect(applianceIcon('Enchufe', 'mdi:water-boiler')).toBe('water_heater');
  });
  it('without an HA icon: the player type (device_class) and generic words', () => {
    expect(mediaIcon('Salón', undefined, 'speaker')).toBe('speaker');
    expect(mediaIcon('Apple TV Infantil')).toBe('tv');
    expect(mediaIcon('Yamaha')).toBe('play_circle'); // brands are not recognized
  });
});
