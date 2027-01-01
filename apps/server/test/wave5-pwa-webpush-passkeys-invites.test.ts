import {
  createDecipheriv,
  createECDH,
  createHash,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { makeApp } from './helpers.js';
import { ADMIN_PASS, FAMILY_PASS, adminCookie, cookieOf, loginCookie, withUsers } from './auth-helpers.js';
import { createUser } from '../src/users/repo.js';
import { loadConfig } from '../src/config.js';
import { auditLog, pushSubscriptions } from '../src/db/schema.js';
import {
  encryptWebPushPayload,
  getOrCreateVapidKeys,
  savePushSubscription,
  sendWebPush,
  validatePushEndpoint,
} from '../src/notifications/webpush.js';
import { dispatchAlerts, resetSentHistory } from '../src/notifications/dispatcher.js';
import { saveNotificationSettings } from '../src/notifications/store.js';
import {
  clearWebAuthnChallenges,
  coseP256CoordsToSpkiPem,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '../src/auth/webauthn.js';

const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex');

/** Independent RFC 8291 aes128gcm decryptor to verify server encryption byte-for-byte. */
function decryptRfc8291(body: Buffer, uaEcdh: ReturnType<typeof createECDH>, authSecret: Buffer): string {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  expect(rs).toBe(4096);
  const idLen = body[20];
  expect(idLen).toBe(65);
  const asPublic = body.subarray(21, 21 + idLen);
  const ciphertext = body.subarray(21 + idLen);

  const uaPublic = uaEcdh.getPublicKey();
  const ecdhSecret = uaEcdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const tag = ciphertext.subarray(ciphertext.length - 16);
  const enc = ciphertext.subarray(0, ciphertext.length - 16);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const plainPadded = Buffer.concat([decipher.update(enc), decipher.final()]);
  // Final record delimiter is 0x02 followed by optional 0x00 padding
  let end = plainPadded.length - 1;
  while (end >= 0 && plainPadded[end] === 0) end--;
  expect(plainPadded[end]).toBe(0x02);
  return plainPadded.subarray(0, end).toString('utf8');
}

function makeSubscriberKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh,
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: auth.toString('base64url'),
    authBuf: auth,
  };
}

function buildAuthData(rpId: string, flags: number, counter: number, extra: Buffer = Buffer.alloc(0)): Buffer {
  const rpIdHash = createHash('sha256').update(rpId, 'utf8').digest();
  const flagsBuf = Buffer.from([flags]);
  const counterBuf = Buffer.alloc(4);
  counterBuf.writeUInt32BE(counter, 0);
  return Buffer.concat([rpIdHash, flagsBuf, counterBuf, extra]);
}

function encodeCoseP256Key(x: Buffer, y: Buffer): Buffer {
  // CBOR map(5): { 1: 2, 3: -7, -1: 1, -2: bstr(32), -3: bstr(32) }
  return Buffer.concat([
    Buffer.from([0xa5]),
    Buffer.from([0x01, 0x02]),
    Buffer.from([0x03, 0x26]),
    Buffer.from([0x20, 0x01]),
    Buffer.from([0x21, 0x58, 0x20]),
    x,
    Buffer.from([0x22, 0x58, 0x20]),
    y,
  ]);
}

