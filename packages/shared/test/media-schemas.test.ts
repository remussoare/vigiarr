import { describe, it, expect } from 'vitest';
import {
  DownloadItemSchema,
  CalendarItemSchema,
  MediaItemSchema,
  SeerrDiscoverItemSchema,
  CleanuparrNoticeSchema,
  MediaOverviewResponseSchema,
  MediaSearchResponseSchema,
} from '../src/schemas.js';

describe('Media schemas', () => {
  it('validates a valid download item', () => {
    const valid = {
      id: 'dl-1',
      title: 'Gladiator II (2024)',
      client: 'radarr',
      progress: 74,
      speedBytesPerSec: 36175872,
      etaSeconds: 190,
      status: 'downloading',
      priority: 'high',
    };
    expect(DownloadItemSchema.safeParse(valid).success).toBe(true);
  });

  it('validates a full MediaOverviewResponse', () => {
    const valid = {
      downloads: [
        {
          id: 'dl-1',
          title: 'Gladiator II (2024)',
          client: 'radarr',
          progress: 74,
          speedBytesPerSec: 36175872,
          etaSeconds: 190,
          status: 'downloading',
          priority: 'high',
        },
      ],
      calendar: [
        {
          id: 'cal-1',
          title: 'The Penguin',
          episodeInfo: 'S01E06',
          airDate: '2026-10-14',
          dayLabel: 'Hoy 14 Oct',
          thumb: 'https://example.com/thumb.jpg',
          client: 'sonarr',
          inLibrary: true,
        },
      ],
      recentlyAdded: [
        {
          id: 'rec-1',
          title: 'Dune: Parte Dos',
          year: 2024,
          type: 'movie',
          poster: 'https://example.com/poster.jpg',
          rating: 8.6,
          isWatched: false,
          specs: {
            resolution: '2160p 4K UHD Remux',
            codec: 'HEVC HDR10',
            audio: 'Dolby Atmos 7.1',
            size: '54.2 GB',
          },
          trailerKey: 'Way9Dexny3w',
        },
      ],
      trending: [],
      popular: [],
      upcomingMovies: [],
      upcomingSeries: [],
      cleanuparr: {
        orphanCount: 1,
        lastMessage: '1 huérfana detectada',
      },
    };
    expect(MediaOverviewResponseSchema.safeParse(valid).success).toBe(true);
  });
});
