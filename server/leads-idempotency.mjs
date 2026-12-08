/**
 * Stable client idempotency keys (UUID v4) used as lead ids.
 * Retries after client timeout must reuse the same key.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeIdempotencyKey(raw) {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (!UUID_RE.test(id)) return null;
  return id.toLowerCase();
}

export function resolveLeadId({ idempotencyKey, fallbackId } = {}) {
  return normalizeIdempotencyKey(idempotencyKey) || fallbackId || null;
}
