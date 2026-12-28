import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { setTestLanguage } from './i18n-helpers';
import { MediaCard } from '../src/media/components/MediaCard.js';
import { MediaSection } from '../src/media/components/MediaSection.js';
import type { MediaItem } from '@vigiarr/shared';

describe('MediaCard and MediaSection', () => {
  it('shows the badges in Spanish when the language is es', async () => {
    await setTestLanguage('es');
    render(<MediaCard item={{ id: 's1', tmdbId: 1, title: 'X', year: 2024, type: 'movie' as const, poster: '', overview: '', status: 'requested' as const }} onClick={() => {}} />);
    expect(screen.getByText('Solicitada')).toBeDefined();
  });

  const item: MediaItem = {
    id: 'm1',
    title: 'Dune: Parte Dos',
    year: 2024,
    type: 'movie',
    poster: 'https://example.com/poster.jpg',
    rating: 8.6,
    isWatched: true,
  };

  it('renders poster, centered year and star rating without play overlay', () => {
    const onClick = vi.fn();
    const { container } = render(<MediaCard item={item} onClick={onClick} />);

    expect(screen.getByText('Dune: Parte Dos')).toBeDefined();
    expect(screen.getByText('2024')).toBeDefined();
    expect(screen.getByText('★ 8.6')).toBeDefined();
    expect(screen.getByText('Movie')).toBeDefined();

    // Confirm that NO play overlay or circle exists
    expect(container.querySelector('.card-play-overlay')).toBeNull();
    expect(container.querySelector('.card-play-circle')).toBeNull();

    // Click triggers callback
    fireEvent.click(screen.getByText('Dune: Parte Dos'));
    expect(onClick).toHaveBeenCalledWith(item);
  });

  it('renders MediaSection with title, items and scroll controls', () => {
    render(
      <MediaSection
        id="recent-sec"
        title="Añadido recientemente"
        badge="Biblioteca"
        items={[item]}
        onSelectItem={() => {}}
      />
    );

    expect(screen.getByText('Añadido recientemente')).toBeDefined();
    expect(screen.getByText('Biblioteca')).toBeDefined();
    expect(screen.getByText('Dune: Parte Dos')).toBeDefined();
  });

  it('renders "Requested" badge when item status is requested', () => {
    const discoverItem = {
      id: 's1',
      tmdbId: 101,
      title: 'Gladiator II',
      year: 2024,
      type: 'movie' as const,
      poster: 'https://example.com/poster.jpg',
      overview: 'Test overview',
      status: 'requested' as const,
    };
    render(<MediaCard item={discoverItem} onClick={() => {}} />);
    expect(screen.getByText('Requested')).toBeDefined();
  });

  it('renders "In library" badge when item status is available', () => {
    const discoverItem = {
      id: 's2',
      tmdbId: 102,
      title: 'Severance',
      year: 2022,
      type: 'tv' as const,
      poster: 'https://example.com/poster.jpg',
      overview: 'Test overview',
      status: 'available' as const,
    };
    render(<MediaCard item={discoverItem} onClick={() => {}} />);
    expect(screen.getByText('In library')).toBeDefined();
  });
});

