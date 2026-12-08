import assert from "node:assert/strict";
import test from "node:test";
import { resolveLeadId } from "./leads-idempotency.mjs";
import { createMemoryLeadsStore } from "./leads-memory-store.mjs";

const SAMPLE = {
  name: "TEST_IDEM_PARALLEL",
  contact: "@TEST_IDEM_PARALLEL",
  intent: "gift",
  source: "site-form",
  contactChannel: "telegram",
  message: "integration",
  createdAt: "2026-12-08T06:00:00.000Z",
  privacyConsent: true,
};

test("restart recovery backfills sheet+telegram from outbound-pending only", async () => {
  const store = createMemoryLeadsStore();
  const id = "11111111-1111-4111-8111-111111111111";
  const lead = { ...SAMPLE, id };
  await store.putLeadIdempotent(lead);
  const { pendingQueued, job } = await store.enqueueFastPath(lead);
  assert.equal(pendingQueued, true);
  // Crash before delivery queues exist:
  assert.equal(await store.objectExists("sheet", id), false);
  assert.equal(await store.objectExists("telegram", id), false);

  const recovered = await store.recoverMissingOutboundJobs();
  assert.equal(recovered.scanned, 1);
  assert.equal(recovered.repaired, 2);
  assert.equal(await store.objectExists("sheet", id), true);
  assert.equal(await store.objectExists("telegram", id), true);
  assert.equal(job.lead.id, id);
});

test("parallel posts with same idempotency key create one lead object", async () => {
  const store = createMemoryLeadsStore();
  const key = "22222222-2222-4222-8222-222222222222";
  const id = resolveLeadId({ idempotencyKey: key, fallbackId: "should-not-use" });
  assert.equal(id, key);

  const results = await Promise.all(
    [0, 1, 2].map(async () => {
      const lead = { ...SAMPLE, id };
      const saved = await store.putLeadIdempotent(lead);
      const queued = await store.enqueueFastPath(lead);
      if (queued.pendingQueued) {
        await store.enqueueDeliveryQueues(lead, queued.job);
      }
      return saved;
    }),
  );

  assert.equal(results.filter((r) => r.created).length, 1);
  assert.equal(results.filter((r) => r.existed).length, 2);
  assert.equal(store.listPendingIds().length, 1);
  assert.equal(await store.objectExists("telegram", key), true);
});

test("timeout retry reuses idempotency key and does not add a second telegram slot", async () => {
  const store = createMemoryLeadsStore();
  const key = "33333333-3333-4333-8333-333333333333";
  const lead = { ...SAMPLE, id: key };

  const first = await store.putLeadIdempotent(lead);
  const q1 = await store.enqueueFastPath(lead);
  await store.enqueueDeliveryQueues(lead, q1.job);
  assert.equal(first.created, true);

  // Client timed out, user resubmits with same key:
  const second = await store.putLeadIdempotent(lead);
  const q2 = await store.enqueueFastPath(lead);
  await store.enqueueDeliveryQueues(lead, q2.job);
  assert.equal(second.existed, true);
  assert.equal(store.listPendingIds().length, 1);

  // Mark delivered; recovery should clear pending and not invent extras.
  store.objects.set(`queue/sheet-done/${key}.json`, { mirrored: true });
  store.objects.set(`queue/telegram-done/${key}.json`, { delivered: true });
  const recovered = await store.recoverMissingOutboundJobs();
  assert.equal(recovered.scanned, 1);
  assert.equal(store.listPendingIds().length, 0);
});
