import assert from "node:assert/strict";
import test from "node:test";
import {
  TELEGRAM_MAX_ATTEMPTS,
  classifyTelegramRelayResponse,
  classifyTelegramTransportError,
  nextTelegramAttemptAt,
  shouldRetryTelegram,
} from "./telegram-relay-result.mjs";

test("delivered only when ok===true", () => {
  const r = classifyTelegramRelayResponse(200, { ok: true, result: { message_id: 42 } });
  assert.equal(r.outcome, "delivered");
  assert.equal(r.messageId, 42);
});

test("HTTP 200 without ok is uncertain, not delivered", () => {
  assert.equal(classifyTelegramRelayResponse(200, null).outcome, "uncertain");
  assert.equal(classifyTelegramRelayResponse(200, {}).outcome, "uncertain");
  assert.equal(classifyTelegramRelayResponse(200, { success: true }).outcome, "uncertain");
});

test("explicit ok false is rejected", () => {
  assert.equal(classifyTelegramRelayResponse(200, { ok: false }).outcome, "rejected");
  assert.equal(classifyTelegramRelayResponse(401, { ok: false }).outcome, "rejected");
});

test("5xx and timeout are uncertain and retryable", () => {
  assert.equal(classifyTelegramRelayResponse(502, { ok: false }).outcome, "uncertain");
  const t = classifyTelegramTransportError({ code: "ETIMEDOUT", message: "timeout" });
  assert.equal(t.outcome, "uncertain");
  assert.equal(t.reason, "telegram_timeout");
  assert.equal(shouldRetryTelegram("uncertain", 0), true);
  assert.equal(shouldRetryTelegram("uncertain", TELEGRAM_MAX_ATTEMPTS - 1), false);
  assert.equal(shouldRetryTelegram("rejected", 0), false);
  assert.equal(shouldRetryTelegram("delivered", 0), false);
});

test("backoff grows", () => {
  const t0 = Date.parse(nextTelegramAttemptAt(0, 1_000_000));
  const t1 = Date.parse(nextTelegramAttemptAt(1, 1_000_000));
  assert.ok(t1 > t0);
});
