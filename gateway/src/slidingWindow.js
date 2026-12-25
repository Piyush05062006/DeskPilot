// Sliding window counter: estimates the requests in the last `windowMs` from two fixed windows.
//   estimate = previous window's count * share of it still inside the last windowMs
//              + current window's count
// Refused requests are not counted.
import { redis } from './redis.js';

// Runs inside Redis as one step, so two requests at once cannot both take the last place.
const SCRIPT = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
local previous = tonumber(redis.call('GET', KEYS[2]) or '0')
if previous * tonumber(ARGV[1]) + current + 1 > tonumber(ARGV[2]) then
  return {0, current, previous}
end
redis.call('INCR', KEYS[1])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return {1, current, previous}
`;

// Used when there is no Redis (a single server on your own machine).
function memoryStore() {
  const counts = new Map();
  let lastSweep = 0;
  return async (key, window, weight, limit) => {
    if (window > lastSweep) { // forget keys that have been quiet for two windows
      for (const [k, v] of counts) if (v.window < window - 1) counts.delete(k);
      lastSweep = window;
    }
    let entry = counts.get(key);
    if (!entry || entry.window !== window) {
      const previous = entry?.window === window - 1 ? entry.current : 0;
      entry = { window, current: 0, previous };
      counts.set(key, entry);
    }
    const { current, previous } = entry;
    const allowed = previous * weight + current + 1 <= limit;
    if (allowed) entry.current += 1;
    return [allowed ? 1 : 0, current, previous];
  };
}

function redisStore(name) {
  return async (key, window, weight, limit, windowMs) => redis.eval(SCRIPT, {
    keys: [`rl:${name}:${key}:${window}`, `rl:${name}:${key}:${window - 1}`],
    arguments: [String(weight), String(limit), String(windowMs * 2)],
  });
}

// Milliseconds until one more request would be allowed.
function waitTime(current, previous, elapsed, windowMs, limit) {
  if (current < limit) { // room opens as the previous window slides out
    return windowMs * (1 - (limit - 1 - current) / previous) - elapsed;
  }
  // This window is full: wait for the next one, then for enough of this one to slide out.
  return windowMs - elapsed + windowMs * (1 - (limit - 1) / current);
}

export function slidingWindowLimiter(name, { windowMs, limit, keyGenerator, what = 'messages', now = Date.now }) {
  const hit = redis ? redisStore(name) : memoryStore();
  return async (req, res, next) => {
    const time = now();
    const window = Math.floor(time / windowMs);
    const elapsed = time % windowMs;
    const [allowed, current, previous] = await hit(
      keyGenerator(req), window, 1 - elapsed / windowMs, limit, windowMs,
    );
    if (allowed) return next();
    const seconds = Math.max(1, Math.ceil(waitTime(current, previous, elapsed, windowMs, limit) / 1000));
    res.set('Retry-After', String(seconds));
    res.status(429).json({ error: `Too many ${what}. Try again in ${seconds} seconds.` });
  };
}
