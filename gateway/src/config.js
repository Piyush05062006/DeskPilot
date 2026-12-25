// All settings come from .env. Fail at startup, not on the first request.
function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} in .env`);
  return value;
}

export const config = {
  port: Number(process.env.PORT || 4000),
  jwtSecret: required('JWT_SECRET'),
  agentUrl: process.env.AGENT_URL || 'http://127.0.0.1:8000',
  redisUrl: process.env.REDIS_URL || '',
  // Lets the store's own server sync data and sign customers in. Empty switches it off.
  storeApiKey: process.env.STORE_API_KEY || '',
  storeName: process.env.STORE_NAME || 'DeskPilot',
  // Demo mode seeds sample data and lets anyone register. Turn it off for a real store.
  demoData: (process.env.DEMO_DATA || '').toLowerCase() === 'true',
  // Set when a reverse proxy is in front, so rate limits see each visitor's own address.
  trustProxy: process.env.TRUST_PROXY === '1',
  db: {
    // Hosted databases need an encrypted, verified connection. DB_SSL_CA is the provider's
    // certificate text, only if it is not signed by a public authority.
    ...(process.env.DB_SSL === 'true' && {
      ssl: { rejectUnauthorized: true, verifyIdentity: true, ...(process.env.DB_SSL_CA && { ca: process.env.DB_SSL_CA }) },
    }),
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'deskpilot',
    // MySQL 8 password login needs this without TLS. Safe only on this machine.
    allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY === 'true'
      || ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST || '127.0.0.1'),
  },
};
