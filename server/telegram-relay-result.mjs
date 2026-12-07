/**
 * Classify Telegram relay HTTP responses.
 * HTTP 200 alone is never treated as delivery.
 */

export const TELEGRAM_MAX_ATTEMPTS = 3;

export function classifyTelegramRelayResponse(httpStatus, payload) {
  const status = Number(httpStatus) || 0;

  if (status === 0) {
    return { outcome: "uncertain", reason: "telegram_network", messageId: null };
  }

  if (status === 401 || status === 403) {
    return { outcome: "rejected", reason: "telegram_rejected", messageId: null, telegramStatus: status };
  }

  if (status >= 500) {
    return { outcome: "uncertain", reason: "telegram_upstream", messageId: null, telegramStatus: status };
  }

  if (status >= 200 && status < 300) {
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      if (payload.ok === true) {
        const messageId =
          payload.message_id ??
          payload.result?.message_id ??
          payload.result?.messageId ??
          null;
        return {
          outcome: "delivered",
          reason: null,
          messageId: messageId == null ? null : messageId,
          telegramStatus: status,
        };
      }
      if (payload.ok === false) {
        return { outcome: "rejected", reason: "telegram_rejected", messageId: null, telegramStatus: status };
      }
    }
    // 2xx with empty / non-JSON / missing ok — delivery not proven
    return {
      outcome: "uncertain",
      reason: "telegram_unclear_response",
      messageId: null,
      telegramStatus: status,
    };
  }

  if (status >= 400 && status < 500) {
    return { outcome: "rejected", reason: "telegram_rejected", messageId: null, telegramStatus: status };
  }

  return { outcome: "uncertain", reason: "telegram_unknown", messageId: null, telegramStatus: status };
}

export function classifyTelegramTransportError(error) {
  const code = error?.code || error?.cause?.code || "";
  const message = typeof error?.message === "string" ? error.message : "";
  if (
    code === "ETIMEDOUT" ||
    code === "ABORT_ERR" ||
    /timeout/i.test(message) ||
    error?.name === "TimeoutError"
  ) {
    return { outcome: "uncertain", reason: "telegram_timeout", errorCode: code || "ETIMEDOUT" };
  }
  return {
    outcome: "uncertain",
    reason: "telegram_network",
    errorCode: code || "telegram_network",
  };
}

/** Exponential backoff: 30s, 60s, 120s (capped). */
export function nextTelegramAttemptAt(attempt, nowMs = Date.now()) {
  const safeAttempt = Math.max(0, Number(attempt) || 0);
  const delayMs = Math.min(30_000 * 2 ** safeAttempt, 15 * 60_000);
  return new Date(nowMs + delayMs).toISOString();
}

export function shouldRetryTelegram(outcome, attempt) {
  if (outcome === "delivered") return false;
  if (outcome === "rejected") return false;
  return (Number(attempt) || 0) + 1 < TELEGRAM_MAX_ATTEMPTS;
}
