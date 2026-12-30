import type { Language, ThemeId, AiProvider, ActivityCategory, WolDevice } from '@vigiarr/shared';
import type { Db } from '../db/index.js';
import { settings } from '../db/schema.js';

export interface Settings {
  /** Language of the whole panel and of the texts the server generates (notifications, alerts, AI). See server/src/i18n. */
  language: Language;
  mediaServer: 'jellyfin' | 'plex';
  defaultTheme: ThemeId;
  /** IP or name of the server at home, for the "Open" links. Empty = the host the panel was opened with. */
  serverLanHost: string;
  /** How the side menu opens the first time (each user changes it afterwards). */
  defaultMenu: 'abierto' | 'plegado';
  /** Containers view each user starts with the first time. */
  defaultContainersView: 'baldosas' | 'tarjetas' | 'filas';
  /** Disk maintenance schedule (see server/maintenance/scheduler.ts). */
  maintenance?: Partial<import('../server/maintenance/scheduler.js').MaintenanceSchedule>;
  /** Default polling interval in minutes for Git Deploy "Watch / Development" mode (1..60, default 2). */
  deployWatchMinutes?: number;
  /** Default polling interval in hours for Git Deploy "Automatic" mode (1..168, default 6). */
  deployAutoHours?: number;
  /** Whether the YouTube trailer in the detail/request modal should autoplay */
  autoPlayTrailers?: boolean;
  /** Preferred language to search for trailers (avoids country blocking on YouTube) */
  trailerLanguage?: 'es' | 'en' | 'all';
  /** Preferred video search provider */
  trailerProvider?: 'auto' | 'youtube' | 'seerr';
  /** Keywords and genres excluded in Discover (comma-separated) */
  discoverExcludedKeywords?: string;
  /** Hide the calendar section in media */
  hideCalendar?: boolean;
  /** Hide the active downloads section in media */
  hideDownloads?: boolean;
  /** Show broadcasts from the past days in the calendar */
  calendarShowPastDays?: boolean;
  /** Number of past days to show in the calendar (7 by default) */
  calendarPastDays?: number;
  /** Quick access items on Home (up to 4): 'lights-off', 'garage' o 'scene:<entity_id>'. */
  casaQuick?: string[];
  /** Home Assistant floors (floor_id) that are outdoors: camera filter and outside temperature. */
  casaOutdoor?: string[];
  /** Home Assistant energy sensors (see casa/energy.ts); whatever is missing is detected automatically. */
  casaEnergy?: Partial<Record<string, string>>;
  /** Price per kWh in €; without it, Home Assistant's is used (or 0.40). */
  kwhPrice?: number;
  /** Fixed surplus export compensation price per kWh in € (optional). */
  kwhSellPrice?: number;
  /** Home Assistant sensor entity_id providing dynamic hourly buy price (e.g. PVPC €/kWh). */
  priceBuyEntity?: string;
  /** Home Assistant sensor entity_id providing dynamic surplus export price (€/kWh). */
  priceSellEntity?: string;
  /** Rooms view on Home ('tarjetas', 'tarjetas-2', 'baldosas' or 'baldosas-v3'). */
  casaRoomsView?: 'tarjetas' | 'tarjetas-2' | 'baldosas' | 'baldosas-v3';
  /** Max tiles per row when using tile room views (2, 3 or 4; default 3). */
  casaRoomsCols?: number;
  /** Keep all room tiles the same width across floors instead of stretching floors with fewer rooms. */
  casaRoomsUniformSize?: boolean;
  /** Custom title displayed in the Home header (empty = default "Hello, <username>"). */
  casaHomeTitle?: string;
  /** Weather provider ('ha' = Home Assistant entity, 'open-meteo' = free Open-Meteo forecast). */
  weatherProvider?: 'ha' | 'open-meteo';
  /** Selected location when using Open-Meteo. */
  weatherLocation?: { name: string; lat: number; lon: number; country?: string; admin1?: string } | null;
  /** Header & top pills arrangement on Home ('actual', 'estado' or 'sistema-arriba'). */
  casaHeaderLayout?: 'actual' | 'estado' | 'sistema-arriba';
  /** Show a vertical server and containers summary block on Home. */
  casaShowServerSummary?: boolean;
  /** Layout of Server and Containers summary on Home ('lateral', 'horizontal' or 'oculto'). */
  casaServerSummaryView?: 'lateral' | 'horizontal' | 'oculto';
  /** Layout of recent movies and series on Home ('horizontal', 'vertical', 'debajo-camaras' or 'oculto'). */
  casaMediaView?: 'horizontal' | 'vertical' | 'debajo-camaras' | 'oculto';
  /** How many recent movies/series to show on Home (default 4). */
  casaMediaLimit?: number;
  /** How many cameras per page to show on Home (default 4). */
  casaCamerasLimit?: number;
  /** Preferred display order of cameras (shared by Home and Security). */
  casaCameraOrder?: string[];
  /** Stream cameras live (MJPEG) directly in the Home grid instead of 10s snapshots. */
  casaCameraLiveHome?: boolean;
  /** Mobile camera layout on Home: 'grid' (2 columns) or 'row' (single horizontal scrollable row). */
  casaCameraMobileLayout?: 'grid' | 'row';
  /** Days to keep local ONVIF detection events before pruning (1..90, default 7). */
  onvifEventsRetentionDays?: number;
  /** Max local ONVIF detection events to keep (20..2000, default 200). */
  onvifEventsMaxCount?: number;
  /** Record a 15-second MP4 clip via go2rtc on ONVIF detection (default true; false = JPEG photo only). */
  onvifEventsRecordClip?: boolean;
  /** Interval in minutes to search & clean Docker update/task leftovers (0 = disabled, default 60). */
  dockerSweepMinutes?: number;
  /** Interval in hours to auto-prune orphan anonymous Docker volumes & build cache (0 = disabled). */
  dockerPruneHours?: number;
  /** Active AI provider for rule generation ('auto', 'ollama', 'openai', 'claude', 'gemini', 'openrouter', 'offline'). */
  aiProvider?: AiProvider;
  /** Which Activity categories the family sees (the admin sees everything). */
  activityFamily?: ActivityCategory[];
  /** Preferred AI model (e.g. 'llama3.2', 'mistral', 'gpt-4o-mini'). Empty = automatic detection. */
  aiModel?: string;
  /** Provider aiModel was chosen for (it is not used with another provider). */
  aiModelFor?: string;
  /** Wake-on-LAN devices configured by the administrator. */
  wolDevices?: WolDevice[];
}
const DEFAULTS: Settings = {
  language: 'en',
  mediaServer: 'jellyfin',
  defaultTheme: 'grafito',
  serverLanHost: '',
  defaultMenu: 'abierto',
  defaultContainersView: 'filas',
  aiProvider: 'auto',
  aiModel: '',
  activityFamily: ['casa', 'multimedia'],
};

