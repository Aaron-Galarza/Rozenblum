import assert from "node:assert/strict";
import { test } from "node:test";
import { matchesOrderExportFilters } from "../services/admin-export.js";

const order = {
  metodo: "Tarjeta",
  estado: "Pagado",
  createdAt: "2026-05-15T12:00:00.000Z",
};

test("order CSV filters apply to the complete streamed dataset dimensions", () => {
  assert.equal(matchesOrderExportFilters(order, {}), true);
  assert.equal(matchesOrderExportFilters(order, { method: "Tarjeta", status: "Pagado" }), true);
  assert.equal(matchesOrderExportFilters(order, { from: "2026-05-15", to: "2026-05-15" }), true);
  assert.equal(matchesOrderExportFilters(order, { method: "Transferencia" }), false);
  assert.equal(matchesOrderExportFilters(order, { status: "Pendiente" }), false);
  assert.equal(matchesOrderExportFilters(order, { from: "2026-05-16" }), false);
  assert.equal(matchesOrderExportFilters(order, { to: "2026-05-14" }), false);
});
