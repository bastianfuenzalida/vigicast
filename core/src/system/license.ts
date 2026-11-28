import { createPublicKey, verify } from 'node:crypto';

/**
 * License module stub (phase 3). Licenses are offline-verifiable Ed25519-signed tokens:
 *   base64url(JSON payload) + "." + base64url(signature)
 * payload = { licensee, installationId?, features: string[], maxScreens?, expiresAt? }
 * NOTHING is enforced yet: status() only reports.
 */
export interface LicensePayload {
  licensee: string;
  installationId?: string;
  features?: string[];
  maxScreens?: number;
  expiresAt?: number;
}

export interface LicenseStatus {
  state: 'unlicensed' | 'valid' | 'invalid' | 'expired' | 'unverifiable';
  enforced: false;
  payload?: LicensePayload;
  reason?: string;
}

export function checkLicense(
  key: string | null,
  installationId: string,
  publicKeyPem?: string,
): LicenseStatus {
  if (!key) return { state: 'unlicensed', enforced: false };
  const [p, s] = key.trim().split('.');
  if (!p || !s) return { state: 'invalid', enforced: false, reason: 'format' };
  let payload: LicensePayload;
  try {
    payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch {
    return { state: 'invalid', enforced: false, reason: 'payload' };
  }
  if (!publicKeyPem)
    return { state: 'unverifiable', enforced: false, payload, reason: 'no_public_key' };
  try {
    const ok = verify(
      null,
      Buffer.from(p),
      createPublicKey(publicKeyPem),
      Buffer.from(s, 'base64url'),
    );
    if (!ok) return { state: 'invalid', enforced: false, reason: 'signature' };
  } catch {
    return { state: 'invalid', enforced: false, reason: 'signature' };
  }
  if (payload.installationId && payload.installationId !== installationId) {
    return { state: 'invalid', enforced: false, payload, reason: 'installation_mismatch' };
  }
  if (payload.expiresAt && payload.expiresAt < Date.now())
    return { state: 'expired', enforced: false, payload };
  return { state: 'valid', enforced: false, payload };
}
