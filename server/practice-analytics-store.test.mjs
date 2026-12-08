import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizePracticeId,
  normalizePracticeEvent,
  normalizeClientEventId,
  practiceDedupeKey,
  emptyPracticeCounts,
  applyPracticeIncrement,
  tallyLegacyPracticeFile,
} from "./practice-analytics-store.mjs";

test("normalizes practice ids and events", () => {
  assert.equal(normalizePracticeId("kogda-govoryat-net"), "kogda-govoryat-net");
  assert.equal(normalizePracticeId("nope"), null);
  assert.equal(normalizePracticeEvent("consult_click"), "consult_click");
  assert.equal(normalizePracticeEvent("hack"), null);
  assert.equal(normalizeClientEventId("abc:kogda-govoryat-net:open"), "abc:kogda-govoryat-net:open");
  assert.equal(normalizeClientEventId("bad id"), null);
});

test("dedupe keys stay under analytics/practice prefix", () => {
  const key = practiceDedupeKey("self-refusal", "open", "sess:self-refusal:open");
  assert.match(key, /^analytics\/practice\/dedupe\/self-refusal\/open\//);
});

test("applyPracticeIncrement is additive and isolated per practice", () => {
  const a = applyPracticeIncrement(emptyPracticeCounts(), "kogda-govoryat-net", "open");
  const b = applyPracticeIncrement(a, "self-refusal", "open");
  const c = applyPracticeIncrement(b, "kogda-govoryat-net", "open");
  assert.equal(c.open, 3);
  assert.equal(c.byPractice["kogda-govoryat-net"].open, 2);
  assert.equal(c.byPractice["self-refusal"].open, 1);
  assert.equal(c.complete, 0);
});

test("legacy file tally ignores junk and consult_click", () => {
  const file = [
    JSON.stringify({ event: "open" }),
    JSON.stringify({ event: "open" }),
    JSON.stringify({ event: "start" }),
    JSON.stringify({ event: "complete" }),
    JSON.stringify({ event: "consult_click" }),
    "{bad",
  ].join("\n");
  const tallies = tallyLegacyPracticeFile(file);
  assert.equal(tallies.open, 2);
  assert.equal(tallies.start, 1);
  assert.equal(tallies.complete, 1);
  assert.equal(tallies.byPractice["self-refusal"].open, 2);
});

test("empty counts shape", () => {
  const c = emptyPracticeCounts();
  assert.equal(c.open, 0);
  assert.equal(c.byPractice["kogda-govoryat-net"].complete, 0);
  assert.equal(c.migratedFromFile, false);
});
