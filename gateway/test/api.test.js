// Needs a seeded database (npm run db:setup).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DEMO_DATA = 'true';
const { app } = await import('../src/app.js');
const { pool } = await import('../src/db.js');
const { redis } = await import('../src/redis.js');

let server;
let base;
let token;

const call = (path, { body, auth } = {}) => fetch(base + path, {
  method: body ? 'POST' : 'GET',
  headers: { 'Content-Type': 'application/json', ...(auth && { Authorization: `Bearer ${auth}` }) },
  body: body && JSON.stringify(body),
});

before(async () => {
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const res = await call('/auth/login', { body: { email: 'asha@example.com', password: 'Password123!' } });
  assert.equal(res.status, 200, 'seeded login failed');
  token = (await res.json()).token;
});

after(async () => {
  server.close();
  await pool.end();
  await redis?.quit();
});

test('wrong password and unknown email give the same answer', async () => {
  const a = await call('/auth/login', { body: { email: 'asha@example.com', password: 'wrong-password' } });
  const b = await call('/auth/login', { body: { email: 'nobody@example.com', password: 'wrong-password' } });
  assert.equal(a.status, 401);
  assert.equal(b.status, 401);
  assert.deepEqual(await a.json(), await b.json());
});

test('orders need a valid token', async () => {
  assert.equal((await call('/orders')).status, 401);
  assert.equal((await call('/orders', { auth: `${token}x` })).status, 401);
});

test('a customer sees only their own orders', async () => {
  const orders = await (await call('/orders', { auth: token })).json();
  assert.equal(orders.length, 4);
  assert.equal((await call('/orders/1', { auth: token })).status, 200);
  assert.equal((await call('/orders/5', { auth: token })).status, 404); // Rohan's order
});

test('registration cannot create an admin', async () => {
  const email = `test-${Date.now()}@example.com`;
  const res = await call('/auth/register', { body: { name: 'T', email, password: 'longenough1', role: 'admin' } });
  assert.equal(res.status, 201);
  const me = await (await call('/auth/me', { auth: (await res.json()).token })).json();
  assert.equal(me.role, 'customer');
  await pool.execute('DELETE FROM users WHERE email = ?', [email]);
});

test('customers cannot use admin routes', async () => {
  assert.equal((await call('/admin/refunds', { auth: token })).status, 403);
  assert.equal((await call('/admin/refunds/1/decision', { auth: token, body: { approve: true } })).status, 403);
});
