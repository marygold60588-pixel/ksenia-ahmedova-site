import http from "node:http";
import { handleAIRequest } from "./practice-ai-service.mjs";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import dns from "node:dns";
import { lookup } from "node:dns/promises";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createReadStream } from "node:fs";
import { maxConfigured, sendMax } from "./max.mjs";
import { emailConfigured, looksLikeEmail, sendOwnerEmail, sendVisitorEmail } from "./email.mjs";
import { formatLeadText } from "./lead-text.mjs";
import { resolveTelegramRelay, telegramRelayEnv } from "./telegram-relay-route.mjs";
import {
  classifyTelegramRelayResponse,
  classifyTelegramTransportError,
} from "./telegram-relay-result.mjs";
import {
  buildOutboundJob,
  decideTelegramQueueAction,
  telegramJobDue,
  parseReconcileTelegramIds,
  planOutboundRecovery,
  formatDeadLetterAlert,
} from "./leads-queue-policy.mjs";
import { normalizeIdempotencyKey, resolveLeadId } from "./leads-idempotency.mjs";
import {
  practiceAnalyticsConfigured,
  normalizePracticeId,
  normalizePracticeEvent,
  normalizeClientEventId,
  recordPracticeEvent,
  getPracticeCounts,
  migratePracticeCountsFromFile,
  flushPendingPracticeIncrements,
} from "./practice-analytics-store.mjs";
import { applyRouteSeo } from "./page-seo.mjs";
import {
  s3Configured,
  putLeadIdempotent,
  putQueueItem,
  deleteObject,
  listKeys,
  getJson,
  sheetAlreadyMirrored,
  putSheetDedupeMarker,
  telegramAlreadyDelivered,
  putTelegramDedupeMarker,
  objectExists,
  acquireQueueLock,
  releaseQueueLock,
  queueObjectKey,
} from "./leads-s3-store.mjs";

dns.setDefaultResultOrder("ipv4first");
const BUILD_ID = "leads-fast-idem-1";
const TELEGRAM_HOST = "api.telegram.org";
const TELEGRAM_PORT = 443;
const TELEGRAM_TIMEOUT_MS = 15000;
const LEADS_PERSIST_TIMEOUT_MS = 20000;
const TELEGRAM_RETRY_MS = 5 * 60 * 1000;
const OUTBOUND_DRAIN_DEBOUNCE_MS = 250;
const LEADS_PERSIST_WEBHOOK_URL_DEFAULT =
  "https://n8n.vsellm.info/webhook/ksenia-site-leads-6d9a1ff66528";

const HOST = "0.0.0.0";
const PORT = Number(process.env.PORT) || 3000;
const DIST = path.resolve(process.cwd(), "dist");
const BODY_LIMIT = 8192;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX = 5;
const ALLOWED_ORIGINS = new Set([
  "https://ksenia-ahmedova.ru",
  "https://www.ksenia-ahmedova.ru",
]);

const INTENTS = {
  diagnosis: "Диагностика сценария",
  consultation: "Консультация",
  gift: "Гайд",
  personal_review: "Личный письменный разбор",
};

const SOURCES = new Set(["site-form", "paper-card", "agent", "practice-self-refusal"]);
const CHANNELS = new Set(["telegram", "max", "email"]);
// Prefer a mounted RF volume via LEADS_DATA_DIR (Timeweb network disk). Fallback cwd/data is ephemeral.
const LEADS_DATA_DIR = path.resolve(
  typeof process.env.LEADS_DATA_DIR === "string" && process.env.LEADS_DATA_DIR.trim()
    ? process.env.LEADS_DATA_DIR.trim()
    : path.join(process.cwd(), "data"),
);
const LEADS_FILE = path.join(LEADS_DATA_DIR, "leads.jsonl");
const TELEGRAM_FAILURES_FILE = path.join(LEADS_DATA_DIR, "lead-telegram-failures.jsonl");
const SHEET_FAILURES_FILE = path.join(LEADS_DATA_DIR, "lead-sheet-failures.jsonl");

function leadsPersistConfig() {
  let url =
    typeof process.env.LEADS_PERSIST_WEBHOOK_URL === "string" && process.env.LEADS_PERSIST_WEBHOOK_URL.trim()
      ? process.env.LEADS_PERSIST_WEBHOOK_URL.trim()
      : LEADS_PERSIST_WEBHOOK_URL_DEFAULT;
  let secret =
    typeof process.env.LEADS_PERSIST_SECRET === "string" ? process.env.LEADS_PERSIST_SECRET.trim() : "";
  // Fallback: secret may be pasted only inside the webhook URL (?secret= / ?leads_secret=).
  try {
    const parsed = new URL(url);
    const fromQuery =
      parsed.searchParams.get("secret") ||
      parsed.searchParams.get("leads_secret") ||
      parsed.searchParams.get("LEADS_PERSIST_SECRET") ||
      "";
    if (!secret && fromQuery) secret = fromQuery.trim();
    parsed.searchParams.delete("secret");
    parsed.searchParams.delete("leads_secret");
    parsed.searchParams.delete("LEADS_PERSIST_SECRET");
    url = parsed.toString();
  } catch {
    /* keep raw url */
  }
  return { url, secret };
}

function leadsEnvKeyNames() {
  return Object.keys(process.env)
    .filter((key) => /LEAD|PERSIST|TELEGRAM_RELAY|CONSULTATION_RELAY/i.test(key))
    .sort();
}

function leadsVolumeConfigured() {
  return typeof process.env.LEADS_DATA_DIR === "string" && process.env.LEADS_DATA_DIR.trim().length > 0;
}

function leadsPrimaryReady() {
  return s3Configured() || leadsVolumeConfigured();
}

const CONTENT_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};

const rateHits = new Map();

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (typeof origin !== "string" || !ALLOWED_ORIGINS.has(origin)) {
    return {};
  }
  return {
    "Access-Control-Allow-Origin": origin,
    Vary: "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
    "Access-Control-Max-Age": "86400",
  };
}

function originDenied(req) {
  const origin = req.headers.origin;
  return typeof origin === "string" && origin.length > 0 && !ALLOWED_ORIGINS.has(origin);
}

function sendJson(req, res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...corsHeaders(req),
  });
  res.end(JSON.stringify(body));
}

