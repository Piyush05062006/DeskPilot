# Deploying your store

You provide the hosting, the databases and your own Groq API key, and you pay for them.

## Option 1: one server with Docker (simplest)
Any Linux server with Docker, from any provider. Follow "Going online" in the README.
The databases run on the same server, so set up your own backups.

## Option 2: separate hosted services
For platforms that run containers, with managed databases.

| Part | What to create |
|---|---|
| `gateway` | web service built from `gateway/Dockerfile`, public, with HTTPS |
| `agent` | private service built from `agent-service/Dockerfile` |
| MySQL 8 | managed database |
| MongoDB | managed database, for policies, chats and paused refunds |
| Redis | optional, for rate limits shared between copies |

Set these on **both** `gateway` and `agent`:

    DB_HOST  DB_PORT  DB_USER  DB_PASSWORD  DB_NAME
    DB_SSL=true            # plus DB_SSL_CA if your provider gives a certificate
                           # use the database host name for DB_HOST, not its IP address
    JWT_SECRET             # 64 random characters, identical on both
    STORE_NAME  RETURN_WINDOW_DAYS
    DEMO_DATA=false

Only on `agent`:

    MONGO_URI              # from your MongoDB provider
    MONGO_DB=deskpilot
    GROQ_API_KEY
    GROQ_MODEL=openai/gpt-oss-120b

Only on `gateway`:

    AGENT_URL              # private address of agent, such as http://agent:8000
    REDIS_URL              # optional
    TRUST_PROXY=1          # when the platform puts its own proxy in front
    ADMIN_EMAIL  ADMIN_PASSWORD
    STORE_API_KEY          # optional, 32+ characters: order sync and sign-in links

Then run this once, as a one-off job or shell command on `gateway`. It creates the tables
and your admin account:

    node db/setup.js

Open your gateway's address, log in as the admin, and add your policies, customers and orders.

## Never
- Commit `.env` or paste its values into the code.
- Run `db/setup.js --reset` on a live store: it deletes users, orders and refunds.
