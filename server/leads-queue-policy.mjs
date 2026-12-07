import {
  TELEGRAM_MAX_ATTEMPTS,
  nextTelegramAttemptAt,
  shouldRetryTelegram,
} from "./telegram-relay-result.mjs";

/**
 * Decide what to do with a telegram queue item after one relay attempt.
 * @returns {{ action: 'done'|'retry'|'dead', attempts: number, nextAttemptAt?: string, reason?: string }}
 */
export function decideTelegramQueueAction({ outcome, attempt = 0, nowMs = Date.now() }) {
  const attempts = (Number(attempt) || 0) + 1;
  if (outcome === "delivered") {
    return { action: "done", attempts, reason: null };
  }
  if (outcome === "rejected") {
    return { action: "dead", attempts, reason: "telegram_rejected" };
  }
  if (shouldRetryTelegram(outcome, attempt)) {
    return {
      action: "retry",
      attempts,
      nextAttemptAt: nextTelegramAttemptAt(attempt, nowMs),
      reason: "telegram_uncertain",
    };
  }
  return { action: "dead", attempts, reason: "telegram_attempts_exhausted" };
}

export function telegramJobDue(job, nowMs = Date.now()) {
  if (!job || typeof job !== "object") return false;
  if (!job.nextAttemptAt) return true;
  const t = Date.parse(job.nextAttemptAt);
  if (Number.isNaN(t)) return true;
  return t <= nowMs;
}

export function buildOutboundJob(lead, extras = {}) {
  return {
    id: lead.id,
    leadId: lead.id,
    attempts: 0,
    nextAttemptAt: new Date().toISOString(),
    lead: {
      id: lead.id,
      name: lead.name,
      contact: lead.contact,
      intent: lead.intent,
      source: lead.source,
      message: lead.message || "",
      contactChannel: lead.contactChannel,
      createdAt: lead.createdAt,
      privacyConsent: lead.privacyConsent === true,
    },
    ...extras,
  };
}

/** Comma/space-separated IDs from env; empty when unset. One-shot reconcile input only. */
export function parseReconcileTelegramIds(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  return [
    ...new Set(
      raw
        .split(/[,;\s]+/)
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * Decide which outbound jobs are missing for a saved lead.
 * uncertain/delivered markers are never invented here.
 */
export function planOutboundRecovery({
  sheetDone = false,
  sheetQueued = false,
  telegramDone = false,
  telegramDead = false,
  telegramQueued = false,
} = {}) {
  return {
    needSheet: !sheetDone && !sheetQueued,
    needTelegram: !telegramDone && !telegramDead && !telegramQueued,
    pendingComplete: sheetDone && (telegramDone || telegramDead),
  };
}

export function lockIsFresh(lockJson, nowMs = Date.now()) {
  if (!lockJson || typeof lockJson !== "object") return false;
  const exp = Date.parse(lockJson.expiresAt || "");
  if (Number.isNaN(exp)) return false;
  return exp > nowMs;
}

export function formatDeadLetterAlert(lead, reason) {
  return [
    "DEAD LETTER — заявка не доставлена в Telegram после исчерпания попыток",
    "",
    `ID: ${lead?.id || "неизвестен"}`,
    `Имя: ${lead?.name || "—"}`,
    `Контакт: ${lead?.contact || "—"}`,
    `Запрос: ${lead?.intent || "—"}`,
    `Причина: ${reason || "telegram_attempts_exhausted"}`,
    "",
    "Нужна ручная обработка. Повторная автоматическая отправка остановлена.",
  ].join("\n");
}

export { TELEGRAM_MAX_ATTEMPTS };
