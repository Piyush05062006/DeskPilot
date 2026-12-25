import { Router } from 'express';
import { config } from '../config.js';
import { pool } from '../db.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { importStore, ImportError } from '../importer.js';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);

// Policies live in MongoDB, which only the agent service talks to.
async function forwardPolicies(req, res, path) {
  try {
    const upstream = await fetch(`${config.agentUrl}/admin/policies${path}`, {
      method: req.method,
      headers: { 'Content-Type': 'application/json', Authorization: req.headers.authorization },
      body: req.method === 'POST' ? JSON.stringify(req.body ?? {}) : undefined,
      signal: AbortSignal.timeout(180_000), // indexing a long document takes a while
    });
    const data = await upstream.json();
    if (upstream.ok) return res.json(data);
    const error = typeof data.detail === 'string'
      ? data.detail : 'Title (up to 100 characters) and text (up to 500,000) required';
    res.status(upstream.status).json({ error });
  } catch (err) {
    console.error('Agent service error:', err.message);
    res.status(502).json({ error: 'The policy service is unavailable right now' });
  }
}

adminRouter.get('/policies', (req, res) => forwardPolicies(req, res, ''));
adminRouter.post('/policies', (req, res) => forwardPolicies(req, res, ''));
adminRouter.post('/policies/extract', (req, res) => forwardPolicies(req, res, '/extract'));
adminRouter.post('/policies/delete', (req, res) => forwardPolicies(req, res, '/delete'));

adminRouter.post('/import', async (req, res) => {
  const { customers = '', orders = '' } = req.body ?? {};
  if (typeof customers !== 'string' || typeof orders !== 'string' || !(customers || orders)) {
    return res.status(400).json({ error: 'Choose a customers file, an orders file, or both' });
  }
  const db = await pool.getConnection();
  try {
    res.json(await importStore(db, { customers, orders }));
  } catch (err) {
    if (!(err instanceof ImportError)) throw err;
    res.status(400).json({ error: `Nothing was imported. ${err.message}` });
  } finally {
    db.release();
  }
});

adminRouter.get('/tickets', async (req, res) => {
  const [tickets] = await pool.execute(
    `SELECT t.id, u.name AS customer, u.email, t.message, t.reply, t.status, t.created_at
     FROM tickets t JOIN users u ON u.id = t.user_id
     ORDER BY t.status = 'open' DESC, t.id DESC LIMIT 50`,
  );
  res.json(tickets);
});

adminRouter.post('/tickets/:id/reply', async (req, res) => {
  const { reply } = req.body ?? {};
  if (!/^\d+$/.test(req.params.id) || typeof reply !== 'string' || !reply.trim() || reply.length > 2000) {
    return res.status(400).json({ error: 'Reply required (1-2000 characters)' });
  }
  const [result] = await pool.execute(
    "UPDATE tickets SET reply = ?, status = 'answered' WHERE id = ? AND status = 'open'",
    [reply.trim(), req.params.id],
  );
  if (!result.affectedRows) return res.status(409).json({ error: 'Already answered or not found' });
  res.json({ answered: true });
});

adminRouter.get('/refunds', async (req, res) => {
  const [refunds] = await pool.execute(
    `SELECT r.id, r.order_id, u.name AS customer, r.amount, r.reason, r.status, r.created_at
     FROM refunds r JOIN orders o ON o.id = r.order_id JOIN users u ON u.id = o.user_id
     ORDER BY r.status = 'pending' DESC, r.created_at DESC LIMIT 100`,
  );
  res.json(refunds);
});

adminRouter.post('/refunds/:id/decision', async (req, res) => {
  const { approve } = req.body ?? {};
  if (!/^\d+$/.test(req.params.id) || typeof approve !== 'boolean') {
    return res.status(400).json({ error: 'Refund ID and approve (true or false) required' });
  }
  try {
    const upstream = await fetch(`${config.agentUrl}/admin/refunds/${req.params.id}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: req.headers.authorization },
      body: JSON.stringify({ approve }),
      signal: AbortSignal.timeout(30_000),
    });
    const data = await upstream.json();
    if (!upstream.ok) return res.status(upstream.status).json({ error: data.detail });
    res.json(data);
  } catch (err) {
    console.error('Agent service error:', err.message);
    res.status(502).json({ error: 'The approval service is unavailable right now' });
  }
});
