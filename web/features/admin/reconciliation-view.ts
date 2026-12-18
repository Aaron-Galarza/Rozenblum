import type { OrderStatus } from "@rozenblum/shared";

export type ReconciliationIssue = "active_access" | "legacy_access_review";
export type ReconciliationAccess = "review" | "not_granted" | "active" | "revoked" | "none";

export const issueName = (issue: ReconciliationIssue) => issue === "active_access" ? "Acceso ya vigente al confirmar" : "Inscripción histórica requiere revisión";
export const accessName = (state: ReconciliationAccess) => ({ review: "Revisión requerida", not_granted: "Sin acceso concedido", active: "Período activo", revoked: "Acceso revocado", none: "Sin concesión" })[state];
export const financeMessage = (status: OrderStatus) => status === "Pagado" ? "Pago aprobado — acceso pendiente de revisión" :
  status === "Reembolsado" ? "Pago reembolsado — incidencia registrada" :
    status === "En disputa" ? "Pago en disputa" : `Estado financiero: ${status}`;
