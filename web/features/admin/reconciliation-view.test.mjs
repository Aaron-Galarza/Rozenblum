import assert from "node:assert/strict";
import { test } from "node:test";
import { accessName, financeMessage, issueName } from "./reconciliation-view.ts";

test("conciliation display distinguishes verified financial state from access state", () => {
  assert.equal(financeMessage("Pagado"), "Pago aprobado — acceso pendiente de revisión");
  assert.equal(financeMessage("Reembolsado"), "Pago reembolsado — incidencia registrada");
  assert.equal(financeMessage("En disputa"), "Pago en disputa");
  assert.equal(accessName("review"), "Revisión requerida");
  assert.equal(accessName("not_granted"), "Sin acceso concedido");
  assert.equal(issueName("active_access"), "Acceso ya vigente al confirmar");
  assert.equal(issueName("legacy_access_review"), "Inscripción histórica requiere revisión");
});
