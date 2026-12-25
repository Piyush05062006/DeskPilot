// Needs a seeded database (npm run db:setup). Removes what it adds.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.STORE_API_KEY = 'k'.repeat(40);
const { app } = await import('../src/app.js');
const { pool } = await import('../src/db.js');
const { redis } = await import('../src/redis.js');

const server = app.listen(0);
const email = `sync-${Date.now()}@yourstore.test`;
const orderId = 800000000 + (Date.now() % 1000000);

async function call(path, body, auth) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(auth && { Authorization: `Bearer ${auth}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

after(async () => {
  await pool.execute('DELETE FROM order_items WHERE order_id = ?', [orderId]);
  await pool.execute('DELETE FROM orders WHERE id = ?', [orderId]);
  await pool.execute('DELETE FROM users WHERE email = ?', [email]);
  await pool.execute("DELETE FROM products WHERE name = 'Sync Test Lamp'");
  server.close();
  await pool.end();
  await redis?.quit();
});

test('the store can sync an order and sign its customer in once', async () => {
  const key = process.env.STORE_API_KEY;
  const body = {
    customers: [{ email, name: 'Synced' }],
    orders: [{
      order_id: orderId, customer_email: email, status: 'shipped', ordered_on: '2026-12-20',
      items: [{ product: 'Sync Test Lamp', quantity: 2, unit_price: 100 }],
    }],
  };
  assert.equal((await call('/sync', body)).status, 401);
  assert.equal((await call('/sync', body, 'x'.repeat(40))).status, 401);
  assert.equal((await call('/sync', body, key)).status, 200);
  body.orders[0] = { ...body.orders[0], status: 'delivered', delivered_on: '2026-12-22' };
  assert.equal((await call('/sync', body, key)).status, 200);

  assert.equal((await call('/sync/login-link', { email: 'admin@example.com' }, key)).status, 404);
  const link = await call('/sync/login-link', { email }, key);
  const ticket = link.data.path.split('#sso=')[1];
  assert.equal((await call('/orders', null, ticket)).status, 401); // a link is not a login token

  const login = await call('/auth/sso', { ticket });
  assert.equal(login.status, 200);
  assert.equal((await call('/auth/sso', { ticket })).status, 401);
  const { data: orders } = await call('/orders', null, login.data.token);
  assert.deepEqual(orders.map((o) => [o.id, o.status, Number(o.total)]), [[orderId, 'delivered', 200]]);
  assert.equal((await call('/auth/login', { email, password: 'no-password' })).status, 401);
});
