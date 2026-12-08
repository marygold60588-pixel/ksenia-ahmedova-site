/**
 * In-memory stand-in for S3 lead/queue ops — integration tests only.
 */

import { buildOutboundJob, planOutboundRecovery } from "./leads-queue-policy.mjs";

export function createMemoryLeadsStore() {
  const objects = new Map();

  function leadKey(id) {
    return `leads/${id}.json`;
  }
  function queueKey(kind, id) {
    return `queue/${kind}/${id}.json`;
  }

  return {
    objects,
    async putLeadIdempotent(lead) {
      const key = leadKey(lead.id);
      if (objects.has(key)) {
        return { ok: true, created: false, existed: true, key };
      }
      objects.set(key, { ...lead, storedAt: new Date().toISOString() });
      return { ok: true, created: true, existed: false, key };
    },
    async putQueueItem(kind, id, payload) {
      const key = queueKey(kind, id);
      if (objects.has(key)) {
        return { ok: true, created: false, key };
      }
      objects.set(key, { ...payload, id, queuedAt: new Date().toISOString() });
      return { ok: true, created: true, key };
    },
    async objectExists(kind, id) {
      return objects.has(queueKey(kind, id));
    },
    async getPending(id) {
      return objects.get(queueKey("outbound-pending", id)) || null;
    },
    listPendingIds() {
      const ids = [];
      for (const key of objects.keys()) {
        const m = /^queue\/outbound-pending\/(.+)\.json$/.exec(key);
        if (m) ids.push(m[1]);
      }
      return ids;
    },
    async recoverMissingOutboundJobs() {
      let scanned = 0;
      let repaired = 0;
      for (const id of this.listPendingIds()) {
        const pending = objects.get(queueKey("outbound-pending", id));
        const lead = pending?.lead;
        if (!lead?.id) continue;
        scanned += 1;
        const sheetDone = objects.has(queueKey("sheet-done", id));
        const telegramDone = objects.has(queueKey("telegram-done", id));
        const telegramDead = objects.has(queueKey("telegram-dead", id));
        const sheetQueued = objects.has(queueKey("sheet", id));
        const telegramQueued = objects.has(queueKey("telegram", id));
        const plan = planOutboundRecovery({
          sheetDone,
          sheetQueued,
          telegramDone,
          telegramDead,
          telegramQueued,
        });
        if (plan.pendingComplete) {
          objects.delete(queueKey("outbound-pending", id));
          continue;
        }
        const job = buildOutboundJob(lead, { recoveredAt: new Date().toISOString() });
        if (plan.needSheet) {
          const put = await this.putQueueItem("sheet", id, job);
          if (put.ok) repaired += 1;
        }
        if (plan.needTelegram) {
          const put = await this.putQueueItem("telegram", id, job);
          if (put.ok) repaired += 1;
        }
      }
      return { scanned, repaired };
    },
    async enqueueFastPath(lead) {
      const job = buildOutboundJob(lead);
      const pending = await this.putQueueItem("outbound-pending", lead.id, job);
      // Mimic production: sheet/telegram after response (may be interrupted).
      return { pendingQueued: Boolean(pending?.ok), job };
    },
    async enqueueDeliveryQueues(lead, job) {
      const [sheet, telegram] = await Promise.all([
        this.putQueueItem("sheet", lead.id, job),
        this.putQueueItem("telegram", lead.id, job),
      ]);
      return {
        sheetQueued: Boolean(sheet?.ok),
        telegramQueued: Boolean(telegram?.ok),
      };
    },
  };
}
