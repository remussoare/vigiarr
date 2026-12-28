import { describe, it, expect, beforeEach } from 'vitest';
import type { AutomationRule, CleanuparrNotice } from '@vigiarr/shared';
import { makeApp } from './helpers.js';
import { fetchCleanuparrNotice } from '../src/media/adapters/cleanuparr.js';
import { fetchRadarrFailures, fetchRadarrQueue } from '../src/media/adapters/radarr.js';
import { fetchSonarrFailures, fetchSonarrQueue } from '../src/media/adapters/sonarr.js';
import { createMediaService } from '../src/media/service.js';
import { diffCleanuparr, baseOf, describeReasons, reasonLabel } from '../src/media/cleanuparr-watch.js';
import { probe } from '../src/connections/probes.js';
import { saveConnection } from '../src/connections/store.js';
import { evaluateRules } from '../src/rules/evaluator.js';
import { evaluateAlerts } from '../src/alerts/engine.js';
import { saveRule } from '../src/rules/store.js';
import { ruleProblems } from '../src/rules/support.js';
import { runRuleAction } from '../src/rules/actions.js';
import { testRule } from '../src/rules/test-run.js';
import { saveNotificationSettings, getNotificationSettings } from '../src/notifications/store.js';
import { dispatchAlerts, resetSentHistory } from '../src/notifications/dispatcher.js';
import { buildSystemPrompt } from '../src/rules/ai.js';
import { createUser } from '../src/users/repo.js';
import { adminCookie, ADMIN_PASS } from './auth-helpers.js';
import statsFixture from './fixtures/cleanuparr-stats.json' with { type: 'json' };
import historyFixture from './fixtures/arr-history.json' with { type: 'json' };

const CONN = { url: 'http://cleanuparr.local:11011/', apiKey: 'k-123' };
type Stats = typeof statsFixture;
const clone = (): Stats => JSON.parse(JSON.stringify(statsFixture));
const fetchOf = (stats: unknown, status = 200) => (async () => new Response(JSON.stringify(stats), { status })) as unknown as typeof fetch;
/** The Cleanuparr reading after applying `patch` to the real JSON. */
async function read(patch: (s: any) => void = () => undefined): Promise<CleanuparrNotice> {
  const s: any = clone();
  patch(s);
  return fetchCleanuparrNotice(CONN, fetchOf(s));
}

