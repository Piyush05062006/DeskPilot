# DeskPilot

A self-hosted AI customer support desk for online stores. A team of AI agents answers customers
from real order data and the store's own documents. Anything involving a refund waits for a human.

![Login page](docs/login.png)

## Features

| Customer | Admin |
|---|---|
| See orders and refund status | Approve or reject refunds |
| Ask about orders, returns and warranty | Upload policies (PDF, Word, text) |
| Request a refund in chat | Upload customers and orders (CSV) |
| Talk to a human and get a reply | Answer customer questions |

| Customer page | Admin page |
|---|---|
| ![Customer page](docs/customer.png) | ![Admin page](docs/admin.png) |

## How it works

```mermaid
flowchart LR
  B[Web page] --> G[Express gateway<br>login, rate limits]
  G --> A[FastAPI agent service]
  A --> S{Supervisor}
  S --> O[Order agent]
  S --> P[Policy agent]
  S --> R[Refund agent]
  S --> W[Writer] --> V[Reviewer]
  R --> H[Admin approval]
```

The supervisor picks only the agents a question needs. The writer drafts the reply, and the
reviewer checks it against the facts before the customer sees it.

**Built with:** Python, LangGraph, LangChain, FastAPI, Node.js, Express, HTML, CSS, JavaScript,
JWT, MySQL, MongoDB, Redis, Docker, Groq.

## Run it

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) and a free
[Groq API key](https://console.groq.com/keys).

```bash
git clone https://github.com/Piyush05062006/DeskPilot.git
cd DeskPilot
docker run --rm -it -v ${PWD}:/app -w /app node:24-alpine node setup.mjs
```

The setup asks a few questions and writes your `.env` file. Leave the domain empty on your own
computer. Then choose one:

- **Try the demo:** open `.env`, change `DEMO_DATA=false` to `DEMO_DATA=true`.
- **Use it for your store:** leave it as it is.

```bash
docker compose up --build -d
```

Open http://localhost:4000. The first start takes a few minutes.

```bash
docker compose down       # stop, keeps your data
docker compose down -v    # stop and DELETE all data
```

### Demo logins
Click **Try as customer** or **Try as admin**, or use `asha@example.com` / `admin@example.com`
with the password `Password123!`.

Things to ask: *"Can I return order 1?"*, *"Is there a guarantee on headphones?"*,
*"Refund order 1, it stopped working."*

### Your own store
1. Log in with the admin email and password you chose during setup.
2. Add your policies.
3. Upload customers and orders. See [`examples/`](examples) for the CSV format.
4. Give each customer their login. They can change the password.

To put it online with HTTPS or use managed databases, see [DEPLOY.md](DEPLOY.md).

## What I built
- A **multi-agent graph** in LangGraph: supervisor, three specialists, writer and reviewer.
- **Human-in-the-loop refunds:** the workflow pauses, is saved in MongoDB and resumes on approval.
- **Document search (RAG):** local embeddings combined with keyword search.
- **Security:** JWT login, bcrypt passwords, each customer sees only their own data, and business
  rules live in code so the AI cannot change them.
- **Rate limiting:** a sliding window counter with an atomic Redis Lua script.
- A **web app** for customers and admins, Docker setup and automated tests.

## Evaluation
15 test questions run against `openai/gpt-oss-120b`, scored on whether the right agents ran, the
reply matched the expected facts, and nothing unsafe happened.

The first run showed wrong agent choices for return and refund questions. After tightening the
supervisor prompt, routing on those improved from **2/6 to 6/6**.

The scores were measured before the current document search and reply prompts, and each question
ran once, so treat them as a smoke test. Run it again with `python -m eval.run_eval`.

## Rate limits
| Route | Limit | Per |
|---|---|---|
| Login, register, password change | 20 per 15 minutes | IP address |
| Chat | 10 per minute | user |
| Talk to a human | 5 per hour | user |

## Development
Without Docker you need Node 24, Python 3.13, MySQL 8 and MongoDB running locally.
Copy `.env.example` to `.env` and set `JWT_SECRET`, `DB_PASSWORD`, `GROQ_API_KEY` and
`DEMO_DATA=true`.

```powershell
# terminal 1
cd gateway
npm install
npm run db:setup
npm run dev

# terminal 2
cd agent-service
py -3.13 -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python -m app.seed_policies
.venv\Scripts\uvicorn app.main:app --port 8000
```

Tests: `npm test` in `gateway/`, and `.venv\Scripts\python -m pytest` in `agent-service/`.

## Limitations
- Customer messages and order details are sent to Groq.
- Groq's free tier allows few requests a day. Real use needs a paid plan.
- No email alerts, "forgot password" or automatic backups.
- Scanned PDFs and old `.doc` files cannot be read. Document search works best in English.
- Amounts are shown in INR.
- It has not had a professional security review.
