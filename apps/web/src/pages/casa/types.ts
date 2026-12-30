/** What the Home API returns (see apps/server/src/casa/catalog.ts). */
export type Kind = 'light' | 'blind' | 'garage' | 'climate' | 'media' | 'appliance' | 'camera' | 'sensor' | 'scene' | 'weather' | 'person';
export type HaStatus = 'connected' | 'connecting' | 'down' | 'unset';
/** Floor id: the Home Assistant floor_id. */
export type FloorId = string;

export interface Device {
  id: string;
  name: string;
  kind: Kind;
  zone: string | null;
  available: boolean;
  state: string;
  caps: { brightness?: boolean; color?: boolean; position?: boolean; hvacModes?: string[]; minTemp?: number; maxTemp?: number; step?: number; fanModes?: string[]; swingModes?: string[]; presetModes?: string[] };
  attrs: { brightnessPct?: number; position?: number; current?: number | null; target?: number | null; hvacAction?: string; volume?: number; motionSensor?: string; motion?: boolean; motionKind?: 'person' | 'vehicle' | 'line' | 'intrusion' | 'tamper' | 'motion'; recording?: boolean; battery?: number; fan?: string; swing?: string; deviceClass?: string; icon?: string; ptz?: boolean; source?: 'onvif' | 'ha'; outdoor?: boolean };
  isNew: boolean;
}
export interface Zone { id: string; name: string; floor: FloorId; icon: string; temp: number | null; devices: string[] }
export interface QuickAction { id: string; kind: 'lights-off' | 'garage' | 'scene' | 'toggle'; label: string; icon: string; entityId?: string; sub: string; on?: boolean }
export interface CasaState {
  status: HaStatus;
  floors: { id: FloorId; name: string; outdoor: boolean; zones: Zone[] }[];
  devices: Record<string, Device>;
  people: { id: string; name: string; home: boolean | null }[];
  weather: {
    provider?: 'ha' | 'open-meteo';
    temp: number | null;
    feels: number | null;
    condition: string;
    humidity: number | null;
    wind: number | null;
    pressure?: number | null;
    visibility?: number | null;
    uvIndex?: number | null;
    name?: string | null;
    sunrise?: string | null;
    sunset?: string | null;
    hourly?: Array<{ time: string; temp: number; condition: string; precipProb: number | null }>;
    daily?: Array<{ date: string; min: number; max: number; condition: string; precipProb: number | null }>;
  } | null;
  quick: QuickAction[];
}

export interface Flows { pvToInv: number; batToInv: number; invToBat: number; gridToInv: number; invToGrid: number; invToHome: number; invToEv: number }
export interface EnergyNow {
  pv1W: number | null; pv2W: number | null; pvW: number | null;
  batSoc: number | null; batW: number | null; gridW: number | null; loadW: number | null; evW: number | null;
  invW: number | null; estimated: true;
  flows: Flows;
  active: Record<keyof Flows, boolean>;
  consumers: { id: string; name: string; zone: string | null; w: number }[];
  restW: number | null;
  at: number;
}
export interface EnergyDay {
  price: number;
  sellPrice?: number;
  buyPriceDynamic?: boolean;
  production: number | null; pv1: number | null; pv2: number | null;
  consumption: number | null; bought: number | null; cost: number | null; netCost?: number | null; sold: number | null; surplusIncome?: number | null;
  saving: number | null; batteryIn: number | null; batteryOut: number | null;
  inverterKwh: number | null; selfSufficiency: number | null;
  origin: { loadKwh: number; sun: number; battery: number; grid: number } | null;
}
export interface EnergyWeek { days: { date: string; ts: number; pv1: number | null; pv2: number | null; load: number | null }[] }
export interface EnergyBattery { from: number; to: number; soc: [number, number | null][]; segments: { kind: 'charge' | 'discharge'; from: number; to: number; avgW: number }[] }
export interface EnergyTemps { from: number; to: number; series: { key: string; label: string; points: [number, number | null][]; now: number | null; max: number | null }[] }
export interface EvSession { from: number; to: number; kwh: number; solarPct: number; cost: number; saving: number }
export type EnergyEv = { configured: false } | { configured: true; range: 'month' | 'year'; sessions: EvSession[]; total: { kwh: number; cost: number; saving: number; solarPct: number } };
