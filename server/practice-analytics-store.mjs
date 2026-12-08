/**
 * Anonymous practice funnel analytics on Timeweb S3.
 * Prefix: analytics/practice/ — never stores answers, contacts, or diary text.
 * Reuses S3 helpers from leads-s3-store without touching lead queues/idempotency.
 */
import { createHash } from "node:crypto";
import {
  getJson,
  putJson,
  putJsonCreateOnly,
  putJsonIfMatch,
  deleteObject,
  listKeys,
  s3Configured,
} from "./leads-s3-store.mjs";

const PRACTICES = new Set(["kogda-govoryat-net", "self-refusal"]);
const EVENTS = new Set(["open", "start", "complete", "consult_click"]);
const COUNT_WRITE_ATTEMPTS = 8;

export function practiceAnalyticsConfigured(env = process.env) {
  return s3Configured(env);
}

export function normalizePracticeId(raw) {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return PRACTICES.has(id) ? id : null;
}

export function normalizePracticeEvent(raw) {
  if (typeof raw !== "string") return null;
  const event = raw.trim();
  return EVENTS.has(event) ? event : null;
}

export function normalizeClientEventId(raw) {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (!id || id.length > 120) return null;
  if (!/^[A-Za-z0-9._:-]+$/.test(id)) return null;
  return id;
}

export function practiceCountsKey() {
  return "analytics/practice/counts.json";
}

export function practiceLegacyBaselineKey() {
  return "analytics/practice/legacy-baseline.json";
}

export function practiceDedupeKey(practice, event, clientEventId) {
  const safe = createHash("sha256").update(clientEventId).digest("hex").slice(0, 40);
  return `analytics/practice/dedupe/${practice}/${event}/${safe}.json`;
}

export function practicePendingIncrKey(practice, event, clientEventId) {
  const safe = createHash("sha256").update(`${practice}:${event}:${clientEventId}`).digest("hex").slice(0, 40);
  return `analytics/practice/pending-incr/${safe}.json`;
}

export function emptyPracticeCounts() {
  return {
    open: 0,
    start: 0,
    complete: 0,
    consult_click: 0,
    feedback: 0,
    byPractice: {
      "kogda-govoryat-net": { open: 0, start: 0, complete: 0, consult_click: 0 },
      "self-refusal": { open: 0, start: 0, complete: 0, consult_click: 0 },
    },
    migratedFromFile: false,
    updatedAt: null,
  };
}

function mergeCountsShape(raw) {
  const base = emptyPracticeCounts();
  return {
    ...base,
    ...(raw || {}),
    byPractice: {
      ...base.byPractice,
      ...((raw && raw.byPractice) || {}),
    },
  };
}

export function applyPracticeIncrement(countsInput, practice, event) {
  const counts = mergeCountsShape(countsInput);
  if (Object.hasOwn(counts, event)) counts[event] = (Number(counts[event]) || 0) + 1;
  if (!counts.byPractice[practice]) {
    counts.byPractice[practice] = { open: 0, start: 0, complete: 0, consult_click: 0 };
  }
  if (Object.hasOwn(counts.byPractice[practice], event)) {
    counts.byPractice[practice][event] = (Number(counts.byPractice[practice][event]) || 0) + 1;
  }
  return counts;
}

export function tallyLegacyPracticeFile(fileText) {
  const tallies = {
    open: 0,
    start: 0,
    complete: 0,
    byPractice: {
      "self-refusal": { open: 0, start: 0, complete: 0 },
    },
  };
  for (const line of String(fileText || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed);
      const event = normalizePracticeEvent(row.event);
      if (!event || event === "consult_click") continue;
      if (!Object.hasOwn(tallies, event)) continue;
      tallies[event] += 1;
      tallies.byPractice["self-refusal"][event] += 1;
    } catch {
      /* skip */
    }
  }
  return tallies;
}

export async function getPracticeCounts(env = process.env) {
  const res = await getJson(practiceCountsKey(), env);
  if (!res.ok) return { ok: false, counts: emptyPracticeCounts(), status: res.status, etag: null };
  return { ok: true, counts: mergeCountsShape(res.json), etag: res.etag || null };
}

async function writePracticeCounts(counts, etag, env = process.env) {
  const payload = { ...counts, updatedAt: new Date().toISOString() };
  if (!etag) {
    const created = await putJsonCreateOnly(practiceCountsKey(), payload, env);
    if (created.ok && created.created) return { ok: true, created: true };
    if (created.ok && !created.created) return { ok: false, conflict: true, status: 412 };
    // Some S3 providers reject conditional headers — fall through to plain PUT.
  } else {
    const conditional = await putJsonIfMatch(practiceCountsKey(), payload, etag, env);
    if (conditional.ok) return conditional;
    if (conditional.conflict) return conditional;
    // If-Match unsupported/failed oddly: fall through to plain PUT below.
  }
  const put = await putJson(practiceCountsKey(), payload, env);
  return { ok: put.ok, status: put.status, errorCode: put.errorCode || null, unconditional: true };
}

