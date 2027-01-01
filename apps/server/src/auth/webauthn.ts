import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import type { FastifyRequest } from 'fastify';

export const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const WEBAUTHN_MAX_CHALLENGES = 2048;
const RP_NAME = 'Vigiarr';

/** ASN.1 DER SubjectPublicKeyInfo prefix for uncompressed EC P-256 (prime256v1) keys (26 bytes). */
const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'hex');

interface StoredChallenge {
  challenge: string;
  kind: 'register' | 'login';
  userId?: number;
  rpId: string;
  origin: string;
  expiresAt: number;
}

const challenges = new Map<string, StoredChallenge>();

function sweepChallenges(now: number): void {
  for (const [k, v] of challenges) {
    if (v.expiresAt <= now) challenges.delete(k);
  }
  while (challenges.size >= WEBAUTHN_MAX_CHALLENGES) {
    const oldest = challenges.keys().next().value;
    if (oldest === undefined) break;
    challenges.delete(oldest);
  }
}

export function clearWebAuthnChallenges(): void {
  challenges.clear();
}

export function resolveRpInfo(req: FastifyRequest, publicUrl?: string): { rpId: string; origin: string; rpName: string } {
  const originHeader = typeof req.headers.origin === 'string' && req.headers.origin !== 'null' ? req.headers.origin : undefined;
  const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : undefined;

  let origin: string | undefined;
  if (publicUrl) {
    try {
      origin = new URL(publicUrl).origin;
    } catch {
      // Ignore malformed publicUrl.
    }
  }
  if (!origin && originHeader) {
    try {
      const u = new URL(originHeader);
      origin = u.origin;
    } catch {
      // Ignore malformed Origin header.
    }
  }
  if (!origin && hostHeader) {
    origin = `${req.protocol || 'http'}://${hostHeader}`;
  }
  origin ??= 'http://localhost';

  const rpId = new URL(origin).hostname;
  return { rpId, origin, rpName: RP_NAME };
}

export function issueChallenge(
  opts: { kind: 'register' | 'login'; userId?: number; rpId: string; origin: string },
  clock: () => number = Date.now,
): { challengeId: string; challenge: string } {
  const now = clock();
  sweepChallenges(now);
  const challengeId = randomBytes(16).toString('base64url');
  const challenge = randomBytes(32).toString('base64url');
  challenges.set(challengeId, {
    challenge,
    kind: opts.kind,
    userId: opts.userId,
    rpId: opts.rpId,
    origin: opts.origin,
    expiresAt: now + WEBAUTHN_CHALLENGE_TTL_MS,
  });
  return { challengeId, challenge };
}

export function consumeChallenge(
  challengeId: string,
  expectedKind: 'register' | 'login',
  clock: () => number = Date.now,
): StoredChallenge | null {
  const entry = challenges.get(challengeId);
  if (!entry) return null;
  challenges.delete(challengeId);
  if (entry.kind !== expectedKind || entry.expiresAt <= clock()) return null;
  return entry;
}

/** Converts raw 32-byte P-256 (x, y) coordinates into a PEM-encoded SubjectPublicKeyInfo key. */
export function coseP256CoordsToSpkiPem(x: Buffer, y: Buffer): string {
  if (x.length !== 32 || y.length !== 32) throw new Error('invalid_cose_key');
  const spkiDer = Buffer.concat([P256_SPKI_PREFIX, x, y]);
  const pub = createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
  return pub.export({ format: 'pem', type: 'spki' }).toString();
}

/** Converts a DER-encoded SPKI buffer (from browser `response.getPublicKey()`) into a validated EC SPKI PEM. */
export function spkiDerToPem(spkiDer: Buffer): string {
  const pub = createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
  if (pub.asymmetricKeyType !== 'ec') throw new Error('unsupported_key_type');
  return pub.export({ format: 'pem', type: 'spki' }).toString();
}

