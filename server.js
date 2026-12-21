import express from "express";
import pg from "pg";
import dotenv from "dotenv";
import crypto from "crypto";
import { rateLimit } from "express-rate-limit";

import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);


import { z } from "zod";

dotenv.config();

const app = express();
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));


const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
});

const leadInputSchema = z.object({
  idempotencyKey: z.string().min(8).max(120).optional(),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(160),
  phone: z.string().trim().max(40).optional().nullable(),
  budgetAmount: z.number().nonnegative().max(100000000).optional().nullable(),
  timeline: z.string().trim().max(60).optional().nullable(),
  message: z.string().trim().min(5).max(2000),
});

const aiOutputSchema = z.object({
  score: z.number().int().min(0).max(100),
  tier: z.enum(["hot", "warm", "cold"]),
  summary: z.string().trim().min(3).max(400),
  reply_draft: z.string().trim().min(10).max(1200),
});

const leadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

app.get("/health", async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ ok: true });
});

async function runQualification(lead) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    const n8nRes = await fetch(process.env.N8N_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-webhook-secret": process.env.N8N_WEBHOOK_SECRET || "",
      },
      body: JSON.stringify({
        leadId: lead.id,
        fullName: lead.full_name,
        budgetAmount: lead.budget_amount ?? null,
        timeline: lead.timeline ?? null,
        message: lead.raw_message,
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!n8nRes.ok) {
      throw new Error(`n8n returned HTTP ${n8nRes.status}`);
    }

    const aiRaw = await n8nRes.json();
    const aiValid = aiOutputSchema.safeParse(aiRaw);
    if (!aiValid.success) {
      throw new Error("AI output failed schema guardrail");
    }

    const { score, tier, summary, reply_draft } = aiValid.data;
    const updated = await pool.query(
      `UPDATE leads
       SET ai_score = $1,
           ai_tier = $2,
           ai_summary = $3,
           reply_draft = $4,
           status = 'qualified',
           error_reason = NULL,
           updated_at = NOW()
       WHERE id = $5
       RETURNING id, full_name, email, budget_amount, timeline, ai_score, ai_tier, ai_summary, reply_draft, status, error_reason, created_at`,
      [score, tier, summary, reply_draft, lead.id]
    );

    return { fallback: false, lead: updated.rows[0] };
  } catch (err) {
    const fallback = await pool.query(
      `UPDATE leads
       SET status = 'needs_review',
           error_reason = $1,
           updated_at = NOW()
       WHERE id = $2
       RETURNING id, full_name, email, budget_amount, timeline, ai_score, ai_tier, ai_summary, reply_draft, status, error_reason, created_at`,
      [String(err.message).slice(0, 250), lead.id]
    );

    return { fallback: true, lead: fallback.rows[0] };
  }
}


app.post("/api/leads", leadLimiter, async (req, res) => {
  const parsed = leadInputSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: "Invalid lead payload",
      details: parsed.error.flatten().fieldErrors,
    });
  }

  const data = parsed.data;
  const email = data.email.toLowerCase();
  const idempotencyKey =
    data.idempotencyKey ||
    crypto
      .createHash("sha256")
      .update(`${email}:${data.message}`)
      .digest("hex");

  const existing = await pool.query(
    "SELECT id, status, ai_tier, ai_score FROM leads WHERE idempotency_key = $1",
    [idempotencyKey]
  );

  if (existing.rowCount > 0) {
    return res.status(200).json({
      duplicate: true,
      lead: existing.rows[0],
    });
  }

  const inserted = await pool.query(
    `INSERT INTO leads (
      idempotency_key, full_name, email, phone, budget_amount, timeline, raw_message
    ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id`,
    [
      idempotencyKey,
      data.fullName,
      email,
      data.phone ?? null,
      data.budgetAmount ?? null,
      data.timeline ?? null,
      data.message,
    ]
  );

  const leadId = inserted.rows[0].id;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    const n8nRes = await fetch(process.env.N8N_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-webhook-secret": process.env.N8N_WEBHOOK_SECRET || "",
      },
      body: JSON.stringify({
        leadId,
        fullName: data.fullName,
        budgetAmount: data.budgetAmount ?? null,
        timeline: data.timeline ?? null,
        message: data.message,
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!n8nRes.ok) {
      throw new Error(`n8n returned HTTP ${n8nRes.status}`);
    }

    const aiRaw = await n8nRes.json();
    const aiValid = aiOutputSchema.safeParse(aiRaw);
    if (!aiValid.success) {
      throw new Error("AI output failed schema guardrail");
    }

    const { score, tier, summary, reply_draft } = aiValid.data;
    const updated = await pool.query(
      `UPDATE leads
       SET ai_score = $1,
           ai_tier = $2,
           ai_summary = $3,
           reply_draft = $4,
           status = 'qualified',
           error_reason = NULL,
           updated_at = NOW()
       WHERE id = $5
       RETURNING id, status, ai_score, ai_tier, ai_summary, reply_draft, created_at`,
      [score, tier, summary, reply_draft, leadId]
    );

    return res.status(201).json({ duplicate: false, lead: updated.rows[0] });
  } catch (err) {
    const fallback = await pool.query(
      `UPDATE leads
       SET status = 'needs_review',
           error_reason = $1,
           updated_at = NOW()
       WHERE id = $2
       RETURNING id, status, error_reason, created_at`,
      [String(err.message).slice(0, 250), leadId]
    );

    return res.status(202).json({
      duplicate: false,
      fallback: true,
      lead: fallback.rows[0],
    });
  }
});

app.get("/api/leads", async (req, res) => {
  const tier = req.query.tier;
  const allowed = new Set(["hot", "warm", "cold"]);

  if (tier && allowed.has(String(tier))) {
    const filtered = await pool.query(
      `SELECT id, full_name, email, budget_amount, timeline, ai_score, ai_tier, ai_summary, reply_draft, status, error_reason, created_at
       FROM leads
       WHERE ai_tier = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [String(tier)]
    );
    return res.json({ leads: filtered.rows });
  }

  const all = await pool.query(
    `SELECT id, full_name, email, budget_amount, timeline, ai_score, ai_tier, ai_summary, reply_draft, status, error_reason, created_at
     FROM leads
     ORDER BY created_at DESC
     LIMIT 50`
  );
  return res.json({ leads: all.rows });
});

app.patch("/api/leads/:id/approve", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid lead id" });
  }

  const updated = await pool.query(
    `UPDATE leads
     SET status = 'approved', updated_at = NOW()
     WHERE id = $1 AND status IN ('qualified', 'needs_review')
     RETURNING id, status, updated_at`,
    [id]
  );

  if (updated.rowCount === 0) {
    return res.status(404).json({ error: "Lead not found or already approved" });
  }

  return res.json({ lead: updated.rows[0] });
});

app.post("/api/leads/:id/retry", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid lead id" });
  }

  const found = await pool.query(
    `SELECT id, full_name, budget_amount, timeline, raw_message, status
     FROM leads
     WHERE id = $1`,
    [id]
  );

  if (found.rowCount === 0) {
    return res.status(404).json({ error: "Lead not found" });
  }

  if (found.rows[0].status !== "needs_review") {
    return res.status(409).json({ error: "Only needs_review leads can be retried" });
  }

  const result = await runQualification(found.rows[0]);
  return res.status(result.fallback ? 202 : 200).json(result);
});


const port = Number(process.env.PORT || 4000);
app.listen(port, () => {
  console.log(`Lead engine running on http://localhost:${port}`);
});
