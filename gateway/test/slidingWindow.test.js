// No database needed. Uses Redis if REDIS_URL is set, otherwise memory.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { redis } from '../src/redis.js';
import { slidingWindowLimiter } from '../src/slidingWindow.js';

after(() => redis?.quit());

const WINDOW = 60_000;
let time = 0;

function setup() {
  const limiter = slidingWindowLimiter(`test-${process.pid}-${Math.random()}`, {
    windowMs: WINDOW, limit: 10, keyGenerator: (req) => req.user, now: () => time,
  });
  // Sends `count` requests and returns how many got through, plus the last Retry-After.
  return async (count, user = 'a') => {
    let passed = 0;
    let retryAfter = null;
    for (let i = 0; i < count; i += 1) {
      const res = {
        set: (header, value) => { retryAfter = Number(value); },
        status: () => res,
        json: () => res,
      };
      await limiter({ user }, res, () => { passed += 1; });
    }
    return { passed, retryAfter };
  };
}

test('allows up to the limit, separately for each user', async () => {
  const send = setup();
  time = WINDOW * 100;
  assert.equal((await send(15)).passed, 10);
  assert.equal((await send(1, 'b')).passed, 1);
});

test('no double burst across a window boundary', async () => {
  const send = setup();
  time = WINDOW * 101 - 1000; // last second of a window
  assert.equal((await send(10)).passed, 10);
  time = WINDOW * 101 + 1000; // a fixed window would allow 10 more here
  assert.equal((await send(10)).passed, 0);
  time = WINDOW * 101 + 30_000; // half of the old window has slid out
  assert.equal((await send(10)).passed, 5);
});

test('Retry-After says when the next request will pass', async () => {
  const send = setup();
  time = WINDOW * 200;
  const { retryAfter } = await send(11);
  assert.equal(retryAfter, 66);
  time += (retryAfter - 1) * 1000;
  assert.equal((await send(1)).passed, 0);
  time += 1000;
  assert.equal((await send(1)).passed, 1);
});
