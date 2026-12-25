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

test('a customer can reach a person, and only they see the reply', async () => {
  const login = async (email) => (await (await call('/auth/login', { body: { email, password: 'Password123!' } })).json()).token;
  const admin = await login('admin@example.com');
  const other = await login('rohan@example.com');
  const created = await call('/tickets', { auth: token, body: { message: 'ZZ test question' } });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  try {
    assert.equal((await call('/admin/tickets', { auth: token })).status, 403);
    const listed = await (await call('/admin/tickets', { auth: admin })).json();
    assert.ok(listed.some((t) => t.id === id && t.status === 'open'));
    const reply = () => call(`/admin/tickets/${id}/reply`, { auth: admin, body: { reply: 'ZZ test reply' } });
    assert.equal((await reply()).status, 200);
    assert.equal((await reply()).status, 409);
    const mine = await (await call('/tickets', { auth: token })).json();
    assert.equal(mine.find((t) => t.id === id).reply, 'ZZ test reply');
    const theirs = await (await call('/tickets', { auth: other })).json();
    assert.ok(!theirs.some((t) => t.id === id));
  } finally {
    await pool.execute('DELETE FROM tickets WHERE id = ?', [id]);
  }
});
