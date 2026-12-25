import { readFile } from 'node:fs/promises';
import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import { config } from '../src/config.js';

const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'Password123!';
const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
const reset = process.argv.includes('--reset');
const { database, ...server } = config.db;

const db = await mysql.createConnection({ ...server, multipleStatements: true });
await db.query(`CREATE DATABASE IF NOT EXISTS \`${database}\``);
await db.query(`USE \`${database}\``);
await db.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));

const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM users');
if (count > 0 && !reset) {
  if (!config.demoData) {
    const [[demo]] = await db.query("SELECT COUNT(*) AS count FROM users WHERE email LIKE '%@example.com'");
    if (demo.count) console.warn('WARNING: demo accounts are still in this database. Start with a fresh one.');
  }
  console.log('Database already has data. Run "npm run db:reset" to wipe and reseed it.');
  await db.end();
  process.exit(0);
}

// Child tables first, so foreign keys are not violated.
for (const table of ['tickets', 'refunds', 'order_items', 'orders', 'products', 'users']) {
  await db.query(`DELETE FROM ${table}`);
  await db.query(`ALTER TABLE ${table} AUTO_INCREMENT = 1`);
}

// A real store starts empty, with only the admin it chose. Data is added with db/import.js.
if (!config.demoData) {
  if (!/^\S+@\S+\.\S+$/.test(ADMIN_EMAIL || '') || (ADMIN_PASSWORD || '').length < 10) {
    console.error('DEMO_DATA=false needs ADMIN_EMAIL and ADMIN_PASSWORD (10+ characters) in .env');
    await db.end();
    process.exit(1);
  }
  await db.query('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)',
    ['Admin', ADMIN_EMAIL.toLowerCase(), await bcrypt.hash(ADMIN_PASSWORD, 12), 'admin']);
  console.log(`Created "${database}" with one admin: ${ADMIN_EMAIL}`);
  await db.end();
  process.exit(0);
}

const hash = await bcrypt.hash(DEMO_PASSWORD, 12);
await db.query('INSERT INTO users (name, email, password_hash, role) VALUES ?', [[
  ['Asha Verma', 'asha@example.com', hash, 'customer'],
  ['Rohan Mehta', 'rohan@example.com', hash, 'customer'],
  ['Admin', 'admin@example.com', hash, 'admin'],
]]);

const products = [
  ['Wireless Earbuds', 'electronics', 2499],
  ['Mechanical Keyboard', 'electronics', 3999],
  ['Running Shoes', 'footwear', 2999],
  ['Steel Water Bottle', 'home', 599],
  ['Cotton T-Shirt', 'clothing', 499],
];
await db.query('INSERT INTO products (name, category, price) VALUES ?', [products]);

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000);

// [userId, status, productId, quantity, orderedDaysAgo, deliveredDaysAgo]
const orders = [
  [1, 'delivered', 1, 1, 6, 2], // recently delivered: inside a return window
  [1, 'delivered', 3, 1, 45, 40], // old delivery: outside a return window
  [1, 'shipped', 2, 1, 3, null], // in transit
  [1, 'processing', 4, 2, 0, null], // can still be cancelled
  [2, 'delivered', 2, 1, 8, 3], // belongs to another customer
  [2, 'cancelled', 5, 3, 10, null],
];

for (const [userId, status, productId, quantity, ordered, delivered] of orders) {
  const price = products[productId - 1][2];
  const [result] = await db.query(
    'INSERT INTO orders (user_id, status, total, created_at, delivered_at) VALUES (?, ?, ?, ?, ?)',
    [userId, status, price * quantity, daysAgo(ordered), delivered === null ? null : daysAgo(delivered)],
  );
  await db.query(
    'INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)',
    [result.insertId, productId, quantity, price],
  );
}

console.log(`Seeded "${database}". Demo logins: asha@example.com, rohan@example.com, admin@example.com`);
console.log('All demo accounts use DEMO_PASSWORD (default is in db/setup.js).');
await db.end();
