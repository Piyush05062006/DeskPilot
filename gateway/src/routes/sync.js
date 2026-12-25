// For the store's own server: it sends customers and orders as they change, and asks for
// sign-in links. Every call needs the STORE_API_KEY. Never call these from a browser.
import { Router } from 'express';
import express from 'express';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { pool } from '../db.js';
import { importRows, ImportError } from '../importer.js';
import { LINK_SECONDS, linkSecret } from '../ssoLink.js';

export const syncRouter = Router();

const digest = (text) => createHash('sha256').update(text).digest();

// Checked before the body is read.
syncRouter.use((req, res, next) => {
  if (config.storeApiKey.length < 32) return res.status(404).json({ error: 'Store sync is not switched on' });
  const [scheme, key] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Bearer' || !key || !timingSafeEqual(digest(key), digest(config.storeApiKey))) {
    return res.status(401).json({ error: 'Invalid API key' });
  }
  next();
});
syncRouter.use(express.json({ limit: '2mb' }));

const text = (value) => (value === undefined || value === null ? '' : String(value).trim());
const list = (value) => (Array.isArray(value) ? value : []);

// Body: { customers: [{ email, name }], orders: [{ order_id, customer_email, status,
//         ordered_on, delivered_on, items: [{ product, category, quantity, unit_price }] }] }
syncRouter.post('/', async (req, res) => {
  const customers = list(req.body?.customers).map((c, i) => ({
    name: text(c?.name), email: text(c?.email), password: '', where: `customers[${i}]`,
  }));
  const orders = list(req.body?.orders).flatMap((o, i) => (list(o?.items).length ? o.items : [{}]).map((item) => ({
    order_id: text(o?.order_id),
    customer_email: text(o?.customer_email),
    status: text(o?.status),
    ordered_on: text(o?.ordered_on),
    delivered_on: text(o?.delivered_on),
    product: text(item?.product),
    category: text(item?.category),
    quantity: text(item?.quantity),
    unit_price: text(item?.unit_price),
    where: `orders[${i}]`,
  })));
  if (!customers.length && !orders.length) {
    return res.status(400).json({ error: 'Send customers, orders, or both' });
  }
  const db = await pool.getConnection();
  try {
    res.json(await importRows(db, customers, orders, { passwordRequired: false }));
  } catch (err) {
    if (!(err instanceof ImportError)) throw err;
    res.status(400).json({ error: `Nothing was saved. ${err.message}` });
  } finally {
    db.release();
  }
});

// The store has already signed the customer in, so DeskPilot trusts its word for who they are.
syncRouter.post('/login-link', async (req, res) => {
  const email = text(req.body?.email).toLowerCase();
  const [[user]] = await pool.execute("SELECT id FROM users WHERE email = ? AND role = 'customer'", [email]);
  if (!user) return res.status(404).json({ error: 'No such customer. Sync them first' });
  const ticket = jwt.sign({ sub: String(user.id) }, linkSecret, { expiresIn: LINK_SECONDS, jwtid: randomUUID() });
  // After "#", so the ticket is not sent to any server or written to access logs.
  res.json({ path: `/#sso=${ticket}`, expires_in: LINK_SECONDS });
});