function handleCorsPreflight(req, res) {
  const headers = corsHeaders(req);
  const allowed = Boolean(headers["Access-Control-Allow-Origin"]);
  res.writeHead(allowed ? 204 : 403, {
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end();
}

function firstHeaderIp(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  return value.split(",")[0].trim();
}

function clientIp(req) {
  return (
    firstHeaderIp(req.headers["x-forwarded-for"]) ||
    firstHeaderIp(req.headers["x-real-ip"]) ||
    req.socket.remoteAddress ||
    "unknown"
  );
}

function isLocalOrUnknownIp(ip) {
  const value = String(ip).replace(/^::ffff:/, "");
  return (
    value === "unknown" ||
    value === "127.0.0.1" ||
    value === "::1" ||
    value.startsWith("10.") ||
    value.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(value)
  );
}

function isRateLimited(ip) {
  const now = Date.now();
  const recent = (rateHits.get(ip) || []).filter((time) => now - time < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX) {
    rateHits.set(ip, recent);
    return true;
  }
  recent.push(now);
  rateHits.set(ip, recent);
  return false;
}

function sanitize(value, max) {
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/<[^>]*>/g, "")
    .trim()
    .slice(0, max);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(Object.assign(new Error("payload too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function parseLead(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { lead: null, reason: "invalid_json" };
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { lead: null, reason: "invalid_shape" };
  }

  const name = typeof data.name === "string" ? sanitize(data.name, 80) : "";
  const contact = typeof data.contact === "string" ? sanitize(data.contact, 120) : "";
  const intentKey = typeof data.intent === "string" ? data.intent.trim() : "";
  const intent = Object.hasOwn(INTENTS, intentKey) ? intentKey : "";
  const message =
    data.message == null || data.message === ""
      ? ""
      : typeof data.message === "string"
        ? sanitize(data.message, 2000)
        : null;
  const source = typeof data.source === "string" && SOURCES.has(data.source) ? data.source : "";
  const channelKey = typeof data.contactChannel === "string" ? data.contactChannel.trim() : "";
  const contactChannel = CHANNELS.has(channelKey) ? channelKey : "не указан";
  const createdAt =
    typeof data.createdAt === "string" && data.createdAt.trim() && !Number.isNaN(Date.parse(data.createdAt))
      ? new Date(data.createdAt).toISOString()
      : new Date().toISOString();

  if (!name) return { lead: null, reason: "name" };
  if (!contact) return { lead: null, reason: "contact" };
  if (!intent) return { lead: null, reason: "intent" };
  if (message === null) return { lead: null, reason: "message" };
  if (!source) return { lead: null, reason: "source" };

  // Auto-detect channel for practice review form (single contact field).
  let resolvedChannel = contactChannel;
  if (resolvedChannel === "не указан") {
    if (looksLikeEmail(contact)) resolvedChannel = "email";
    else if (looksLikeTelegramContact(contact)) resolvedChannel = "telegram";
  }

  if (resolvedChannel === "email" && !looksLikeEmail(contact)) {
    return { lead: null, reason: "contact_email" };
  }
  if (resolvedChannel === "telegram" && !looksLikeTelegramContact(contact)) {
    return { lead: null, reason: "contact_telegram" };
  }
  if (intent === "personal_review" && resolvedChannel === "не указан") {
    return { lead: null, reason: "contact_channel" };
  }
  if (data.privacyConsent !== true) {
    return { lead: null, reason: "privacy_consent" };
  }

  const idempotencyKey = normalizeIdempotencyKey(
    data.idempotencyKey ?? data.idempotency_key ?? data.id,
  );

  return {
    lead: {
      name,
      contact,
      intent,
      message: intent === "personal_review" ? "" : message,
      source,
      contactChannel: resolvedChannel,
      createdAt,
      privacyConsent: true,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    },
    reason: null,
  };
}

function looksLikeTelegramContact(value) {
  const v = String(value || "").trim();
  if (!v) return false;
  if (looksLikeEmail(v)) return false;
  if (/^https?:\/\/(t\.me|telegram\.me)\//i.test(v)) return true;
  if (/^@[a-zA-Z0-9_]{4,64}$/.test(v)) return true;
  if (/^[a-zA-Z0-9_]{4,64}$/.test(v)) return true;
  if (/^\+?[0-9][0-9\s\-()]{8,20}$/.test(v)) return true;
  return false;
}

async function saveLead(lead) {
  const record = {
    id: lead.id || crypto.randomUUID(),
    name: lead.name,
    contact: lead.contact,
    message: lead.message,
    contactChannel: lead.contactChannel,
    intent: lead.intent,
    source: lead.source,
    createdAt: lead.createdAt || new Date().toISOString(),
    privacyConsent: lead.privacyConsent === true,
  };

  try {
    await fs.mkdir(path.dirname(LEADS_FILE), { recursive: true });
    await fs.appendFile(LEADS_FILE, `${JSON.stringify(record)}\n`, "utf8");
    return { ok: true, id: record.id };
  } catch (error) {
    return { ok: false, reason: "save_failed", errorCode: networkErrorCode(error) };
  }
}

async function persistLeadDurable(lead, extras = {}) {
  const { url: urlRaw, secret } = leadsPersistConfig();
  if (!urlRaw) {
    return { ok: false, reason: "persist_not_configured" };
  }
  if (!secret) {
    return { ok: false, reason: "persist_secret_required" };
  }
  let persistUrl;
  try {
    persistUrl = new URL(urlRaw);
  } catch {
    return { ok: false, reason: "persist_invalid_url" };
  }

  const payload = JSON.stringify({
    id: lead.id,
    name: lead.name,
    contact: lead.contact,
    intent: lead.intent,
    source: lead.source,
    message: lead.message || "",
    contactChannel: lead.contactChannel,
    createdAt: lead.createdAt,
    privacyConsent: lead.privacyConsent === true,
    consentFlag: lead.privacyConsent === true ? "true" : "false",
    telegramError: extras.telegramError || "",
    page: extras.page || "",
    // Body secret for n8n webhooks that do not forward custom headers to the Code node.
    secret,
  });

  const isHttps = persistUrl.protocol === "https:";
  const requestPath = `${persistUrl.pathname || "/"}${persistUrl.search}`;
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "Content-Length": Buffer.byteLength(payload),
  };
  if (secret) headers["X-Leads-Secret"] = secret;

  return new Promise((resolve) => {
    const request = (isHttps ? https : http).request(
      {
        hostname: persistUrl.hostname,
        port: persistUrl.port || (isHttps ? 443 : 80),
        path: requestPath,
        method: "POST",
        family: 4,
        headers,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {
            json = null;
          }
          const status = response.statusCode || 0;
          // Treat HTTP 2xx as mirror success even if the webhook body is empty.
          if (status >= 200 && status < 300 && (!json || json.ok === true || json.ok === undefined)) {
            resolve({ ok: true, status, id: (json && json.id) || lead.id });
            return;
          }
          resolve({ ok: false, reason: "persist_rejected", status });
        });
      },
    );
    request.setTimeout(LEADS_PERSIST_TIMEOUT_MS, () => {
      request.destroy(timeoutError("Lead persist timeout"));
    });
    request.on("error", (error) => {
      resolve({
        ok: false,
        reason: "persist_network",
        errorCode: networkErrorCode(error),
      });
    });
    request.write(payload);
    request.end();
  });
}

async function recordTelegramDeliveryFailure(leadId, lead, telegram) {
  const record = {
    id: crypto.randomUUID(),
    leadId: leadId || null,
    intent: lead.intent,
    source: lead.source,
    createdAt: new Date().toISOString(),
    reason: telegram?.reason || "telegram_unknown",
    errorCode: telegram?.errorCode || null,
    telegramStatus: telegram?.telegramStatus || null,
    retry: true,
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
  };
  if (s3Configured() && lead?.id) {
    try {
      const queued = await putQueueItem("telegram", lead.id, record);
      if (queued.ok) {
        console.error("[leads] telegram failure queued s3", {
          leadId: record.leadId,
          reason: record.reason,
          errorCode: record.errorCode,
        });
        return { ok: true };
      }
    } catch (error) {
      console.error("[leads] telegram s3 queue failed", { errorCode: networkErrorCode(error) });
    }
  }
  try {
    await fs.mkdir(LEADS_DATA_DIR, { recursive: true });
    await fs.appendFile(TELEGRAM_FAILURES_FILE, `${JSON.stringify(record)}\n`, "utf8");
    console.error("[leads] telegram delivery failure recorded", {
      leadId: record.leadId,
      reason: record.reason,
      errorCode: record.errorCode,
    });
    return { ok: true };
  } catch (error) {
    console.error("[leads] telegram delivery failure log failed", {
      errorCode: networkErrorCode(error),
    });
    return { ok: false };
  }
}

async function rewriteJsonl(filePath, keepLine) {
  let raw = "";
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    throw error;
  }
  const kept = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row;
    try {
      row = JSON.parse(trimmed);
    } catch {
      kept.push(trimmed);
      continue;
    }
    if (keepLine(row)) kept.push(JSON.stringify(row));
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, kept.length ? `${kept.join("\n")}\n` : "", "utf8");
}

async function inspectTelegramQueueOnly() {
  if (!s3Configured()) {
    return { ok: false, reason: "s3_not_configured", keys: [] };
  }
  const listed = await listKeys("queue/telegram/");
  const keys = listed.keys || [];
  console.info("[leads] telegram queue inspect", {
    count: keys.length,
    keys: keys.slice(0, 20),
  });
  return { ok: Boolean(listed.ok), count: keys.length, keys };
}

async function sendTelegramAlertText(text) {
  const relay = { ...telegramRelayEnv(), route: "dead_letter_alert" };
  if (!relay.url || !relay.secret) {
    return { ok: false, reason: "not_configured" };
  }
  let relayUrl;
  try {
    relayUrl = new URL(relay.url);
  } catch {
    return { ok: false, reason: "relay_invalid_url" };
  }
  try {
    const response = await postTelegramRelay(relayUrl, relay.secret, { text, leadId: null });
    const classified = classifyTelegramRelayResponse(response.status, response.payload);
    return {
      ok: classified.outcome === "delivered",
      outcome: classified.outcome,
      reason: classified.reason,
    };
  } catch (error) {
    return classifyTelegramTransportError(error);
  }
}

async function notifyTelegramDeadLetter(lead, reason) {
  const alert = formatDeadLetterAlert(lead, reason);
  console.error("[leads] telegram dead-letter notify", { leadId: lead?.id || null, reason });
  const result = await sendTelegramAlertText(alert);
  if (!result.ok) {
    console.error("[leads] telegram dead-letter notify failed", {
      leadId: lead?.id || null,
      reason: result.reason || result.outcome || "notify_failed",
    });
  } else {
    console.info("[leads] telegram dead-letter notify sent", { leadId: lead?.id || null });
  }
  return result;
}

