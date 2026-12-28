import { describe, it, expect } from 'vitest';
import {
  fetchMediaOverview,
  searchMediaApi,
  togglePauseDownloadApi,
  setDownloadPriorityApi,
  cancelDownloadApi,
  toggleAllDownloadsApi,
  requestSeerrApi,
  toggleWatchedApi,
} from '../src/media/api.js';

describe('Media client API', () => {
  it('defines API fetcher functions with correct signatures', () => {
    expect(typeof fetchMediaOverview).toBe('function');
    expect(typeof searchMediaApi).toBe('function');
    expect(typeof togglePauseDownloadApi).toBe('function');
    expect(typeof setDownloadPriorityApi).toBe('function');
    expect(typeof cancelDownloadApi).toBe('function');
    expect(typeof toggleAllDownloadsApi).toBe('function');
    expect(typeof requestSeerrApi).toBe('function');
    expect(typeof toggleWatchedApi).toBe('function');
  });
});