export async function putPracticeEventDedupe(practice, event, clientEventId, env = process.env) {
  return putJsonCreateOnly(
    practiceDedupeKey(practice, event, clientEventId),
    { practice, event, at: new Date().toISOString() },
    env,
  );
}

async function persistPendingIncrement(practice, event, clientEventId, env = process.env) {
  return putJsonCreateOnly(
    practicePendingIncrKey(practice, event, clientEventId),
    { practice, event, clientEventId, at: new Date().toISOString() },
    env,
  );
}

async function incrementCountsWithRetry(practice, event, env = process.env) {
  for (let attempt = 0; attempt < COUNT_WRITE_ATTEMPTS; attempt += 1) {
    const current = await getPracticeCounts(env);
    const next = applyPracticeIncrement(current.ok ? current.counts : emptyPracticeCounts(), practice, event);
    const put = await writePracticeCounts(next, current.ok ? current.etag : null, env);
    if (put.ok) return { ok: true, attempts: attempt + 1, unconditional: Boolean(put.unconditional) };
    if (put.conflict) continue;
    return { ok: false, status: put.status, errorCode: put.errorCode || null };
  }
  // Provider may always 412 on If-Match: final best-effort unconditional write.
  const current = await getPracticeCounts(env);
  const next = applyPracticeIncrement(current.ok ? current.counts : emptyPracticeCounts(), practice, event);
  const put = await putJson(
    practiceCountsKey(),
    { ...next, updatedAt: new Date().toISOString() },
    env,
  );
  return { ok: put.ok, attempts: COUNT_WRITE_ATTEMPTS + 1, unconditional: true, status: put.status };
}

export async function flushPendingPracticeIncrements(env = process.env) {
  const listed = await listKeys("analytics/practice/pending-incr/", env);
  if (!listed.ok || !listed.keys?.length) return { flushed: 0 };
  let flushed = 0;
  for (const key of listed.keys.slice(0, 50)) {
    const item = await getJson(key, env);
    const practice = normalizePracticeId(item.json?.practice);
    const event = normalizePracticeEvent(item.json?.event);
    if (!item.ok || !practice || !event) {
      await deleteObject(key, env);
      continue;
    }
    const incr = await incrementCountsWithRetry(practice, event, env);
    if (!incr.ok) break;
    await deleteObject(key, env);
    flushed += 1;
  }
  return { flushed };
}

/**
 * Record anonymous funnel event.
 * Dedupe is authoritative; count updates use optimistic locking.
 * Count lag never fails the user-facing analytics call (pending-incr backup).
 */
export async function recordPracticeEvent({ practice, event, clientEventId }, env = process.env) {
  const dedupe = await putPracticeEventDedupe(practice, event, clientEventId, env);
  if (!dedupe.ok) return { ok: false, stage: "dedupe", status: dedupe.status };
  if (!dedupe.created) return { ok: true, deduped: true };

  const incr = await incrementCountsWithRetry(practice, event, env);
  if (incr.ok) return { ok: true, deduped: false };

  await persistPendingIncrement(practice, event, clientEventId, env);
  return { ok: true, deduped: false, countsLag: true };
}

/**
 * Idempotent legacy import:
 * 1) create-only baseline object (first writer wins with tallies)
 * 2) merge baseline into counts once (migratedFromFile flag + If-Match)
 */
export async function migratePracticeCountsFromFile(fileText, env = process.env) {
  const existing = await getPracticeCounts(env);
  if (existing.ok && existing.counts?.migratedFromFile) {
    return { ok: true, skipped: true, counts: existing.counts };
  }

  const tallies = tallyLegacyPracticeFile(fileText);
  const baselinePut = await putJsonCreateOnly(
    practiceLegacyBaselineKey(),
    { ...tallies, at: new Date().toISOString() },
    env,
  );
  if (!baselinePut.ok) return { ok: false, stage: "baseline", status: baselinePut.status };

  const baseline = baselinePut.created
    ? tallies
    : (await getJson(practiceLegacyBaselineKey(), env)).json || tallies;

  for (let attempt = 0; attempt < COUNT_WRITE_ATTEMPTS; attempt += 1) {
    const current = await getPracticeCounts(env);
    if (current.ok && current.counts?.migratedFromFile) {
      return { ok: true, skipped: true, counts: current.counts };
    }
    const counts = mergeCountsShape(current.ok ? current.counts : emptyPracticeCounts());
    for (const event of ["open", "start", "complete"]) {
      const add = Number(baseline[event]) || 0;
      counts[event] = (Number(counts[event]) || 0) + add;
      counts.byPractice["self-refusal"][event] =
        (Number(counts.byPractice["self-refusal"][event]) || 0) +
        (Number(baseline.byPractice?.["self-refusal"]?.[event]) || 0);
    }
    counts.migratedFromFile = true;
    const put = await writePracticeCounts(counts, current.ok ? current.etag : null, env);
    if (put.ok) return { ok: true, skipped: false, counts };
    if (put.conflict) continue;
    return { ok: false, stage: "counts", status: put.status };
  }
  return { ok: false, stage: "counts", reason: "conflict_exhausted" };
}

export { PRACTICES as PRACTICE_IDS, EVENTS as PRACTICE_EVENT_NAMES };
