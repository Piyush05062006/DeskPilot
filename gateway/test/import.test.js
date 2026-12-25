// Runs setup and import against its own database, which is dropped afterwards.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const env = {
  ...process.env,
  DB_NAME: 'deskpilot_import_test',
  DEMO_DATA: 'false',
  ADMIN_EMAIL: 'boss@yourstore.test',
  ADMIN_PASSWORD: 'a-long-test-password',
};
process.env.DB_NAME = env.DB_NAME;
process.env.DEMO_DATA = 'false'; // config is read once, on import
const { config } = await import('../src/config.js');

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (...args) => spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' });
const folder = mkdtempSync(join(tmpdir(), 'deskpilot-'));
const examples = ['customers', 'orders'].map((n) => join(root, '..', 'examples', `${n}.csv`));

async function query(sql) {
  const db = await mysql.createConnection(config.db);
  const [rows] = await db.query(sql);
  await db.end();
  return rows;
}

after(async () => {
  rmSync(folder, { recursive: true, force: true });
  await query('DROP DATABASE deskpilot_import_test');
});

test('a real store starts with only its admin, then imports its own data', async () => {
  const setup = run('db/setup.js', '--reset');
  assert.equal(setup.status, 0, setup.stderr);
  assert.deepEqual((await query('SELECT email, role FROM users')).map((u) => u.role), ['admin']);

  for (let i = 0; i < 2; i += 1) { // a second run must not duplicate anything
    const result = run('db/import.js', ...examples);
    assert.equal(result.status, 0, result.stderr);
  }
  const orders = await query('SELECT id, total FROM orders ORDER BY id');
  assert.deepEqual(orders.map((o) => [o.id, Number(o.total)]), [[1001, 1697], [1002, 349]]);
  assert.equal((await query('SELECT * FROM users')).length, 3);
  assert.equal((await query('SELECT * FROM order_items')).length, 3);
});

test('one bad row means nothing is saved', async () => {
  const bad = join(folder, 'orders.csv');
  writeFileSync(bad, `order_id,customer_email,status,ordered_on,delivered_on,product,category,quantity,unit_price
2001,priya@yourstore.test,shipped,2026-12-20,,Pen,stationery,1,20
2002,nobody@yourstore.test,shipped,2026-12-20,,Pen,stationery,1,20
`);
  const result = run('db/import.js', examples[0], bad);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /line 3: no customer nobody@yourstore\.test/);
  assert.equal((await query('SELECT * FROM orders WHERE id = 2001')).length, 0);
});

test('the admin can import from the web page and change their password', async () => {
  const { app } = await import('../src/app.js');
  const { pool } = await import('../src/db.js');
  const { redis } = await import('../src/redis.js');
  const server = app.listen(0);
  const call = async (path, body, token) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    });
    return { status: res.status, ...(await res.json()) };
  };
  const login = (password) => call('/auth/login', { email: env.ADMIN_EMAIL, password });
  try {
    const { token } = await login(env.ADMIN_PASSWORD);
    const files = {
      customers: 'name,email,password\nMeera,meera@yourstore.test,a-temporary-pass\n',
      orders: 'order_id,customer_email,status,ordered_on,delivered_on,product,category,quantity,unit_price\n'
        + '3001,meera@yourstore.test,shipped,2026-12-20,,Pen,stationery,1,20\n',
    };
    assert.equal((await call('/admin/import', files)).status, 401);
    assert.deepEqual(await call('/admin/import', files, token), { status: 200, customers: 1, orders: 1 });
    const bad = await call('/admin/import', { orders: 'order_id\n1\n' }, token);
    assert.equal(bad.status, 400);
    assert.match(bad.error, /missing columns/);
    assert.equal((await call('/auth/register', { name: 'x', email: 'x@y.test', password: 'longenough12' })).status, 403);

    const change = { current: env.ADMIN_PASSWORD, next: 'another-long-password' };
    assert.equal((await call('/auth/password', { ...change, current: 'wrong-one' }, token)).status, 400);
    assert.equal((await call('/auth/password', change, token)).status, 200);
    assert.equal((await login(env.ADMIN_PASSWORD)).status, 401);
    assert.equal((await login(change.next)).status, 200);
  } finally {
    server.close();
    await pool.end();
    await redis?.quit();
  }
});
