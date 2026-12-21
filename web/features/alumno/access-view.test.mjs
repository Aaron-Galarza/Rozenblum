import assert from "node:assert/strict";
import { test } from "node:test";
import { studentAccessView } from "./access-view.ts";
import { confirmationView } from "../confirmacion-status.ts";

const base = { id: "one", courseId: 1, courseSlug: "curso", courseTitle: "Curso", courseImg: "", courseProfessor: "Docente", studentName: "Alumno", status: "Activo", progress: 42, modules: [] };
const time = Date.parse("2027-04-11T12:00:00Z");
test("independent access states determine classroom and renewal actions", () => {
  const a = { ...base, individualAccess: { state: "expired", expiresAt: "2027-04-10T12:00:00Z", canRenew: true } };
  const b = { ...base, individualAccess: { state: "active", expiresAt: "2027-05-20T12:00:00Z", canRenew: false } };
  assert.deepEqual([studentAccessView(a, time).canOpen, studentAccessView(a, time).canRenew], [false, true]);
  assert.deepEqual([studentAccessView(b, time).canOpen, studentAccessView(b, time).canRenew], [true, false]);
  assert.equal(studentAccessView({ ...a, individualAccess: { ...a.individualAccess, canRenew: false } }, time).canRenew, false);
  assert.equal(studentAccessView({ ...a, individualAccess: { ...a.individualAccess, state: "pending" } }, time).label, "Compra pendiente");
  assert.equal(studentAccessView({ ...a, individualAccess: { ...a.individualAccess, state: "review", canRenew: false } }, time).canOpen, false);
  assert.equal(studentAccessView({ ...a, individualAccess: { ...a.individualAccess, state: "revoked", canRenew: false } }, time).canOpen, false);
  assert.equal(studentAccessView(b, Date.parse("2027-05-21T00:00:00Z")).canOpen, false);
  assert.equal(studentAccessView(base, time).canOpen, true);
  assert.equal(studentAccessView({ ...base, status: "Revocado" }, time).canOpen, false);
});

test("approved payments requiring reconciliation never promise access", () => {
  for (const fulfillmentIssue of ["active_access", "legacy_access_review"]) {
    const view = confirmationView({ estado: "Pagado", fulfillmentIssue });
    assert.equal(view.approved, false);
    assert.equal(view.tone, "review");
  }
});
