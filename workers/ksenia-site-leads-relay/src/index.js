/**
 * ksenia-site-leads-relay
 * Secrets: RELAY_SECRET, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
 * Dedup: Cache API by leadId (no paid bindings).
 * Logs: no text, contacts, tokens, or secrets.
 */
import {
  extractBearer,
  timingSafeEqualString,
  normalizeLeadId,
  classifyTelegramApiResponse,
  decideDedupWrite,
  decideParallelGate,
  successBody,
  failureBody,
} from "./relay-logic.mjs";

const DEDUP_HOST = "https://ksenia-site-leads-relay.dedup";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function dedupRequest(leadId, kind) {
  return new Request(`${DEDUP_HOST}/${kind}/${encodeURIComponent(leadId)}`);
}

async function readDelivered(cache, leadId) {
  const hit = await cache.match(dedupRequest(leadId, "delivered"));
  if (!hit) return null;
  try {
    return await hit.json();
  } catch {
    return null;
  }
}

async function writeDelivered(cache, leadId, messageId) {
  const body = JSON.stringify({ message_id: messageId, at: Date.now() });
  await cache.put(
    dedupRequest(leadId, "delivered"),
    new Response(body, {
      headers: {
        "content-type": "application/json",
        "cache-control": "max-age=2592000",
      },
    }),
  );
}

async function readInflight(cache, leadId) {
  return Boolean(await cache.match(dedupRequest(leadId, "inflight")));
}

async function writeInflight(cache, leadId) {
  await cache.put(
    dedupRequest(leadId, "inflight"),
    new Response("1", {
      headers: { "cache-control": "max-age=90" },
    }),
  );
}

async function clearInflight(cache, leadId) {
  try {
    await cache.delete(dedupRequest(leadId, "inflight"));
  } catch {
    /* ignore */
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "")) {
      return json({ ok: true, service: "ksenia-site-leads-relay" });
    }
    if (request.method !== "POST") {
      return json(failureBody("method_not_allowed"), 405);
    }

    const secret = typeof env.RELAY_SECRET === "string" ? env.RELAY_SECRET.trim() : "";
    const bearer = extractBearer(request.headers.get("authorization"));
    if (!secret || !bearer || !timingSafeEqualString(bearer, secret)) {
      return json(failureBody("unauthorized"), 401);
    }

    const botToken = typeof env.TELEGRAM_BOT_TOKEN === "string" ? env.TELEGRAM_BOT_TOKEN.trim() : "";
    const chatId = typeof env.TELEGRAM_CHAT_ID === "string" ? env.TELEGRAM_CHAT_ID.trim() : "";
    if (!botToken || !chatId) {
      console.error(JSON.stringify({ event: "misconfigured" }));
      return json(failureBody("misconfigured"), 500);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json(failureBody("invalid_json"), 400);
    }
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) return json(failureBody("text_required"), 400);

    const leadId = normalizeLeadId(body.leadId || body.lead_id || "");
    const cache = caches.default;

    if (leadId) {
      const existing = await readDelivered(cache, leadId);
      const gate = decideParallelGate({
        leadId,
        deliveredMessageId: existing?.message_id ?? null,
        inflight: await readInflight(cache, leadId),
      });
      if (gate.action === "dedup") {
        console.info(JSON.stringify({ event: "dedup_hit", leadId }));
        return json(successBody({ messageId: gate.messageId, deduped: true }), 200);
      }
      if (gate.action === "busy") {
        // Parallel in-flight: do not send a second Telegram message.
        console.info(JSON.stringify({ event: "inflight_busy", leadId }));
        return json(failureBody(gate.reason || "delivery_in_progress"), 503);
      }
      await writeInflight(cache, leadId);
      const raced = await readDelivered(cache, leadId);
      const raceGate = decideParallelGate({
        leadId,
        deliveredMessageId: raced?.message_id ?? null,
        inflight: false,
      });
      if (raceGate.action === "dedup") {
        await clearInflight(cache, leadId);
        return json(successBody({ messageId: raceGate.messageId, deduped: true }), 200);
      }
    }

    let tgStatus = 0;
    let tgPayload = null;
    try {
      const tgRes = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        }),
      });
      tgStatus = tgRes.status;
      tgPayload = await tgRes.json().catch(() => null);
    } catch {
      tgStatus = 0;
      tgPayload = null;
    }

    const classified = classifyTelegramApiResponse(tgStatus, tgPayload);
    console.info(
      JSON.stringify({
        event: "telegram_attempt",
        leadId: leadId || null,
        outcome: classified.outcome,
        reason: classified.reason,
        httpStatus: tgStatus || null,
        hasMessageId: classified.messageId != null,
      }),
    );

    if (leadId) {
      const plan = decideDedupWrite({ outcome: classified.outcome, leadId });
      if (plan.writeDelivered && classified.messageId != null) {
        await writeDelivered(cache, leadId, classified.messageId);
      }
      if (plan.clearInflight) await clearInflight(cache, leadId);
    }

    if (classified.outcome === "delivered") {
      // Compatible with backend leads-async-queue-1: ok === true required.
      return json(successBody({ messageId: classified.messageId, deduped: false }), 200);
    }

    const status = classified.outcome === "rejected" ? 502 : 503;
    return json(failureBody(classified.reason || "telegram_failed"), status);
  },
};
