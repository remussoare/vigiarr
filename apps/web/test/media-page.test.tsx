import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { MediaPage } from '../src/pages/MediaPage.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../src/media/useMedia.js', () => ({
  useMediaOverview: () => ({
    data: {
      downloads: [
        {
          id: 'dl-1',
          title: 'Gladiator II (2024)',
          client: 'radarr',
          progress: 74,
          speedBytesPerSec: 36000000,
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
          dayLabel: 'Today 14 Oct', isToday: true,
          thumb: '',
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
          poster: '',
          rating: 8.6,
        },
      ],
      trending: [
        {
          id: 'tr-1',
          tmdbId: 558449,
          title: 'Gladiator II',
          year: 2024,
          type: 'movie',
          poster: '',
          overview: 'Lucio entra al Coliseo',
          status: 'requested',
        },
      ],
      popular: [],
      upcomingMovies: [],
      upcomingSeries: [],
      cleanuparr: {
        orphanCount: 1,
        lastMessage: '1 huérfana',
      },
    },
    isLoading: false,
    error: null,
  }),
  useMediaQueueLive: () => ({
    downloads: [],
  }),
  useMediaMutations: () => ({
    pauseMutation: { mutate: vi.fn() },
    priorityMutation: { mutate: vi.fn() },
    cancelMutation: { mutate: vi.fn() },
    toggleAllMutation: { mutate: vi.fn() },
    requestMutation: { mutate: vi.fn() },
    watchedMutation: { mutate: vi.fn() },
    cleanOrphansMutation: { mutate: vi.fn() },
  }),
}));

describe('MediaPage', () => {
  it('renders multimedia page with top navigation pills and sections', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MediaPage />
      </QueryClientProvider>
    );

    expect(screen.getByRole('button', { name: 'Media' })).toBeDefined();
    expect(screen.getAllByText('Added')[0]).toBeDefined();
    expect(screen.getAllByText('Movies')[0]).toBeDefined();
    expect(screen.getAllByText('Series')[0]).toBeDefined();
  });

  it('scrolls to top when clicking the Multimedia button', () => {
    const scrollToMock = vi.fn();
    window.scrollTo = scrollToMock;

    const scrollIntoViewMock = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MediaPage />
      </QueryClientProvider>
    );

    const multimediaButton = screen.getByRole('button', { name: 'Media' });
    multimediaButton.click();

    expect(scrollToMock).toHaveBeenCalledWith(
      expect.objectContaining({ top: 0, behavior: 'smooth' })
    );
  });
});