function buildAttestedAuthData(rpId: string, flags: number, counter: number, credIdBuf: Buffer, pubKey: ReturnType<typeof createPublicKey>): Buffer {
  const jwk = pubKey.export({ format: 'jwk' });
  const aaguid = Buffer.alloc(16);
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(credIdBuf.length, 0);
  const cose = encodeCoseP256Key(Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url'));
  return buildAuthData(rpId, flags, counter, Buffer.concat([aaguid, lenBuf, credIdBuf, cose]));
}

afterEach(() => {
  resetSentHistory();
  clearWebAuthnChallenges();
});

describe('Wave 5 · B3 PWA assets & Native VAPID Web Push (RFC 8291)', () => {
  it('ships installable PWA manifest.webmanifest, sw.js and mobile meta tags in index.html', () => {
    const webDir = join(process.cwd(), '..', 'web');
    const manifestPath = join(webDir, 'public', 'manifest.webmanifest');
    const swPath = join(webDir, 'public', 'sw.js');
    const htmlPath = join(webDir, 'index.html');

    expect(existsSync(manifestPath)).toBe(true);
    expect(existsSync(swPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(manifest.name).toBe('Vigiarr');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.icons.some((i: any) => i.src === '/vigiarr.png')).toBe(true);

    const sw = readFileSync(swPath, 'utf8');
    expect(sw).toContain("addEventListener('push'");
    expect(sw).toContain("addEventListener('notificationclick'");
    expect(sw).toContain('/api/hooks/boton/');

    const html = readFileSync(htmlPath, 'utf8');
    expect(html).toContain('manifest.webmanifest');
    expect(html).toContain('apple-mobile-web-app-capable');
  });

  it('generates & persists VAPID keys, encrypts RFC 8291 aes128gcm, signs valid ES256 JWT, blocks SSRF and auto-cleans 410 Gone', async () => {
    const { deps, app } = await withUsers();
    const vapid1 = getOrCreateVapidKeys(deps.db, deps.config.secretKey);
    const vapid2 = getOrCreateVapidKeys(deps.db, deps.config.secretKey);
    expect(vapid1.publicKey).toBe(vapid2.publicKey);
    const rawPub = Buffer.from(vapid1.publicKey, 'base64url');
    expect(rawPub.length).toBe(65);
    expect(rawPub[0]).toBe(0x04);

    // SSRF validation rejects non-HTTPS & private/local addresses
    expect(validatePushEndpoint('http://fcm.googleapis.com/push/1').ok).toBe(false);
    expect(validatePushEndpoint('https://127.0.0.1/push').ok).toBe(false);
    expect(validatePushEndpoint('https://192.168.1.50/push').ok).toBe(false);
    expect(validatePushEndpoint('https://localhost/push').ok).toBe(false);
    expect(validatePushEndpoint('https://fcm.googleapis.com/fcm/send/abc').ok).toBe(true);

    // RFC 8291 encryption & ES256 VAPID JWT cryptographic verification
    const sub = makeSubscriberKeys();
    const endpoint = 'https://fcm.googleapis.com/fcm/send/test-device-1';
    savePushSubscription(deps.db, 1, { endpoint, p256dh: sub.p256dh, auth: sub.auth });

    const captured: { url: string; headers: Record<string, string>; body: Buffer }[] = [];
    const okFetch = (async (url: string | URL, init?: RequestInit) => {
      captured.push({
        url: String(url),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: Buffer.from(init?.body as Uint8Array),
      });
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;

    const payload = { title: 'Alerta NAS', body: 'Disco /dev/sda degradado', url: '/servidor', tag: 'disk-1' };
    const res = await sendWebPush({ endpoint, p256dh: sub.p256dh, auth: sub.auth }, payload, vapid1, {
      db: deps.db,
      fetchImpl: okFetch,
    });
    expect(res.ok).toBe(true);
    expect(captured).toHaveLength(1);
    expect(captured[0].headers['content-encoding']).toBe('aes128gcm');
    expect(captured[0].headers['ttl']).toBe('86400');

    // Verify RFC 8291 decryption with subscriber's private ECDH key
    const decrypted = JSON.parse(decryptRfc8291(captured[0].body, sub.ecdh, sub.authBuf));
    expect(decrypted).toEqual(payload);

    // Verify VAPID JWT ES256 signature with VAPID public key
    const authHeader = captured[0].headers['authorization'];
    const match = /^vapid t=([^,]+),\s*k=(.+)$/.exec(authHeader);
    expect(match).not.toBeNull();
    expect(match![2]).toBe(vapid1.publicKey);
    const [hB64, pB64, sigB64] = match![1].split('.');
    const jwtPayload = JSON.parse(Buffer.from(pB64, 'base64url').toString('utf8'));
    expect(jwtPayload.aud).toBe('https://fcm.googleapis.com');
    expect(jwtPayload.sub).toBe('mailto:admin@vigiarr.local');

    const spkiDer = Buffer.concat([P256_SPKI_PREFIX, rawPub.subarray(1)]);
    const vapidPubObj = createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
    const sigOk = verify(
      'sha256',
      Buffer.from(`${hB64}.${pB64}`, 'utf8'),
      { key: vapidPubObj, dsaEncoding: 'ieee-p1363' },
      Buffer.from(sigB64, 'base64url'),
    );
    expect(sigOk).toBe(true);

    // HTTP 410 Gone automatically deletes expired subscription from push_subscriptions
    const goneFetch = (async () => new Response('Gone', { status: 410 })) as unknown as typeof fetch;
    const resGone = await sendWebPush({ endpoint, p256dh: sub.p256dh, auth: sub.auth }, payload, vapid1, {
      db: deps.db,
      fetchImpl: goneFetch,
    });
    expect(resGone.ok).toBe(false);
    expect(resGone.gone).toBe(true);
    const remaining = deps.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint)).all();
    expect(remaining).toHaveLength(0);

    // Verify encryptWebPushPayload rejects invalid keys
    expect(() => encryptWebPushPayload('hi', 'short', sub.auth)).toThrow();

    await app.close();
  });

  it('handles /api/account/push/* routes and dispatches alerts respecting roles & quiet hours', async () => {
    const sentEndpoints: string[] = [];
    const mockFetch = (async (url: string | URL) => {
      sentEndpoints.push(String(url));
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;

    const ctx = await makeApp({ notificationsFetch: mockFetch });
    const admin = await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });
    const family = await createUser(ctx.deps.db, { username: 'ana', password: FAMILY_PASS, role: 'family' });
    const aCookie = await adminCookie(ctx.app);
    const fCookie = await loginCookie(ctx.app, 'ana', FAMILY_PASS);

    const keyRes = await ctx.app.inject({ method: 'GET', url: '/api/account/push/vapid-public-key', headers: { cookie: aCookie } });
    expect(keyRes.statusCode).toBe(200);
    expect(Buffer.from(keyRes.json().publicKey, 'base64url').length).toBe(65);

    const adminSub = makeSubscriberKeys();
    const familySub = makeSubscriberKeys();

    // Reject private endpoint (SSRF)
    const badSub = await ctx.app.inject({
      method: 'POST',
      url: '/api/account/push/subscribe',
      headers: { cookie: aCookie },
      payload: { endpoint: 'https://192.168.1.1/push', keys: { p256dh: adminSub.p256dh, auth: adminSub.auth } },
    });
    expect(badSub.statusCode).toBe(400);

    // Subscribe admin and family devices
    expect(
      (
        await ctx.app.inject({
          method: 'POST',
          url: '/api/account/push/subscribe',
          headers: { cookie: aCookie },
          payload: { endpoint: 'https://push.example.com/admin-1', keys: { p256dh: adminSub.p256dh, auth: adminSub.auth } },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await ctx.app.inject({
          method: 'POST',
          url: '/api/account/push/subscribe',
          headers: { cookie: fCookie },
          payload: { endpoint: 'https://push.example.com/family-1', keys: { p256dh: familySub.p256dh, auth: familySub.auth } },
        })
      ).statusCode,
    ).toBe(201);

    // Test push endpoint
    const testRes = await ctx.app.inject({ method: 'POST', url: '/api/account/push/test', headers: { cookie: aCookie }, payload: {} });
    expect(testRes.statusCode).toBe(200);
    expect(testRes.json().ok).toBe(true);
    expect(sentEndpoints).toContain('https://push.example.com/admin-1');

    // Server alert goes ONLY to admin, NOT family
    sentEndpoints.length = 0;
    await dispatchAlerts(ctx.deps, [
      {
        id: 'servidor:disk:full',
        level: 'grave',
        source: 'servidor',
        title: 'Disco lleno',
        detail: '/data al 95%',
        timestamp: Date.now(),
        icon: 'storage',
        href: '/servidor',
      },
    ]);
    expect(sentEndpoints).toEqual(['https://push.example.com/admin-1']);

    // Home alert goes to both admin and family
    sentEndpoints.length = 0;
    await dispatchAlerts(ctx.deps, [
      {
        id: 'casa:leak:kitchen',
        level: 'critico',
        source: 'casa',
        title: 'Fuga de agua',
        detail: 'Sensor cocina activo',
        timestamp: Date.now(),
        icon: 'water_drop',
        href: '/casa',
      },
    ]);
    expect(sentEndpoints.sort()).toEqual(['https://push.example.com/admin-1', 'https://push.example.com/family-1']);

    // Quiet hours suppress non-critical alerts
    sentEndpoints.length = 0;
    saveNotificationSettings(
      ctx.deps.db,
      {
        quietHoursEnabled: true,
        quietHoursStart: '00:00',
        quietHoursEnd: '23:59',
        bypassQuietForCritical: false,
      },
      ctx.deps.config.secretKey,
    );
    await dispatchAlerts(ctx.deps, [
      {
        id: 'casa:door:open',
        level: 'aviso',
        source: 'casa',
        title: 'Puerta abierta',
        detail: 'Entrada principal',
        timestamp: Date.now(),
        icon: 'door_open',
        href: '/casa',
      },
    ]);
    expect(sentEndpoints).toEqual([]);

    // Unsubscribe
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: '/api/account/push/subscribe',
      headers: { cookie: fCookie },
      payload: { endpoint: 'https://push.example.com/family-1' },
    });
    expect(delRes.statusCode).toBe(204);
    expect(ctx.deps.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, family.id)).all()).toHaveLength(0);
    expect(admin.id).toBeGreaterThan(0);

    await ctx.app.close();
  });
});

