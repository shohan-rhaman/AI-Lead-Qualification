# AI Lead Qualification & Human-in-the-Loop Engine

A fault-tolerant lead intake and qualification service built with **Node.js (Express)**, **PostgreSQL (Supabase)**, **n8n**, and **Gemini**. Instead of letting an LLM write directly to a database or auto-email prospects unchecked, this service enforces strict schema guardrails, idempotency, prompt-injection boundaries, a fallback review queue, and human approval.

## Why This Exists

Most no-code lead workflows fail silently when:

- A web form or webhook fires twice and creates duplicate CRM entries.
- A prospect puts prompt-injection instructions inside the message box.
- An LLM API times out or returns malformed JSON, dropping the lead completely.
- Unchecked AI replies go straight to high-value leads.

This project handles each failure mode in application code and SQL before any outbound action happens.

## Architecture Flow

```text
Incoming Lead (Web Form / Webhook)
        │
        ▼
Express Intake API (POST /api/leads)
  ├─ Rate limiting & payload size cap
  ├─ Zod input validation
  └─ SHA-256 idempotency check (PostgreSQL)
        │
        ▼
n8n Orchestration Webhook (x-webhook-secret verified)
  ├─ Gemini structured JSON classification (score, tier, summary, reply_draft)
  └─ Output normalization
        │
        ├─ Valid JSON (Zod output guardrail) ──► Saved as `qualified` (ready for approval)
        └─ Timeout / HTTP error / invalid JSON ─► Saved as `needs_review` (one-click retry)
```

## Key Features

- **Idempotent Lead Intake:** Generates a deterministic SHA-256 `idempotency_key` (or accepts a caller-supplied key) backed by a PostgreSQL `UNIQUE` constraint to block duplicate submissions.
- **Defense-in-Depth Guardrails:** Separates untrusted user text inside `<lead_message>` delimiters, enforces Gemini JSON schema output, and re-validates every response with `zod` before updating PostgreSQL.
- **Zero-Drop Fallback Queue:** Upstream webhook timeouts or model failures never lose a lead. Failed records land in `needs_review` with the captured `error_reason` and can be reprocessed via `POST /api/leads/:id/retry`.
- **Human-in-the-Loop Dashboard:** Lightweight dark-mode dashboard (`public/`) with tier filtering (`hot`, `warm`, `cold`), summary counters, draft copy, retry trigger, and manual approval (`PATCH /api/leads/:id/approve`).

## Tech Stack

- **Backend:** Node.js (ESM), Express, `zod`, `express-rate-limit`
- **Database:** PostgreSQL (Supabase) with parameterized queries (`pg`)
- **Orchestration & LLM:** n8n (`lead-qualification-workflow.json`) + Gemini REST API
- **Frontend:** Vanilla HTML, CSS, and JavaScript served directly from `public/`

## Project Structure

```text
lead-qualification-engine/
├── public/
│   ├── index.html
│   ├── styles.css
│   └── app.js
├── .env.example
├── .gitignore
├── lead-qualification-workflow.json
├── schema.sql
├── server.js
└── package.json
```

## Local Setup

1. **Install dependencies:**

```bash
npm install
```

2. **Create the database table:**

Run `schema.sql` in your Supabase SQL Editor (or any PostgreSQL instance).

3. **Configure environment variables:**

Copy `.env.example` to `.env` and fill in your credentials:

```env
PORT=4000
DATABASE_URL='postgresql://postgres.PROJECT_REF:URL_ENCODED_PASSWORD@HOST:5432/postgres?sslmode=require'
N8N_WEBHOOK_URL=http://localhost:5678/webhook/qualify-lead
N8N_WEBHOOK_SECRET=replace-with-a-strong-random-secret
```

4. **Import the n8n workflow:**

- Import `lead-qualification-workflow.json` into n8n.
- Set the same `x-webhook-secret` value in the `Verify Webhook Secret` node.
- Add your Gemini API key in the `Gemini LLM Call` node and activate the workflow.

5. **Run the server:**

```bash
node server.js
```

Open `http://localhost:4000` in your browser.

## API Endpoints

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/health` | Verifies API and PostgreSQL connectivity |
| `POST` | `/api/leads` | Validates, deduplicates, and qualifies a lead |
| `GET` | `/api/leads?tier=hot` | Lists recent leads (optional `hot`, `warm`, or `cold` filter) |
| `PATCH` | `/api/leads/:id/approve` | Marks a `qualified` or `needs_review` lead as `approved` |
| `POST` | `/api/leads/:id/retry` | Re-runs qualification for a lead in `needs_review` |

## Production Adaptation Notes

Before deploying for a live client team, add admin authentication on dashboard/mutation routes, wire `hot` or `approved` events to the client's CRM/messaging channel (HubSpot, Slack, Telegram, or email), and schedule a background job to retry `needs_review` rows automatically.
