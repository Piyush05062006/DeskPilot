// Stays null without REDIS_URL, and rate limit counts are then kept in memory.
import { createClient } from 'redis';
import { config } from './config.js';

export let redis = null;
if (config.redisUrl) {
  redis = createClient({ url: config.redisUrl });
  redis.on('error', (err) => console.error('Redis error:', err.message));
  await redis.connect();
}
