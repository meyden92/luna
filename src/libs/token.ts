import { randomBytes } from 'node:crypto';

// 64 characters of lower-case hex. `hashTokenKey` relies on the 256 random bits.
export function generateToken(): string {
  return randomBytes(32).toString('hex');
}