/** Minimal CBOR decoder supporting integers, byte strings, text strings, arrays, and maps (for WebAuthn attestation/COSE). */
function decodeCborValue(buf: Buffer, offset: number): { value: unknown; next: number } {
  if (offset >= buf.length) throw new Error('cbor_eof');
  const first = buf[offset++];
  const major = first >> 5;
  const additional = first & 0x1f;

  const readUint = (): number => {
    if (additional < 24) return additional;
    if (additional === 24) return buf[offset++];
    if (additional === 25) {
      const v = buf.readUInt16BE(offset);
      offset += 2;
      return v;
    }
    if (additional === 26) {
      const v = buf.readUInt32BE(offset);
      offset += 4;
      return v;
    }
    throw new Error('cbor_unsupported_len');
  };

  if (major === 0) return { value: readUint(), next: offset };
  if (major === 1) return { value: -1 - readUint(), next: offset };
  if (major === 2) {
    const len = readUint();
    const slice = buf.subarray(offset, offset + len);
    return { value: slice, next: offset + len };
  }
  if (major === 3) {
    const len = readUint();
    const str = buf.subarray(offset, offset + len).toString('utf8');
    return { value: str, next: offset + len };
  }
  if (major === 4) {
    const len = readUint();
    const arr: unknown[] = [];
    for (let i = 0; i < len; i++) {
      const item = decodeCborValue(buf, offset);
      arr.push(item.value);
      offset = item.next;
    }
    return { value: arr, next: offset };
  }
  if (major === 5) {
    const len = readUint();
    const map = new Map<unknown, unknown>();
    for (let i = 0; i < len; i++) {
      const k = decodeCborValue(buf, offset);
      const v = decodeCborValue(buf, k.next);
      map.set(k.value, v.value);
      offset = v.next;
    }
    return { value: map, next: offset };
  }
  if (major === 7) {
    if (additional === 20) return { value: false, next: offset };
    if (additional === 21) return { value: true, next: offset };
    if (additional === 22) return { value: null, next: offset };
  }
  throw new Error('cbor_unsupported_type');
}

/** Extracts `authData` bytes from a CBOR-encoded WebAuthn `attestationObject`. */
export function extractAuthDataFromAttestationObject(attestationObjBytes: Buffer): Buffer {
  const { value } = decodeCborValue(attestationObjBytes, 0);
  if (!(value instanceof Map)) throw new Error('invalid_attestation');
  const authData = value.get('authData');
  if (!Buffer.isBuffer(authData)) throw new Error('missing_auth_data');
  return authData;
}

/** Extracts credentialId and P-256 SPKI PEM from the attestedCredentialData section of `authenticatorData`. */
export function extractAttestedCredentialFromAuthData(authData: Buffer): { credentialId: string; publicKeyPem: string } {
  if (authData.length < 55) throw new Error('invalid_auth_data');
  const flags = authData[32];
  if ((flags & 0x40) === 0) throw new Error('missing_attested_cred_data');
  // 32 (rpIdHash) + 1 (flags) + 4 (signCount) + 16 (aaguid) = 53
  const credIdLen = authData.readUInt16BE(53);
  const coseOffset = 55 + credIdLen;
  if (credIdLen === 0 || coseOffset >= authData.length) throw new Error('invalid_auth_data');
  const credentialId = authData.subarray(55, coseOffset).toString('base64url');
  const { value } = decodeCborValue(authData, coseOffset);
  if (!(value instanceof Map)) throw new Error('invalid_cose_key');
  const kty = value.get(1);
  const alg = value.get(3);
  const crv = value.get(-1);
  const x = value.get(-2);
  const y = value.get(-3);
  if (kty !== 2 || alg !== -7 || crv !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y)) {
    throw new Error('unsupported_cose_key');
  }
  return { credentialId, publicKeyPem: coseP256CoordsToSpkiPem(x, y) };
}

/** Extracts a P-256 SPKI PEM from the attestedCredentialData section of `authenticatorData`. */
export function extractP256SpkiFromAuthData(authData: Buffer): string {
  return extractAttestedCredentialFromAuthData(authData).publicKeyPem;
}

