import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { linkSecret, useOnce } from '../ssoLink.js';
import { ipKeyGenerator } from 'express-rate-limit';
import { slidingWindowLimiter } from '../slidingWindow.js';
import { pool } from '../db.js';
import { config } from '../config.js';
import { signToken, requireAuth } from '../middleware/auth.js';

export const authRouter = Router();

const limiter = slidingWindowLimiter('auth', {
  windowMs: 15 * 60_000,
  limit: 20,
  // Per IP address. IPv6 addresses are grouped by network, so switching address does not help.
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  what: 'attempts',
});

// Compared against when the email is unknown, so both failures take similar time.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

const isString = (v) => typeof v === 'string';

authRouter.post('/register', limiter, async (req, res) => {
  // No email verification yet, so a real store creates its accounts by import instead.
  if (!config.demoData) return res.status(403).json({ error: 'Registration is turned off' });
  const { name, email, password } = req.body ?? {};
  if (![name, email, password].every(isString) || !name.trim() || name.length > 100
      || email.length > 255 || !/^\S+@\S+\.\S+$/.test(email)
      || password.length < 8 || Buffer.byteLength(password) > 72) { // bcrypt ignores past 72 bytes
    return res.status(400).json({ error: 'Valid name, email and password (8-72 characters) required' });
  }
  const hash = await bcrypt.hash(password, 12);
  try {
    // role is not taken from the request: everyone registers as a customer.
    const [result] = await pool.execute(
      'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
      [name.trim(), email.toLowerCase(), hash],
    );
    res.status(201).json({ token: signToken({ id: result.insertId, role: 'customer' }) });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Email already registered' });
    throw err;
  }
});

authRouter.post('/login', limiter, async (req, res) => {
  const { email, password } = req.body ?? {};
  if (!isString(email) || !isString(password)) {
    return res.status(400).json({ error: 'Email and password required' });
  }
  const [[user]] = await pool.execute(
    'SELECT id, role, password_hash FROM users WHERE email = ?',
    [email.toLowerCase()],
  );
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) return res.status(401).json({ error: 'Invalid email or password' });
  res.json({ token: signToken(user) });
});

// Exchanges a sign-in link from the store for a normal login.
authRouter.post('/sso', limiter, async (req, res) => {
  const ticket = req.body?.ticket;
  let claims;
  try {
    claims = jwt.verify(String(ticket), linkSecret, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'This sign-in link has expired' });
  }
  if (!(await useOnce(claims.jti))) return res.status(401).json({ error: 'This sign-in link was already used' });
  const [[user]] = await pool.execute("SELECT id, role FROM users WHERE id = ? AND role = 'customer'", [claims.sub]);
  if (!user) return res.status(401).json({ error: 'Account not found' });
  res.json({ token: signToken(user) });
});

authRouter.post('/password', requireAuth, limiter, async (req, res) => {
  const { current, next } = req.body ?? {};
  if (!isString(current) || !isString(next) || next.length < 10 || Buffer.byteLength(next) > 72) {
    return res.status(400).json({ error: 'New password must be 10-72 characters' });
  }
  const [[user]] = await pool.execute('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!user || !(await bcrypt.compare(current, user.password_hash))) {
    return res.status(400).json({ error: 'Current password is wrong' });
  }
  await pool.execute('UPDATE users SET password_hash = ? WHERE id = ?',
    [await bcrypt.hash(next, 12), req.user.id]);
  res.json({ changed: true });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const [[user]] = await pool.execute('SELECT id, name, email, role FROM users WHERE id = ?', [req.user.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(user);
});
