import assert from "node:assert/strict";
import test from "node:test";
import { decideTelegramQueueAction } from "./leads-queue-policy.mjs";
import { classifyTelegramRelayResponse } from "./telegram-relay-result.mjs";

test("success path: ok true counts as delivered once", () => {
  const first = classifyTelegramRelayResponse(200, { ok: true, message_id: 9 });
  assert.equal(first.outcome, "delivered");
  const decision = decideTelegramQueueAction({ outcome: first.outcome, attempt: 0 });
  assert.equal(decision.action, "done");
});

test("unclear 200 does not claim delivery and schedules limited retry", () => {
  const unclear = classifyTelegramRelayResponse(200, null);
  assert.equal(unclear.outcome, "uncertain");
  assert.notEqual(unclear.outcome, "delivered");
  const d0 = decideTelegramQueueAction({ outcome: "uncertain", attempt: 0 });
  assert.equal(d0.action, "retry");
  const d2 = decideTelegramQueueAction({ outcome: "uncertain", attempt: 2 });
  assert.equal(d2.action, "dead");
});

test("auth reject does not retry (avoids duplicate storm)", () => {
  const rejected = classifyTelegramRelayResponse(401, { ok: false });
  assert.equal(rejected.outcome, "rejected");
  assert.equal(decideTelegramQueueAction({ outcome: "rejected", attempt: 0 }).action, "dead");
});
