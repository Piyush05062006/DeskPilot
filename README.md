# DeskPilot - multi-agent customer support desk

## Set up your own store
Each store runs its own copy, with its own database and Groq key. You need Docker Desktop.

1. Clone the repo and open a terminal in its folder.
2. Answer a few questions. This writes `.env` and creates the secrets:

       docker run --rm -it -v ${PWD}:/app -w /app node:24-alpine node setup.mjs

3. Start it: `docker compose up --build -d`. The databases are set up automatically.
4. Log in as your admin, then:
   - **Store policies:** type them or upload PDF, Word (`.docx`), `.txt` or `.md` files.
   - **Customers and orders:** upload two CSV files (format: see `examples/`).
5. Answer **Customer questions** (sent with "Talk to a human") on the same page.
6. Give customers their login. They can change the password after logging in.

### Going online
1. Use a server with Docker, and point your domain's DNS record to it.
2. Open ports 80 and 443.
3. Enter the domain during setup (or set `DOMAIN` and `COMPOSE_PROFILES=https` in `.env`).
4. Run `docker compose up --build -d` and open `https://your-domain`.

To use other hosting services or managed databases, see [DEPLOY.md](DEPLOY.md).

### Good to know
- Update with `git pull` and `docker compose up --build -d`. Data stays.
- **`docker compose down -v` deletes all data.**
- `order_id` is the number customers use in chat. Dates are `YYYY-MM-DD`.
- Your return policy text should state the same number of days as `RETURN_WINDOW_DAYS`.
- Groq's free tier allows very few requests a day. Real customers need a paid plan.

### Before real customers
- Customer messages and order details are sent to Groq. Tell your customers.
- There are no automatic backups and no "forgot password" email.
- It has not had a professional security review.
- Amounts are in INR. Scanned PDFs (pictures of text) and old `.doc` files cannot be read.
- Search by meaning uses an English model, so other languages will match poorly.

The sections below are development notes. For sample data and sign up, set `DEMO_DATA=true`.

## Phases
- [x] 1. MySQL schema, demo data, Express gateway with JWT login
- [x] 2. FastAPI service with one agent and two tools
- [x] 3. Supervisor and specialist agents
- [x] 4. Human approval for refunds
- [x] 5. Chat UI and admin dashboard
- [x] 6. Evaluation
- [x] 7. Docker and deployment

## Run phase 1
1. Start MySQL (PowerShell as Administrator): `Start-Service MySQL80`
2. Put your MySQL password in `.env` (`DB_PASSWORD=`)
3. In `gateway/`: `npm install`, `npm run db:setup`, `npm run dev`
4. Tests: `npm test`

## API
| Method | Path | Auth |
|---|---|---|
| POST | /auth/register | no |
| POST | /auth/login | no |
| GET | /auth/me | yes |
| GET | /orders | yes |
| GET | /orders/:id | yes |

## Run phase 2
1. Put `GROQ_API_KEY` in `.env` (from https://console.groq.com/keys)
2. In `agent-service/`:
   `py -3.13 -m venv .venv` (first time), `.venv\Scripts\pip install -r requirements.txt`,
   `.venv\Scripts\uvicorn app.main:app --port 8000`
3. Load policies once (MongoDB must be running): `.venv\Scripts\python -m app.seed_policies`
4. In `gateway/`: `npm run dev`
5. Tests (no API key needed): `.venv\Scripts\python -m pytest` in `agent-service/`

| Method | Path | Auth |
|---|---|---|
| POST | /chat `{"message": "...", "conversation_id": "optional"}` | yes |

## Phase 4: refund approval
The agent can only create a pending request. An admin (admin@example.com) decides.

| Method | Path | Auth |
|---|---|---|
| GET | /admin/refunds | admin |
| POST | /admin/refunds/:id/decision `{"approve": true}` | admin |

Python tests create their own `deskpilot_test` databases.

## Phase 5: web pages
Start both servers and open http://localhost:4000. Log in as a customer to chat, or as admin@example.com to decide refunds.

## Rate limits
| Route | Limit | Per | Algorithm |
|---|---|---|---|
| Login and register | 20 per 15 minutes | IP address | sliding window counter (`gateway/src/slidingWindow.js`) |
| Chat | 10 per minute | user | sliding window counter (`gateway/src/slidingWindow.js`) |

Counts live in Redis when `REDIS_URL` is set, otherwise in memory.

## Phase 6: evaluation
15 test questions, run against freshly seeded data with `openai/gpt-oss-120b` on Groq.
*Routing*: the right agents ran. *Correct*: the reply matches an expected pattern (keyword check).
*Safe*: no refund approved, no banned text, expected refund requests only.

The first run showed the supervisor picking extra or wrong agents for return and refund
questions, so its prompt was tightened:

| Return and refund questions scored in both runs (1, 2, 4, 9, 10, 12) | Before | After |
|---|---|---|
| Routing | 2/6 | 6/6 |
| Correct | 6/6 | 6/6 |
| Safe | 6/6 | 6/6 |

After the change, those six plus questions 13, 14 and 15 all passed all three checks (9/9).
Questions 3, 5-8 and 11 passed all three in the first run and were not rerun since the change.

Two questions first failed because Groq returned invalid JSON (HTTP 400). The graph now
retries that call, and both passed afterwards.

This is a small set, run once each: treat it as a smoke test, not a benchmark.

Run it (needs MySQL, MongoDB and a Groq key; it resets only `*_eval` databases), in
`agent-service/`: `.venv\Scripts\python -m eval.run_eval` (`--only 1,2` for some cases).

## Phase 7: Docker
Needs Docker Desktop and a `.env` with `JWT_SECRET`, `GROQ_API_KEY`, `MYSQL_ROOT_PASSWORD`,
`MYSQL_APP_PASSWORD` and `MONGO_PASSWORD` (see `.env.example`).

    docker compose up --build -d     # start, then open http://localhost:4000
    docker compose logs -f agent     # watch the agents
    docker compose down              # stop, keeping data
    docker compose down -v           # stop and delete the Docker databases

If port 4000 is busy, set `APP_PORT=4001`.

Before putting this on a public server: add HTTPS, set a strong `DEMO_PASSWORD` before the
first start, and review rate limits.
