import { t } from '../i18n/index.js';
import { jobLabel, reasonLabel } from './cleanuparr-watch.js';
import type {
  DownloadItem,
  CalendarItem,
  MediaItem,
  SeerrDiscoverItem,
  CleanuparrNotice,
} from '@vigiarr/shared';

function demoPoster(title: string, subtitle: string, c1: string, c2: string, glow: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient><radialGradient id="g" cx="50%" cy="38%" r="55%"><stop offset="0%" stop-color="${glow}" stop-opacity=".55"/><stop offset="100%" stop-color="${glow}" stop-opacity="0"/></radialGradient></defs><rect width="400" height="600" fill="url(#bg)"/><rect width="400" height="600" fill="url(#g)"/><circle cx="200" cy="225" r="118" fill="none" stroke="${glow}" stroke-opacity=".28" stroke-width="2"/><circle cx="200" cy="225" r="76" fill="${glow}" fill-opacity=".12"/><path d="M0 440 Q200 385 400 440 L400 600 L0 600 Z" fill="#09090d" fill-opacity=".55"/><text x="200" y="492" text-anchor="middle" fill="#ffffff" font-family="system-ui,-apple-system,sans-serif" font-size="30" font-weight="800" letter-spacing="1">${esc(title)}</text><text x="200" y="528" text-anchor="middle" fill="${glow}" font-family="system-ui,-apple-system,sans-serif" font-size="15" font-weight="600" letter-spacing="3">${esc(subtitle)}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const POSTER_DUNE = demoPoster('DUNE: PART II', '2024 · SCI-FI', '#3b1f0b', '#120b08', '#f59e0b');
const POSTER_SEVERANCE = demoPoster('SEVERANCE', 'SERIES · THRILLER', '#0a2538', '#09111a', '#38bdf8');
const POSTER_DEADPOOL = demoPoster('DEADPOOL', '2024 · ACTION', '#4c0d14', '#14080a', '#f43f5e');
const POSTER_SHOGUN = demoPoster('SHŌGUN', 'SERIES · DRAMA', '#3b1616', '#140b0e', '#fb923c');
const POSTER_ALIEN = demoPoster('ALIEN', 'ROMULUS · 2024', '#0b2b22', '#070f0d', '#34d399');
const POSTER_ARCANE = demoPoster('ARCANE', 'SERIES · ANIMATION', '#2b124c', '#0d0919', '#c084fc');
const POSTER_GLADIATOR = demoPoster('GLADIATOR II', '2024 · EPIC', '#3d2410', '#120d0a', '#fbbf24');
const POSTER_NOIR = demoPoster('CINEMA', '4K UHD · HDR', '#1e1b4b', '#090914', '#818cf8');

export function createInitialMockDownloads(): DownloadItem[] {
  return [
    {
      id: 'dl-item-1',
      title: 'Gladiator II (2024) • 2160p UHD HDR Atmos',
      client: 'radarr',
      progress: 74,
      speedBytesPerSec: 36175872, // 34.5 MB/s
      etaSeconds: 190, // 3m 10s
      status: 'downloading',
      priority: 'high',
      protocol: 'torrent',
      sizeFormatted: '48.2 GB',
    },
    {
      id: 'dl-item-2',
      title: 'The Penguin • S01E06 "Gold Summit"',
      client: 'sonarr',
      progress: 42,
      speedBytesPerSec: 19084083, // 18.2 MB/s
      etaSeconds: 160, // 2m 40s
      status: 'downloading',
      priority: 'normal',
      protocol: 'torrent',
      sizeFormatted: '8.4 GB',
    },
    {
      id: 'dl-item-3',
      title: 'Dune: Part Two (2024) • IMAX Edition Remux',
      client: 'radarr',
      progress: 89,
      speedBytesPerSec: 22439526, // 21.4 MB/s
      etaSeconds: 312, // 5m 12s
      status: 'downloading',
      priority: 'high',
      protocol: 'torrent',
      sizeFormatted: '54.2 GB',
    },
    {
      id: 'dl-item-4',
      title: 'Oppenheimer (2023) • Remux 2160p DoVi HDR',
      client: 'radarr',
      progress: 100,
      speedBytesPerSec: 4194304, // 4.0 MB/s seeding upload
      etaSeconds: 0,
      status: 'seeding',
      priority: 'normal',
      protocol: 'torrent',
      sizeFormatted: '68.4 GB',
    },
  ];
}

export function createInitialMockCalendar(): CalendarItem[] {
  return [
    {
      id: 'cal-1',
      title: 'The Penguin',
      episodeInfo: 'S01E06 • Gold Summit',
      airDate: '2026-10-14',
      dayLabel: t('media.date.today', { day: 14, month: t('media.date.month.9') }),
      isToday: true,
      thumb: POSTER_NOIR,
      client: 'sonarr',
      inLibrary: true,
    },
    {
      id: 'cal-2',
      title: 'Severance',
      episodeInfo: 'S02E04 • The Aftermath',
      airDate: '2026-10-18',
      dayLabel: t('media.date.weekday', { weekday: t('media.date.weekday.5'), day: 18, month: t('media.date.month.9') }),
      thumb: POSTER_SEVERANCE,
      client: 'sonarr',
      inLibrary: true,
    },
    {
      id: 'cal-3',
      title: 'Dune: Prophecy',
      episodeInfo: 'S01E01 • Premiere',
      airDate: '2026-10-20',
      dayLabel: t('media.date.weekday', { weekday: t('media.date.weekday.0'), day: 20, month: t('media.date.month.9') }),
      thumb: POSTER_DUNE,
      client: 'sonarr',
      inLibrary: false,
    },
  ];
}

export function createInitialMockRecentlyAdded(): MediaItem[] {
  const now = Date.now();
  return [
    {
      id: 'rec-1',
      title: 'Dune: Parte Dos',
      year: 2024,
      type: 'movie',
      poster: POSTER_DUNE,
      rating: 8.6,
      isWatched: false,
      specs: {
        resolution: '2160p 4K UHD Remux',
        codec: 'HEVC HDR10',
        audio: 'Dolby Atmos 7.1',
        size: '54.2 GB',
      },
      trailerKey: 'Way9Dexny3w',
      overview: 'Paul Atreides se une a Chani y a los Fremen mientras busca venganza contra los conspiradores que destruyeron a su familia.',
      addedAt: new Date(now - 2 * 3600 * 1000).toISOString(),
      addedLabel: t('media.added.hours', { n: 2 }),
      webUrl: 'http://localhost:8096/web/index.html#!/details?id=rec-1',
      streamUrl: '/api/media/stream/rec-1',
      mediaSource: 'jellyfin',
    },
    {
      id: 'rec-2',
      title: 'Severance',
      year: 2024,
      type: 'tv',
      poster: POSTER_SEVERANCE,
      rating: 8.7,
      episodesCount: 3,
      isWatched: true,
      specs: {
        resolution: '2160p 4K UHD',
        codec: 'Dolby Vision / HDR',
        audio: 'Dolby Atmos',
        size: '12.8 GB',
      },
      trailerKey: 'xEQP4VVuyrY',
      overview: 'Mark lidera un equipo de oficinistas cuyos recuerdos han sido separados quirúrgicamente entre su vida laboral y personal.',
      addedAt: new Date(now - 6 * 3600 * 1000).toISOString(),
      addedLabel: t('media.added.hours', { n: 6 }),
      webUrl: 'http://localhost:8096/web/index.html#!/details?id=rec-2',
      streamUrl: '/api/media/stream/rec-2',
      mediaSource: 'jellyfin',
    },
    {
      id: 'rec-3',
      title: 'Deadpool y Lobezno',
      year: 2024,
      type: 'movie',
      poster: POSTER_DEADPOOL,
      rating: 7.8,
      isWatched: false,
      specs: {
        resolution: '2160p 4K UHD IMAX',
        codec: 'HEVC',
        audio: 'Dolby Atmos / Castellano',
        size: '48.1 GB',
      },
      trailerKey: '73_1biulkYk',
      overview: 'Un apático Wade Wilson se esfuerza en la vida civil hasta que una amenaza existencial requiere que reclute a Wolverine.',
      addedAt: new Date(now - 26 * 3600 * 1000).toISOString(),
      addedLabel: t('media.added.yesterday'),
      webUrl: 'http://localhost:8096/web/index.html#!/details?id=rec-3',
      streamUrl: '/api/media/stream/rec-3',
      mediaSource: 'jellyfin',
    },
    {
      id: 'rec-4',
      title: 'Shōgun',
      year: 2024,
      type: 'tv',
      poster: POSTER_SHOGUN,
      rating: 8.9,
      episodesCount: 10,
      isWatched: false,
      specs: {
        resolution: '2160p 4K UHD HDR',
        codec: 'HEVC',
        audio: 'E-AC-3 5.1 Atmos',
        size: '34.6 GB',
      },
      trailerKey: 'yKf9aF9CEhQ',
      overview: 'En el Japón del año 1600, Lord Yoshii Toranaga lucha por su vida cuando sus enemigos en el Consejo de Regentes se unen contra él.',
      addedAt: new Date(now - 72 * 3600 * 1000).toISOString(),
      addedLabel: t('media.added.days', { n: 3 }),
      webUrl: 'http://localhost:8096/web/index.html#!/details?id=rec-4',
      streamUrl: '/api/media/stream/rec-4',
      mediaSource: 'jellyfin',
    },
    {
      id: 'rec-5',
      title: 'Alien: Romulus',
      year: 2024,
      type: 'movie',
      poster: POSTER_ALIEN,
      rating: 7.3,
      isWatched: true,
      specs: {
        resolution: '2160p 4K UHD',
        codec: 'HDR10+',
        audio: 'Dolby Atmos',
        size: '42.3 GB',
      },
      trailerKey: 'x0XDEhP4MQs',
      overview: 'Mientras rebuscan en una estación espacial abandonada, un grupo de jóvenes colonizadores se encuentra cara a cara con la forma de vida más aterradora.',
      addedAt: new Date(now - 120 * 3600 * 1000).toISOString(),
      addedLabel: t('media.added.days', { n: 5 }),
      webUrl: 'http://localhost:8096/web/index.html#!/details?id=rec-5',
      streamUrl: '/api/media/stream/rec-5',
      mediaSource: 'jellyfin',
    },
    {
      id: 'rec-6',
      title: 'Arcane',
      year: 2024,
      type: 'tv',
      poster: POSTER_ARCANE,
      rating: 9.0,
      episodesCount: 9,
      isWatched: false,
      specs: {
        resolution: '2160p 4K UHD',
        codec: 'HDR',
        audio: 'Dolby Atmos 5.1',
        size: '28.5 GB',
      },
      trailerKey: 'fXmAurh012s',
      overview: 'En medio del conflicto entre las ciudades gemelas de Piltover y Zaun, dos hermanas luchan en bandos opuestos de una guerra tecnológica.',
      addedAt: new Date(now - 168 * 3600 * 1000).toISOString(),
      addedLabel: t('media.added.weeks', { n: 1 }),
      webUrl: 'http://localhost:8096/web/index.html#!/details?id=rec-6',
      streamUrl: '/api/media/stream/rec-6',
      mediaSource: 'jellyfin',
    },
  ];
}

export function createInitialMockTrending(): SeerrDiscoverItem[] {
  return [
    {
      id: 'tr-1',
      tmdbId: 558449,
      title: 'Gladiator II',
      year: 2024,
      type: 'movie',
      poster: POSTER_GLADIATOR,
      rating: 7.9,
      status: 'requested',
      trailerKey: '4rgYUipGJNo',
      overview: 'Años después de presenciar la muerte del admirado héroe Máximo a manos de su tío, Lucio debe entrar en el Coliseo.',
    },
    {
      id: 'tr-2',
      tmdbId: 933260,
      title: 'La sustancia',
      year: 2024,
      type: 'movie',
      poster: POSTER_NOIR,
      rating: 8.1,
      status: 'not_requested',
      trailerKey: 'LNlrGhPNO4o',
      overview: 'Una celebridad en declive decide usar una droga del mercado negro, una sustancia que replica células para crear una versión más joven de sí misma.',
    },
    {
      id: 'tr-3',
      tmdbId: 138502,
      title: 'Agatha, ¿quién si no?',
      year: 2024,
      type: 'tv',
      poster: POSTER_ARCANE,
      rating: 7.4,
      status: 'not_requested',
      trailerKey: 'Rnn_4Y7A4Gg',
      overview: 'Una sospechosa bruja gótica libera a la infame Agatha Harkness de un hechizo mientras ella se encuentra sin poderes.',
    },
    {
      id: 'tr-4',
      tmdbId: 124879,
      title: 'El Pingüino',
      year: 2024,
      type: 'tv',
      poster: POSTER_ARCANE,
      rating: 8.8,
      status: 'available',
      trailerKey: '4rgYUipGJNo',
      overview: 'Tras la muerte de Carmine Falcone, Oswald Cobblepot intenta aprovechar el vacío de poder en el submundo de Gotham.',
    },
  ];
}

export function createInitialMockPopular(): SeerrDiscoverItem[] {
  return [
    {
      id: 'pop-1',
      tmdbId: 889737,
      title: 'Joker: Folie à Deux',
      year: 2024,
      type: 'movie',
      poster: POSTER_SHOGUN,
      rating: 5.6,
      status: 'not_requested',
      trailerKey: '_OKAwz2NiJs',
      overview: 'Arthur Fleck institucionalizado en Arkham esperando juicio por sus crímenes como Joker conoce al amor de su vida.',
    },
    {
      id: 'pop-2',
      tmdbId: 917496,
      title: 'Bitelchús Bitelchús',
      year: 2024,
      type: 'movie',
      poster: POSTER_ARCANE,
      rating: 7.1,
      status: 'not_requested',
      trailerKey: 'As-vKW4ZboU',
      overview: 'Tras una tragedia familiar inesperada, tres generaciones de la familia Deetz regresan a Winter River.',
    },
    {
      id: 'pop-3',
      tmdbId: 1184918,
      title: 'Robot salvaje',
      year: 2024,
      type: 'movie',
      poster: POSTER_DUNE,
      rating: 8.5,
      status: 'not_requested',
      trailerKey: '67vbA5ZJb3s',
      overview: 'El viaje de una robot que naufraga en una isla deshabitada y debe aprender a adaptarse al duro entorno.',
    },
    {
      id: 'pop-4',
      tmdbId: 97546,
      title: 'Slow Horses',
      year: 2024,
      type: 'tv',
      poster: POSTER_ALIEN,
      rating: 8.2,
      status: 'available',
      trailerKey: 'O9_t5WnEvpA',
      overview: 'Un equipo disfuncional de agentes del MI5 son enviados a la división Slough House debido a errores que arruinaron sus carreras.',
    },
  ];
}

export function createInitialMockUpcomingMovies(): SeerrDiscoverItem[] {
  return [
    {
      id: 'upm-1',
      tmdbId: 426063,
      title: 'Nosferatu',
      year: 2024,
      type: 'movie',
      poster: POSTER_NOIR,
      rating: 8.0,
      status: 'not_requested',
      trailerKey: 'nulvWqYUM8k',
      overview: 'Una historia gótica de obsesión entre una joven embrujada en la Alemania del siglo XIX y el antiguo vampiro de Transilvania.',
    },
    {
      id: 'upm-2',
      tmdbId: 1241982,
      title: 'Vaiana 2',
      year: 2024,
      type: 'movie',
      poster: POSTER_DUNE,
      rating: 7.2,
      status: 'not_requested',
      trailerKey: 'hDZ7y8RP5HE',
      overview: 'Tras recibir una llamada inesperada de sus antepasados, Vaiana emprende un viaje hacia los mares lejanos de Oceanía.',
    },
    {
      id: 'upm-3',
      tmdbId: 402431,
      title: 'Wicked',
      year: 2024,
      type: 'movie',
      poster: POSTER_SHOGUN,
      rating: 7.6,
      status: 'not_requested',
      trailerKey: '6COmYeLsz4c',
      overview: 'La historia de cómo una mujer de piel verde se convierte en la Malvada Bruja del Oeste.',
    },
  ];
}

export function createInitialMockUpcomingSeries(): SeerrDiscoverItem[] {
  return [
    {
      id: 'ups-1',
      tmdbId: 93405,
      title: 'Dune: La Profecía',
      year: 2024,
      type: 'tv',
      poster: POSTER_DUNE,
      rating: 8.3,
      status: 'requested',
      trailerKey: 'Way9Dexny3w',
      overview: 'Ambientada 10.000 años antes de Paul Atreides, sigue a dos hermanas Harkonnen mientras combaten fuerzas que amenazan el futuro.',
    },
    {
      id: 'ups-2',
      tmdbId: 66732,
      title: 'Stranger Things (Temporada 5)',
      year: 2025,
      type: 'tv',
      poster: POSTER_ARCANE,
      rating: 8.6,
      status: 'not_requested',
      trailerKey: 'b9EkMc79ZSU',
      overview: 'La batalla final por Hawkins y la destrucción definitiva del Upside Down.',
    },
    {
      id: 'ups-3',
      tmdbId: 93405,
      title: 'El Juego del Calamar (T2)',
      year: 2024,
      type: 'tv',
      poster: POSTER_ARCANE,
      rating: 8.1,
      status: 'not_requested',
      trailerKey: 'lQBmZkPr0k8',
      overview: 'Tres años después de ganar el juego, Gi-hun abandona sus planes de ir a EE.UU. y regresa con un nuevo propósito.',
    },
  ];
}

/** Sample Cleanuparr for the demo (no connected services): shaped like /api/v2/stats, all healthy. */
export function createInitialMockCleanuparr(): CleanuparrNotice {
  const job = (id: string, label: string, total: number, ago: number | null, ahead: number | null) => ({
    id, label, total, completed: total, failed: 0,
    lastRunAt: ago === null ? null : new Date(Date.now() - ago * 60_000).toISOString(),
    nextRunAt: ahead === null ? null : new Date(Date.now() + ahead * 60_000).toISOString(),
  });
  const now = new Date().toISOString();
  return {
    orphanCount: 0,
    lastMessage: t('media.cleanuparr.summaryHours', { bits: `${t('media.cleanuparr.summary.removed', { n: 7 })}, ${t('media.cleanuparr.summary.cleaned', { n: 3 })}`, hours: 168 }),
    lastRunAt: Date.now() - 2 * 60_000,
    live: true,
    timeframeHours: 168,
    removals: { total: 7, items: [{ key: 'AtLeastOneFileBlocked', label: reasonLabel('AtLeastOneFileBlocked', true), count: 7 }] },
    cleaned: { total: 3, items: [{ key: 'MaxSeedTimeReached', label: reasonLabel('MaxSeedTimeReached', true), count: 3 }] },
    strikes: { total: 0, items: [], recovered: 0 },
    jobs: [
      job('QueueCleaner', jobLabel('QueueCleaner'), 2016, 2, 3),
      job('MalwareBlocker', jobLabel('MalwareBlocker'), 2016, 2, 3),
      job('DownloadCleaner', jobLabel('DownloadCleaner'), 168, 37, 23),
      job('Seeker', jobLabel('Seeker'), 1008, 7, 3),
    ],
    health: [
      { id: 'demo-transmission', name: 'Transmission', type: 'Transmission', kind: 'download', isHealthy: true, errorMessage: null, lastChecked: now },
      { id: 'demo-sonarr', name: 'sonarr', type: 'Sonarr', kind: 'arr', isHealthy: true, errorMessage: null, lastChecked: now },
      { id: 'demo-radarr', name: 'Radarr', type: 'Radarr', kind: 'arr', isHealthy: true, errorMessage: null, lastChecked: now },
    ],
  };
}
