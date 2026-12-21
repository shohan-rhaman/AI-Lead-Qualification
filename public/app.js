let activeTier = "";

const escapeMap = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => escapeMap[ch]);
}

async function loadLeads() {
  const url = activeTier
    ? `/api/leads?tier=${encodeURIComponent(activeTier)}`
    : "/api/leads";

  const res = await fetch(url);
  const data = await res.json();
  const leads = Array.isArray(data.leads) ? data.leads : [];

  document.getElementById("stat-total").textContent = leads.length;
  document.getElementById("stat-hot").textContent = leads.filter(
    (l) => l.ai_tier === "hot",
  ).length;
  document.getElementById("stat-review").textContent = leads.filter(
    (l) => l.status === "needs_review",
  ).length;
  document.getElementById("stat-approved").textContent = leads.filter(
    (l) => l.status === "approved",
  ).length;

  const container = document.getElementById("leads");
  if (!leads.length) {
    container.innerHTML =
      '<div class="empty">No leads found for this filter. Submit a lead above to test.</div>';
    return;
  }

  container.innerHTML = leads
    .map((lead) => {
      const tierClass = lead.ai_tier ? ` ${esc(lead.ai_tier)}` : "";
      const badgeText = lead.ai_tier
        ? `${esc(lead.ai_tier)} · ${esc(lead.ai_score)}`
        : esc(lead.status);
      const canApprove =
        lead.status === "qualified" || lead.status === "needs_review";
      const budget =
        lead.budget_amount != null
          ? `$${Number(lead.budget_amount).toLocaleString()}`
          : "N/A";

      const approveHtml = canApprove
        ? `<button type="button" class="btn-approve" data-approve="${esc(lead.id)}">Approve</button>`
        : "";
      const retryHtml =
        lead.status === "needs_review"
          ? `<button type="button" class="btn-copy" data-retry="${esc(lead.id)}">Retry</button>`
          : "";

      const summaryHtml = lead.ai_summary
        ? `<p>${esc(lead.ai_summary)}</p>`
        : "";
      const fallbackHtml = lead.error_reason
        ? `<p class="fallback">Fallback queue reason: ${esc(lead.error_reason)}</p>`
        : "";
      const draftHtml = lead.reply_draft
        ? `<div class="draft-box"><p class="draft-text">${esc(lead.reply_draft)}</p><button type="button" class="btn-copy" data-copy="${esc(lead.reply_draft)}">Copy Draft</button></div>`
        : "";

      return [
        '<article class="lead-card">',
        '<div class="lead-top">',
        `<div><div class="lead-name">${esc(lead.full_name)}<span class="lead-email">${esc(lead.email)}</span></div>`,
        `<div class="lead-meta">Budget: ${budget} · Timeline: ${esc(lead.timeline || "N/A")} · Status: ${esc(lead.status)}</div></div>`,
        `<div class="actions"><span class="badge${tierClass}">${badgeText}</span>${approveHtml}</div>`,
        "</div>",
        summaryHtml,
        fallbackHtml,
        draftHtml,
        "</article>",
      ].join("");
    })
    .join("");
}

document.getElementById("filters").addEventListener("click", (e) => {
  const btn = e.target.closest(".filter-btn");
  if (!btn) return;
  activeTier = btn.dataset.tier;
  document.querySelectorAll(".filter-btn").forEach((b) => {
    b.classList.toggle("active", b === btn);
  });
  loadLeads();
});

document.getElementById("lead-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const budgetRaw = String(fd.get("budgetAmount") || "").trim();

  const res = await fetch("/api/leads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: String(fd.get("fullName")),
      email: String(fd.get("email")),
      budgetAmount: budgetRaw ? Number(budgetRaw) : null,
      timeline: String(fd.get("timeline") || "").trim() || null,
      message: String(fd.get("message")),
    }),
  });

  const data = await res.json();
  const note = document.getElementById("form-note");
  note.className = "note span-4";

  if (!res.ok) {
    note.classList.add("err");
    note.textContent = data.error || "Validation failed.";
  } else if (data.duplicate) {
    note.classList.add("warn");
    note.textContent = "Duplicate blocked by idempotency key.";
  } else if (data.fallback) {
    note.classList.add("warn");
    note.textContent =
      "Saved to needs_review fallback queue (n8n/LLM offline).";
  } else {
    note.classList.add("ok");
    note.textContent = "Lead qualified and saved.";
  }

  loadLeads();
});

document.getElementById("leads").addEventListener("click", async (e) => {
  const approveBtn = e.target.closest("[data-approve]");
  const retryBtn = e.target.closest("[data-retry]");
  if (retryBtn) {
    retryBtn.disabled = true;
    retryBtn.textContent = "Retrying...";
    await fetch(
      `/api/leads/${encodeURIComponent(retryBtn.dataset.retry)}/retry`,
      {
        method: "POST",
      },
    );
    loadLeads();
    return;
  }

  if (approveBtn) {
    await fetch(
      `/api/leads/${encodeURIComponent(approveBtn.dataset.approve)}/approve`,
      {
        method: "PATCH",
      },
    );
    loadLeads();
    return;
  }

  const copyBtn = e.target.closest("[data-copy]");
  if (copyBtn) {
    await navigator.clipboard.writeText(copyBtn.dataset.copy);
    copyBtn.textContent = "Copied";
    setTimeout(() => {
      copyBtn.textContent = "Copy Draft";
    }, 1200);
  }
});

loadLeads();
