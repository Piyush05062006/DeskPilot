// Command line version of the import on the admin page.
// Usage: node db/import.js customers.csv orders.csv
import { readFile } from 'node:fs/promises';
import mysql from 'mysql2/promise';
import { config } from '../src/config.js';
import { importStore } from '../src/importer.js';

const [customersFile, ordersFile] = process.argv.slice(2);
if (!customersFile || !ordersFile) {
  console.error('Usage: node db/import.js customers.csv orders.csv');
  process.exit(1);
}

const db = await mysql.createConnection(config.db);
try {
  const result = await importStore(db, {
    customers: await readFile(customersFile, 'utf8'),
    orders: await readFile(ordersFile, 'utf8'),
  });
  console.log(`Imported ${result.customers} customers and ${result.orders} orders.`);
} catch (err) {
  console.error(`Nothing was imported. ${err.message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
