import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { OmniSearch } from '../src/media/components/OmniSearch.js';
import { MediaDetailModal } from '../src/media/components/MediaDetailModal.js';
import { SeerrDiscoverModal } from '../src/media/components/SeerrDiscoverModal.js';
import { CleanuparrModal } from '../src/media/components/CleanuparrModal.js';
import type { MediaItem, SeerrDiscoverItem } from '@vigiarr/shared';

describe('OmniSearch and Modals', () => {
  it('renders search trigger and opens centered popup input without the scope badge', () => {
    render(
      <OmniSearch
        onPlay={() => {}}
        onRequest={() => {}}
        onSelectItem={() => {}}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Search movies and series/i }));
    expect(screen.getByPlaceholderText(/Search movies and series/i)).toBeDefined();
    expect(screen.queryByText('Library + Seerr')).toBeNull();
  });

  it('renders MediaDetailModal with trailer and technical pills', () => {
    const item: MediaItem = {
      id: 'm1',
      title: 'Gladiator II',
      year: 2024,
      type: 'movie',
      poster: 'https://example.com/poster.jpg',
      rating: 7.9,
      isWatched: false,
      trailerKey: '4rgYUipGJNo',
      specs: {
        resolution: '2160p 4K UHD Remux',
        codec: 'HEVC HDR10',
        audio: 'Dolby Atmos 7.1',
        size: '54.2 GB',
      },
    };

    const onPlay = vi.fn();
    const onToggleWatched = vi.fn();
    const onDelete = vi.fn();
    const onClose = vi.fn();

    render(
      <MediaDetailModal
        item={item}
        onPlay={onPlay}
        onToggleWatched={onToggleWatched}
        onDelete={onDelete}
        onClose={onClose}
      />
    );

    expect(screen.getByText('Gladiator II')).toBeDefined();
    expect(screen.getByText('2160p 4K UHD Remux')).toBeDefined();
    expect(screen.getByText('HEVC HDR10')).toBeDefined();
    expect(screen.getByText('Dolby Atmos 7.1')).toBeDefined();

    const playBtn = screen.getByText('Play');
    fireEvent.click(playBtn);
    expect(onPlay).toHaveBeenCalledWith(item);

    const watchedBtn = screen.getByText(/Mark as watched/i);
    fireEvent.click(watchedBtn);
    expect(onToggleWatched).toHaveBeenCalledWith(item.id);
  });

  it('renders MediaDetailModal with Radarr and Seerr links', () => {
    const item: MediaItem = {
      id: 'm1',
      title: 'Gladiator II',
      year: 2024,
      type: 'movie',
      poster: 'https://example.com/poster.jpg',
      rating: 7.9,
      isWatched: false,
      tmdbId: 558449,
      radarrUrl: 'http://10.0.0.20:7878/movie/1236045',
      seerrUrl: 'http://servidor.home.arpa:5055/movie/558449',
    };

    render(
      <MediaDetailModal
        item={item}
        onPlay={() => {}}
        onToggleWatched={() => {}}
        onDelete={() => {}}
        onClose={() => {}}
      />
    );

    const radarrLink = screen.getByRole('link', { name: /Radarr/i });
    expect(radarrLink.getAttribute('href')).toBe('http://10.0.0.20:7878/movie/1236045');

    const seerrLink = screen.getByRole('link', { name: /Seerr/i });
    expect(seerrLink.getAttribute('href')).toBe('http://servidor.home.arpa:5055/movie/558449');
  });

  it('renders SeerrDiscoverModal with request button under trailer', () => {
    const item: SeerrDiscoverItem = {
      id: 's1',
      tmdbId: 558449,
      title: 'Gladiator II',
      year: 2024,
      type: 'movie',
      poster: 'https://example.com/poster.jpg',
      overview: 'Lucio entra al Coliseo.',
      status: 'not_requested',
      trailerKey: '4rgYUipGJNo',
    };

    const onRequest = vi.fn();
    const onClose = vi.fn();

    render(
      <SeerrDiscoverModal
        item={item}
        onRequest={onRequest}
        onClose={onClose}
        seerrBaseUrl="http://servidor.home.arpa:5055"
      />
    );

    expect(screen.getByText('Gladiator II')).toBeDefined();
    expect(screen.getByText('Lucio entra al Coliseo.')).toBeDefined();

    const seerrLink = screen.getByRole('link', { name: /Seerr/i });
    expect(seerrLink.getAttribute('href')).toBe('http://servidor.home.arpa:5055/movie/558449');

    const reqBtn = screen.getByText('Request content');
    fireEvent.click(reqBtn);
    expect(onRequest).toHaveBeenCalledWith(item);
    expect(screen.getByText('Requested')).toBeDefined();
  });

  it('renders SeerrDiscoverModal with cancel request button when requested', () => {
    const item: SeerrDiscoverItem = {
      id: 's2',
      tmdbId: 558449,
      title: 'Gladiator II',
      year: 2024,
      type: 'movie',
      poster: 'https://example.com/poster.jpg',
      overview: 'Lucio entra al Coliseo.',
      status: 'requested',
    };

    const onRequest = vi.fn();
    const onCancelRequest = vi.fn();
    const onClose = vi.fn();

    render(
      <SeerrDiscoverModal
        item={item}
        onRequest={onRequest}
        onCancelRequest={onCancelRequest}
        onClose={onClose}
      />
    );

    expect(screen.getByText('Requested')).toBeDefined();
    const cancelBtn = screen.getByText('Delete request');
    fireEvent.click(cancelBtn);

    // Verify popup appears
    expect(screen.getByText('Delete request?')).toBeDefined();
    const confirmBtn = screen.getByText('Yes, delete request');
    fireEvent.click(confirmBtn);
    expect(onCancelRequest).toHaveBeenCalledWith(item);
    expect(onClose).toHaveBeenCalled();
  });

  it('CleanuparrModal shows the real data (counters with their reason, jobs and health) and no longer has a clean-up button', () => {
    const onClose = vi.fn();
    render(
      <CleanuparrModal
        notice={{
          orphanCount: 0,
          lastMessage: '7 eliminadas',
          live: true,
          timeframeHours: 168,
          removals: { total: 7, items: [{ key: 'AtLeastOneFileBlocked', label: 'contiene archivos bloqueados', count: 7 }] },
          cleaned: { total: 3, items: [{ key: 'MaxSeedTimeReached', label: 'alcanzó el tiempo máximo de siembra', count: 3 }] },
          strikes: { total: 0, items: [], recovered: 0 },
          jobs: [{ id: 'QueueCleaner', label: 'limpiador de cola', total: 2016, completed: 2014, failed: 2, lastRunAt: '2026-10-19T18:35:00+00:00', nextRunAt: '2026-10-19T18:40:00+00:00' }],
          health: [
            { id: 'a', name: 'Transmission', type: 'Transmission', kind: 'download', isHealthy: true },
            { id: 'b', name: 'Radarr', type: 'Radarr', kind: 'arr', isHealthy: false, errorMessage: 'connection refused' },
          ],
        }}
        onClose={onClose}
      />,
    );
    expect(screen.getByText('Cleanuparr: Log and Notices')).toBeDefined();
    expect(screen.getByText(/Last 168 h/)).toBeDefined();
    expect(screen.getByText('7 contiene archivos bloqueados')).toBeDefined();
    expect(screen.getByText('3 alcanzó el tiempo máximo de siembra')).toBeDefined();
    expect(screen.getByText('limpiador de cola')).toBeDefined();
    expect(screen.getByText(/2 failed/)).toBeDefined();
    expect(screen.getByText('1 not responding')).toBeDefined();
    expect(screen.getByText('connection refused')).toBeDefined();
    expect(screen.queryByText(/Limpiar/)).toBeNull();
    fireEvent.click(screen.getByText('Close'));
    expect(onClose).toHaveBeenCalled();
  });

  it('CleanuparrModal without a reading explains why (no key, down…)', () => {
    render(<CleanuparrModal notice={{ orphanCount: 0, lastMessage: 'x', live: false, error: 'Falta la clave de API de Cleanuparr (Ajustes › Conexiones).' }} onClose={() => {}} />);
    expect(screen.getByRole('alert').textContent).toContain('Falta la clave de API');
  });

  it('Escape closes MediaDetailModal, SeerrDiscoverModal and CleanuparrModal', () => {
    const onCloseDetail = vi.fn();
    const { unmount: u1 } = render(
      <MediaDetailModal
        item={{ id: 'm1', title: 'Test Movie', year: 2024, type: 'movie', poster: '', rating: 7, isWatched: false, trailerKey: 'abc' }}
        onPlay={() => {}}
        onToggleWatched={() => {}}
        onDelete={() => {}}
        onClose={onCloseDetail}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Test Movie' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseDetail).toHaveBeenCalledTimes(1);
    u1();

    const onCloseSeerr = vi.fn();
    const { unmount: u2 } = render(
      <SeerrDiscoverModal
        item={{ id: 's1', tmdbId: 1, title: 'Discover Movie', year: 2024, type: 'movie', poster: '', overview: '', status: 'not_requested', trailerKey: 'abc' }}
        onRequest={() => {}}
        onClose={onCloseSeerr}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Discover Movie' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseSeerr).toHaveBeenCalledTimes(1);
    u2();

    const onCloseCleanup = vi.fn();
    render(<CleanuparrModal notice={{ orphanCount: 0, lastMessage: 'ok', live: false }} onClose={onCloseCleanup} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCloseCleanup).toHaveBeenCalledTimes(1);
  });
});
