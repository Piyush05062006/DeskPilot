// First-time setup for a new store: asks a few questions and writes .env with strong secrets.
// Run with Node:    node setup.mjs
// Or with Docker:   docker run --rm -it -v ${PWD}:/app -w /app node:24-alpine node setup.mjs
import { existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';

const file = new URL('.env', import.meta.url);
if (existsSync(file)) {
  console.log('.env already exists, so nothing was changed. Delete it to start again.');
  process.exit(1);
}

const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();

async function ask(question, valid, help, fallback = '') {
  for (;;) {
    process.stdout.write(`${question}${fallback ? ` [${fallback}]` : ''}: `);
    const { value, done } = await lines.next();
    if (done) process.exit(1);
    const answer = value.trim() || fallback;
    // Quotes, # and $ would be read differently by .env files and Docker.
    if (valid(answer) && !/["'#$\\]/.test(answer)) return answer;
    console.log(`  ${help}`);
  }
}

const store = await ask('Store name', (v) => v.length > 0 && v.length <= 60, 'Required, up to 60 characters.');
const days = await ask('Return window in days', (v) => /^\d{1,3}$/.test(v), 'A number.', '7');
const email = await ask('Admin email', (v) => /^\S+@\S+\.\S+$/.test(v), 'Enter an email address.');
const password = await ask('Admin password', (v) => v.length >= 10 && v.length <= 72, 'At least 10 characters, without " \' # $ \\');
const key = await ask('Groq API key (console.groq.com/keys)', (v) => v.length > 10, 'Paste the key.');
const domain = await ask('Domain for going online (leave empty to try it on this computer)',
  (v) => v === '' || /^[a-z0-9.-]+$/i.test(v), 'Only the name, such as support.yourstore.com');
input.close();

const secret = () => randomBytes(32).toString('hex');
writeFileSync(file, `STORE_NAME=${store}
RETURN_WINDOW_DAYS=${days}
ADMIN_EMAIL=${email}
ADMIN_PASSWORD=${password}
DEMO_DATA=false

GROQ_API_KEY=${key}
GROQ_MODEL=openai/gpt-oss-120b

# Going online: with a domain, Caddy adds HTTPS.
DOMAIN=${domain}
COMPOSE_PROFILES=${domain ? 'https' : ''}

# Generated. Keep this file private.
JWT_SECRET=${secret()}
# Give this only to your store's server, to sync orders and sign customers in.
STORE_API_KEY=${secret()}
MYSQL_ROOT_PASSWORD=${secret()}
MYSQL_APP_PASSWORD=${secret()}
MONGO_PASSWORD=${secret()}
`, { mode: 0o600 });
console.log('\nSaved .env. Now run:  docker compose up --build -d');
console.log(domain ? `Then open https://${domain}` : 'Then open http://localhost:4000');
