// Adds a store's own customers and orders from CSV text (see examples/). Importing again
// updates what is there. If any row is wrong, nothing is saved.
import bcrypt from 'bcryptjs';
import { parse } from 'csv-parse/sync';

const STATUSES = ['processing', 'shipped', 'delivered', 'cancelled'];
const CUSTOMER_COLUMNS = ['name', 'email', 'password'];
const ORDER_COLUMNS = ['order_id', 'customer_email', 'status', 'ordered_on', 'delivered_on',
  'product', 'category', 'quantity', 'unit_price'];

// A mistake in the files, with a message that is safe to show the admin.
export class ImportError extends Error {}

function readCsv(text, name, columns) {
  let rows;
  try {
    rows = parse(text, { columns: true, skip_empty_lines: true, trim: true, bom: true });
  } catch (err) {
    throw new ImportError(`${name}: ${err.message}`);
  }
  const missing = columns.filter((c) => rows.length && !(c in rows[0]));
  if (missing.length) throw new ImportError(`${name}: missing columns ${missing.join(', ')}`);
  // Line 1 is the header.
  return rows.map((row, i) => ({ ...row, where: `${name} line ${i + 2}` }));
}

function check(ok, row, message) {
  if (!ok) throw new ImportError(`${row.where}: ${message}`);
}

function date(text, row, column) {
  const value = new Date(`${text}T12:00:00`);
  check(/^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(value.getTime()), row, `${column} must be YYYY-MM-DD`);
  return value;
}

async function importCustomers(db, rows, passwordRequired) {
  for (const row of rows) {
    const email = row.email.toLowerCase();
    check(row.name && row.name.length <= 100, row, 'name is required (up to 100 characters)');
    check(/^\S+@\S+\.\S+$/.test(email) && email.length <= 255, row, 'invalid email');
    const [[user]] = await db.execute('SELECT id, role FROM users WHERE email = ?', [email]);
    if (user) {
      check(user.role === 'customer', row, `${email} is an admin account`);
      await db.execute('UPDATE users SET name = ? WHERE id = ?', [row.name, user.id]);
    } else {
      // The password is only used for new accounts, so re-importing never resets one.
      // Synced customers sign in through the store, so they get a value no password matches.
      let hash = 'no-password';
      if (passwordRequired || row.password) {
        check(row.password.length >= 10 && Buffer.byteLength(row.password) <= 72, row, 'password must be 10-72 characters');
        hash = await bcrypt.hash(row.password, 12);
      }
      await db.execute('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)', [row.name, email, hash]);
    }
  }
}

async function productId(db, row) {
  const [[found]] = await db.execute('SELECT id FROM products WHERE name = ?', [row.product]);
  if (found) return found.id;
  const [result] = await db.execute('INSERT INTO products (name, category, price) VALUES (?, ?, ?)',
    [row.product, row.category || 'general', row.unit_price]);
  return result.insertId;
}

async function importOrders(db, rows) {
  const orders = new Map(); // one row per item, so group them by order
  for (const row of rows) {
    check(/^[1-9]\d{0,8}$/.test(row.order_id), row, 'order_id must be a number');
    if (!orders.has(row.order_id)) orders.set(row.order_id, []);
    orders.get(row.order_id).push(row);
  }

  for (const [id, items] of orders) {
    const [first] = items;
    check(STATUSES.includes(first.status), first, `status must be one of ${STATUSES.join(', ')}`);
    check(first.status !== 'delivered' || first.delivered_on, first, 'delivered orders need delivered_on');
    const ordered = date(first.ordered_on, first, 'ordered_on');
    const delivered = first.status === 'delivered' ? date(first.delivered_on, first, 'delivered_on') : null;

    const [[customer]] = await db.execute("SELECT id FROM users WHERE email = ? AND role = 'customer'",
      [first.customer_email.toLowerCase()]);
    check(customer, first, `no customer ${first.customer_email}: add them to the customers file`);
    const [[existing]] = await db.execute('SELECT user_id FROM orders WHERE id = ?', [id]);
    check(!existing || existing.user_id === customer.id, first, `order ${id} belongs to another customer`);

    let total = 0;
    for (const row of items) {
      check(row.customer_email === first.customer_email, row, `order ${id} has two different customers`);
      check(row.product && row.product.length <= 150 && /^[1-9]\d{0,5}$/.test(row.quantity), row, 'product and a whole quantity are required');
      check(/^\d{1,7}(\.\d{1,2})?$/.test(row.unit_price), row, 'unit_price must be a number');
      total += Number(row.quantity) * Number(row.unit_price);
    }

    await db.execute(
      `INSERT INTO orders (id, user_id, status, total, created_at, delivered_at) VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE status = ?, total = ?, created_at = ?, delivered_at = ?`,
      [id, customer.id, first.status, total, ordered, delivered, first.status, total, ordered, delivered],
    );
    await db.execute('DELETE FROM order_items WHERE order_id = ?', [id]);
    for (const row of items) {
      await db.execute('INSERT INTO order_items (order_id, product_id, quantity, unit_price) VALUES (?, ?, ?, ?)',
        [id, await productId(db, row), row.quantity, row.unit_price]);
    }
  }
  return orders.size;
}

// Saves everything or nothing.
export async function importRows(db, customerRows, orderRows, { passwordRequired = true } = {}) {
  await db.beginTransaction();
  try {
    await importCustomers(db, customerRows, passwordRequired);
    const count = await importOrders(db, orderRows);
    await db.commit();
    return { customers: customerRows.length, orders: count };
  } catch (err) {
    await db.rollback();
    throw err;
  }
}

// Either file may be left empty.
export async function importStore(db, { customers = '', orders = '' }) {
  return importRows(db, readCsv(customers, 'customers file', CUSTOMER_COLUMNS),
    readCsv(orders, 'orders file', ORDER_COLUMNS));
}