const SETTINGS_KEYS = new Set<string>([
  'language',
  'mediaServer',
  'defaultTheme',
  'serverLanHost',
  'defaultMenu',
  'defaultContainersView',
  'maintenance',
  'autoPlayTrailers',
  'trailerLanguage',
  'trailerProvider',
  'discoverExcludedKeywords',
  'hideCalendar',
  'hideDownloads',
  'calendarShowPastDays',
  'calendarPastDays',
  'casaQuick',
  'casaOutdoor',
  'casaEnergy',
  'kwhPrice',
  'kwhSellPrice',
  'priceBuyEntity',
  'priceSellEntity',
  'casaRoomsView',
  'casaRoomsCols',
  'casaRoomsUniformSize',
  'casaHomeTitle',
  'weatherProvider',
  'weatherLocation',
  'casaHeaderLayout',
  'casaShowServerSummary',
  'casaServerSummaryView',
  'casaMediaView',
  'casaMediaLimit',
  'casaCamerasLimit',
  'casaCameraOrder',
  'casaCameraLiveHome',
  'casaCameraMobileLayout',
  'onvifEventsRetentionDays',
  'onvifEventsMaxCount',
  'onvifEventsRecordClip',
  'aiProvider',
  'aiModel',
  'aiModelFor',
  'activityFamily',
  'deployWatchMinutes',
  'deployAutoHours',
  'dockerSweepMinutes',
  'dockerPruneHours',
  'wolDevices',
]);

export function getSettings(db: Db): Settings {
  const out: Settings = { ...DEFAULTS };
  for (const row of db.select().from(settings).all()) {
    if (SETTINGS_KEYS.has(row.key)) {
      (out as unknown as Record<string, unknown>)[row.key] = row.value;
    }
  }
  return out;
}

export function saveSettings(db: Db, patch: Partial<Settings>): Settings {
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    db.insert(settings).values({ key: k, value: v }).onConflictDoUpdate({ target: settings.key, set: { value: v } }).run();
  }
  return getSettings(db);
}