async function applyTelegramAttemptResult(key, job, lead, result) {
  // Never treat uncertain as delivered.
  const outcome =
    result?.outcome === "delivered" || result?.ok === true
      ? "delivered"
      : result?.outcome || "uncertain";
  const decision = decideTelegramQueueAction({
    outcome,
    attempt: job.attempts || 0,
  });
  if (decision.action === "done") {
    await putTelegramDedupeMarker(lead.id, {
      messageId: result?.messageId || null,
      route: result?.route || null,
    });
    await deleteObject(key);
    console.info("[leads] telegram delivered", { leadId: lead.id, deduped: Boolean(result?.deduped) });
    return { delivered: 1, retried: 0, dead: 0 };
  }
  if (decision.action === "retry") {
    await putQueueItem("telegram", lead.id, {
      ...job,
      attempts: decision.attempts,
      nextAttemptAt: decision.nextAttemptAt,
      lastReason: result?.reason || decision.reason,
      lastOutcome: outcome,
    });
    console.warn("[leads] telegram retry scheduled", {
      leadId: lead.id,
      attempts: decision.attempts,
      nextAttemptAt: decision.nextAttemptAt,
      reason: result?.reason || null,
      outcome,
    });
    return { delivered: 0, retried: 1, dead: 0 };
  }
  await putQueueItem("telegram-dead", lead.id, {
    ...job,
    attempts: decision.attempts,
    deadAt: new Date().toISOString(),
    lastReason: result?.reason || decision.reason,
    lastOutcome: outcome,
  });
  await deleteObject(key);
  console.error("[leads] telegram dead-lettered", {
    leadId: lead.id,
    reason: result?.reason || decision.reason,
    outcome,
  });
  await notifyTelegramDeadLetter(lead, result?.reason || decision.reason);
  return { delivered: 0, retried: 0, dead: 1 };
}

async function drainTelegramRetryQueue() {
  if (s3Configured()) {
    const listed = await listKeys("queue/telegram/");
    let attempted = 0;
    let delivered = 0;
    let retried = 0;
    let dead = 0;
    let skipped = 0;
    for (const key of listed.keys || []) {
      const item = await getJson(key);
      const job = item.json || {};
      const lead = job.lead;
      if (!lead?.id) continue;
      if (!telegramJobDue(job)) {
        skipped += 1;
        continue;
      }
      if (await telegramAlreadyDelivered(lead.id)) {
        await deleteObject(key);
        skipped += 1;
        console.info("[leads] telegram queue cleared dedupe", { leadId: lead.id });
        continue;
      }
      const lock = await acquireQueueLock("telegram", lead.id);
      if (!lock.ok) {
        skipped += 1;
        continue;
      }
      try {
        // Re-check after lock to avoid double-send races.
        if (await telegramAlreadyDelivered(lead.id)) {
          await deleteObject(key);
          skipped += 1;
          continue;
        }
        attempted += 1;
        const result = await sendTelegram(lead);
        const stats = await applyTelegramAttemptResult(key, job, lead, result);
        delivered += stats.delivered;
        retried += stats.retried;
        dead += stats.dead;
      } finally {
        await releaseQueueLock("telegram", lead.id);
      }
    }
    return { attempted, delivered, retried, dead, skipped };
  }
  let raw = "";
  try {
    raw = await fs.readFile(TELEGRAM_FAILURES_FILE, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return { attempted: 0, delivered: 0 };
    console.error("[leads] telegram queue read failed", { errorCode: networkErrorCode(error) });
    return { attempted: 0, delivered: 0 };
  }
  const rows = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      /* skip bad lines */
    }
  }
  if (!rows.length) return { attempted: 0, delivered: 0 };

  const removeIds = new Set();
  let attempted = 0;
  let delivered = 0;
  for (const row of rows) {
    if (!row?.lead?.id) continue;
    if (!telegramJobDue(row)) continue;
    attempted += 1;
    const result = await sendTelegram(row.lead);
    if (result?.ok) {
      delivered += 1;
      removeIds.add(row.id || row.leadId || row.lead.id);
      console.info("[leads] telegram retry delivered", { leadId: row.lead.id });
      continue;
    }
    const decision = decideTelegramQueueAction({
      outcome: result?.outcome || "uncertain",
      attempt: row.attempts || 0,
    });
    if (decision.action === "dead") {
      removeIds.add(row.id || row.leadId || row.lead.id);
    }
  }
  if (removeIds.size) {
    await rewriteJsonl(TELEGRAM_FAILURES_FILE, (row) => {
      const key = row.id || row.leadId || row.lead?.id;
      return !removeIds.has(key);
    });
  }
  return { attempted, delivered };
}

async function drainSheetRetryQueue() {
  if (s3Configured()) {
    const listed = await listKeys("queue/sheet/");
    let attempted = 0;
    let delivered = 0;
    let skipped = 0;
    for (const key of listed.keys || []) {
      const item = await getJson(key);
      const job = item.json || {};
      const lead = job.lead || item.json;
      if (!lead?.id) continue;
      if (job.nextAttemptAt && !telegramJobDue(job)) {
        skipped += 1;
        continue;
      }
      if (await sheetAlreadyMirrored(lead.id)) {
        await deleteObject(key);
        delivered += 1;
        continue;
      }
      const lock = await acquireQueueLock("sheet", lead.id);
      if (!lock.ok) {
        skipped += 1;
        continue;
      }
      try {
        if (await sheetAlreadyMirrored(lead.id)) {
          await deleteObject(key);
          delivered += 1;
          continue;
        }
        attempted += 1;
        const persist = await persistLeadDurable(lead, {});
        if (persist.ok) {
          await putSheetDedupeMarker(lead.id);
          await deleteObject(key);
          delivered += 1;
          console.info("[leads] sheet retry mirrored s3", { leadId: lead.id });
        }
      } finally {
        await releaseQueueLock("sheet", lead.id);
      }
    }
    return { attempted, delivered, skipped };
  }
  let raw = "";
  try {
    raw = await fs.readFile(SHEET_FAILURES_FILE, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return { attempted: 0, delivered: 0 };
    console.error("[leads] sheet queue read failed", { errorCode: networkErrorCode(error) });
    return { attempted: 0, delivered: 0 };
  }
  const rows = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch {
      /* skip */
    }
  }
  // Sheet failures currently store metadata only; full lead is in LEADS_FILE — re-read by id.
  let leadsRaw = "";
  try {
    leadsRaw = await fs.readFile(LEADS_FILE, "utf8");
  } catch {
    leadsRaw = "";
  }
  const leadsById = new Map();
  for (const line of leadsRaw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const lead = JSON.parse(trimmed);
      if (lead?.id) leadsById.set(lead.id, lead);
    } catch {
      /* skip */
    }
  }

  let attempted = 0;
  let delivered = 0;
  const done = new Set();
  for (const row of rows) {
    const lead = row.lead || leadsById.get(row.id);
    if (!lead?.id) continue;
    attempted += 1;
    const persist = await persistLeadDurable(lead, {});
    if (persist.ok) {
      delivered += 1;
      done.add(row.id || lead.id);
      console.info("[leads] sheet retry mirrored", { leadId: lead.id });
    }
  }
  if (done.size) {
    await rewriteJsonl(SHEET_FAILURES_FILE, (row) => !done.has(row.id));
  }
  return { attempted, delivered };
}

let outboundDrainTimer = null;
let outboundDrainRunning = false;

async function recoverMissingOutboundJobs() {
  if (!s3Configured()) return { scanned: 0, repaired: 0 };
  const listed = await listKeys("queue/outbound-pending/");
  let scanned = 0;
  let repaired = 0;
  for (const key of listed.keys || []) {
    const item = await getJson(key);
    const pending = item.json || {};
    const lead = pending.lead;
    if (!lead?.id) continue;
    scanned += 1;
    const sheetDone = await sheetAlreadyMirrored(lead.id);
    const telegramDone = await telegramAlreadyDelivered(lead.id);
    const telegramDead = await objectExists(queueObjectKey("telegram-dead", lead.id));
    const sheetQueued = await objectExists(queueObjectKey("sheet", lead.id));
    const telegramQueued = await objectExists(queueObjectKey("telegram", lead.id));
    const plan = planOutboundRecovery({
      sheetDone,
      sheetQueued,
      telegramDone,
      telegramDead,
      telegramQueued,
    });
    if (plan.pendingComplete) {
      await deleteObject(key);
      continue;
    }
    const job = buildOutboundJob(lead, { recoveredAt: new Date().toISOString() });
    if (plan.needSheet) {
      const put = await putQueueItem("sheet", lead.id, job);
      if (put.ok) repaired += 1;
    }
    if (plan.needTelegram) {
      const put = await putQueueItem("telegram", lead.id, job);
      if (put.ok) repaired += 1;
    }
  }
  if (scanned) {
    console.info("[leads] outbound recovery", { scanned, repaired });
  }
  return { scanned, repaired };
}

async function runOutboundDrain(reason = "interval") {
  if (outboundDrainRunning) return;
  outboundDrainRunning = true;
  try {
    const recovered = await recoverMissingOutboundJobs();
    const tg = await drainTelegramRetryQueue();
    const sheet = await drainSheetRetryQueue();
    if (tg.attempted || sheet.attempted || tg.skipped || tg.dead || recovered.repaired) {
      console.info("[leads] retry drain", { reason, recovered, telegram: tg, sheet });
    }
  } catch (error) {
    console.error("[leads] retry drain failed", { errorCode: networkErrorCode(error) });
  } finally {
    outboundDrainRunning = false;
  }
}

function scheduleOutboundDrain(delayMs = OUTBOUND_DRAIN_DEBOUNCE_MS) {
  if (outboundDrainTimer) clearTimeout(outboundDrainTimer);
  outboundDrainTimer = setTimeout(() => {
    outboundDrainTimer = null;
    void runOutboundDrain("scheduled");
  }, delayMs);
}

