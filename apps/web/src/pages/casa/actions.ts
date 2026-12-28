import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import i18n from '../../i18n';
import { clearPatch, pushToast, setPatch } from './store';
import type { Device } from './types';

type Patch = { state?: string; attrs?: Partial<Device['attrs']> };

/** What is shown instantly while the server confirms. */
export function optimisticFor(d: Device, action: string, value?: unknown): Patch | null {
  switch (action) {
    case 'on': return { state: 'on' };
    case 'off': return { state: 'off' };
    case 'toggle': return { state: d.state === 'on' ? 'off' : 'on' };
    case 'brightness': return { state: 'on', attrs: { brightnessPct: Number(value) } };
    case 'open': return d.kind === 'blind' ? { state: 'open', attrs: { position: 100 } } : null;
    case 'close': return d.kind === 'blind' ? { state: 'closed', attrs: { position: 0 } } : null;
    case 'position': return { state: Number(value) > 0 ? 'open' : 'closed', attrs: { position: Number(value) } };
    case 'temperature': return { attrs: { target: Number(value) } };
    case 'mode': return { state: String(value) };
    case 'volume': return { attrs: { volume: Number(value) } };
    default: return null;
  }
}

/** Key (inside `casa:actions.fail`) of the failure notice for each action. */
const FAIL_KEY: Record<string, string> = {
  on: 'on', off: 'off', brightness: 'brightness', color: 'color', stop: 'stop', position: 'position',
  temperature: 'temperature', mode: 'mode', fan: 'fan', swing: 'swing', volume: 'volume', activate: 'activate',
};
export function failText(d: Device, action: string): string {
  const key = action === 'toggle' ? (d.state === 'on' ? 'off' : 'on') : action === 'open' ? (d.kind === 'garage' ? 'openGarage' : 'raise') : action === 'close' ? (d.kind === 'garage' ? 'closeGarage' : 'lower') : (FAIL_KEY[action] ?? 'change');
  return i18n.t(`casa:actions.fail.${key}`, { name: d.name });
}

export function useCasaActions() {
  const qc = useQueryClient();
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: ['casa'], exact: true }), [qc]);

  /** An action on a device, with an optimistic change and rollback if it fails. */
  const act = useCallback(
    async (d: Device, action: string, o: { value?: unknown; confirm?: boolean } = {}): Promise<boolean> => {
      const p = optimisticFor(d, action, o.value);
      if (p) setPatch(d.id, p);
      try {
        await api('/casa/action', { method: 'POST', json: { entityId: d.id, action, value: o.value, confirm: o.confirm } });
        await refresh();
        return true;
      } catch {
        clearPatch(d.id);
        pushToast(failText(d, action));
        return false;
      }
    },
    [refresh],
  );

  /** Turn off the lights that are on in a zone, a floor or the whole house. */
  const lightsOff = useCallback(
    async (url: string, lights: Device[], what: string): Promise<boolean> => {
      const on = lights.filter((l) => l.state === 'on');
      for (const l of on) setPatch(l.id, { state: 'off' });
      try {
        await api(url, { method: 'POST' });
        await refresh();
        return true;
      } catch {
        on.forEach((l) => clearPatch(l.id));
        pushToast(i18n.t('casa:actions.lightsOffFail', { what }));
        return false;
      }
    },
    [refresh],
  );

  const quick = useCallback(
    async (id: string, body?: unknown, failMsg?: string): Promise<boolean> => {
      try {
        await api(`/casa/quick/${encodeURIComponent(id)}`, { method: 'POST', json: body ?? {} });
        await refresh();
        return true;
      } catch {
        pushToast(failMsg ?? i18n.t('casa:actions.genericFail'));
        return false;
      }
    },
    [refresh],
  );

  return { act, lightsOff, quick, refresh };
}
