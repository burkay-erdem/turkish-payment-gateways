import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export type Encoding = 'hex' | 'base64';

export function sha1(data: string, encoding: Encoding = 'hex'): string {
  return createHash('sha1').update(data, 'utf8').digest(encoding);
}

export function sha512(data: string, encoding: Encoding = 'hex'): string {
  return createHash('sha512').update(data, 'utf8').digest(encoding);
}

export function hmacSha256(key: string, data: string, encoding: Encoding = 'base64'): string {
  return createHmac('sha256', key).update(data, 'utf8').digest(encoding);
}

/**
 * Constant-time string comparison. Use it for every signature check so an
 * attacker cannot learn a valid hash byte by byte from response timings.
 */
export function safeEqual(a: string | undefined | null, b: string | undefined | null): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