describe('Wave 5 · B5 One-Time QR Family Invites', () => {
  it('completes POST invite -> GET validate -> POST accept -> rejects reuse with 410 and respects expiry', async () => {
    let now = 1_700_000_000_000;
    const ctx = await makeApp({ clock: () => now });
    await createUser(ctx.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' }, () => now);
    const aCookie = await adminCookie(ctx.app);

    // Create QR invite with seerrUserId and granular permissions
    const createRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/admin/users/invites',
      headers: { cookie: aCookie, host: 'vigiarr.home' },
      payload: {
        role: 'family',
        seerrUserId: 42,
        permissions: { modules: ['casa', 'multimedia'], canControlDocker: false },
        expiresInHours: 48,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const inv = createRes.json();
    expect(inv.token).toBeTruthy();
    expect(inv.inviteUrl).toContain(`/invitacion/${inv.token}`);
    expect(inv.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    // List invites
    const listRes = await ctx.app.inject({ method: 'GET', url: '/api/admin/users/invites', headers: { cookie: aCookie } });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json()).toHaveLength(1);
    expect(listRes.json()[0].status).toBe('active');

    // Public validate
    const checkRes = await ctx.app.inject({ method: 'GET', url: `/api/auth/invite/${inv.token}` });
    expect(checkRes.statusCode).toBe(200);
    expect(checkRes.json()).toMatchObject({ valid: true, role: 'family' });

    // Accept invite -> creates user, applies seerrUserId + permissions, sets session cookie
    const acceptRes = await ctx.app.inject({
      method: 'POST',
      url: `/api/auth/invite/${inv.token}/accept`,
      payload: { username: 'carlos', password: 'mi-password-segura-123' },
    });
    expect(acceptRes.statusCode).toBe(201);
    expect(acceptRes.json().next).toBe('done');
    expect(acceptRes.json().user).toMatchObject({
      username: 'carlos',
      role: 'family',
      seerrUserId: 42,
      permissions: { modules: ['casa', 'multimedia'], canControlDocker: false },
    });
    const userCookie = cookieOf(acceptRes);
    expect(userCookie).not.toBe('');

    const meRes = await ctx.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: userCookie } });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().username).toBe('carlos');

    // Second accept or validate attempt MUST be rejected with 410 Gone
    const reuseCheck = await ctx.app.inject({ method: 'GET', url: `/api/auth/invite/${inv.token}` });
    expect(reuseCheck.statusCode).toBe(410);
    const reuseAccept = await ctx.app.inject({
      method: 'POST',
      url: `/api/auth/invite/${inv.token}/accept`,
      payload: { username: 'intruso', password: 'otra-password-larga' },
    });
    expect(reuseAccept.statusCode).toBe(410);

    // Unknown token -> 404
    const unknownRes = await ctx.app.inject({ method: 'GET', url: '/api/auth/invite/does-not-exist' });
    expect(unknownRes.statusCode).toBe(404);

    // Expired invite -> 410
    const inv2 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/admin/users/invites',
        headers: { cookie: aCookie },
        payload: { role: 'family', expiresInHours: 1 },
      })
    ).json();
    now += 2 * 60 * 60 * 1000;
    const expRes = await ctx.app.inject({ method: 'GET', url: `/api/auth/invite/${inv2.token}` });
    expect(expRes.statusCode).toBe(410);

    // Revoke invite
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/admin/users/invites/${inv2.id}`,
      headers: { cookie: aCookie },
    });
    expect(delRes.statusCode).toBe(204);

    // Audit log recorded invite creation & acceptance
    const logs = ctx.deps.db.select().from(auditLog).all().map((l) => l.action);
    expect(logs).toContain('user.invite_create');
    expect(logs).toContain('user.invite_accept');

    await ctx.app.close();
  });
});

describe('Wave 5 · B5 WebAuthn Passkeys (FIDO2 ES256 P-256)', () => {
  it('registers a real P-256 passkey, authenticates into a full totpPassed session, and rejects tampered signatures/origins/counters', async () => {
    const { app, deps } = await withUsers();
    const aCookie = await adminCookie(app);
    const origin = 'https://vigiarr.example.com';
    const rpId = 'vigiarr.example.com';

    // 1. Request registration options
    const optRes = await app.inject({
      method: 'POST',
      url: '/api/account/passkeys/register/options',
      headers: { cookie: aCookie, origin, host: rpId },
    });
    expect(optRes.statusCode).toBe(200);
    const regOpts = optRes.json();
    expect(regOpts.rp.id).toBe(rpId);

    // Generate a real ECDSA P-256 authenticator key pair
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
    const credIdBuf = randomBytes(32);
    const credId = credIdBuf.toString('base64url');
    const regClientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge: regOpts.challenge, origin }),
      'utf8',
    ).toString('base64url');
    const regAuthData = buildAttestedAuthData(rpId, 0x45, 1, credIdBuf, publicKey).toString('base64url');

    // 2. Complete registration
    const regVerify = await app.inject({
      method: 'POST',
      url: '/api/account/passkeys/register/verify',
      headers: { cookie: aCookie, origin, host: rpId },
      payload: {
        challengeId: regOpts.challengeId,
        id: credId,
        name: 'MacBook TouchID',
        clientDataJSON: regClientData,
        authenticatorData: regAuthData,
        publicKeySpki: spkiDer.toString('base64url'),
      },
    });
    expect(regVerify.statusCode).toBe(201);
    expect(regVerify.json().name).toBe('MacBook TouchID');

    // List registered passkeys
    const listRes = await app.inject({ method: 'GET', url: '/api/account/passkeys', headers: { cookie: aCookie } });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json()).toHaveLength(1);

    // 3. Authenticate with Passkey (no password, no TOTP required -> totpPassed: true)
    const loginOptRes = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/options',
      headers: { origin, host: rpId },
      payload: { username: 'admin' },
    });
    expect(loginOptRes.statusCode).toBe(200);
    const loginOpts = loginOptRes.json();
    // Discoverable passkeys: allowCredentials stays empty to prevent username/credential enumeration
    expect(loginOpts.allowCredentials).toEqual([]);

    const loginClientDataBytes = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: loginOpts.challenge, origin }),
      'utf8',
    );
    const loginAuthDataBytes = buildAuthData(rpId, 0x05, 2); // UP (0x01) + UV (0x04), counter = 2 > 1
    const clientDataHash = createHash('sha256').update(loginClientDataBytes).digest();
    const sigBytes = sign('sha256', Buffer.concat([loginAuthDataBytes, clientDataHash]), privateKey);

    const loginVerify = await app.inject({
      method: 'POST',
      url: '/api/auth/passkey/verify',
      headers: { origin, host: rpId },
      payload: {
        challengeId: loginOpts.challengeId,
        id: credId,
        clientDataJSON: loginClientDataBytes.toString('base64url'),
        authenticatorData: loginAuthDataBytes.toString('base64url'),
        signature: sigBytes.toString('base64url'),
      },
    });
    expect(loginVerify.statusCode).toBe(200);
    expect(loginVerify.json()).toEqual({ next: 'done' });
    const passkeyCookie = cookieOf(loginVerify);
    expect(passkeyCookie).not.toBe('');

    // Verify admin session has totpPassed: true (can access /api/admin/users directly)
    const adminCheck = await app.inject({ method: 'GET', url: '/api/admin/users', headers: { cookie: passkeyCookie } });
    expect(adminCheck.statusCode).toBe(200);

    // 4. Reject forged signature, spoofed origin, missing UV, and regressed counter
    const jwk = publicKey.export({ format: 'jwk' });
    const pemFromCose = coseP256CoordsToSpkiPem(Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url'));

    // Forged signature (signed with a different key)
    const attacker = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const badSig = sign('sha256', Buffer.concat([loginAuthDataBytes, clientDataHash]), attacker.privateKey);
    expect(
      verifyAuthenticationResponse(
        {
          clientDataJSON: loginClientDataBytes.toString('base64url'),
          authenticatorData: buildAuthData(rpId, 0x05, 3).toString('base64url'),
          signature: badSig.toString('base64url'),
        },
        { publicKeyPem: pemFromCose, counter: 2 },
        { challenge: loginOpts.challenge, origin, rpId },
      ),
    ).toEqual({ ok: false, error: 'invalid_signature' });

    // Spoofed origin
    const evilClientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: loginOpts.challenge, origin: 'https://evil.attacker' }),
      'utf8',
    ).toString('base64url');
    expect(
      verifyAuthenticationResponse(
        {
          clientDataJSON: evilClientData,
          authenticatorData: buildAuthData(rpId, 0x05, 3).toString('base64url'),
          signature: sigBytes.toString('base64url'),
        },
        { publicKeyPem: pemFromCose, counter: 2 },
        { challenge: loginOpts.challenge, origin, rpId },
      ),
    ).toEqual({ ok: false, error: 'invalid_origin' });

    // Missing UV flag (UP only = 0x01)
    expect(
      verifyAuthenticationResponse(
        {
          clientDataJSON: loginClientDataBytes.toString('base64url'),
          authenticatorData: buildAuthData(rpId, 0x01, 3).toString('base64url'),
          signature: sigBytes.toString('base64url'),
        },
        { publicKeyPem: pemFromCose, counter: 2 },
        { challenge: loginOpts.challenge, origin, rpId },
      ),
    ).toEqual({ ok: false, error: 'user_not_verified' });

    // Cloned / regressed counter (counter 2 <= stored 2)
    expect(
      verifyAuthenticationResponse(
        {
          clientDataJSON: loginClientDataBytes.toString('base64url'),
          authenticatorData: buildAuthData(rpId, 0x05, 2).toString('base64url'),
          signature: sigBytes.toString('base64url'),
        },
        { publicKeyPem: pemFromCose, counter: 2 },
        { challenge: loginOpts.challenge, origin, rpId },
      ),
    ).toEqual({ ok: false, error: 'cloned_credential' });

    // Spoofed origin during registration
    expect(
      verifyRegistrationResponse(
        {
          id: 'bad-id',
          clientDataJSON: Buffer.from(
            JSON.stringify({ type: 'webauthn.create', challenge: regOpts.challenge, origin: 'https://evil.example' }),
            'utf8',
          ).toString('base64url'),
          authenticatorData: regAuthData,
          publicKeySpki: spkiDer.toString('base64url'),
        },
        { challenge: regOpts.challenge, origin, rpId },
      ),
    ).toEqual({ ok: false, error: 'invalid_origin' });

    // 5. Delete passkey
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/account/passkeys/${encodeURIComponent(credId)}`,
      headers: { cookie: passkeyCookie },
    });
    expect(delRes.statusCode).toBe(204);
    expect(deps.db.select().from(auditLog).all().some((a) => a.action === 'auth.passkey_login')).toBe(true);

    await app.close();
  });
});

