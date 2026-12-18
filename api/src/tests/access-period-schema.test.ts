import assert from "node:assert/strict";
import { test } from "node:test";
import { AccessPeriodModel, EnrollmentModel } from "../models/index.js";

test("access period declares one entitlement per order without replacing enrollment uniqueness", async () => {
  const indexes = AccessPeriodModel.schema.indexes();
  assert.ok(indexes.some(([keys, options]) => keys.orderId === 1 && options.unique === true));
  assert.ok(EnrollmentModel.schema.indexes().some(([keys, options]) =>
    keys.studentEmail === 1 && keys.courseId === 1 && options.unique === true));

  const valid = new AccessPeriodModel({ id: "period-1", enrollmentId: "enrollment-1", orderId: "order-1",
    activatedAt: "2026-01-31T00:00:00.000Z", durationMonths: 1,
    expiresAt: "2026-02-28T00:00:00.000Z", status: "active" });
  assert.equal(await valid.validate().then(() => true), true);
  valid.durationMonths = 1.5;
  await assert.rejects(valid.validate());
});
