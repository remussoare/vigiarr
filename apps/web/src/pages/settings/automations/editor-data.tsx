import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../../api';
import type { CasaState, Device } from '../../casa/types';

export interface EditorData {
  casa: CasaState | undefined;
  /** Name of a device: the Vigiarr one (Settings › Home) or the Home Assistant one; if neither is known, the id. */
  nameOf: (id?: string) => string;
  device: (id?: string) => Device | undefined;
  /** Names of all known devices (for the sentences). */
  names: Map<string, string>;
  /** Known devices (for texts with the type: "Cool", not "cool"). */
  devices: Map<string, Device>;
  containers: string[];
  /** Numeric Home Assistant sensors (with value and unit), for "a sensor goes past a value". */
  sensors: SensorInfo[];
  /** Cleanuparr configured: only then are its triggers offered. */
  cleanuparr: boolean;
}

export interface SensorInfo { id: string; name: string; unit: string | null; state: string }

const Ctx = createContext<EditorData | null>(null);

interface AdminDevice { id: string; name: string }

/** Data for the editor's selectors: Home catalog (floors, zones, devices with their capabilities) and containers. */
export function useEditorDataLoader(): EditorData {
  const casaQ = useQuery({ queryKey: ['casa'], queryFn: () => api<CasaState>('/casa'), staleTime: 30_000 });
  const adminQ = useQuery({ queryKey: ['admin', 'casa', 'devices'], queryFn: () => api<{ devices: AdminDevice[] }>('/admin/casa/devices'), staleTime: 60_000 });
  const sensQ = useQuery({ queryKey: ['admin', 'casa', 'sensors'], queryFn: () => api<{ sensors: SensorInfo[] }>('/admin/casa/sensors'), staleTime: 60_000 });
  const capsQ = useQuery({ queryKey: ['admin', 'rules', 'capabilities'], queryFn: () => api<{ cleanuparr?: boolean }>('/admin/rules/capabilities'), staleTime: 30_000 });
  const contQ = useQuery({ queryKey: ['server', 'containers', 'names'], queryFn: () => api<{ containers?: { name: string }[] }>('/server/containers'), staleTime: 60_000 });
  const casa = casaQ.data && 'devices' in casaQ.data ? casaQ.data : undefined;
  return useMemo<EditorData>(() => {
    // Only those that give a number (power, temperature, battery…).
    const sensors = (sensQ.data?.sensors ?? []).filter((x) => x.id.startsWith('sensor.') && x.state !== '' && Number.isFinite(Number(x.state))).sort((a, b) => a.name.localeCompare(b.name));
    const names = new Map<string, string>([...sensors.map((x) => [x.id, x.name] as const), ...(adminQ.data?.devices ?? []).map((d) => [d.id, d.name] as const)]);
    const devices = new Map<string, Device>();
    for (const d of Object.values(casa?.devices ?? {})) {
      devices.set(d.id, d);
      names.set(d.id, d.name); // the Settings › Home name takes precedence over the Home Assistant one
    }
    return {
      casa,
      names,
      devices,
      nameOf: (id) => (id ? (names.get(id) ?? id) : ''),
      device: (id) => (id ? devices.get(id) : undefined),
      containers: (contQ.data?.containers ?? []).map((c) => c.name).sort(),
      sensors,
      cleanuparr: capsQ.data?.cleanuparr === true,
    };
  }, [casa, adminQ.data, contQ.data, sensQ.data, capsQ.data]);
}

export function EditorDataProvider({ value, children }: { value: EditorData; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useEditorData(): EditorData {
  const v = useContext(Ctx);
  if (!v) throw new Error('useEditorData fuera de EditorDataProvider');
  return v;
}
