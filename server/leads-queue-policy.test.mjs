import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOutboundJob,
  decideTelegramQueueAction,
  telegramJobDue,
} from "./leads-queue-policy.mjs";

test("delivered clears queue", () => {
  const d = decideTelegramQueueAction({ outcome: "delivered", attempt: 0 });
  assert.equal(d.action, "done");
});

test("rejected is dead without retry", () => {
  const d = decideTelegramQueueAction({ outcome: "rejected", attempt: 0 });
  assert.equal(d.action, "dead");
});

test("uncertain retries then dies", () => {
  const r0 = decideTelegramQueueAction({ outcome: "uncertain", attempt: 0, nowMs: 1_000 });
  assert.equal(r0.action, "retry");
  assert.ok(r0.nextAttemptAt);
  const r2 = decideTelegramQueueAction({ outcome: "uncertain", attempt: 2, nowMs: 1_000 });
  assert.equal(r2.action, "dead");
});

test("job due respects nextAttemptAt", () => {
  assert.equal(telegramJobDue({ nextAttemptAt: new Date(Date.now() + 60_000).toISOString() }), false);
  assert.equal(telegramJobDue({ nextAttemptAt: new Date(Date.now() - 1_000).toISOString() }), true);
});

test("buildOutboundJob keeps lead id", () => {
  const job = buildOutboundJob({
    id: "abc",
    name: "N",
    contact: "@x",
    intent: "gift",
    source: "site-form",
    contactChannel: "telegram",
    createdAt: "2026-01-01T00:00:00.000Z",
    privacyConsent: true,
  });
  assert.equal(job.lead.id, "abc");
  assert.equal(job.attempts, 0);
});

test("parseReconcileTelegramIds is empty without env", async () => {
  const { parseReconcileTelegramIds, planOutboundRecovery, formatDeadLetterAlert, lockIsFresh } =
    await import("./leads-queue-policy.mjs");
  assert.deepEqual(parseReconcileTelegramIds(""), []);
  assert.deepEqual(parseReconcileTelegramIds(" a, b ;a "), ["a", "b"]);
  const plan = planOutboundRecovery({
    sheetDone: false,
    sheetQueued: false,
    telegramDone: false,
    telegramDead: false,
    telegramQueued: false,
  });
  assert.equal(plan.needSheet, true);
  assert.equal(plan.needTelegram, true);
  assert.equal(
    planOutboundRecovery({
      sheetDone: true,
      sheetQueued: false,
      telegramDone: false,
      telegramDead: true,
      telegramQueued: false,
    }).pendingComplete,
    true,
  );
  assert.match(formatDeadLetterAlert({ id: "x", name: "N" }, "exhausted"), /DEAD LETTER/);
  assert.equal(lockIsFresh({ expiresAt: new Date(Date.now() + 10_000).toISOString() }), true);
  assert.equal(lockIsFresh({ expiresAt: new Date(Date.now() - 10_000).toISOString() }), false);
});
