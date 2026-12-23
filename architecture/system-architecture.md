## System Architecture

```mermaid
flowchart TD
    A["Incoming Lead<br/>(Web Form / Webhook)"] --> B["Express Intake API<br/>POST /api/leads"]
    B --> C{"Zod Input Validation<br/>& Rate Limit"}
    C -- "Invalid" --> D["400 Bad Request"]
    C -- "Valid" --> E{"SHA-256 Idempotency Check<br/>(PostgreSQL UNIQUE)"}
    E -- "Duplicate Found" --> F["200 Blocked Duplicate"]
    E -- "New Lead" --> G[("PostgreSQL (Supabase)<br/>status = 'pending'")]
    G --> H["n8n Orchestration Webhook<br/>(x-webhook-secret verified)"]
    H --> I["Gemini LLM<br/>Structured JSON + Prompt Guardrail"]
    I --> J{"Zod Output Schema Check<br/>& Timeout Guard"}
    J -- "Valid JSON" --> K[("Update PostgreSQL<br/>status = 'qualified'")]
    J -- "Timeout / Invalid" --> L[("Fallback Queue<br/>status = 'needs_review'")]
    K --> M["Human-in-the-Loop Dashboard<br/>Filter · Copy Draft · Approve"]
    L --> N["One-Click Retry<br/>POST /api/leads/:id/retry"]
    N --> H
```
