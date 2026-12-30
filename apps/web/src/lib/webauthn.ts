/** Helpers for WebAuthn (Passkeys) and Web Push base64url conversions in the browser. */

export function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const pad = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function bufferToBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isWebAuthnSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.PublicKeyCredential !== 'undefined' && !!navigator.credentials;
}

export function isWebPushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export interface PasskeyRegisterOptionsResponse {
  challengeId: string;
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>;
  timeout: number;
  attestation: AttestationConveyancePreference;
  authenticatorSelection: AuthenticatorSelectionCriteria;
  excludeCredentials: Array<{ id: string; type: 'public-key' }>;
}

export async function createBrowserPasskey(opts: PasskeyRegisterOptionsResponse) {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: base64UrlToUint8Array(opts.challenge) as BufferSource,
      rp: opts.rp,
      user: {
        id: base64UrlToUint8Array(opts.user.id) as BufferSource,
        name: opts.user.name,
        displayName: opts.user.displayName,
      },
      pubKeyCredParams: opts.pubKeyCredParams,
      timeout: opts.timeout,
      attestation: opts.attestation,
      authenticatorSelection: opts.authenticatorSelection,
      excludeCredentials: opts.excludeCredentials.map((c) => ({
        id: base64UrlToUint8Array(c.id) as BufferSource,
        type: 'public-key' as const,
      })),
    },
  })) as PublicKeyCredential | null;

  if (!cred) throw new Error('passkey_cancelled');
  const res = cred.response as AuthenticatorAttestationResponse;
  const spki = typeof res.getPublicKey === 'function' ? res.getPublicKey() : null;
  const authData = typeof res.getAuthenticatorData === 'function' ? res.getAuthenticatorData() : null;

  return {
    challengeId: opts.challengeId,
    id: cred.id || bufferToBase64Url(cred.rawId),
    clientDataJSON: bufferToBase64Url(res.clientDataJSON),
    attestationObject: bufferToBase64Url(res.attestationObject),
    ...(authData ? { authenticatorData: bufferToBase64Url(authData) } : {}),
    ...(spki ? { publicKeySpki: bufferToBase64Url(spki) } : {}),
  };
}

export interface PasskeyLoginOptionsResponse {
  challengeId: string;
  challenge: string;
  rpId: string;
  timeout: number;
  userVerification: UserVerificationRequirement;
  allowCredentials: Array<{ id: string; type: 'public-key' }>;
}

export async function getBrowserPasskeyAssertion(opts: PasskeyLoginOptionsResponse) {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: base64UrlToUint8Array(opts.challenge) as BufferSource,
      rpId: opts.rpId,
      timeout: opts.timeout,
      userVerification: opts.userVerification,
      allowCredentials: opts.allowCredentials.map((c) => ({
        id: base64UrlToUint8Array(c.id) as BufferSource,
        type: 'public-key' as const,
      })),
    },
  })) as PublicKeyCredential | null;

  if (!cred) throw new Error('passkey_cancelled');
  const res = cred.response as AuthenticatorAssertionResponse;
  return {
    challengeId: opts.challengeId,
    id: cred.id || bufferToBase64Url(cred.rawId),
    clientDataJSON: bufferToBase64Url(res.clientDataJSON),
    authenticatorData: bufferToBase64Url(res.authenticatorData),
    signature: bufferToBase64Url(res.signature),
  };
}