describe('Wave 5 · B5 Trusted-Proxy SSO (VIGIARR_SSO_HEADER)', () => {
  it('ignores VIGIARR_SSO_HEADER in loadConfig when VIGIARR_TRUSTED_PROXIES is empty and enables it when set', () => {
    const secret = randomBytes(32).toString('base64');
    const cNoProxy = loadConfig({ VIGIARR_SECRET_KEY: secret, VIGIARR_SSO_HEADER: 'Remote-User' });
    expect(cNoProxy.ssoHeader).toBeUndefined();

    const cWithProxy = loadConfig({
      VIGIARR_SECRET_KEY: secret,
      VIGIARR_TRUSTED_PROXIES: '127.0.0.1,10.0.0.0/8',
      VIGIARR_SSO_HEADER: 'X-Authentik-Username',
    });
    expect(cWithProxy.ssoHeader).toBe('x-authentik-username');
  });

  it('auto-authenticates existing user via SSO header when peer is a trusted proxy, and rejects when trustedProxies is empty', async () => {
    // 1. Trusted proxy configured -> SSO works on /api/auth/sso and /api/me
    const trusted = await makeApp({
      config: {
        secretKey: randomBytes(32),
        dataDir: '/tmp',
        port: 0,
        trustedProxies: ['127.0.0.1'],
        lanCidrs: [],
        ssoHeader: 'remote-user',
      },
    });
    await createUser(trusted.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });

    const ssoRes = await trusted.app.inject({
      method: 'GET',
      url: '/api/auth/sso',
      headers: { 'remote-user': 'admin' },
    });
    expect(ssoRes.statusCode).toBe(200);
    expect(ssoRes.json().user.username).toBe('admin');
    const ssoCookie = cookieOf(ssoRes);
    expect(ssoCookie).not.toBe('');

    // Session created by SSO has totpPassed: true
    const adminApi = await trusted.app.inject({ method: 'GET', url: '/api/admin/users', headers: { cookie: ssoCookie } });
    expect(adminApi.statusCode).toBe(200);

    // /api/me auto-authenticates without cookie when header arrives from trusted proxy
    const meAuto = await trusted.app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { 'remote-user': 'admin' },
    });
    expect(meAuto.statusCode).toBe(200);
    expect(meAuto.json().username).toBe('admin');
    expect(cookieOf(meAuto)).not.toBe('');
    expect(trusted.deps.db.select().from(auditLog).all().some((a) => a.action === 'auth.sso_login')).toBe(true);
    await trusted.app.close();

    // 2. Empty trustedProxies -> SSO MUST be rejected even if header is spoofed
    const untrusted = await makeApp({
      config: {
        secretKey: randomBytes(32),
        dataDir: '/tmp',
        port: 0,
        trustedProxies: [],
        lanCidrs: [],
        ssoHeader: 'remote-user',
      },
    });
    await createUser(untrusted.deps.db, { username: 'admin', password: ADMIN_PASS, role: 'admin' });

    const badSso = await untrusted.app.inject({
      method: 'GET',
      url: '/api/auth/sso',
      headers: { 'remote-user': 'admin' },
    });
    expect(badSso.statusCode).toBe(403);
    expect(cookieOf(badSso)).toBe('');

    const badMe = await untrusted.app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { 'remote-user': 'admin' },
    });
    expect(badMe.statusCode).toBe(401);
    await untrusted.app.close();
  });
});
