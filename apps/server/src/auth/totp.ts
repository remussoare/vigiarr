import { generateSecret, generateURI, verify } from 'otplib';

export function newTotpSecret(): string {
  return generateSecret();
}

export function otpauthUrl(username: string, secret: string): string {
  return generateURI({ issuer: 'Vigiarr', label: username, secret });
}

/**
 * Accepts the current step and ±1 (30 s) to tolerate clock drift.
 * Returns the step used, or null. Rejects steps <= afterTimeStep (a code is never reused).
 */
export async function verifyTotp(secret: string, code: string, afterTimeStep?: number | null): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  try {
    const r = await verify({ secret, token: code, epochTolerance: 30, ...(afterTimeStep != null ? { afterTimeStep } : {}) });
    return r.valid ? ((r as { timeStep?: number }).timeStep ?? null) : null;
  } catch {
    return null;
  }
}
