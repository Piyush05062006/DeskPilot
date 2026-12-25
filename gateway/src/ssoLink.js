// Sign-in links are signed with their own key, so a link can never be used as a login token.
import { createHmac } from 'node:crypto';
import { config } from './config.js';
import { redis } from './redis.js';

export const LINK_SECONDS = 60;
export const linkSecret = createHmac('sha256', config.jwtSecret).update('sign-in link').digest('hex');

const used = new Map(); // link ID -> when it expires

// True the first time a link is used.
export async function useOnce(id) {
  if (redis) return (await redis.set(`sso:${id}`, '1', { NX: true, EX: LINK_SECONDS })) === 'OK';
  const now = Date.now();
  for (const [key, expires] of used) if (expires < now) used.delete(key);
  if (used.has(id)) return false;
  used.set(id, now + LINK_SECONDS * 1000);
  return true;
}
