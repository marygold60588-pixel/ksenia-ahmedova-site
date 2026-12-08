import assert from "node:assert/strict";
import test from "node:test";
import { normalizeIdempotencyKey, resolveLeadId } from "./leads-idempotency.mjs";

test("normalize accepts uuid v4-ish", () => {
  assert.equal(
    normalizeIdempotencyKey("AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE"),
    "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  );
  assert.equal(normalizeIdempotencyKey("not-a-uuid"), null);
  assert.equal(normalizeIdempotencyKey(""), null);
});

test("resolveLeadId prefers idempotency key", () => {
  const id = "44444444-4444-4444-8444-444444444444";
  assert.equal(resolveLeadId({ idempotencyKey: id, fallbackId: "x" }), id);
  assert.equal(resolveLeadId({ idempotencyKey: "bad", fallbackId: "fallback" }), "fallback");
});
