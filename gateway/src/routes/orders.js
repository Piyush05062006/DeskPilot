import { Router } from 'express';
import { pool } from '../db.js';
import { requireAuth } from '../middleware/auth.js';

export const ordersRouter = Router();
ordersRouter.use(requireAuth);

ordersRouter.get('/', async (req, res) => {
  const [orders] = await pool.execute(
    `SELECT o.id, o.status, o.total, o.created_at, o.delivered_at,
       (SELECT GROUP_CONCAT(p.name SEPARATOR ', ') FROM order_items i
        JOIN products p ON p.id = i.product_id WHERE i.order_id = o.id) AS items,
       (SELECT r.status FROM refunds r WHERE r.order_id = o.id) AS refund_status
     FROM orders o WHERE o.user_id = ? ORDER BY o.created_at DESC`,
    [req.user.id],
  );
  res.json(orders);
});

ordersRouter.get('/:id', async (req, res) => {
  // Filtering by user_id is what stops reading another customer's order.
  const [[order]] = await pool.execute(
    'SELECT id, status, total, created_at, delivered_at FROM orders WHERE id = ? AND user_id = ?',
    [req.params.id, req.user.id],
  );
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const [items] = await pool.execute(
    `SELECT p.name, i.quantity, i.unit_price FROM order_items i
     JOIN products p ON p.id = i.product_id WHERE i.order_id = ?`,
    [order.id],
  );
  res.json({ ...order, items });
});
