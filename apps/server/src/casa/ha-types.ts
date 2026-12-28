/** Minimal types for what Home Assistant returns (only the fields Vigiarr uses). */
export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, any>;
  last_changed?: string;
  last_updated?: string;
}
export interface HaArea { area_id: string; name: string; floor_id: string | null; icon?: string | null }
export interface HaFloor { floor_id: string; name: string; level?: number | null }
export interface HaDevice { id: string; area_id: string | null; name: string | null; name_by_user: string | null; disabled_by?: string | null }
export interface HaEntity {
  entity_id: string;
  area_id: string | null;
  device_id: string | null;
  disabled_by: string | null;
  hidden_by: string | null;
  entity_category: string | null;
  name?: string | null;
  original_name?: string | null;
  platform?: string;
}
export interface HaSnapshot {
  states: Record<string, HaState>;
  areas: HaArea[];
  floors: HaFloor[];
  devices: HaDevice[];
  entities: HaEntity[];
  config: { version: string; locationName: string };
}
export interface HaEnergyPrefs {
  energy_sources?: { type: string; number_energy_price?: number | null; [k: string]: unknown }[];
  device_consumption?: { stat_consumption: string; name?: string }[];
  [k: string]: unknown;
}
export type HaStatus = 'connected' | 'connecting' | 'down' | 'unset';

export interface HaPort {
  status(): HaStatus;
  snapshot(): HaSnapshot;
  onChange(cb: (s: HaState) => void): () => void;
  /** Notifies of connection state changes or registry changes (areas, devices…). */
  onStatus(cb: () => void): () => void;
  callService(domain: string, service: string, data: Record<string, unknown>, entityId: string): Promise<void>;
  history(entityIds: string[], startMs: number, endMs: number): Promise<Record<string, [number, number | null][]>>;
  statistics(ids: string[], startMs: number, endMs: number, period: 'day'): Promise<Record<string, { start: number; change: number | null }[]>>;
  cameraSnapshot(entityId: string): Promise<{ contentType: string; body: Buffer }>;
  cameraStream?(entityId: string, signal: AbortSignal): Promise<{ contentType: string; stream: NodeJS.ReadableStream }>;
  energyPrefs(): Promise<HaEnergyPrefs>;
  /** Opens the connection (if there is data). */
  start(): void;
  /** Closes and reopens with the saved connection (after changing it in Settings). */
  restart(): void;
  stop(): void;
}

export const emptySnapshot = (): HaSnapshot => ({ states: {}, areas: [], floors: [], devices: [], entities: [], config: { version: '', locationName: '' } });
