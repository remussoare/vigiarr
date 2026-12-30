import { Readable } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { makeApp } from './helpers.js';
import { ADMIN_PASS, adminCookie, cookieOf, FAMILY_PASS } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';
import { createBackupArchive, VGBK_MAGIC } from '../src/server/backups/archive.js';
import { verifyBackupArchive } from '../src/server/backups/restore.js';
import { signS3Request, uploadToLocal, uploadToS3, uploadToWebDav, validateLocalBackupPath } from '../src/server/backups/destinations.js';
import { createBackupTarget, listBackupRuns, listBackupTargets } from '../src/server/backups/store.js';
import { runBackupTarget, tickScheduledBackups } from '../src/server/backups/scheduler.js';
import { evaluateAlerts } from '../src/alerts/engine.js';
import { createTar } from '../src/server/docker/tar-mini.js';
import { FakeDocker } from '../src/server/docker/fake.js';
import { activityFeed } from '../src/server/activity/store.js';
import { onvifEvents } from '../src/db/schema.js';
import { photoKey, savePhoto } from '../src/botones/photo.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

describe('Wave 4 · Vigiarr Vault (B1) — Encrypted Backups & Verification', () => {
  it('creates an encrypted .vgbk archive with SQLite, /opt/stacks (excluding node_modules/.git), volumes and manifest.json, and verifies it', async () => {
    const stacksDir = makeTempDir('vigiarr-stacks-');
    mkdirSync(join(stacksDir, 'plex'), { recursive: true });
    mkdirSync(join(stacksDir, 'plex', 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(join(stacksDir, 'plex', '.git'), { recursive: true });
    writeFileSync(join(stacksDir, 'plex', 'compose.yaml'), 'services:\n  plex:\n    image: plexinc/pms-docker\n');
    writeFileSync(join(stacksDir, 'plex', '.env'), 'TZ=Europe/Madrid\n');
    writeFileSync(join(stacksDir, 'plex', 'node_modules', 'pkg', 'index.js'), 'heavy');
    writeFileSync(join(stacksDir, 'plex', '.git', 'HEAD'), 'ref: refs/heads/main\n');

    const fakeDocker = new FakeDocker([
      {
        id: 'c-vol',
        name: 'app',
        image: 'alpine:latest',
        inspect: {
          Mounts: [{ Type: 'volume', Name: 'app_data', Source: '/var/lib/docker/volumes/app_data/_data', Destination: '/data', RW: true }],
        },
      },
    ]);
    // Provide getArchive returning a valid tar stream for the volume
    fakeDocker.getArchive = async () => Readable.from([createTar([{ name: 'data/config.json', content: Buffer.from('{"ok":true}') }])]);

    const { deps, app } = await makeApp({
      docker: fakeDocker,
      config: { secretKey: randomBytes(32), dataDir: makeTempDir('vigiarr-data-'), stacksDir, port: 0, trustedProxies: [], lanCidrs: [] },
    });

    const archive = await createBackupArchive(deps, {
      includeDb: true,
      includeStacks: true,
      volumes: ['app_data'],
      encryptArchive: true,
      backupPassword: 'vault-secret-passphrase',
    });

    expect(archive.filename).toMatch(/^vigiarr-backup-\d{8}-\d{6}\.vgbk$/);
    expect(archive.encrypted).toBe(true);
    expect(archive.buffer.subarray(0, VGBK_MAGIC.length).equals(VGBK_MAGIC)).toBe(true);

    // Wrong password fails AES-GCM authentication
    expect(() => verifyBackupArchive(archive.buffer, deps.config.secretKey, 'wrong-password')).toThrow();

    // Tampered ciphertext fails AES-GCM authentication
    const tampered = Buffer.from(archive.buffer);
    tampered[tampered.length - 1] ^= 0xff;
    expect(() => verifyBackupArchive(tampered, deps.config.secretKey, 'vault-secret-passphrase')).toThrow();

    // Correct password decrypts and exposes manifest + files (excluding node_modules and .git)
    const verified = verifyBackupArchive(archive.buffer, deps.config.secretKey, 'vault-secret-passphrase');
    expect(verified.valid).toBe(true);
    expect(verified.encrypted).toBe(true);
    expect(verified.manifest.version).toBe(1);
    expect(verified.manifest.includes.db).toBe(true);
    expect(verified.manifest.includes.stacks).toBe(true);
    expect(verified.manifest.volumes).toEqual(['app_data']);

    const names = verified.entries.map((e) => e.name);
    expect(names).toContain('manifest.json');
    expect(names).toContain('vigiarr.sqlite');
    expect(names).toContain('stacks/plex/compose.yaml');
    expect(names).toContain('stacks/plex/.env');
    expect(names).toContain('volumes/app_data.tar');
    expect(names.some((n) => n.includes('node_modules'))).toBe(false);
    expect(names.some((n) => n.includes('.git'))).toBe(false);

    await app.close();
  });

  it('enforces local retentionCount rotation, rejects forbidden system paths, and supports download & verify endpoints', async () => {
    const backupDir = makeTempDir('vigiarr-local-bk-');
    const stacksDir = makeTempDir('vigiarr-stacks-2-');
    writeFileSync(join(stacksDir, 'compose.yaml'), 'services: {}\n');

    expect(() => validateLocalBackupPath('/proc/self')).toThrow();
    expect(() => validateLocalBackupPath('/sys/kernel')).toThrow();
    expect(() => validateLocalBackupPath('/dev/null')).toThrow();
    expect(() => validateLocalBackupPath('relative/path')).toThrow();

    // Direct rotation check
    uploadToLocal({ path: backupDir }, 'vigiarr-backup-20260101-000001.vgbk', Buffer.from('1'), 2);
    uploadToLocal({ path: backupDir }, 'vigiarr-backup-20260102-000001.vgbk', Buffer.from('2'), 2);
    uploadToLocal({ path: backupDir }, 'vigiarr-backup-20260103-000001.vgbk', Buffer.from('3'), 2);
    const afterRot = readdirSync(backupDir).sort();
    expect(afterRot).toEqual(['vigiarr-backup-20260102-000001.vgbk', 'vigiarr-backup-20260103-000001.vgbk']);

    // End-to-end API flow: create target -> run -> download -> verify -> rotation via API
    let now = Date.UTC(2026, 4, 1, 10, 0, 0);
    const apiBackupDir = makeTempDir('vigiarr-api-bk-');
    const { app, deps } = await makeApp({
      clock: () => now,
      config: { secretKey: randomBytes(32), dataDir: makeTempDir('vigiarr-data-2-'), stacksDir, port: 0, trustedProxies: [], lanCidrs: [] },
    });
    await createUser(deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const cookie = await adminCookie(app);

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/admin/backups/targets',
      headers: { cookie },
      payload: {
        name: 'Local NAS',
        kind: 'local',
        config: { path: apiBackupDir },
        includeDb: true,
        includeStacks: true,
        encryptArchive: true,
        scheduleHours: 24,
        retentionCount: 2,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const target = createRes.json();

    // Run 3 times at different timestamps -> only 2 newest files kept on disk
    let lastRunId = 0;
    for (let i = 0; i < 3; i++) {
      now += 60_000;
      const runRes = await app.inject({
        method: 'POST',
        url: `/api/admin/backups/targets/${target.id}/run`,
        headers: { cookie },
      });
      expect(runRes.statusCode).toBe(200);
      const run = runRes.json();
      expect(run.status).toBe('passed');
      expect(run.filename).toMatch(/\.vgbk$/);
      expect(run.sizeBytes).toBeGreaterThan(50);
      lastRunId = run.id;
    }

    const diskFiles = readdirSync(apiBackupDir).filter((f) => f.endsWith('.vgbk'));
    expect(diskFiles).toHaveLength(2);

    // Download the latest local backup
    const dlRes = await app.inject({
      method: 'GET',
      url: `/api/admin/backups/runs/${lastRunId}/download`,
      headers: { cookie },
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.headers['content-disposition']).toContain('attachment; filename="vigiarr-backup-');
    expect(dlRes.rawPayload.subarray(0, VGBK_MAGIC.length).equals(VGBK_MAGIC)).toBe(true);

    // Verify by runId and by uploaded archiveBase64
    const verifyById = await app.inject({
      method: 'POST',
      url: '/api/admin/backups/verify',
      headers: { cookie },
      payload: { runId: lastRunId },
    });
    expect(verifyById.statusCode).toBe(200);
    expect(verifyById.json().valid).toBe(true);
    expect(verifyById.json().manifest.includes.db).toBe(true);

    const verifyByBuf = await app.inject({
      method: 'POST',
      url: '/api/admin/backups/verify',
      headers: { cookie },
      payload: { archiveBase64: dlRes.rawPayload.toString('base64') },
    });
    expect(verifyByBuf.statusCode).toBe(200);
    expect(verifyByBuf.json().valid).toBe(true);

    // Activity center recorded the backup runs
    const feed = activityFeed(deps, 'admin', { historyLimit: 10 });
    expect(feed.history.some((h) => h.kind === 'backup' && h.status === 'passed')).toBe(true);

    await app.close();
  });

  it('produces deterministic AWS SigV4 signatures and sends authenticated PUT requests to mock WebDAV and S3', async () => {
    // Deterministic AWS SigV4 check (same inputs => exact same signature, canonical request & headers)
    const fixedDate = new Date('2026-05-15T12:34:56Z');
    const s1 = signS3Request({
      method: 'PUT',
      url: 'https://r2.example.com/my-bucket/vigiarr/vigiarr-backup-20260515.vgbk',
      region: 'auto',
      accessKeyId: 'AKIAEXAMPLE123',
      secretAccessKey: 'SECRETKEYEXAMPLE456',
      payload: Buffer.from('hello-vault'),
      date: fixedDate,
      extraHeaders: { 'content-type': 'application/octet-stream' },
    });
    const s2 = signS3Request({
      method: 'PUT',
      url: 'https://r2.example.com/my-bucket/vigiarr/vigiarr-backup-20260515.vgbk',
      region: 'auto',
      accessKeyId: 'AKIAEXAMPLE123',
      secretAccessKey: 'SECRETKEYEXAMPLE456',
      payload: Buffer.from('hello-vault'),
      date: fixedDate,
      extraHeaders: { 'content-type': 'application/octet-stream' },
    });

    expect(s1.signature).toBe(s2.signature);
    expect(s1.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(s1.amzDate).toBe('20260515T123456Z');
    expect(s1.authorization).toContain('AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE123/20260515/auto/s3/aws4_request');
    expect(s1.authorization).toContain('SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date');
    expect(s1.headers['x-amz-content-sha256']).toBe(s1.payloadHash);

    // Changing any byte of payload changes payloadHash and signature
    const s3 = signS3Request({
      method: 'PUT',
      url: 'https://r2.example.com/my-bucket/vigiarr/vigiarr-backup-20260515.vgbk',
      region: 'auto',
      accessKeyId: 'AKIAEXAMPLE123',
      secretAccessKey: 'SECRETKEYEXAMPLE456',
      payload: Buffer.from('hello-vault-modified'),
      date: fixedDate,
      extraHeaders: { 'content-type': 'application/octet-stream' },
    });
    expect(s3.signature).not.toBe(s1.signature);

    // Mock S3 PUT
    const s3Calls: Array<{ url: string; method?: string; headers: Record<string, string>; redirect?: RequestRedirect }> = [];
    const mockS3Fetch = (async (url: string, init?: RequestInit) => {
      s3Calls.push({
        url: String(url),
        method: init?.method,
        headers: (init?.headers ?? {}) as Record<string, string>,
        redirect: init?.redirect,
      });
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;

    await uploadToS3(
      {
        endpoint: 'https://r2.example.com',
        bucket: 'my-bucket',
        region: 'auto',
        accessKeyId: 'AKIA123',
        secretAccessKey: 'SECRET456',
        prefix: 'homelab',
      },
      'vigiarr-backup-20260515-120000.vgbk',
      Buffer.from('payload-s3'),
      mockS3Fetch,
      fixedDate,
    );
    expect(s3Calls).toHaveLength(1);
    expect(s3Calls[0].method).toBe('PUT');
    expect(s3Calls[0].redirect).toBe('manual');
    expect(s3Calls[0].url).toBe('https://r2.example.com/my-bucket/homelab/vigiarr-backup-20260515-120000.vgbk');
    expect(s3Calls[0].headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA123\/20260515\/auto\/s3\/aws4_request/);
    expect(s3Calls[0].headers['x-amz-content-sha256']).toMatch(/^[0-9a-f]{64}$/);

    // Mock WebDAV PUT
    const davCalls: Array<{ url: string; method?: string; headers: Record<string, string>; redirect?: RequestRedirect }> = [];
    const mockDavFetch = (async (url: string, init?: RequestInit) => {
      davCalls.push({
        url: String(url),
        method: init?.method,
        headers: (init?.headers ?? {}) as Record<string, string>,
        redirect: init?.redirect,
      });
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;

    await uploadToWebDav(
      { url: 'https://dav.example.com/backups/', username: 'alice', password: 'pw!' },
      'vigiarr-backup-20260515-120000.vgbk',
      Buffer.from('payload-dav'),
      mockDavFetch,
    );
    expect(davCalls).toHaveLength(1);
    expect(davCalls[0].method).toBe('PUT');
    expect(davCalls[0].redirect).toBe('manual');
    expect(davCalls[0].url).toBe('https://dav.example.com/backups/vigiarr-backup-20260515-120000.vgbk');
    expect(davCalls[0].headers.Authorization).toBe(`Basic ${Buffer.from('alice:pw!').toString('base64')}`);
  });

  it('emits grave alert server:backup:failed:<id> when a backup target fails and runs due targets via tickScheduledBackups', async () => {
    let now = Date.UTC(2026, 6, 1, 3, 0, 0);
    const failFetch = (async () => new Response('Forbidden', { status: 403 })) as unknown as typeof fetch;
    const { app, deps } = await makeApp({
      clock: () => now,
      backupFetch: failFetch,
      monitor: { latest: () => ({ raid: [], disks: [] }), tick: async () => undefined } as never,
    });

    const target = createBackupTarget(
      deps.db,
      deps.config.secretKey,
      {
        name: 'Nextcloud WebDAV',
        kind: 'webdav',
        config: { url: 'https://cloud.example.com/dav', username: 'u', password: 'p' },
        includeDb: true,
        includeStacks: false,
        scheduleHours: 24,
        enabled: true,
      },
      now,
    );

    // tickScheduledBackups runs the due target (lastRunAt === null)
    const ran = await tickScheduledBackups(deps);
    expect(ran).toBe(1);

    const targets = listBackupTargets(deps.db, deps.config.secretKey);
    expect(targets[0].lastStatus).toBe('error');
    expect(targets[0].lastError).toBe('webdav_http_403');
    expect(listBackupRuns(deps.db)[0].status).toBe('failed');

    // Alert engine emits grave alert server:backup:failed:<id>
    const summary = await evaluateAlerts(deps);
    const alert = summary.alerts.find((a) => a.id === `server:backup:failed:${target.id}`);
    expect(alert).toBeDefined();
    expect(alert?.level).toBe('grave');
    expect(alert?.source).toBe('servidor');
    expect(alert?.detail).toContain('webdav_http_403');

    // Calling tickScheduledBackups again 1 hour later does not re-run (24h schedule)
    now += 3600_000;
    expect(await tickScheduledBackups(deps)).toBe(0);

    // Running manually with a healthy local target clears lastError and alert
    const okDir = makeTempDir('vigiarr-ok-');
    const localTarget = createBackupTarget(
      deps.db,
      deps.config.secretKey,
      { name: 'Local OK', kind: 'local', config: { path: okDir }, includeDb: true, includeStacks: false, scheduleHours: null },
      now,
    );
    const okRun = await runBackupTarget(deps, localTarget.id, null);
    expect(okRun.status).toBe('passed');
    expect(existsSync(join(okDir, okRun.filename!))).toBe(true);

    await app.close();
  });
});

describe('Wave 4 · Security Hardening (SEC-B4 & SEC-B5)', () => {
  it('SEC-B4: rejects cross-origin Referer when Origin is absent and rejects Origin: null, while allowing same-origin Referer', async () => {
    const { app, deps } = await makeApp();
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });

    // Cross-origin Referer with no Origin header -> 403 csrf
    const badRef = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { referer: 'https://evil.attacker.example/phish.html' },
      payload: { username: 'ana', password: FAMILY_PASS },
    });
    expect(badRef.statusCode).toBe(403);
    expect(badRef.json()).toEqual({ error: 'csrf' });

    // Origin: null -> 403 csrf
    const nullOrigin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: 'null' },
      payload: { username: 'ana', password: FAMILY_PASS },
    });
    expect(nullOrigin.statusCode).toBe(403);
    expect(nullOrigin.json()).toEqual({ error: 'csrf' });

    // Same-origin Referer with no Origin header -> 200 ok
    const okRef = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { host: 'localhost:80', referer: 'http://localhost:80/login' },
      payload: { username: 'ana', password: FAMILY_PASS },
    });
    expect(okRef.statusCode).toBe(200);

    // Neither Origin nor Referer (test/CLI) -> still allowed
    const noHeaders = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'ana', password: FAMILY_PASS },
    });
    expect(noHeaders.statusCode).toBe(200);

    await app.close();
  });

  it('SEC-B5: adds form-action self, Permissions-Policy, and strict sandbox CSP on photo endpoints', async () => {
    const dataDir = makeTempDir('vigiarr-secb5-');
    const { app, deps } = await makeApp({
      config: { secretKey: randomBytes(32), dataDir, port: 0, trustedProxies: [], lanCidrs: [] },
    });
    await createUser(deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: FAMILY_PASS } });
    const cookie = cookieOf(login);

    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.headers['content-security-policy']).toContain("form-action 'self'");
    expect(health.headers['content-security-policy']).toContain("img-src 'self' data: blob: https:");
    expect(health.headers['permissions-policy']).toContain('geolocation=()');
    expect(health.headers['permissions-policy']).toContain('microphone=(self)');
    expect(health.headers['permissions-policy']).toContain('camera=()');

    // Avisos photo endpoint sets strict sandbox CSP
    savePhoto(deps, 'alert-sec-b5', { body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), contentType: 'image/jpeg' });
    const key = photoKey('alert-sec-b5');
    const avisoPhoto = await app.inject({
      method: 'GET',
      url: `/api/avisos/foto/${key}`,
      headers: { cookie },
    });
    expect(avisoPhoto.statusCode).toBe(200);
    expect(avisoPhoto.headers['content-security-policy']).toBe("default-src 'none'; sandbox");

    // Camera event photo endpoint sets strict sandbox CSP
    const eventsDir = join(dataDir, 'camera-events');
    mkdirSync(eventsDir, { recursive: true });
    writeFileSync(join(eventsDir, 'ev1.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const inserted = deps.db
      .insert(onvifEvents)
      .values({
        cameraId: 'onvif:cam1',
        cameraName: 'Front',
        kind: 'motion',
        topic: null,
        photoFile: 'ev1.jpg',
        clipFile: null,
        createdAt: Date.now(),
      })
      .returning({ id: onvifEvents.id })
      .get();

    const camPhoto = await app.inject({
      method: 'GET',
      url: `/api/casa/camera-events/${inserted.id}/photo`,
      headers: { cookie },
    });
    expect(camPhoto.statusCode).toBe(200);
    expect(camPhoto.headers['content-security-policy']).toBe("default-src 'none'; sandbox");

    await app.close();
  });
});
