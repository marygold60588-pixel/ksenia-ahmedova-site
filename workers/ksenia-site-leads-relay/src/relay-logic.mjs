/**
 * Pure helpers for ksenia-site-leads-relay (testable without Cloudflare runtime).
 * No PII logging — callers must never pass message text into logs.
 */

export function extractBearer(authHeader) {
  if (typeof authHeader !== "string") return "";
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

export function timingSafeEqualString(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (left.length !== right.length) return false;
  let out = 0;
  for (let i = 0; i < left.length; i += 1) out |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return out === 0;
}

export function normalizeLeadId(raw) {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (!id || id.length > 80) return null;
  if (!/^[A-Za-z0-9._:-]+$/.test(id)) return null;
  return id;
}

export function classifyTelegramApiResponse(httpStatus, payload) {
  if (!httpStatus || httpStatus <= 0) {
    return { outcome: "uncertain", reason: "telegram_network", messageId: null };
  }
  if (httpStatus >= 500) {
    return { outcome: "uncertain", reason: "telegram_upstream", messageId: null };
  }
  if (payload && typeof payload === "object" && payload.ok === true) {
    const messageId = payload.result?.message_id ?? payload.message_id ?? null;
    return { outcome: "delivered", reason: null, messageId };
  }
  if (payload && typeof payload === "object" && payload.ok === false) {
    const retryable = Boolean(payload.parameters?.retry_after) || httpStatus === 429;
    return {
      outcome: retryable ? "uncertain" : "rejected",
      reason: retryable ? "telegram_retry_after" : "telegram_rejected",
      messageId: null,
    };
  }
  if (httpStatus >= 200 && httpStatus < 300) {
    return { outcome: "uncertain", reason: "telegram_unclear_response", messageId: null };
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return { outcome: "rejected", reason: "telegram_auth", messageId: null };
  }
  return { outcome: "uncertain", reason: "telegram_unknown", messageId: null };
}

/** Decide KV write after a delivery attempt. */
export function decideDedupWrite({ outcome, leadId }) {
  if (!leadId) return { writeDelivered: false, clearInflight: true };
  if (outcome === "delivered") return { writeDelivered: true, clearInflight: true };
  // Uncertain / rejected: clear inflight so a later controlled retry can run; do not mark delivered.
  return { writeDelivered: false, clearInflight: true };
}

/**
 * Gate parallel POSTs for the same leadId before calling Telegram.
 * delivered marker wins; inflight blocks a second send.
 */
export function decideParallelGate({ leadId, deliveredMessageId = null, inflight = false } = {}) {
  if (!leadId) return { action: "send" };
  if (deliveredMessageId != null) {
    return { action: "dedup", messageId: deliveredMessageId };
  }
  if (inflight) return { action: "busy", reason: "delivery_in_progress" };
  return { action: "send" };
}

export function successBody({ messageId, deduped }) {
  return { ok: true, message_id: messageId ?? null, deduped: Boolean(deduped) };
}

export function failureBody(reason) {
  return { ok: false, reason: reason || "error" };
}
