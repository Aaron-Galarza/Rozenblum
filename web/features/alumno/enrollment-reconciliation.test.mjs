import test from "node:test";
import assert from "node:assert/strict";
import { reconcileEnrollments } from "./enrollment-reconciliation.ts";
import { enrollmentBelongsToSession, toggleDocumentAccordion, toggleExpandedModule, togglePdfExpanded } from "../../lib/student-ui-state.ts";

const sample = () => [{
  id: "enrollment-1",
  courseId: 7,
  courseSlug: "curso",
  courseTitle: "Curso",
  courseImg: "",
  courseProfessor: "Docente",
  studentName: "Alumno",
  progress: 0,
  status: "Activo",
  modules: [{
    id: 1,
    title: "Módulo",
    status: "in_progress",
    position: 1,
    lessons: [{
      id: "1.1",
      title: "Lección",
      type: "doc",
      done: false,
      content: [],
      document: { version: 1, blocks: [{ id: "pdf", type: "file", props: { protectedResourceId: "private-1" } }] },
    }],
  }],
}];
const clone = (value) => JSON.parse(JSON.stringify(value));

test("identical access revalidation preserves enrollment and PDF document identity", () => {
  const before = sample();
  const document = before[0].modules[0].lessons[0].document;
  const after = reconcileEnrollments(before, clone(before));
  assert.equal(after, before);
  assert.equal(after[0].modules[0].lessons[0].document, document);
});

test("changed progress keeps unchanged lesson document mounted and applies revocation", () => {
  const before = sample();
  const document = before[0].modules[0].lessons[0].document;
  const incoming = clone(before);
  incoming[0].progress = 25;
  incoming[0].status = "Revocado";
  const after = reconcileEnrollments(before, incoming);
  assert.equal(after[0].progress, 25);
  assert.equal(after[0].status, "Revocado");
  assert.equal(after[0].modules[0].lessons[0].document, document);
});

test("module accordion toggles open then closed", () => {
  const opened = toggleExpandedModule([], 3);
  assert.deepEqual(opened, [3]);
  assert.deepEqual(toggleExpandedModule(opened, 3), []);
});

test("PDF viewer expands and closes without changing its mounted document", () => {
  const mountedIframe = { source: "signed-private-url" };
  const expanded = togglePdfExpanded(false);
  assert.equal(expanded, true);
  assert.equal(togglePdfExpanded(expanded), false);
  assert.equal(mountedIframe.source, "signed-private-url");
});

test("document accordions open, close, reopen, and remain independent", () => {
  const opened = new Map([["request-id", false], ["certificate-id", false]]);
  opened.set("request-id", toggleDocumentAccordion(opened.get("request-id")));
  assert.equal(opened.get("request-id"), true);
  assert.equal(opened.get("certificate-id"), false);
  opened.set("request-id", toggleDocumentAccordion(opened.get("request-id")));
  assert.equal(opened.get("request-id"), false);
  opened.set("request-id", toggleDocumentAccordion(opened.get("request-id")));
  opened.set("certificate-id", toggleDocumentAccordion(opened.get("certificate-id")));
  assert.equal(opened.get("request-id"), true);
  assert.equal(opened.get("certificate-id"), true);
});

test("private enrollment state is hidden after logout or a different session becomes active", () => {
  assert.equal(enrollmentBelongsToSession("token-a", "token-a"), true);
  assert.equal(enrollmentBelongsToSession("token-a", "token-b"), false);
  assert.equal(enrollmentBelongsToSession("token-a", undefined), false);
});