async function loadOneShotReconcileIds() {
  const ids = new Set(parseReconcileTelegramIds(process.env.LEADS_TELEGRAM_RECONCILE_IDS));
  try {
    const filePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "one-shot", "telegram-reconcile-ids.txt");
    const raw = await fs.readFile(filePath, "utf8");
    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    for (const id of parseReconcileTelegramIds(lines.join(","))) ids.add(id);
  } catch {
    /* optional one-shot file */
  }
  return [...ids];
}

/**
 * One-shot reconcile: env LEADS_TELEGRAM_RECONCILE_IDS and/or server/one-shot/telegram-reconcile-ids.txt.
 * Each ID applied at most once (S3 queue/reconcile-done/{id}). Not permanent business logic.
 */
async function reconcileTelegramIdsOnce() {
  if (!s3Configured()) return { cleared: 0, ids: [] };
  const ids = await loadOneShotReconcileIds();
  if (!ids.length) return { cleared: 0, ids: [] };
  let cleared = 0;
  for (const id of ids) {
    try {
      const already = await objectExists(queueObjectKey("reconcile-done", id));
      if (already) continue;
      await putTelegramDedupeMarker(id, { source: "reconcile_once" });
      await deleteObject(queueObjectKey("telegram", id));
      await putQueueItem("reconcile-done", id, {
        leadId: id,
        appliedAt: new Date().toISOString(),
        source: "reconcile_once",
      });
      cleared += 1;
      console.info("[leads] reconcile telegram id applied once", { leadId: id });
    } catch (error) {
      console.error("[leads] reconcile failed", {
        leadId: id,
        errorCode: networkErrorCode(error),
      });
    }
  }
  return { cleared, ids };
}

function startDeliveryRetryLoops() {
  void (async () => {
    await reconcileTelegramIdsOnce();
    await inspectTelegramQueueOnly();
    const sheets = await listKeys("queue/sheet/");
    console.info("[leads] sheet queue inspect", {
      count: (sheets.keys || []).length,
      keys: (sheets.keys || []).slice(0, 20),
    });
  })();
  setTimeout(() => void runOutboundDrain("startup"), 5000);
  setInterval(() => void runOutboundDrain("interval"), TELEGRAM_RETRY_MS);
}

async function enqueueSheetAndTelegram(lead, job) {
  const [sheet, telegram] = await Promise.all([
    putQueueItem("sheet", lead.id, job).catch((error) => {
      console.error("[leads] sheet enqueue failed", {
        leadId: lead.id,
        errorCode: networkErrorCode(error),
      });
      return { ok: false };
    }),
    putQueueItem("telegram", lead.id, job).catch((error) => {
      console.error("[leads] telegram enqueue failed", {
        leadId: lead.id,
        errorCode: networkErrorCode(error),
      });
      return { ok: false };
    }),
  ]);
  return {
    sheetQueued: Boolean(sheet?.ok),
    telegramQueued: Boolean(telegram?.ok),
  };
}

async function enqueueLeadOutbound(lead, { waitDeliveryQueues = false } = {}) {
  const job = buildOutboundJob(lead);
  // Durable recovery anchor first — survives partial enqueue failures.
  // Sheet/Telegram queues can complete after the HTTP response; recovery
  // rescans outbound-pending and backfills missing sheet/telegram slots.
  const pending = await putQueueItem("outbound-pending", lead.id, job);
  if (!pending?.ok) {
    console.error("[leads] outbound-pending write failed", { leadId: lead.id });
  }
  if (waitDeliveryQueues) {
    const queued = await enqueueSheetAndTelegram(lead, job);
    scheduleOutboundDrain();
    return {
      pendingQueued: Boolean(pending?.ok),
      sheetQueued: queued.sheetQueued,
      telegramQueued: queued.telegramQueued,
    };
  }
  void enqueueSheetAndTelegram(lead, job)
    .then(() => scheduleOutboundDrain())
    .catch((error) => {
      console.error("[leads] async delivery enqueue failed", {
        leadId: lead.id,
        errorCode: networkErrorCode(error),
      });
      scheduleOutboundDrain();
    });
  scheduleOutboundDrain(250);
  return {
    pendingQueued: Boolean(pending?.ok),
    sheetQueued: false,
    telegramQueued: false,
  };
}

function telegramRelayConfigured() {
  const { url, secret } = telegramRelayEnv();
  return Boolean(url && secret);
}

function telegramProxyRaw() {
  return typeof process.env.TELEGRAM_PROXY === "string" ? process.env.TELEGRAM_PROXY.trim() : "";
}

function getTelegramProxy() {
  const raw = telegramProxyRaw();
  if (!raw) return null;

  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "invalid_proxy_url" };
  }

  const protocol = url.protocol.replace(":", "").toLowerCase();
  const supported = new Set(["http", "https", "socks", "socks4", "socks4a", "socks5", "socks5h"]);
  if (!supported.has(protocol) || !url.hostname) {
    return { ok: false, error: "unsupported_proxy_protocol" };
  }

  return { ok: true, url, protocol };
}

function telegramProxyMeta() {
  const proxy = getTelegramProxy();
  if (!proxy) return { configured: false, protocol: null };
  if (!proxy.ok) return { configured: true, protocol: "invalid" };
  return { configured: true, protocol: proxy.protocol };
}

function timeoutError(message = "Telegram API timeout") {
  return Object.assign(new Error(message), { code: "ETIMEDOUT" });
}

function proxyError(message) {
  return Object.assign(new Error(message), { code: "EPROXY" });
}

function networkErrorCode(error) {
  if (!error || typeof error !== "object") return undefined;
  if (typeof error.code === "string") return error.code;
  if (error.cause && typeof error.cause === "object" && typeof error.cause.code === "string") {
    return error.cause.code;
  }
  return undefined;
}

function isTelegramTimeoutError(error) {
  const code = networkErrorCode(error);
  return code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT" || code === "ETIMEOUT";
}

function telegramTimeoutHint(proxyConfigured) {
  if (proxyConfigured) {
    return "Telegram API timed out through TELEGRAM_PROXY. Check that the proxy can reach api.telegram.org:443.";
  }
  return "Telegram API timed out (ETIMEDOUT). The hoster may block api.telegram.org:443. Set TELEGRAM_PROXY.";
}

function readExact(socket, size) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;

    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };

    const onData = (chunk) => {
      chunks.push(chunk);
      received += chunk.length;
      if (received < size) return;
      cleanup();
      const buf = Buffer.concat(chunks);
      if (buf.length > size) socket.unshift(buf.subarray(size));
      resolve(buf.subarray(0, size));
    };

    const onError = (error) => {
      cleanup();
      reject(error);
    };

    const onClose = () => {
      cleanup();
      reject(proxyError("proxy connection closed"));
    };

    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
  });
}

