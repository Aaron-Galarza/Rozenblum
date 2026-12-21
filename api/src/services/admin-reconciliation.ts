import type { OrderStatus } from "@rozenblum/shared";
import { getRepositories } from "../repositories/index.js";
import type { StoredOrder, StoredPaymentEvent } from "../types.js";
import type { Pagination } from "../lib/pagination.js";

export type ReconciliationDTO = {
  id: string;
  reference: string;
  paymentId?: string;
  alumno: string;
  curso: string;
  operationAt: string;
  financialStatus: OrderStatus;
  fulfillmentIssue: "active_access" | "legacy_access_review";
  accessStatus: "review" | "not_granted" | "active" | "revoked" | "none";
  enrollmentId?: string;
  period?: { id: string; status: "active" | "disputed" | "refunded"; expiresAt: string };
};

export type ReconciliationDetailDTO = ReconciliationDTO & {
  events: { id: string; source: "mercadopago" | "manual"; providerEventId?: string; providerPaymentId?: string;
    previousStatus: OrderStatus; nextStatus: OrderStatus; paymentStatus?: string; reason: string; createdAt: string }[];
};

function reconciliationRow(order: StoredOrder, enrollmentId?: string, period?: ReconciliationDTO["period"]): ReconciliationDTO {
  const accessStatus = order.estado === "Reembolsado" || order.estado === "En disputa" ? "revoked" :
    order.fulfillmentIssue ? "review" : period?.status === "active" ? "active" :
      order.estado === "Pagado" ? "not_granted" : "none";
  return {
    id: order.id, reference: order.externalReference, paymentId: order.paymentId,
    alumno: order.alumno, curso: order.curso, operationAt: order.createdAt,
    financialStatus: order.estado,
    fulfillmentIssue: order.fulfillmentIssue === "legacy_access_review" ? "legacy_access_review" : "active_access",
    accessStatus, enrollmentId, period,
  };
}

async function relations(orders: StoredOrder[]) {
  const repos = getRepositories();
  const enrollments = await repos.enrollments.listByStudents([...new Set(orders.map((order) => order.email.toLowerCase()))]);
  const matched = new Map<string, (typeof enrollments)[number]>();
  for (const order of orders) {
    const enrollment = enrollments.find((item) => item.courseId === order.courseId && item.studentEmail.toLowerCase() === order.email.toLowerCase());
    if (enrollment) matched.set(order.id, enrollment);
  }
  const periods = await repos.accessPeriods.listForEnrollments([...new Set([...matched.values()].map((item) => item.id))]);
  return { matched, periods };
}

export async function listAdminReconciliations(page: Pagination, issue?: StoredOrder["fulfillmentIssue"], status?: OrderStatus) {
  const repos = getRepositories();
  const [orders, total] = await Promise.all([
    repos.orders.listReconciliation({ ...page, limit: Math.min(page.limit, 100) }, issue, status),
    repos.orders.countReconciliation(issue, status),
  ]);
  const { matched, periods } = await relations(orders);
  return { items: orders.map((order) => {
    const enrollment = matched.get(order.id);
    const period = enrollment && periods.find((item) => item.enrollmentId === enrollment.id && item.orderId === order.id);
    return reconciliationRow(order, enrollment?.id, period && { id: period.id, status: period.status, expiresAt: period.expiresAt });
  }), total };
}

function safeEvent(event: StoredPaymentEvent) {
  return { id: event.id, source: event.source, providerEventId: event.providerEventId,
    providerPaymentId: event.providerPaymentId, previousStatus: event.previousStatus,
    nextStatus: event.nextStatus, paymentStatus: event.paymentStatus,
    reason: event.reason.slice(0, 500), createdAt: event.createdAt };
}

export async function getAdminReconciliation(reference: string): Promise<ReconciliationDetailDTO | null> {
  const repos = getRepositories();
  const order = await repos.orders.findByReference(reference);
  if (!order || (order.fulfillmentIssue !== "active_access" && order.fulfillmentIssue !== "legacy_access_review")) return null;
  const [{ matched, periods }, events] = await Promise.all([relations([order]), repos.paymentEvents.listByOrder(order.id)]);
  const enrollment = matched.get(order.id);
  const period = enrollment && periods.find((item) => item.enrollmentId === enrollment.id && item.orderId === order.id);
  return { ...reconciliationRow(order, enrollment?.id, period && { id: period.id, status: period.status, expiresAt: period.expiresAt }),
    events: events.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).map(safeEvent) };
}
