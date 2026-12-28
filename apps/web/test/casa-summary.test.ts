import { roomSummary } from '../src/pages/casa/summary';
import type { Device } from '../src/pages/casa/types';

const dev = (kind: Device['kind'], name: string): Device => ({ id: name, name, kind, zone: 'z', available: true, state: 'off', caps: {}, attrs: {}, isNew: false }) as Device;

describe('summary of a room', () => {
  it('does not repeat a type: two televisions come out as “TV” once', () => {
    expect(roomSummary([dev('media', 'Apple TV Infantil'), dev('media', 'Apple TV Habitación Infantil'), dev('camera', 'Cámara Infantil')])).toBe('TV · camera');
  });
});