function connectTcp(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port, family: 4 });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy(timeoutError());
    });
    socket.once("connect", () => {
      socket.removeListener("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

function connectHttpProxy(proxyUrl, targetHost, targetPort, timeoutMs) {
  return new Promise((resolve, reject) => {
    const isTlsProxy = proxyUrl.protocol === "https:";
    const port = Number(proxyUrl.port) || (isTlsProxy ? 443 : 80);
    const headers = {
      Host: `${targetHost}:${targetPort}`,
    };
    if (proxyUrl.username || proxyUrl.password) {
      const auth = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`;
      headers["Proxy-Authorization"] = `Basic ${Buffer.from(auth).toString("base64")}`;
    }

    const request = (isTlsProxy ? https : http).request({
      hostname: proxyUrl.hostname,
      port,
      method: "CONNECT",
      path: `${targetHost}:${targetPort}`,
      family: 4,
      headers,
    });
    request.setTimeout(timeoutMs, () => {
      request.destroy(timeoutError());
    });
    request.once("connect", (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(proxyError(`proxy CONNECT ${response.statusCode}`));
        return;
      }
      if (head && head.length) socket.unshift(head);
      socket.setTimeout(timeoutMs, () => {
        socket.destroy(timeoutError());
      });
      resolve(socket);
    });
    request.once("error", reject);
    request.end();
  });
}

async function connectSocks5(proxyUrl, targetHost, targetPort, timeoutMs) {
  const socket = await connectTcp(proxyUrl.hostname, Number(proxyUrl.port) || 1080, timeoutMs);
  try {
    const user = decodeURIComponent(proxyUrl.username);
    const pass = decodeURIComponent(proxyUrl.password);
    const offerAuth = user.length > 0 || pass.length > 0;

    const greetingPromise = readExact(socket, 2);
    socket.write(offerAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
    const greeting = await greetingPromise;
    if (greeting[0] !== 0x05) {
      throw proxyError("SOCKS5 greeting failed");
    }
    if (greeting[1] === 0xff) {
      throw proxyError("SOCKS5 no acceptable auth");
    }
    if (greeting[1] === 0x02) {
      const userBuf = Buffer.from(user);
      const passBuf = Buffer.from(pass);
      if (userBuf.length > 255 || passBuf.length > 255) {
        throw proxyError("SOCKS5 credentials too long");
      }
      const authPromise = readExact(socket, 2);
      socket.write(Buffer.concat([Buffer.from([0x01, userBuf.length]), userBuf, Buffer.from([passBuf.length]), passBuf]));
      const auth = await authPromise;
      if (auth[1] !== 0x00) {
        throw proxyError("SOCKS5 auth failed");
      }
    } else if (greeting[1] !== 0x00) {
      throw proxyError("SOCKS5 unsupported auth");
    }

    const hostBuf = Buffer.from(targetHost);
    if (hostBuf.length > 255) {
      throw proxyError("SOCKS5 host too long");
    }
    const request = Buffer.alloc(7 + hostBuf.length);
    request[0] = 0x05;
    request[1] = 0x01;
    request[2] = 0x00;
    request[3] = 0x03;
    request[4] = hostBuf.length;
    hostBuf.copy(request, 5);
    request.writeUInt16BE(targetPort, 5 + hostBuf.length);
    const headPromise = readExact(socket, 4);
    socket.write(request);

    const head = await headPromise;
    if (head[1] !== 0x00) {
      throw proxyError(`SOCKS5 CONNECT failed (${head[1]})`);
    }
    if (head[3] === 0x01) await readExact(socket, 6);
    else if (head[3] === 0x04) await readExact(socket, 18);
    else if (head[3] === 0x03) {
      const len = await readExact(socket, 1);
      await readExact(socket, len[0] + 2);
    } else {
      throw proxyError("SOCKS5 unknown ATYP");
    }

    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

async function connectSocks4a(proxyUrl, targetHost, targetPort, timeoutMs) {
  const socket = await connectTcp(proxyUrl.hostname, Number(proxyUrl.port) || 1080, timeoutMs);
  try {
    const userBuf = Buffer.from(decodeURIComponent(proxyUrl.username));
    const hostBuf = Buffer.from(targetHost);
    const request = Buffer.alloc(9 + userBuf.length + hostBuf.length);
    request[0] = 0x04;
    request[1] = 0x01;
    request.writeUInt16BE(targetPort, 2);
    request[4] = 0x00;
    request[5] = 0x00;
    request[6] = 0x00;
    request[7] = 0x01;
    userBuf.copy(request, 8);
    request[8 + userBuf.length] = 0x00;
    hostBuf.copy(request, 9 + userBuf.length);
    request[request.length - 1] = 0x00;
    const responsePromise = readExact(socket, 8);
    socket.write(request);

    const response = await responsePromise;
    if (response[1] !== 90) {
      throw proxyError(`SOCKS4 CONNECT failed (${response[1]})`);
    }
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

function openProxyTunnel(proxyUrl, targetHost, targetPort, timeoutMs) {
  const protocol = proxyUrl.protocol.replace(":", "").toLowerCase();
  if (protocol === "http" || protocol === "https") {
    return connectHttpProxy(proxyUrl, targetHost, targetPort, timeoutMs);
  }
  if (protocol === "socks" || protocol === "socks5" || protocol === "socks5h") {
    return connectSocks5(proxyUrl, targetHost, targetPort, timeoutMs);
  }
  if (protocol === "socks4" || protocol === "socks4a") {
    return connectSocks4a(proxyUrl, targetHost, targetPort, timeoutMs);
  }
  return Promise.reject(proxyError("unsupported_proxy_protocol"));
}

async function connectTelegramTls(proxyUrl) {
  const tunnel = await openProxyTunnel(proxyUrl, TELEGRAM_HOST, TELEGRAM_PORT, TELEGRAM_TIMEOUT_MS);
  return new Promise((resolve, reject) => {
    let settled = false;
    const tlsSocket = tls.connect(
      {
        socket: tunnel,
        servername: TELEGRAM_HOST,
      },
      () => {
        if (settled) return;
        settled = true;
        tlsSocket.setTimeout(0);
        resolve(tlsSocket);
      },
    );
    tlsSocket.setTimeout(TELEGRAM_TIMEOUT_MS, () => {
      tlsSocket.destroy(timeoutError());
    });
    tlsSocket.once("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

function telegramHttpsOptions(extra) {
  const proxy = getTelegramProxy();
  if (proxy && !proxy.ok) {
    throw proxyError(proxy.error);
  }

  const options = {
    hostname: TELEGRAM_HOST,
    family: 4,
    ...extra,
  };

  if (proxy) {
    options.agent = false;
    options.createConnection = (_opts, callback) => {
      connectTelegramTls(proxy.url)
        .then((socket) => callback(null, socket))
        .catch(callback);
    };
  }

  return options;
}

function postTelegramRelay(relayUrl, secret, { text, leadId }) {
  const body = { text };
  if (leadId) body.leadId = leadId;
  const payload = JSON.stringify(body);
  const isHttps = relayUrl.protocol === "https:";
  const path = `${relayUrl.pathname || "/"}${relayUrl.search}`;
  return new Promise((resolve, reject) => {
    const request = (isHttps ? https : http).request(
      {
        hostname: relayUrl.hostname,
        port: relayUrl.port || (isHttps ? 443 : 80),
        path,
        method: "POST",
        family: 4,
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
        },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {
            json = null;
          }
          resolve({ status: response.statusCode || 0, payload: json, raw });
        });
      },
    );
    request.setTimeout(TELEGRAM_TIMEOUT_MS, () => {
      request.destroy(timeoutError("Telegram relay timeout"));
    });
    request.on("error", reject);
    request.write(payload);
    request.end();
  });
}

async function sendTelegramMessage(lead, relay = null) {
  const { url: urlRaw, secret, route } = relay || {
    ...telegramRelayEnv(),
    route: "legacy_relay",
  };
  if (!urlRaw || !secret) {
    return { ok: false, outcome: "rejected", status: 500, reason: "not_configured" };
  }

  let relayUrl;
  try {
    relayUrl = new URL(urlRaw);
  } catch {
    return { ok: false, outcome: "rejected", status: 500, reason: "relay_invalid_url" };
  }

  console.info("[leads] telegram relay attempt", {
    route: route || "legacy_relay",
    leadId: lead.id || null,
  });

  try {
    const response = await postTelegramRelay(relayUrl, secret, {
      text: formatLeadText(lead),
      leadId: lead.id || null,
    });
    const classified = classifyTelegramRelayResponse(response.status, response.payload);
    if (classified.outcome === "delivered") {
      return {
        ok: true,
        outcome: "delivered",
        status: 200,
        telegramStatus: classified.telegramStatus || response.status,
        messageId: classified.messageId,
        route: route || "legacy_relay",
      };
    }
    return {
      ok: false,
      outcome: classified.outcome,
      status: classified.outcome === "rejected" ? 502 : 502,
      reason: classified.reason,
      telegramStatus: classified.telegramStatus || response.status,
      route: route || "legacy_relay",
    };
  } catch (error) {
    const classified = classifyTelegramTransportError(error);
    return {
      ok: false,
      outcome: classified.outcome,
      status: 502,
      reason: classified.reason,
      errorCode: classified.errorCode,
      route: route || "legacy_relay",
    };
  }
}

async function sendTelegram(lead) {
  if (lead?.id && s3Configured()) {
    try {
      if (await telegramAlreadyDelivered(lead.id)) {
        return { ok: true, outcome: "delivered", deduped: true, reason: "already_delivered" };
      }
    } catch {
      /* continue */
    }
  }

  const relay = resolveTelegramRelay(lead);
  const first = await sendTelegramMessage(lead, relay);
  if (first?.ok) return first;

  // Hard auth reject on consultation ingress → one fallback to site-leads relay (different worker).
  if (relay.route === "consultation_ingress" && first?.outcome === "rejected") {
    const fallback = { ...telegramRelayEnv(), route: "legacy_relay_fallback" };
    const second = await sendTelegramMessage(lead, fallback);
    if (second?.ok) return { ...second, fallback: true };
    return { ...first, fallbackAttempted: true, retryReason: second?.reason || null };
  }

  // No in-request duplicate send for uncertain/rejected — durable queue owns retries.
  return first;
}

function unwrapSettled(result, fallback) {
  return result.status === "fulfilled" ? result.value : fallback;
}

async function notifyOwner(lead, { includeTelegram = true } = {}) {
  const tasks = [
    includeTelegram ? sendTelegram(lead) : Promise.resolve({ ok: false, reason: "queued", skipped: true }),
    sendMax(lead),
    sendOwnerEmail(lead),
  ];
  const [telegramResult, maxResult, emailResult] = await Promise.allSettled(tasks);
  return {
    telegram: unwrapSettled(telegramResult, { ok: false, reason: "telegram_network", errorCode: "unexpected" }),
    max: unwrapSettled(maxResult, { ok: false, reason: "max_network", errorCode: "unexpected" }),
    email: unwrapSettled(emailResult, { ok: false, reason: "email_network", errorCode: "unexpected" }),
  };
}

async function sendVisitorChannel(lead) {
  if (lead.contactChannel === "email") {
    return sendVisitorEmail(lead);
  }
  if (lead.contactChannel === "telegram") {
    return { ok: true, reason: "recorded", channel: "telegram" };
  }
  if (lead.contactChannel === "max") {
    return { ok: true, reason: "recorded", channel: "max" };
  }
  return { ok: false, reason: "unknown_channel" };
}

async function sendLeadNotification(lead, options = {}) {
  const [visitorResult, ownerResult] = await Promise.allSettled([
    sendVisitorChannel(lead),
    notifyOwner(lead, options),
  ]);
  const visitor = unwrapSettled(visitorResult, { ok: false, reason: "visitor_failed" });
  const owner = unwrapSettled(ownerResult, {
    telegram: { ok: false, reason: "telegram_network", errorCode: "unexpected" },
    max: { ok: false, reason: "max_network", errorCode: "unexpected" },
    email: { ok: false, reason: "email_network", errorCode: "unexpected" },
  });
  return { visitor, owner };
}

function ownerNotificationOk(owner) {
  return Boolean(owner.telegram?.ok || owner.max?.ok || owner.email?.ok);
}

function logTelegramResult(telegram) {
  if (telegram.ok) {
    console.info("[leads] telegram relay success", { httpStatus: telegram.telegramStatus || 200 });
    return;
  }
  if (telegram.reason === "not_configured") {
    console.error("[leads] telegram relay error", { reason: "not_configured" });
    return;
  }
  if (telegram.reason === "relay_invalid_url") {
    console.error("[leads] telegram relay error", { reason: "relay_invalid_url" });
    return;
  }
  if (telegram.reason === "telegram_timeout") {
    console.error("[leads] telegram relay error", {
      reason: "telegram_timeout",
      errorCode: telegram.errorCode || "ETIMEDOUT",
    });
    return;
  }
  if (telegram.reason === "telegram_network") {
    console.error("[leads] telegram relay error", {
      reason: "telegram_network",
      errorCode: telegram.errorCode,
    });
    return;
  }
  console.error("[leads] telegram relay error", {
    reason: telegram.reason || "telegram_rejected",
    httpStatus: telegram.telegramStatus,
  });
}

function logMaxResult(max) {
  if (max.ok) {
    console.info("[leads] max success", { httpStatus: 200 });
    return;
  }
  if (max.reason === "not_configured") {
    console.info("[leads] max skipped", { reason: "not_configured" });
    return;
  }
  if (max.reason === "max_timeout") {
    console.error("[leads] max timeout", {
      reason: "max_timeout",
      errorCode: max.errorCode,
      hint: max.hint,
    });
    return;
  }
  if (max.reason === "max_network") {
    console.error("[leads] max error", { reason: "max_network", errorCode: max.errorCode });
    return;
  }
  console.error("[leads] max error", {
    reason: "max_rejected",
    httpStatus: max.maxStatus,
    description: max.description,
  });
}

function logEmailResult(email, role) {
  const prefix = role === "visitor" ? "[leads] visitor email" : "[leads] email";
  if (email.reason === "recorded") {
    console.info("[leads] visitor channel recorded", { channel: email.channel });
    return;
  }
  if (email.ok) {
    console.info(`${prefix} success`, { httpStatus: 200 });
    return;
  }
  if (email.reason === "not_configured") {
    console.info(`${prefix} skipped`, { reason: "not_configured" });
    return;
  }
  if (email.reason === "email_timeout") {
    console.error(`${prefix} timeout`, { reason: "email_timeout", errorCode: email.errorCode });
    return;
  }
  if (email.reason === "invalid_visitor_email") {
    console.warn(`${prefix} skipped`, { reason: "invalid_visitor_email" });
    return;
  }
  console.error(`${prefix} error`, {
    reason: email.reason,
    errorCode: email.errorCode,
    smtpCode: email.smtpCode,
  });
}

function sendEmailFailure(req, res, email) {
  if (email.reason === "not_configured") {
    sendJson(req, res, 500, { ok: false, stage: "email_not_configured" });
    return;
  }
  if (email.reason === "email_timeout") {
    sendJson(req, res, 502, {
      ok: false,
      stage: "email_timeout",
      errorCode: email.errorCode || "ETIMEDOUT",
    });
    return;
  }
  sendJson(req, res, 502, {
    ok: false,
    stage: email.reason === "email_rejected" ? "email_rejected" : "email_network",
    errorCode: email.errorCode || null,
  });
}

function sendTelegramFailure(req, res, telegram) {
  if (telegram.reason === "not_configured") {
    sendJson(req, res, 500, { ok: false, stage: "telegram_not_configured" });
    return;
  }
  if (telegram.reason === "relay_invalid_url") {
    sendJson(req, res, 500, { ok: false, stage: "telegram_relay_invalid_url" });
    return;
  }
  if (telegram.reason === "proxy_invalid") {
    sendJson(req, res, 500, {
      ok: false,
      stage: "telegram_proxy_invalid",
      hint: telegram.hint || null,
    });
    return;
  }
  if (telegram.reason === "telegram_timeout") {
    sendJson(req, res, 502, {
      ok: false,
      stage: "telegram_timeout",
      errorCode: telegram.errorCode || "ETIMEDOUT",
      hint: telegram.hint || null,
    });
    return;
  }
  if (telegram.reason === "telegram_network") {
    sendJson(req, res, 502, {
      ok: false,
      stage: "telegram_network",
      errorCode: telegram.errorCode || null,
    });
    return;
  }
  sendJson(req, res, 502, {
    ok: false,
    stage: "telegram_rejected",
    telegramStatus: telegram.telegramStatus || null,
    description: telegram.description || null,
  });
}

function sendMaxFailure(req, res, max) {
  if (max.reason === "not_configured") {
    sendJson(req, res, 500, { ok: false, stage: "max_not_configured" });
    return;
  }
  if (max.reason === "max_timeout") {
    sendJson(req, res, 502, {
      ok: false,
      stage: "max_timeout",
      errorCode: max.errorCode || "ETIMEDOUT",
      hint: max.hint || null,
    });
    return;
  }
  if (max.reason === "max_network") {
    sendJson(req, res, 502, {
      ok: false,
      stage: "max_network",
      errorCode: max.errorCode || null,
    });
    return;
  }
  sendJson(req, res, 502, {
    ok: false,
    stage: "max_rejected",
    maxStatus: max.maxStatus || null,
    description: max.description || null,
  });
}

function safeFilePath(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }

  const relative = decoded.replace(/^\/+/, "");
  const full = path.resolve(DIST, relative);
  if (full !== DIST && !full.startsWith(`${DIST}${path.sep}`)) return null;
  return full;
}

async function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const type = CONTENT_TYPES[ext] || "application/octet-stream";
  const stat = await fs.stat(filePath);
  const headers = {
    "Content-Type": type,
    "Content-Length": stat.size,
  };
  // Hashed Vite assets can be cached long-term; HTML must stay fresh after deploys.
  if (filePath.replace(/\\/g, "/").includes("/assets/")) {
    headers["Cache-Control"] = "public, max-age=31536000, immutable";
  }
  res.writeHead(200, headers);
  createReadStream(filePath).pipe(res);
}

async function sendIndexHtml(res, urlPath) {
  const filePath = path.join(DIST, "index.html");
  const html = applyRouteSeo(await fs.readFile(filePath, "utf8"), urlPath);
  const buf = Buffer.from(html, "utf8");
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-cache",
  });
  res.end(buf);
}

async function handleLeads(req, res) {
  if (req.method !== "POST") {
    sendJson(req, res, 405, { ok: false });
    return;
  }

  console.info("[leads] request received");

  if (originDenied(req)) {
    console.warn("[leads] rejected origin");
    sendJson(req, res, 403, { ok: false, stage: "origin" });
    return;
  }

  const ip = clientIp(req);
  if (!isLocalOrUnknownIp(ip) && isRateLimited(ip)) {
    console.warn("[leads] rate limited");
    sendJson(req, res, 429, { ok: false, stage: "rate_limited" });
    return;
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (error) {
    console.warn("[leads] validation failed", { reason: error.status === 413 ? "too_large" : "body" });
    sendJson(req, res, error.status === 413 ? 413 : 400, { ok: false, stage: "validation" });
    return;
  }

  const parsed = parseLead(raw);
  if (!parsed.lead) {
    console.warn("[leads] validation failed", { reason: parsed.reason });
    sendJson(req, res, 400, { ok: false, stage: "validation" });
    return;
  }

  const lead = {
    ...parsed.lead,
    id: resolveLeadId({
      idempotencyKey: parsed.lead.idempotencyKey,
      fallbackId: crypto.randomUUID(),
    }),
  };
  console.info("[leads] validation ok", {
    source: lead.source,
    intent: lead.intent,
    contactChannel: lead.contactChannel,
    idempotent: Boolean(parsed.lead.idempotencyKey),
  });

  // Primary durable store: Timeweb S3 (if configured), else RF volume. Sheet is non-blocking mirror.
  const s3Ready = s3Configured();
  const volumeReady = leadsVolumeConfigured();
  let saved = { ok: false, reason: "not_attempted" };
  if (s3Ready) {
    saved = await putLeadIdempotent(lead);
    if (saved.ok) {
      console.info("[leads] s3 saved", { id: lead.id, created: Boolean(saved.created), existed: Boolean(saved.existed) });
    } else {
      console.error("[leads] s3 save failed", { reason: saved.reason || null, status: saved.status || null });
    }
  } else {
    saved = await saveLead(lead);
    if (saved.ok) {
      console.info("[leads] volume/local saved", { id: saved.id, volume: volumeReady });
    } else {
      console.error("[leads] local save failed", { errorCode: saved.errorCode || saved.reason });
    }
  }

  // Fast path: durable S3 lead + outbound-pending (recovery anchor). Sheet/TG enqueue async.
  // On restart, recoverMissingOutboundJobs backfills missing sheet/telegram from pending.
  if (s3Ready && saved.ok) {
    let queued = { pendingQueued: false, sheetQueued: false, telegramQueued: false };
    try {
      queued = await enqueueLeadOutbound(lead);
    } catch (error) {
      console.error("[leads] enqueue after s3 failed — recovery pending", {
        leadId: lead.id,
        errorCode: networkErrorCode(error),
      });
      try {
        const fallback = await putQueueItem("outbound-pending", lead.id, buildOutboundJob(lead));
        queued.pendingQueued = Boolean(fallback?.ok);
      } catch (pendingError) {
        console.error("[leads] outbound-pending fallback failed", {
          leadId: lead.id,
          errorCode: networkErrorCode(pendingError),
        });
      }
      scheduleOutboundDrain();
    }
    if (!queued.pendingQueued) {
      sendJson(req, res, 502, {
        ok: false,
        stage: "enqueue_failed",
        reason: "outbound_pending_failed",
        id: lead.id,
        s3Saved: true,
      });
      return;
    }
    // Max / email: best-effort, non-blocking. Telegram is owned solely by the durable queue.
    void sendLeadNotification(lead, { includeTelegram: false })
      .then(({ visitor, owner }) => {
        logMaxResult(owner.max);
        logEmailResult(owner.email, "owner");
        logEmailResult(visitor, "visitor");
      })
      .catch((error) => {
        console.error("[leads] secondary notify failed", { errorCode: networkErrorCode(error) });
      });

    sendJson(req, res, 200, {
      ok: true,
      id: lead.id,
      s3Saved: true,
      volumeSaved: false,
      pendingQueued: true,
      sheetQueued: queued.sheetQueued,
      telegramQueued: queued.telegramQueued,
      sheetMirrored: false,
      telegramDelivered: false,
      delivery: "queued",
      existed: Boolean(saved.existed),
    });
    return;
  }

  // Volume fallback: still queue locally / sync sheet when S3 unavailable.
  let persist = { ok: false, reason: "not_attempted" };
  if (!s3Ready) {
    persist = await persistLeadDurable(lead, {});
    if (persist.ok) {
      console.info("[leads] sheet mirror ok", { id: persist.id || lead.id });
    } else {
      console.error("[leads] sheet mirror failed", {
        reason: persist.reason || null,
        status: persist.status || null,
        errorCode: persist.errorCode || null,
      });
      if (saved.ok) {
        try {
          await fs.mkdir(LEADS_DATA_DIR, { recursive: true });
          await fs.appendFile(
            SHEET_FAILURES_FILE,
            `${JSON.stringify({
              id: lead.id,
              at: new Date().toISOString(),
              reason: persist.reason || "persist_failed",
              intent: lead.intent,
              source: lead.source,
              lead: buildOutboundJob(lead).lead,
            })}\n`,
            "utf8",
          );
        } catch {
          /* ignore */
        }
      }
    }
  }

  console.info("[leads] notify attempt sync-fallback");
  const { visitor, owner } = await sendLeadNotification(lead);
  logTelegramResult(owner.telegram);
  logMaxResult(owner.max);
  logEmailResult(owner.email, "owner");
  logEmailResult(visitor, "visitor");

  const telegramDelivered = Boolean(owner.telegram?.ok);
  if (!telegramDelivered && owner.telegram) {
    await recordTelegramDeliveryFailure(lead.id, lead, owner.telegram);
  }

  if (!s3Ready && volumeReady && saved.ok) {
    sendJson(req, res, 200, {
      ok: true,
      id: lead.id,
      telegramDelivered,
      sheetMirrored: Boolean(persist.ok),
      s3Saved: false,
      volumeSaved: true,
      ...(telegramDelivered ? {} : { telegramReason: owner.telegram?.reason || "telegram_unknown" }),
      ...(persist.ok ? {} : { sheetReason: persist.reason || "sheet_unavailable" }),
    });
    return;
  }

  // Transition: neither S3 nor volume — keep accepting via sheet mirror so leads are not lost.
  if (!s3Ready && !volumeReady && persist.ok) {
    sendJson(req, res, 200, {
      ok: true,
      id: lead.id,
      telegramDelivered,
      sheetMirrored: true,
      s3Saved: false,
      volumeSaved: Boolean(saved.ok),
      durableRequired: true,
      ...(telegramDelivered ? {} : { telegramReason: owner.telegram?.reason || "telegram_unknown" }),
    });
    return;
  }

  sendJson(req, res, 502, {
    ok: false,
    stage: s3Ready ? "s3_save_failed" : volumeReady ? "volume_save_failed" : "persist_failed",
    reason: s3Ready
      ? saved.reason || "s3_save_failed"
      : volumeReady
        ? saved.errorCode || saved.reason || "volume_save_failed"
        : persist.reason || "persist_failed",
    telegramDelivered,
    sheetMirrored: Boolean(persist.ok),
    s3Saved: Boolean(s3Ready && saved.ok),
    volumeSaved: Boolean(!s3Ready && saved.ok),
  });
}

// Anonymous practice funnel + voluntary feedback. Events: S3 analytics/practice/. No answers/PII.
const PRACTICE_EVENTS_FILE = path.resolve(process.cwd(), "data", "practice-events.jsonl");
const PRACTICE_FEEDBACK_FILE = path.resolve(process.cwd(), "data", "practice-feedback.jsonl");
const practiceHits = new Map();
let practiceMigrationStarted = false;
function practiceRateLimited(req) {
  const ip = clientIp(req);
  const now = Date.now();
  const hits = (practiceHits.get(ip) || []).filter(t => now - t < 60000);
  practiceHits.set(ip, [...hits, now]);
  return hits.length >= 20;
}
async function ensurePracticeCountsMigrated() {
  if (practiceMigrationStarted || !practiceAnalyticsConfigured()) return;
  practiceMigrationStarted = true;
  try {
    let raw = "";
    try {
      raw = await fs.readFile(PRACTICE_EVENTS_FILE, "utf8");
    } catch (error) {
      if (error && error.code !== "ENOENT") throw error;
    }
    const result = await migratePracticeCountsFromFile(raw);
    console.info("[practice] s3 counts migrate", {
      ok: result.ok,
      skipped: Boolean(result.skipped),
    });
  } catch (error) {
    console.warn("[practice] migrate skipped", { errorCode: networkErrorCode(error) });
  }
  try {
    const flushed = await flushPendingPracticeIncrements();
    if (flushed.flushed) {
      console.info("[practice] pending increments flushed", flushed);
    }
  } catch (error) {
    console.warn("[practice] pending flush skipped", { errorCode: networkErrorCode(error) });
  }
}
async function handlePractice(req, res, urlPath) {
  if (originDenied(req)) return sendJson(req, res, 403, { ok:false });
  if (urlPath === "/api/practice/stats") {
    if (req.method !== "GET") return sendJson(req, res, 405, { ok:false });
    await ensurePracticeCountsMigrated();
    const counts = { open:0, start:0, complete:0, consult_click:0, feedback:0, byPractice:null, store:"none" };
    if (practiceAnalyticsConfigured()) {
      const stored = await getPracticeCounts();
      if (stored.ok) {
        counts.open = Number(stored.counts.open) || 0;
        counts.start = Number(stored.counts.start) || 0;
        counts.complete = Number(stored.counts.complete) || 0;
        counts.consult_click = Number(stored.counts.consult_click) || 0;
        counts.byPractice = stored.counts.byPractice || null;
        counts.store = "s3";
      }
    } else {
      try {
        const raw = await fs.readFile(PRACTICE_EVENTS_FILE, "utf8");
        for (const line of raw.split("\n")) {
          try { const e=JSON.parse(line); if (Object.hasOwn(counts,e.event)) counts[e.event]++; } catch {}
        }
        counts.store = "file";
      } catch (error) { if (error.code !== "ENOENT") return sendJson(req,res,500,{ok:false}); }
    }
    try {
      const raw = await fs.readFile(PRACTICE_FEEDBACK_FILE, "utf8");
      counts.feedback = raw.split("\n").filter(Boolean).length;
    } catch (error) { if (error.code !== "ENOENT") return sendJson(req,res,500,{ok:false}); }
    return sendJson(req,res,200,{ok:true,counts});
  }
  if (req.method !== "POST") return sendJson(req,res,405,{ok:false});
  if (practiceRateLimited(req)) return sendJson(req,res,429,{ok:false});
  let data;
  try { data=JSON.parse(await readBody(req)); } catch { return sendJson(req,res,400,{ok:false}); }
  if (!data || typeof data !== "object" || Array.isArray(data)) return sendJson(req,res,400,{ok:false});
  if (urlPath === "/api/practice/interpret") {
    const result = await handleAIRequest(data);
    return sendJson(req, res, result.status, result.body);
  }
  if (urlPath === "/api/practice/event") {
    const event = normalizePracticeEvent(data.event);
    const practice = normalizePracticeId(data.practice) || "self-refusal";
    const clientEventId =
      normalizeClientEventId(data.clientEventId) ||
      normalizeClientEventId(data.client_event_id) ||
      crypto.randomUUID();
    if (!event) return sendJson(req,res,400,{ok:false, stage:"validation"});
    await ensurePracticeCountsMigrated();
    if (practiceAnalyticsConfigured()) {
      try {
        const recorded = await recordPracticeEvent({ practice, event, clientEventId });
        // Analytics must never block practice UX — always 200 after accept.
        return sendJson(req, res, 200, {
          ok: true,
          deduped: Boolean(recorded?.deduped),
          countsLag: Boolean(recorded?.countsLag),
          store: "s3",
          degraded: recorded?.ok === false,
        });
      } catch {
        return sendJson(req, res, 200, { ok: true, store: "s3", degraded: true });
      }
    }
    // Fallback when S3 is unavailable: legacy local file (no PII).
    try {
      await fs.mkdir(path.dirname(PRACTICE_EVENTS_FILE),{recursive:true});
      await fs.appendFile(
        PRACTICE_EVENTS_FILE,
        JSON.stringify({ event, practice, at: new Date().toISOString() }) + "\n",
        "utf8",
      );
      return sendJson(req,res,200,{ok:true, store:"file"});
    } catch {
      return sendJson(req, res, 200, { ok: true, store: "none", degraded: true });
    }
  }
  if (urlPath === "/api/practice/feedback") {
    if (data.privacyConsent !== true) return sendJson(req,res,400,{ok:false});
    const feedback = typeof data.feedback === "string" ? sanitize(data.feedback,2500) : "";
    const criticism = typeof data.criticism === "string" ? sanitize(data.criticism,2500) : "";
    const usefulness = ["new","organized","little","none",""].includes(data.usefulness) ? data.usefulness : "";
    if (!feedback && !criticism && !usefulness) return sendJson(req,res,400,{ok:false});
    const record = { id:crypto.randomUUID(), at:new Date().toISOString(), feedback, criticism, usefulness, consent:Boolean(data.consent) };
    try {
      await fs.mkdir(path.dirname(PRACTICE_FEEDBACK_FILE),{recursive:true});
      await fs.appendFile(PRACTICE_FEEDBACK_FILE,JSON.stringify(record)+"\n","utf8");
      return sendJson(req,res,200,{ok:true});
    } catch { return sendJson(req,res,500,{ok:false}); }
  }
  return sendJson(req,res,404,{ok:false});
}

async function handleOutbound(req, res) {
  if (req.method !== "GET") {
    sendJson(req, res, 405, { ok: false });
    return;
  }

  const result = { ok: true, build: BUILD_ID, proxy: telegramProxyMeta() };
  const dnsStarted = Date.now();
  try {
    const dns4 = await lookup(TELEGRAM_HOST, { family: 4 });
    result.dns = { address: dns4.address, family: dns4.family, ms: Date.now() - dnsStarted };
  } catch (error) {
    result.dns = { errorCode: networkErrorCode(error) || "dns_failed", ms: Date.now() - dnsStarted };
    sendJson(req, res, 200, result);
    return;
  }

  const httpsStarted = Date.now();
  result.https = await new Promise((resolve) => {
    let requestOptions;
    try {
      requestOptions = telegramHttpsOptions({
        path: "/",
        method: "GET",
      });
    } catch (error) {
      resolve({
        errorCode: networkErrorCode(error) || "proxy_invalid",
        ms: Date.now() - httpsStarted,
      });
      return;
    }

    const request = https.request(requestOptions, (response) => {
      response.resume();
      resolve({ status: response.statusCode || 0, ms: Date.now() - httpsStarted });
    });
    request.setTimeout(8000, () => {
      request.destroy(timeoutError());
    });
    request.on("error", (error) => {
      const errorCode = networkErrorCode(error) || "https_failed";
      resolve({
        errorCode,
        timeout: isTelegramTimeoutError(error),
        ms: Date.now() - httpsStarted,
      });
    });
    request.end();
  });

  sendJson(req, res, 200, result);
}

function isStaticAssetPath(urlPath) {
  const clean = urlPath.split("?")[0];
  return (
    clean.startsWith("/assets/") ||
    /\.(?:js|css|map|mjs|json|png|jpe?g|gif|webp|svg|ico|woff2?|mp4|mp3|txt|xml)$/i.test(clean)
  );
}

async function handleStatic(req, res, urlPath) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(req, res, 405, { ok: false });
    return;
  }

  const filePath = safeFilePath(urlPath);
  if (!filePath) {
    res.writeHead(400);
    res.end();
    return;
  }

  try {
    const stat = await fs.stat(filePath);
    if (stat.isFile()) {
      await sendFile(res, filePath);
      return;
    }
    // Prefer prerendered dist/<route>/index.html (library-ssr) over SPA shell.
    if (stat.isDirectory()) {
      const indexHtml = path.join(filePath, "index.html");
      try {
        const indexStat = await fs.stat(indexHtml);
        if (indexStat.isFile()) {
          await sendFile(res, indexHtml);
          return;
        }
      } catch {
        // fall through to SPA shell
      }
    }
  } catch {
    // Missing hashed assets must not fall back to index.html:
    // browsers treat that HTML as a JS module and the React app stays blank.
    if (isStaticAssetPath(urlPath)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Not found");
      return;
    }
  }

  try {
    await sendIndexHtml(res, urlPath);
  } catch {
    res.writeHead(404);
    res.end();
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlPath = req.url || "/";

    if (urlPath.startsWith("/api/") && req.method === "OPTIONS") {
      handleCorsPreflight(req, res);
      return;
    }

    if (urlPath === "/api/health" || urlPath.startsWith("/api/health?")) {
      if (req.method !== "GET") {
        sendJson(req, res, 405, { ok: false });
        return;
      }
      {
        const persist = leadsPersistConfig();
        const rawSecret = process.env.LEADS_PERSIST_SECRET;
        sendJson(req, res, 200, {
          ok: true,
          build: BUILD_ID,
          intents: Object.keys(INTENTS),
          telegramRelayConfigured: telegramRelayConfigured(),
          leadsPersistUrl: Boolean(persist.url),
          leadsPersistSecret: Boolean(persist.secret),
          leadsPersistSecretEnvLen: typeof rawSecret === "string" ? rawSecret.trim().length : 0,
          leadsEnvKeys: leadsEnvKeyNames(),
          leadsDataDir: leadsVolumeConfigured(),
          s3Configured: s3Configured(),
          leadsPrimary: s3Configured() ? "s3" : leadsVolumeConfigured() ? "volume" : "none",
        });
      }
      return;
    }

    if (urlPath === "/api/outbound" || urlPath.startsWith("/api/outbound?")) {
      await handleOutbound(req, res);
      return;
    }

    if (urlPath === "/api/leads" || urlPath.startsWith("/api/leads?")) {
      await handleLeads(req, res);
      return;
    }

    if (urlPath.startsWith("/api/practice/")) {
      await handlePractice(req, res, urlPath.split("?")[0]);
      return;
    }

    if (urlPath.startsWith("/api/")) {
      sendJson(req, res, 404, { ok: false });
      return;
    }

    await handleStatic(req, res, urlPath);
  } catch {
    if (!res.headersSent) {
      sendJson(req, res, 500, { ok: false });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Server listening on ${HOST}:${PORT}`);
  console.info("[telegram] relay " + (telegramRelayConfigured() ? "configured" : "not configured"));
  console.info("[max] " + (maxConfigured() ? "configured" : "not configured"));
  console.info("[email] " + (emailConfigured() ? "configured" : "not configured"));
  console.info("[leads] dataDir=" + LEADS_DATA_DIR + " volume=" + String(leadsVolumeConfigured()));
  console.info("[leads] s3=" + String(s3Configured()) + " primary=" + (s3Configured() ? "s3" : leadsVolumeConfigured() ? "volume" : "none"));
  console.info(
    "[leads] persistSecret=" + (leadsPersistConfig().secret ? "set" : "MISSING"),
  );
  startDeliveryRetryLoops();
});
