import { Router } from 'express';
import { slidingWindowLimiter } from '../slidingWindow.js';
import { config } from '../config.js';
import { requireAuth } from '../middleware/auth.js';

export const chatRouter = Router();

// Every message costs money, so limit each user (not each IP).
const limiter = slidingWindowLimiter('chat', {
  windowMs: 60_000,
  limit: 10,
  keyGenerator: (req) => String(req.user.id),
});

chatRouter.get('/history', requireAuth, async (req, res) => {
  try {
    const upstream = await fetch(`${config.agentUrl}/chat/history`, {
      headers: { Authorization: req.headers.authorization },
      signal: AbortSignal.timeout(10_000),
    });
    if (!upstream.ok) return res.status(upstream.status).json({ error: 'Could not load your chat' });
    res.json(await upstream.json());
  } catch (err) {
    console.error('Agent service error:', err.message);
    res.status(502).json({ error: 'Could not load your chat' });
  }
});

chatRouter.post('/', requireAuth, limiter, async (req, res) => {
  const { message, conversation_id } = req.body ?? {};
  if (typeof message !== 'string' || !message.trim() || message.length > 1000) {
    return res.status(400).json({ error: 'Message required (1-1000 characters)' });
  }
  try {
    const upstream = await fetch(`${config.agentUrl}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: req.headers.authorization },
      body: JSON.stringify({ message, conversation_id }),
      signal: AbortSignal.timeout(90_000),
    });
    const data = await upstream.json();
    if (!upstream.ok) {
      const error = typeof data.detail === 'string' ? data.detail : 'Invalid request';
      return res.status(upstream.status).json({ error });
    }
    res.json(data);
  } catch (err) {
    console.error('Agent service error:', err.message);
    res.status(502).json({ error: 'The assistant is unavailable right now' });
  }
});
