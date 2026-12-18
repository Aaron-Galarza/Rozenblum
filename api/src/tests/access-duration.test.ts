import assert from "node:assert/strict";
import { test } from "node:test";
import { addUtcCalendarMonths } from "../lib/access-duration.js";

test("calendar months clamp at month end in UTC without losing the time", () => {
  const start = new Date("2023-01-31T18:34:56.789Z");
  assert.equal(addUtcCalendarMonths(start, 1).toISOString(), "2023-02-28T18:34:56.789Z");
  assert.equal(addUtcCalendarMonths(start, 2).toISOString(), "2023-03-31T18:34:56.789Z");
  assert.equal(start.toISOString(), "2023-01-31T18:34:56.789Z");
  assert.equal(addUtcCalendarMonths(new Date("2024-01-31T00:00:00.000Z"), 1).toISOString(), "2024-02-29T00:00:00.000Z");
  assert.equal(addUtcCalendarMonths(new Date("2024-02-29T23:59:59.999Z"), 12).toISOString(), "2025-02-28T23:59:59.999Z");
});

test("enrollment expiry is independently calculated from each activation", () => {
  assert.equal(addUtcCalendarMonths(new Date("2026-01-10T12:00:00.000Z"), 3).toISOString(), "2026-04-10T12:00:00.000Z");
  assert.equal(addUtcCalendarMonths(new Date("2026-02-20T12:00:00.000Z"), 3).toISOString(), "2026-05-20T12:00:00.000Z");
});

test("invalid activation dates and nonpositive or noninteger durations are rejected", () => {
  assert.throws(() => addUtcCalendarMonths(new Date(NaN), 1), RangeError);
  for (const months of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => addUtcCalendarMonths(new Date(), months), RangeError);
  }
});
