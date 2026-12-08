import assert from "node:assert/strict";
import test from "node:test";
import {
  extractBearer,
  timingSafeEqualString,
  normalizeLeadId,
  classifyTelegramApiResponse,
  decideDedupWrite,
  decideParallelGate,
  successBody,
  failureBody,
} from "../src/relay-logic.mjs";

test("bearer extract", () => {
  assert.equal(extractBearer("Bearer abc"), "abc");
  assert.equal(extractBearer("basic x"), "");
});

test("timing safe compare", () => {
  assert.equal(timingSafeEqualString("a", "a"), true);
  assert.equal(timingSafeEqualString("a", "b"), false);
});

test("leadId normalize", () => {
  assert.equal(normalizeLeadId("7d925c4e-7a4a-463b-b41c-83db65805597"), "7d925c4e-7a4a-463b-b41c-83db65805597");
  assert.equal(normalizeLeadId("bad id!"), null);
});

test("telegram ok true is delivered", () => {
  const r = classifyTelegramApiResponse(200, { ok: true, result: { message_id: 11 } });
  assert.equal(r.outcome, "delivered");
  assert.equal(r.messageId, 11);
});

test("telegram unclear 200 is uncertain not delivered", () => {
  assert.equal(classifyTelegramApiResponse(200, null).outcome, "uncertain");
  assert.equal(classifyTelegramApiResponse(200, {}).outcome, "uncertain");
});

test("dedup write only on delivered", () => {
  assert.equal(decideDedupWrite({ outcome: "delivered", leadId: "x" }).writeDelivered, true);
  assert.equal(decideDedupWrite({ outcome: "uncertain", leadId: "x" }).writeDelivered, false);
  assert.equal(decideDedupWrite({ outcome: "rejected", leadId: "x" }).writeDelivered, false);
});

test("parallel gate blocks second send while inflight", () => {
  assert.equal(decideParallelGate({ leadId: "a", inflight: true }).action, "busy");
  assert.equal(
    decideParallelGate({ leadId: "a", deliveredMessageId: 42, inflight: true }).action,
    "dedup",
  );
  assert.equal(decideParallelGate({ leadId: "a", inflight: false }).action, "send");
  assert.equal(decideParallelGate({}).action, "send");
});

test("response contract matches backend", () => {
  const ok = successBody({ messageId: 5, deduped: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.message_id, 5);
  assert.equal(failureBody("unauthorized").ok, false);
});