describe('Cleanuparr: /api/v2/stats adapter', () => {
  it('reads the real JSON: removed, cleaned, strikes, jobs and health, with reasons in Spanish', async () => {
    let seen: { url: string; key: string } | undefined;
    const f = (async (u: string, init?: RequestInit) => {
      seen = { url: String(u), key: (init?.headers as Record<string, string>)['X-Api-Key'] };
      return new Response(JSON.stringify(statsFixture), { status: 200 });
    }) as unknown as typeof fetch;
    const n = await fetchCleanuparrNotice(CONN, f);
    expect(seen).toEqual({ url: 'http://cleanuparr.local:11011/api/v2/stats', key: 'k-123' });
    expect(n).toMatchObject({ live: true, orphanCount: 0, timeframeHours: 168 });
    expect(n.removals).toEqual({ total: 7, items: [{ key: 'AtLeastOneFileBlocked', label: 'contains blocked files', count: 7 }] });
    expect(n.cleaned).toEqual({ total: 3, items: [{ key: 'MaxSeedTimeReached', label: 'reached the maximum seeding time', count: 3 }] });
    expect(n.strikes).toEqual({ total: 0, items: [], recovered: 0 });
    expect(n.jobs).toHaveLength(6);
    expect(n.jobs!.find((j) => j.id === 'QueueCleaner')).toMatchObject({ label: 'queue cleaner', total: 2016, failed: 0, lastRunAt: '2026-10-19T18:35:00.0033682+00:00', nextRunAt: '2026-10-19T18:40:00+00:00' });
    expect(n.jobs!.find((j) => j.id === 'BlacklistSynchronizer')).toMatchObject({ lastRunAt: null, nextRunAt: null });
    expect(n.health!.map((h) => [h.kind, h.name, h.type, h.isHealthy])).toEqual([['download', 'Transmission', 'Transmission', true], ['arr', 'sonarr', 'Sonarr', true], ['arr', 'Radarr', 'Radarr', true]]);
    expect(n.lastRunAt).toBe(Date.parse('2026-10-19T18:35:00.0033682+00:00'));
    expect(n.lastMessage).toContain('7 removed');
  });

  it('no key, rejected key, down or odd response: a clear message and never made-up data', async () => {
    expect(await fetchCleanuparrNotice({ url: CONN.url, apiKey: null })).toMatchObject({ live: false, error: expect.stringContaining('API key') });
    expect(await fetchCleanuparrNotice(CONN, fetchOf({}, 401))).toMatchObject({ live: false, error: expect.stringContaining('does not accept the API key') });
    expect(await fetchCleanuparrNotice(CONN, fetchOf({}, 500))).toMatchObject({ live: false, error: expect.stringContaining('HTTP 500') });
    expect(await fetchCleanuparrNotice(CONN, (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch)).toMatchObject({ live: false, error: 'Cleanuparr is not responding.' });
    expect(await fetchCleanuparrNotice(CONN, (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch)).toMatchObject({ live: false, error: expect.stringContaining('cannot be understood') });
    expect(await fetchCleanuparrNotice(undefined)).toMatchObject({ live: false, orphanCount: 0 });
  });

  it('the connection test uses /api/v2/stats with X-Api-Key and warns about a bad key', async () => {
    let url = '';
    let key = '';
    const f = (async (u: string, init?: RequestInit) => { url = String(u); key = (init?.headers as Record<string, string>)['X-Api-Key']; return new Response(JSON.stringify(statsFixture), { status: 200 }); }) as unknown as typeof fetch;
    expect((await probe('cleanuparr', { url: 'http://c.local:11011/', apiKey: 'abc' }, f)).ok).toBe(true);
    expect([url, key]).toEqual(['http://c.local:11011/api/v2/stats', 'abc']);
    const bad = await probe('cleanuparr', { url: 'http://c.local', apiKey: 'mala' }, fetchOf({}, 401));
    expect(bad).toEqual({ ok: false, detail: 'wrong API key (401)' });
  });

  it('the overview carries the real reading and there is no clean button', async () => {
    const { app, deps } = await makeApp();
    deps.alertsRealtime?.stop();
    saveConnection(deps.db, deps.config.secretKey, 'cleanuparr', CONN);
    const overview = await createMediaService(deps, fetchOf(statsFixture)).getOverview();
    expect(overview.cleanuparr).toMatchObject({ live: true, orphanCount: 0 });
    expect(overview.cleanuparr.health).toHaveLength(3);
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);
    expect((await app.inject({ method: 'POST', url: '/api/media/cleanuparr/clean', headers: { cookie } })).statusCode).toBe(404);
  });
});

describe('Cleanuparr: reasons and deltas', () => {
  it('translates the reasons (with plural) and leaves unknown ones raw', () => {
    expect(reasonLabel('AtLeastOneFileBlocked')).toBe('contains blocked files');
    expect(reasonLabel('AtLeastOneFileBlocked', true)).toBe('contain blocked files');
    expect(reasonLabel('MaxSeedTimeReached')).toBe('reached the maximum seeding time');
    expect(reasonLabel('Stalled')).toBe('stalled');
    expect(reasonLabel('SlowSpeed')).toBe('too slow');
    expect(reasonLabel('FailedImport')).toBe('import failed');
    expect(reasonLabel('MaxRatioReached')).toBe('reached the maximum ratio');
    expect(reasonLabel('AlgoNuevoDeCleanuparr')).toBe('AlgoNuevoDeCleanuparr');
    expect(describeReasons([{ key: 'AtLeastOneFileBlocked', label: '', count: 3 }, { key: 'Stalled', label: '', count: 1 }])).toBe('3 contain blocked files, 1 stalled');
  });

  it('the first reading does not alert; a counter that goes up alerts about N new ones; equal or lower only readjusts the baseline', async () => {
    const first = diffCleanuparr(undefined, await read());
    expect(first.changes).toEqual({ jobsFailed: [], unhealthy: [] });
    // goes up: 7 → 9 removed (2 new, by reason)
    const up = diffCleanuparr(first.base, await read((s) => { s.removals.total = 9; s.removals.byReason = { AtLeastOneFileBlocked: 8, Stalled: 1 }; }));
    expect(up.changes.removed).toEqual({ count: 2, reasons: [{ key: 'AtLeastOneFileBlocked', label: 'contains blocked files', count: 1 }, { key: 'Stalled', label: 'stalled', count: 1 }] });
    // equal
    expect(diffCleanuparr(up.base, await read((s) => { s.removals.total = 9; s.removals.byReason = { AtLeastOneFileBlocked: 8, Stalled: 1 }; })).changes.removed).toBeUndefined();
    // goes down (old events expire): no alert, and the baseline goes down: a later rise counts from there
    const down = diffCleanuparr(up.base, await read((s) => { s.removals.total = 5; s.removals.byReason = { AtLeastOneFileBlocked: 5 }; }));
    expect(down.changes.removed).toBeUndefined();
    expect(down.base.removals.total).toBe(5);
    const again = diffCleanuparr(down.base, await read((s) => { s.removals.total = 6; s.removals.byReason = { AtLeastOneFileBlocked: 6 }; }));
    expect(again.changes.removed?.count).toBe(1);
  });

  it('cleaned, strikes and failed jobs have their own delta', async () => {
    const base = baseOf(await read());
    const r = diffCleanuparr(base, await read((s) => {
      s.cleaned.total = 4; s.cleaned.byReason = { MaxSeedTimeReached: 4 };
      s.strikes.total = 4; s.strikes.byType = { Stalled: 4 };
      s.jobs.byType.QueueCleaner.failed = 2;
    }));
    expect(r.changes.cleaned).toMatchObject({ count: 1 });
    expect(r.changes.strikes).toMatchObject({ count: 4, types: [{ key: 'Stalled', label: 'stalled download', count: 4 }] });
    expect(r.changes.jobsFailed).toEqual([{ id: 'QueueCleaner', label: 'queue cleaner', count: 2 }]);
  });

  it('a client that becomes unhealthy is alerted once; after recovering and failing again, once more', async () => {
    const sick = (e: string | null) => (s: any) => { s.health.arrInstances[1].isHealthy = false; s.health.arrInstances[1].errorMessage = e; };
    let b = diffCleanuparr(undefined, await read()).base;
    let r = diffCleanuparr(b, await read(sick('connection refused')));
    expect(r.changes.unhealthy.map((h) => [h.name, h.type, h.errorMessage])).toEqual([['Radarr', 'Radarr', 'connection refused']]);
    b = r.base;
    expect(diffCleanuparr(b, await read(sick('connection refused'))).changes.unhealthy).toEqual([]); // still bad: not repeated
    b = diffCleanuparr(b, await read()).base; // recovers
    r = diffCleanuparr(b, await read(sick('timeout')));
    expect(r.changes.unhealthy).toHaveLength(1);
    // it was already bad at startup: no alert
    expect(diffCleanuparr(diffCleanuparr(undefined, await read(sick('x'))).base, await read(sick('x'))).changes.unhealthy).toEqual([]);
  });
});

describe('Radarr and Sonarr: download with a problem', () => {
  const queue = (records: unknown[]) => (async () => new Response(JSON.stringify({ records }), { status: 200 })) as unknown as typeof fetch;
  it('Radarr: warning or error with the reason in Spanish; a normal download carries no problem', async () => {
    const items = await fetchRadarrQueue({ url: 'http://r', apiKey: 'k' }, queue([
      { id: 1, title: 'Dune.2021', size: 100, sizeleft: 0, status: 'completed', trackedDownloadStatus: 'warning', trackedDownloadState: 'importBlocked', statusMessages: [{ title: 'Dune', messages: ['No files found are eligible for import in /downloads/Dune'] }], movie: { title: 'Dune', year: 2021 } },
      { id: 2, title: 'Otra', size: 100, sizeleft: 50, status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', movie: { title: 'Otra' } },
      { id: 3, title: 'Rota', size: 100, sizeleft: 50, status: 'failed', trackedDownloadStatus: 'error', trackedDownloadState: 'failedPending', errorMessage: 'Fallo raro', movie: { title: 'Rota' } },
    ]));
    expect(items[0].problem).toEqual({ level: 'warning', message: 'Import blocked: no valid files to import', source: 'radarr' });
    expect(items[1].problem).toBeUndefined();
    expect(items[2].problem).toEqual({ level: 'error', message: 'Download failed: Fallo raro', source: 'radarr' });
    // the download state does not change because it carries a problem
    expect(items[0]).toMatchObject({ status: 'seeding', progress: 100 });
  });

  it('Sonarr: only the state (without statusMessages) also counts', async () => {
    const items = await fetchSonarrQueue({ url: 'http://s', apiKey: 'k' }, queue([{ id: 7, title: 'Serie.S01E01', size: 10, sizeleft: 5, status: 'downloading', trackedDownloadState: 'importFailed', series: { title: 'Serie' }, episode: { seasonNumber: 1, episodeNumber: 1 } }]));
    expect(items[0].problem).toEqual({ level: 'error', message: 'Import failed', source: 'sonarr' });
  });

  it('the matching Transmission download inherits the problem from its Radarr', async () => {
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'radarr', { url: 'http://radarr.local', apiKey: 'k' });
    saveConnection(deps.db, deps.config.secretKey, 'transmission', { url: 'http://tr.local', apiKey: null });
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = String(input);
      if (u.includes('/api/v3/queue')) return new Response(JSON.stringify({ records: [{ id: 5, title: 'Dune.2021.1080p', downloadId: 'ABC123', size: 100, sizeleft: 0, status: 'completed', trackedDownloadStatus: 'warning', trackedDownloadState: 'importBlocked', statusMessages: [{ messages: ['Not an upgrade for existing movie file'] }], movie: { title: 'Dune', year: 2021 } }] }), { status: 200 });
      if (u.includes('/transmission/rpc')) {
        if (!(init?.headers as Record<string, string>)?.['X-Transmission-Session-Id']) return new Response('', { status: 409, headers: { 'X-Transmission-Session-Id': 's' } });
        return new Response(JSON.stringify({ result: 'success', arguments: { torrents: [{ id: 1, name: 'Dune.2021.1080p', hashString: 'abc123', percentDone: 1, rateDownload: 0, rateUpload: 0, eta: -1, status: 6, totalSize: 100, leftUntilDone: 0 }] } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    const o = await createMediaService(deps, f).getOverview();
    const d = o.downloads.find((x) => x.problem);
    expect(d?.problem).toMatchObject({ level: 'warning', source: 'radarr', message: 'Import blocked: not an upgrade for the file you already have' });
    expect(d?.client).toBe('transmission');
  });
});

describe('Radarr and Sonarr: history of discarded downloads (unverified assumptions, see fixture)', () => {
  const ok = (b: unknown) => (async () => new Response(JSON.stringify(b), { status: 200 })) as unknown as typeof fetch;
  it('Radarr: only downloadFailed, with movie title, translated reason and fallbacks', async () => {
    let url = '';
    let key = '';
    const f = (async (u: string, init?: RequestInit) => { url = String(u); key = (init?.headers as Record<string, string>)['X-Api-Key']; return new Response(JSON.stringify(historyFixture.radarr), { status: 200 }); }) as unknown as typeof fetch;
    const r = await fetchRadarrFailures({ url: 'http://radarr/', apiKey: 'k' }, f);
    expect(url).toBe('http://radarr/api/v3/history?page=1&pageSize=50&sortKey=date&sortDirection=descending&includeMovie=true');
    expect(key).toBe('k');
    expect(r).toEqual([
      { id: 'radarr:901', title: 'Dune (2021)', reason: 'it was discarded by hand', source: 'Radarr', at: Date.parse('2026-10-19T18:30:00Z') },
      { id: 'radarr:899', title: 'Otra.Peli.1080p', reason: 'download discarded', source: 'Radarr', at: Date.parse('2026-10-18T10:00:00Z') },
    ]);
  });
  it('Sonarr: series and episode SxxExx; non-textual eventType is ignored; raw reason if unknown', async () => {
    let url = '';
    const f = (async (u: string) => { url = String(u); return new Response(JSON.stringify(historyFixture.sonarr), { status: 200 }); }) as unknown as typeof fetch;
    const r = await fetchSonarrFailures({ url: 'http://sonarr', apiKey: 'k' }, f);
    expect(url).toContain('includeSeries=true&includeEpisode=true');
    expect(r).toEqual([{ id: 'sonarr:77', title: 'Serie • S02E05', reason: 'it was removed from the download client', source: 'Sonarr', at: Date.parse('2026-10-19T18:31:00Z') }]);
    const raw = await fetchSonarrFailures({ url: 'http://s', apiKey: 'k' }, ok([{ id: 1, eventType: 'downloadFailed', data: { message: 'Algo muy raro' } }, { eventType: 'downloadFailed' }]));
    expect(raw).toEqual([{ id: 'sonarr:1', title: 'Unknown download', reason: 'Algo muy raro', source: 'Sonarr', at: 0 }]);
  });
  it('network error or odd response: empty list, and the overview carries on with failures merged and trimmed', async () => {
    expect(await fetchRadarrFailures({ url: 'http://r', apiKey: 'k' }, (async () => { throw new Error('x'); }) as unknown as typeof fetch)).toEqual([]);
    expect(await fetchRadarrFailures({ url: 'http://r', apiKey: 'k' }, ok({ nada: 1 }))).toEqual([]);
    const { deps } = await makeApp();
    saveConnection(deps.db, deps.config.secretKey, 'radarr', { url: 'http://radarr.local', apiKey: 'k' });
    saveConnection(deps.db, deps.config.secretKey, 'sonarr', { url: 'http://sonarr.local', apiKey: 'k' });
    const f = (async (input: string | URL | Request) => {
      const u = String(input);
      if (u.includes('radarr.local') && u.includes('/history')) return new Response(JSON.stringify(historyFixture.radarr), { status: 200 });
      if (u.includes('sonarr.local') && u.includes('/history')) return new Response('boom', { status: 500 });
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    const o = await createMediaService(deps, f).getOverview();
    expect(o.failures?.map((x) => x.id)).toEqual(['radarr:901', 'radarr:899']); // Sonarr down: neither breaks nor makes anything up
  });
});

/** A clock, an overview that changes and the rules/alerts that read it. */
async function world() {
  let now = 1_000_000;
  let overview: any = { recentlyAdded: [], downloads: [], cleanuparr: await read() };
  const sent: string[] = [];
  const f = (async (_u: string, init: { body: string }) => { sent.push(JSON.parse(init.body).text); return new Response('{}', { status: 200 }); }) as unknown as typeof fetch;
  const mediaService = { getOverview: async () => overview } as never;
  const { app, deps } = await makeApp({ clock: () => now, notificationsFetch: f, mediaService, monitor: { latest: () => ({ raid: [], disks: [] }), tick: async () => undefined } as never });
  deps.alertsRealtime?.stop();
  saveNotificationSettings(deps.db, { telegram: { enabled: true, botToken: 't', chatId: '1', minLevel: 'aviso' } } as never);
  saveConnection(deps.db, deps.config.secretKey, 'cleanuparr', CONN);
  return {
    app, deps, sent,
    set: async (patch: (s: any) => void, extra: object = {}) => { overview = { ...overview, ...extra, cleanuparr: await read(patch) }; },
    /** A reading that fails (Cleanuparr down): no real data. */
    fail: () => { overview = { ...overview, cleanuparr: { orphanCount: 0, lastMessage: 'x', live: false, error: 'Cleanuparr no responde.' } }; },
    setDownloads: (downloads: unknown[]) => { overview = { ...overview, downloads }; },
    setFailures: (failures: unknown[] | undefined) => { overview = { ...overview, failures }; },
    tick: (ms = 61_000) => (now += ms),
    now: () => now,
  };
}
const rule = (id: string, event: string, over: Partial<AutomationRule> = {}): AutomationRule => ({
  id, name: id, description: '', category: 'media', enabled: true, cooldownMinutes: 0, conditions: [], triggerCount: 0, createdAt: 0, updatedAt: 0,
  triggers: [{ domain: 'media', event }],
  actions: [{ type: 'alert', alert: { level: 'aviso', title: `${id}`, detail: 'd' } }],
  ...over,
});
const fail = (id: string, title: string, source: 'Radarr' | 'Sonarr' = 'Radarr', reason = 'la descartaron a mano') => ({ id, title, reason, source, at: 1 });
const ids = (a: { id: string }[], p: string) => a.filter((x) => x.id.startsWith(p));

describe('Cleanuparr: rule triggers', () => {
  it('removed: does not alert about what was already there; alerts about the new with {{cantidad}} and {{motivo}}', async () => {
    const w = await world();
    saveRule(w.deps.db, rule('r', 'cleanuparr_removed', { actions: [{ type: 'alert', alert: { level: 'aviso', title: '{{cantidad}} · {{motivo}}', detail: 'd' } }] }));
    expect(ids(await evaluateRules(w.deps), 'rule:event:r')).toEqual([]); // first reading: baseline
    w.tick();
    await w.set((s) => { s.removals.total = 9; s.removals.byReason = { AtLeastOneFileBlocked: 9 }; });
    const a = ids(await evaluateRules(w.deps), 'rule:event:r');
    expect(a).toHaveLength(1);
    expect(a[0].title).toBe('2 · contain blocked files');
    // the same reading again does not repeat
    w.tick();
    expect(ids(await evaluateRules(w.deps), 'rule:event:r')).toHaveLength(1);
  });

  it('cleaned, strikes and failed job', async () => {
    const w = await world();
    saveRule(w.deps.db, rule('c', 'cleanuparr_cleaned', { actions: [{ type: 'alert', alert: { level: 'aviso', title: 'L {{cantidad}} {{motivo}}', detail: 'd' } }] }));
    saveRule(w.deps.db, rule('s', 'cleanuparr_strikes', { actions: [{ type: 'alert', alert: { level: 'aviso', title: 'S {{cantidad}} {{tipo}}', detail: 'd' } }] }));
    saveRule(w.deps.db, rule('j', 'cleanuparr_job_failed', { actions: [{ type: 'alert', alert: { level: 'aviso', title: 'J {{trabajo}} {{cantidad}}', detail: 'd' } }] }));
    await evaluateRules(w.deps);
    w.tick();
    await w.set((s) => { s.cleaned.total = 4; s.cleaned.byReason = { MaxSeedTimeReached: 4 }; s.strikes.total = 3; s.strikes.byType = { Stalled: 3 }; s.jobs.byType.MalwareBlocker.failed = 1; });
    const all = await evaluateRules(w.deps);
    expect(ids(all, 'rule:event:c')[0].title).toBe('L 1 reached the maximum seeding time');
    expect(ids(all, 'rule:event:s')[0].title).toBe('S 3 stalled downloads');
    expect(ids(all, 'rule:event:j')[0].title).toBe('J malware blocker 1');
  });

  it('client with no response: fires when it becomes unhealthy and fires again when it recovers and fails once more', async () => {
    const w = await world();
    saveRule(w.deps.db, rule('u', 'cleanuparr_unhealthy', { actions: [{ type: 'alert', alert: { level: 'grave', title: '{{device}} · {{tipo}} · {{error}}', detail: 'd' } }] }));
    const sick = (e: string) => (s: any) => { s.health.arrInstances[1].isHealthy = false; s.health.arrInstances[1].errorMessage = e; };
    await evaluateRules(w.deps);
    w.tick();
    await w.set(sick('connection refused'));
    const first = ids(await evaluateRules(w.deps), 'rule:event:u');
    expect(first.map((a) => a.title)).toEqual(['Radarr · Radarr · connection refused']);
    w.tick();
    await w.set(sick('connection refused'));
    expect(ids(await evaluateRules(w.deps), 'rule:event:u')).toHaveLength(1); // still the same alert
    w.tick();
    await w.set(() => undefined); // recovered
    await evaluateRules(w.deps);
    w.tick();
    await w.set(sick('timeout'));
    const again = ids(await evaluateRules(w.deps), 'rule:event:u');
    expect(again.map((a) => a.title).sort()).toEqual(['Radarr · Radarr · connection refused', 'Radarr · Radarr · timeout']);
  });

  it('failed download: comes out of the history with title, reason and origin; the first reading does not alert, a repeated id neither, and the queue with a warning no longer counts', async () => {
    const w = await world();
    const a = fail('radarr:1', 'Dune (2021)');
    w.setFailures([a]);
    saveRule(w.deps.db, rule('f', 'download_failed', { actions: [{ type: 'alert', alert: { level: 'grave', title: '{{title}} · {{motivo}} · {{origen}} · [{{por}}]', detail: 'd' } }] }));
    expect(ids(await evaluateRules(w.deps), 'rule:event:f')).toEqual([]); // first reading
    w.tick();
    w.setFailures([fail('sonarr:2', 'Serie • S01E01', 'Sonarr', 'importación fallida'), a]);
    const out = ids(await evaluateRules(w.deps), 'rule:event:f');
    expect(out.map((x) => x.title)).toEqual(['Serie • S01E01 · importación fallida · Sonarr · []']);
    w.tick();
    expect(ids(await evaluateRules(w.deps), 'rule:event:f')).toHaveLength(1); // same id: does not repeat
    // a download with a warning in the queue no longer fires anything
    w.tick();
    w.setDownloads([{ id: 'radarr:9', title: 'Cola', client: 'radarr', problem: { level: 'warning', message: 'x', source: 'radarr' } }]);
    expect(ids(await evaluateRules(w.deps), 'rule:event:f')).toHaveLength(1);
  });

  it('{{por}} = Cleanuparr if it matches a removal from that same reading', async () => {
    const w = await world();
    w.setFailures([]);
    saveRule(w.deps.db, rule('f', 'download_failed', { actions: [{ type: 'alert', alert: { level: 'grave', title: '{{title}}|{{por}}', detail: 'd' } }] }));
    await evaluateRules(w.deps);
    w.tick();
    await w.set((s) => { s.removals.total = 8; s.removals.byReason = { AtLeastOneFileBlocked: 8 }; });
    w.setFailures([fail('radarr:1', 'A'), fail('radarr:2', 'B')]);
    const out = ids(await evaluateRules(w.deps), 'rule:event:f').map((x) => x.title).sort();
    expect(out).toEqual(['A|Cleanuparr', 'B|']);
  });

  it('if a Cleanuparr reading fails the baseline is not touched: when it comes back, only what really went up is new', async () => {
    const w = await world();
    saveRule(w.deps.db, rule('r', 'cleanuparr_removed'));
    await evaluateRules(w.deps);
    w.tick();
    w.fail();
    expect(ids(await evaluateRules(w.deps), 'rule:event:r')).toEqual([]);
    w.tick();
    await w.set(() => undefined); // comes back the same as before: nothing new
    expect(ids(await evaluateRules(w.deps), 'rule:event:r')).toEqual([]);
    w.tick();
    w.fail();
    await evaluateRules(w.deps);
    w.tick();
    await w.set((s) => { s.removals.total = 8; s.removals.byReason = { AtLeastOneFileBlocked: 8 }; });
    expect(ids(await evaluateRules(w.deps), 'rule:event:r')).toHaveLength(1);
  });
});

describe('Cleanuparr: validation', () => {
  const r = rule('x', 'cleanuparr_removed');
  it('without Cleanuparr configured its triggers are rejected with a clear message; with it or without data, they are not', () => {
    expect(ruleProblems(r, undefined, { cleanuparr: false })[0]).toContain('needs Cleanuparr');
    expect(ruleProblems(r, undefined, { cleanuparr: true })).toEqual([]);
    expect(ruleProblems(r)).toEqual([]);
    expect(ruleProblems(rule('d', 'download_failed'), undefined, { cleanuparr: false })).toEqual([]);
  });

  it('when saving/enabling through the API and in capabilities', async () => {
    const { app, deps } = await makeApp();
    deps.alertsRealtime?.stop();
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);
    expect((await app.inject({ method: 'GET', url: '/api/admin/rules/capabilities', headers: { cookie } })).json()).toEqual({ cleanuparr: false });
    const bad = await app.inject({ method: 'POST', url: '/api/admin/rules', headers: { cookie }, payload: { rule: r } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('Cleanuparr');
    saveConnection(deps.db, deps.config.secretKey, 'cleanuparr', CONN);
    expect((await app.inject({ method: 'GET', url: '/api/admin/rules/capabilities', headers: { cookie } })).json()).toEqual({ cleanuparr: true });
    expect((await app.inject({ method: 'POST', url: '/api/admin/rules', headers: { cookie }, payload: { rule: r } })).statusCode).toBe(200);
  });

  it('the AI only knows the Cleanuparr triggers if it is connected', () => {
    expect(buildSystemPrompt('ctx')).not.toContain('cleanuparr_removed');
    expect(buildSystemPrompt('ctx', { cleanuparr: true })).toContain('cleanuparr_removed');
    expect(buildSystemPrompt('ctx')).toContain('download_failed');
    expect(buildSystemPrompt('ctx')).not.toContain('cleanup_run');
  });
});

describe('"Clean with Cleanuparr" no longer pretends', () => {
  it('a rule saved with cleanup_run fails with a clear message and the test says so', async () => {
    const { deps } = await makeApp();
    deps.alertsRealtime?.stop();
    await expect(runRuleAction(deps, { type: 'cleanup_run' }, { ruleId: 'r', ruleName: 'r', vars: {}, casa: null })).rejects.toThrow(/no longer exists/);
    const res = await testRule(deps, { ...rule('t', 'download_failed'), actions: [{ type: 'cleanup_run' }] });
    expect(res[0]).toMatchObject({ ok: false, detail: expect.stringContaining('no longer exists') });
  });
});

describe('Cleanuparr: alerts in the alerts center (no rules)', () => {
  beforeEach(() => resetSentHistory());
  const byId = async (w: Awaited<ReturnType<typeof world>>) => (await evaluateAlerts(w.deps)).alerts;

  it('the first reading does not alert; removed = a one-time alert with count and reason, linked to Media', async () => {
    const w = await world();
    expect(ids(await byId(w), 'media:event:')).toEqual([]);
    w.tick();
    await w.set((s) => { s.removals.total = 9; s.removals.byReason = { AtLeastOneFileBlocked: 9 }; });
    const a = ids(await byId(w), 'media:event:cleanuparr:removed');
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ title: 'Cleanuparr removed 2 downloads: contain blocked files', href: '/multimedia', source: 'media', level: 'aviso' });
    expect(a[0].priorityOverride).toBeUndefined(); // standard
    // another evaluation with the same data: still the same one, no other
    w.tick();
    expect(ids(await byId(w), 'media:event:cleanuparr:removed')).toHaveLength(1);
  });

  it('the level and the switch of each type rule: cleaned and strikes muted by default; failed and no response, vital', async () => {
    const w = await world();
    await byId(w);
    w.tick();
    const sick = (s: any) => { s.health.downloadClients[0].isHealthy = false; s.health.downloadClients[0].errorMessage = 'connection refused'; };
    await w.set((s) => { s.cleaned.total = 4; s.cleaned.byReason = { MaxSeedTimeReached: 4 }; s.strikes.total = 4; s.strikes.byType = { Stalled: 4 }; s.jobs.byType.QueueCleaner.failed = 2; sick(s); });
    const a = await byId(w);
    expect(ids(a, 'media:event:cleanuparr:cleaned')[0]).toMatchObject({ title: 'Cleanuparr cleaned 1 download: reached the maximum seeding time', priorityOverride: 'silenciado' });
    expect(ids(a, 'media:event:cleanuparr:strikes')[0]).toMatchObject({ title: 'Cleanuparr gave 4 strikes (stalled downloads)', priorityOverride: 'silenciado' });
    expect(ids(a, 'media:event:cleanuparr:jobs')[0]).toMatchObject({ title: 'Cleanuparr queue cleaner failed 2 times' });
    expect(ids(a, 'media:cleanuparr:unhealthy:')[0]).toMatchObject({ title: 'Transmission is not responding', detail: 'Transmission: connection refused', level: 'critico', priorityOverride: 'vital' });
    // switch: without "cleaned" or "strikes" there is no alert
    const w2 = await world();
    saveNotificationSettings(w2.deps.db, { mediaAlerts: { cleaned: { enabled: false, level: 'silenciado' }, unhealthy: { enabled: false, level: 'vital' } } } as never);
    expect(getNotificationSettings(w2.deps.db).mediaAlerts.removed).toEqual({ enabled: true, level: 'estandar' });
    await byId(w2);
    w2.tick();
    await w2.set((s) => { s.cleaned.total = 4; s.cleaned.byReason = { MaxSeedTimeReached: 4 }; sick(s); });
    const b = await byId(w2);
    expect(ids(b, 'media:event:cleanuparr:cleaned')).toEqual([]);
    expect(ids(b, 'media:cleanuparr:unhealthy:')).toEqual([]);
  });

  it('history discards: first reading does not alert, only new ids, grouped into one alert; the queue with a warning no longer alerts', async () => {
    const w = await world();
    w.setFailures([fail('radarr:1', 'Ya estaba')]);
    expect(ids(await byId(w), 'media:event:download-failed')).toEqual([]);
    w.setDownloads([{ id: 'radarr:9', title: 'Cola', client: 'radarr', problem: { level: 'warning', message: 'x', source: 'radarr' } }]);
    w.tick();
    expect(ids(await byId(w), 'media:event:download-failed')).toEqual([]);
    w.setFailures([fail('radarr:1', 'Ya estaba'), fail('radarr:2', 'Dune (2021)')]);
    w.tick();
    const one = ids(await byId(w), 'media:event:download-failed');
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ title: 'Download failed: Dune (2021)', detail: 'la descartaron a mano', level: 'critico', priorityOverride: 'vital', href: '/multimedia' });
    w.tick();
    expect(ids(await byId(w), 'media:event:download-failed')).toHaveLength(1); // same id: no other alert
    w.setFailures([fail('radarr:1', 'Ya estaba'), fail('radarr:2', 'Dune (2021)'), fail('radarr:3', 'A'), fail('sonarr:3', 'B', 'Sonarr')]);
    w.tick();
    const grouped = ids(await byId(w), 'media:event:download-failed').find((x) => x.title === '2 failed downloads');
    expect(grouped?.detail).toBe('A: la descartaron a mano · B: la descartaron a mano');
  });

  describe('merge with the Cleanuparr counter (no duplicates)', () => {
    const run = async (n: number, titles: string[], connected = true) => {
      const w = await world();
      w.setFailures([]);
      await byId(w);
      w.tick();
      if (connected) await w.set((s) => { s.removals.total = 7 + n; s.removals.byReason = { AtLeastOneFileBlocked: 7 + n }; });
      w.setFailures(titles.map((t, i) => fail(`radarr:${i + 1}`, t)));
      const a = await byId(w);
      return { failed: ids(a, 'media:event:download-failed')[0], generic: ids(a, 'media:event:cleanuparr:removed')[0] };
    };
    it('N = M: the alert carries "by Cleanuparr" and there is no generic one', async () => {
      const r = await run(2, ['A', 'B']);
      expect(r.failed.title).toBe('2 failed downloads · 2 by Cleanuparr');
      expect(r.failed.detail).toBe('A: la descartaron a mano · by Cleanuparr · B: la descartaron a mano · by Cleanuparr');
      expect(r.generic).toBeUndefined();
    });
    it('N > M: the generic one only covers the N−M without a title', async () => {
      const r = await run(3, ['A']);
      expect(r.failed.title).toBe('Download failed: A · by Cleanuparr');
      expect(r.generic.title).toBe('Cleanuparr removed 2 downloads: contain blocked files');
    });
    it('N < M: only N go "by Cleanuparr", the rest are from the Arr', async () => {
      const r = await run(1, ['A', 'B']);
      expect(r.failed.detail).toBe('A: la descartaron a mano · by Cleanuparr · B: la descartaron a mano');
      expect(r.generic).toBeUndefined();
    });
    it('without Cleanuparr it works with the history alone', async () => {
      const r = await run(0, ['A'], false);
      expect(r.failed.title).toBe('Download failed: A');
      expect(r.generic).toBeUndefined();
    });
  });

  it('the "no response" state alert resolves after 60 s of absence, and the event alert is sent once (even if the Media category is off)', async () => {
    const w = await world();
    const sick = (s: any) => { s.health.arrInstances[1].isHealthy = false; s.health.arrInstances[1].errorMessage = 'connection refused'; };
    await byId(w);
    w.tick();
    await w.set((s) => { sick(s); s.removals.total = 8; s.removals.byReason = { AtLeastOneFileBlocked: 8 }; });
    const a = await byId(w);
    await dispatchAlerts(w.deps, a);
    // vital → skips the wait: arrives right away; the standard event (warning) arrives with minLevel "aviso"
    expect(w.sent.some((t) => t.includes('Radarr is not responding'))).toBe(true);
    expect(w.sent.some((t) => t.includes('Cleanuparr removed 1 download'))).toBe(true);
    const before = w.sent.length;
    w.tick(61_000);
    await dispatchAlerts(w.deps, await byId(w));
    expect(w.sent.length).toBe(before); // the event is not repeated
    // it recovers: after 60 s without the alert, it is considered resolved
    await w.set(() => undefined);
    w.tick(61_000);
    await dispatchAlerts(w.deps, await byId(w));
    w.tick(61_000);
    await dispatchAlerts(w.deps, await byId(w));
    expect(w.sent.some((t) => /resolved/i.test(t) && t.includes('Radarr'))).toBe(true);
  });

  it('the orphans alert respects its switch', async () => {
    const { deps } = await makeApp({ mediaService: { getOverview: async () => ({ recentlyAdded: [], downloads: [], cleanuparr: { orphanCount: 2, lastMessage: 'x' } }) } as never });
    deps.alertsRealtime?.stop();
    expect((await evaluateAlerts(deps)).alerts.some((a) => a.id === 'media:cleanuparr:orphans')).toBe(true);
    saveNotificationSettings(deps.db, { mediaAlerts: { orphans: { enabled: false, level: 'estandar' } } } as never);
    expect((await evaluateAlerts(deps)).alerts.some((a) => a.id === 'media:cleanuparr:orphans')).toBe(false);
  });
});
