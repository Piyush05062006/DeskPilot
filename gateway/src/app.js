import express from 'express';
import { fileURLToPath } from 'node:url';
import { authRouter } from './routes/auth.js';
import { ordersRouter } from './routes/orders.js';
import { chatRouter } from './routes/chat.js';
import { ticketsRouter } from './routes/tickets.js';
import { syncRouter } from './routes/sync.js';
import { adminRouter } from './routes/admin.js';
import { config } from './config.js';
import { requireAuth, requireAdmin } from './middleware/auth.js';

export const app = express();
if (config.trustProxy) app.set('trust proxy', 1);
// Import files are large, so the caller is checked before the body is read.
app.use('/admin/import', requireAuth, requireAdmin, express.json({ limit: '15mb' }));
// Policy documents are larger than other requests.
app.use('/admin/policies', requireAuth, requireAdmin, express.json({ limit: '2mb' }));
// Has its own key check and body limit, so it comes before the general parser.
app.use('/sync', syncRouter);
app.use(express.json({ limit: '10kb' }));

// The browser may only load scripts and styles from this server, and no site may frame it.
app.use((req, res, next) => {
  res.set('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/config', (req, res) => res.json({ storeName: config.storeName, demo: config.demoData }));
app.use('/auth', authRouter);
app.use('/orders', ordersRouter);
app.use('/chat', chatRouter);
app.use('/tickets', ticketsRouter);
app.use('/admin', adminRouter);

app.use((err, req, res, next) => {
  const status = err.status ?? 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Internal server error' : 'Bad request' });
});