function safeEqualStr(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

function verifyClientData(
  clientDataBytes: Buffer,
  expectedType: 'webauthn.create' | 'webauthn.get',
  expectedChallenge: string,
  expectedOrigin: string,
): { ok: true } | { ok: false; error: string } {
  let parsed: { type?: string; challenge?: string; origin?: string };
  try {
    parsed = JSON.parse(clientDataBytes.toString('utf8'));
  } catch {
    return { ok: false, error: 'invalid_client_data' };
  }
  if (parsed.type !== expectedType) return { ok: false, error: 'invalid_type' };
  if (typeof parsed.challenge !== 'string' || !safeEqualStr(parsed.challenge, expectedChallenge)) {
    return { ok: false, error: 'invalid_challenge' };
  }
  if (typeof parsed.origin !== 'string' || parsed.origin !== expectedOrigin) {
    return { ok: false, error: 'invalid_origin' };
  }
  return { ok: true };
}

function verifyRpIdHash(authData: Buffer, expectedRpId: string): boolean {
  if (authData.length < 37) return false;
  const expectedHash = createHash('sha256').update(expectedRpId, 'utf8').digest();
  return timingSafeEqual(authData.subarray(0, 32), expectedHash);
}

export interface RegistrationVerifyInput {
  id: string;
  clientDataJSON: string;
  authenticatorData?: string;
  attestationObject?: string;
  publicKeySpki?: string;
}

export function verifyRegistrationResponse(
  input: RegistrationVerifyInput,
  expected: { challenge: string; origin: string; rpId: string },
): { ok: true; credentialId: string; publicKeyPem: string; counter: number } | { ok: false; error: string } {
  const clientDataBytes = Buffer.from(input.clientDataJSON, 'base64url');
  const cd = verifyClientData(clientDataBytes, 'webauthn.create', expected.challenge, expected.origin);
  if (!cd.ok) return cd;

  let authData: Buffer;
  try {
    if (input.attestationObject) {
      authData = extractAuthDataFromAttestationObject(Buffer.from(input.attestationObject, 'base64url'));
    } else if (input.authenticatorData) {
      authData = Buffer.from(input.authenticatorData, 'base64url');
    } else {
      return { ok: false, error: 'missing_auth_data' };
    }
  } catch {
    return { ok: false, error: 'invalid_auth_data' };
  }

  if (!verifyRpIdHash(authData, expected.rpId)) return { ok: false, error: 'invalid_rp_id' };
  const flags = authData[32];
  if ((flags & 0x01) === 0) return { ok: false, error: 'user_not_present' };
  if ((flags & 0x04) === 0) return { ok: false, error: 'user_not_verified' };
  if ((flags & 0x40) === 0) return { ok: false, error: 'missing_attested_cred_data' };
  const counter = authData.readUInt32BE(33);

  let credentialId: string;
  let publicKeyPem: string;
  try {
    const attested = extractAttestedCredentialFromAuthData(authData);
    if (!safeEqualStr(attested.credentialId, input.id)) {
      return { ok: false, error: 'credential_id_mismatch' };
    }
    credentialId = attested.credentialId;
    publicKeyPem = attested.publicKeyPem;
    if (input.publicKeySpki) {
      const providedPem = spkiDerToPem(Buffer.from(input.publicKeySpki, 'base64url'));
      if (!safeEqualStr(providedPem, publicKeyPem)) {
        return { ok: false, error: 'public_key_mismatch' };
      }
    }
  } catch {
    return { ok: false, error: 'invalid_public_key' };
  }

  return { ok: true, credentialId, publicKeyPem, counter };
}

export interface AuthenticationVerifyInput {
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
}

export function verifyAuthenticationResponse(
  input: AuthenticationVerifyInput,
  stored: { publicKeyPem: string; counter: number },
  expected: { challenge: string; origin: string; rpId: string },
): { ok: true; newCounter: number } | { ok: false; error: string } {
  const clientDataBytes = Buffer.from(input.clientDataJSON, 'base64url');
  const cd = verifyClientData(clientDataBytes, 'webauthn.get', expected.challenge, expected.origin);
  if (!cd.ok) return cd;

  const authData = Buffer.from(input.authenticatorData, 'base64url');
  if (!verifyRpIdHash(authData, expected.rpId)) return { ok: false, error: 'invalid_rp_id' };

  const flags = authData[32];
  // Require both UP (0x01 - User Present) and UV (0x04 - User Verified)
  if ((flags & 0x01) === 0) return { ok: false, error: 'user_not_present' };
  if ((flags & 0x04) === 0) return { ok: false, error: 'user_not_verified' };

  const newCounter = authData.readUInt32BE(33);
  if ((stored.counter > 0 || newCounter > 0) && newCounter <= stored.counter) {
    return { ok: false, error: 'cloned_credential' };
  }

  const clientDataHash = createHash('sha256').update(clientDataBytes).digest();
  const signedData = Buffer.concat([authData, clientDataHash]);
  const signatureBytes = Buffer.from(input.signature, 'base64url');

  try {
    const pub = createPublicKey(stored.publicKeyPem);
    const valid = verify('sha256', signedData, pub, signatureBytes);
    if (!valid) return { ok: false, error: 'invalid_signature' };
  } catch {
    return { ok: false, error: 'invalid_signature' };
  }

  return { ok: true, newCounter };
}
