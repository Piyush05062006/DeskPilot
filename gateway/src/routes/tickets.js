// Questions a customer sends to a person instead of the AI.
import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { slidingWindowLimiter } from '../slidingWindow.js';

export const ticketsRouter = Router();
ticketsRouter.use(requireAuth);

const limiter = slidingWindowLimiter('ticket', {
  windowMs: 60 * 60_000,
  limit: 5,
  keyGenerator: (req) => String(req.user.id),
  what: 'requests',
});

ticketsRouter.get('/', async (req, res) => {
  const [tickets] = await pool.execute(
    'SELECT id, message, reply, status, created_at FROM tickets WHERE user_id = ? ORDER BY id DESC LIMIT 20',
    [req.user.id],
  );
  res.json(tickets);
});

ticketsRouter.post('/', limiter, async (req, res) => {
  const { message } = req.body ?? {};
  if (typeof message !== 'string' || !message.trim() || message.length > 1000) {
    return res.status(400).json({ error: 'Message required (1-1000 characters)' });
  }
  const [result] = await pool.execute('INSERT INTO tickets (user_id, message) VALUES (?, ?)',
    [req.user.id, message.trim()]);
  res.status(201).json({ id: result.insertId });
});
