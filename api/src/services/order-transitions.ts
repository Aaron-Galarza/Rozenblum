import type { OrderStatus } from "@rozenblum/shared";
import { courseExpiryInstant, isCourseEnrollmentOpen, isCourseExpired } from "../lib/course-expiry.js";
import { addUtcCalendarMonths } from "../lib/access-duration.js";
import { businessNow } from "../lib/business-clock.js";
import { publishChatAccessChanged } from "../lib/chat-events.js";
import { badRequest, notFound } from "../lib/http.js";
import { logger } from "../lib/logger.js";
import { initialsFromName, newId } from "../lib/utils.js";
import { getRepositories } from "../repositories/index.js";
import type { StoredOrder, StoredPaymentEvent } from "../types.js";

type TransitionBase = {
  reference: string;
  status: OrderStatus;
  reason: string;
};
type Transition = TransitionBase & (
  { source: "manual"; actorId: string; providerEventId?: never; providerPaymentId?: never; paymentStatus?: never; approvedAt?: never }
  | { source: "mercadopago"; providerEventId: string; providerPaymentId: string; paymentStatus: string; approvedAt?: string; actorId?: never }
);

function allowedTransition(previous: OrderStatus, next: OrderStatus, source: Transition["source"]): boolean {
  if (previous === next) return true;
  if (previous === "Reembolsado") return false;
  if (previous === "Vencido") return source === "mercadopago" &&
    (next === "Pagado" || next === "En disputa" || next === "Reembolsado");
  if (previous === "Pagado") return next === "Reembolsado" ||
    (source === "mercadopago" && next === "En disputa");
  if (previous === "En disputa") return source === "mercadopago" &&
    (next === "Pagado" || next === "Reembolsado");
  if (next === "En disputa") return source === "mercadopago";
  if (next === "Reembolsado") return source === "mercadopago";
  return true;
}

async function activateEnrollment(order: StoredOrder, approvedAt?: string): Promise<StoredOrder["fulfillmentIssue"]> {
  const repos = getRepositories();
  if (order.accessDurationMonths !== undefined && (process.env.NODE_ENV === "production" || process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT !== "1")) {
    return "legacy_access_review";
  }
  const course = await repos.courses.findById(order.courseId);
  const approvedTime = approvedAt && Number.isFinite(Date.parse(approvedAt))
    ? Date.parse(approvedAt) : businessNow();
  if (!course || await repos.courseArchives.findByCourseId(order.courseId) || isCourseExpired(course) || !isCourseEnrollmentOpen(course, approvedTime)) {
    return "course_closed";
  }
  if (order.paymentExpiresAt && approvedTime >= Date.parse(order.paymentExpiresAt)) {
    return "payment_expired";
  }
  const account = await repos.users.findByEmail(order.email);
  if (account && (account.role !== "alumno" || account.status !== "Activo" || account.deletedAt)) {
    return "account_unavailable";
  }
  if (account?.studentDniBinding && account.studentDniBinding !== order.dniBinding) {
    return "identity_mismatch";
  }
  if (account && order.dniBinding && !account.studentDniBinding) {
    return "identity_mismatch";
  }
  if (!account) {
    if (!order.dniPasswordHash) return "account_unavailable";
    await repos.users.create({
      name: order.alumno, email: order.email, role: "alumno",
      passwordHash: order.dniPasswordHash,
      studentDniHash: order.dniPasswordHash,
      studentDniBinding: order.dniBinding,
      initials: initialsFromName(order.alumno), sessionVersion: 0,
    });
  }
  // Payment starts the individual access window, capped by the course's
  // final calendar day. Legacy courses may not have a course expiry yet.
  const accessDays = course.lifecycle === "on-demand" ? 0 : course.accessDays ?? 0;
  const individualExpiry = accessDays > 0
    ? new Date(businessNow() + accessDays * 86_400_000).toISOString()
    : undefined;
  const courseExpiry = course.lifecycle !== "on-demand" && course.expiresOn ? courseExpiryInstant(course.expiresOn) : undefined;
  const expiresAt = individualExpiry && courseExpiry
    ? individualExpiry < courseExpiry ? individualExpiry : courseExpiry
    : individualExpiry ?? courseExpiry;
  let enrollment = await repos.enrollments.findByStudentAndCourse(order.email, order.courseId);
  if (order.accessDurationMonths !== undefined && (!enrollment ||
      (enrollment.accessModel !== "period-v1" && !(enrollment.accessModel === undefined &&
        enrollment.status === "Pendiente" && enrollment.pendingPeriodOrderId === order.id)))) {
    return "legacy_access_review";
  }
  if (order.accessDurationMonths !== undefined && enrollment && !await repos.accessPeriods.findByOrder(order.id)) {
    // Force a write before checking periods. Concurrent transactions for the
    // same enrollment then conflict and MongoDB retries with a fresh snapshot.
    await repos.enrollments.claimActivation(enrollment.id);
    const latest = await repos.accessPeriods.latestForEnrollment(enrollment.id);
    if (latest && latest.status === "active" && Date.parse(latest.expiresAt) > businessNow()) {
      return "active_access";
    }
  }
  if (enrollment) {
    await repos.enrollments.updateStatus(enrollment.id, "Activo");
    await repos.enrollments.setExpiresAt(enrollment.id, expiresAt);
  } else {
    enrollment = await repos.enrollments.create({
      studentEmail: order.email, studentName: order.alumno,
      courseId: order.courseId, status: "Activo", expiresAt,
    });
  }
  if (order.accessDurationMonths !== undefined && !await repos.accessPeriods.findByOrder(order.id)) {
    if (!Number.isSafeInteger(order.accessDurationMonths) || order.accessDurationMonths < 1 || order.accessDurationMonths > 120) {
      throw badRequest("La duración contratada no es válida.");
    }
    const activatedAt = new Date(businessNow());
    await repos.accessPeriods.create({
      id: newId("period"), orderId: order.id, enrollmentId: enrollment.id,
      activatedAt: activatedAt.toISOString(), durationMonths: order.accessDurationMonths,
      expiresAt: addUtcCalendarMonths(activatedAt, order.accessDurationMonths).toISOString(), status: "active",
    });
    if (!await repos.enrollments.markPeriodModel(enrollment.id, order.id)) {
      throw new Error("No se pudo confirmar el modelo de acceso de la inscripción.");
    }
  }
  return undefined;
}

/** Caller owns the transaction. Only an order with a snapshot enters this path. */
async function applyExperimentalPeriodStatus(order: StoredOrder, status: "disputed" | "refunded" | "active"): Promise<StoredOrder["fulfillmentIssue"]> {
  const repos = getRepositories();
  const period = await repos.accessPeriods.findByOrder(order.id);
  // Paid orders marked for reconciliation never granted a right.
  if (!period) return order.fulfillmentIssue;
  const enrollment = await repos.enrollments.findById(period.enrollmentId);
  if (!enrollment || enrollment.courseId !== order.courseId || enrollment.studentEmail.toLowerCase() !== order.email.toLowerCase()) {
    throw new Error("La relación entre orden e inscripción no es válida.");
  }
  await repos.enrollments.claimActivation(enrollment.id);
  const now = new Date(businessNow()).toISOString();
  if (status === "active") {
    if (period.status !== "disputed") return order.fulfillmentIssue;
    const other = await repos.accessPeriods.activeForEnrollment(enrollment.id, now);
    if (other && other.orderId !== order.id && period.expiresAt > now) return "active_access";
  }
  await repos.accessPeriods.setStatus(order.id, status);
  const current = await repos.accessPeriods.activeForEnrollment(enrollment.id, now);
  if (current) {
    const course = await repos.courses.findById(enrollment.courseId);
    const cap = course?.lifecycle !== "on-demand" && course?.expiresOn ? courseExpiryInstant(course.expiresOn) : undefined;
    await repos.enrollments.setExpiresAt(enrollment.id, cap && cap < current.expiresAt ? cap : current.expiresAt);
    await repos.enrollments.updateStatus(enrollment.id, "Activo");
  } else {
    await repos.enrollments.updateStatus(enrollment.id, "Revocado");
  }
  return order.fulfillmentIssue;
}

export async function applyOrderTransition(input: Transition): Promise<StoredPaymentEvent | null> {
  if (input.source === "manual" && (!input.actorId || input.reason.trim().length < 5)) {
    throw badRequest("El cambio manual requiere administrador y motivo.");
  }
  const repos = getRepositories();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await repos.withTransaction(async () => {
        if (input.providerEventId &&
            await repos.paymentEvents.findByProviderEventId(input.providerEventId)) return null;
        const order = await repos.orders.findByReference(input.reference);
        if (!order) throw notFound("Orden no encontrada.");
        if (input.source === "mercadopago" && order.paymentProvider !== "mercadopago") {
          throw badRequest("La orden no pertenece a Mercado Pago.");
        }
        if (input.source === "manual" && order.paymentProvider === "mercadopago") {
          throw badRequest("Una orden de Mercado Pago requiere verificación automática.");
        }
        // Another payment attempt may have won while this notification was
        // waiting for the transaction. Only the bound payment may revoke it.
        if (input.source === "mercadopago" && order.paymentId && order.estado !== "Rechazado" &&
            order.paymentId !== input.providerPaymentId) return null;
        if (!allowedTransition(order.estado, input.status, input.source)) {
          if (input.source === "manual") throw badRequest("Transición de estado no permitida.");
          // A delayed provider event must never undo a payment or a refund.
          return null;
        }
        if (input.source === "manual" && order.estado === input.status) {
          throw badRequest("La orden ya tiene ese estado.");
        }
        let fulfillmentIssue: StoredOrder["fulfillmentIssue"];
        if (order.estado !== input.status) {
          if (order.accessDurationMonths !== undefined && order.estado === "En disputa" && input.status === "Pagado") {
            fulfillmentIssue = await applyExperimentalPeriodStatus(order, "active");
          } else if (input.status === "Pagado") {
            fulfillmentIssue = await activateEnrollment(order, input.approvedAt);
          } else if (order.accessDurationMonths !== undefined && (input.status === "En disputa" || input.status === "Reembolsado")) {
            fulfillmentIssue = await applyExperimentalPeriodStatus(order, input.status === "En disputa" ? "disputed" : "refunded");
          } else {
            const enrollment = await repos.enrollments.findByStudentAndCourse(order.email, order.courseId);
            if (enrollment && !(order.estado === "Pendiente" && input.status === "Rechazado")) {
              await repos.enrollments.updateStatus(enrollment.id,
                input.status === "Pendiente" ? "Pendiente" : "Revocado");
            }
          }
          await repos.orders.updateStatus(order.id, input.status,
            input.status === "Rechazado" || input.status === "Pendiente" ? undefined : input.providerPaymentId,
            fulfillmentIssue);
        }
        const event: StoredPaymentEvent = {
          id: newId("pev"), orderId: order.id, source: input.source,
          previousStatus: order.estado, nextStatus: input.status,
          reason: fulfillmentIssue
            ? `${input.reason}. ${fulfillmentIssue === "payment_expired" ? "Plazo de pago vencido" :
              fulfillmentIssue === "identity_mismatch" ? "Datos de la cuenta no coinciden" :
              fulfillmentIssue === "account_unavailable" ? "Cuenta no disponible" :
              fulfillmentIssue === "legacy_access_review" ? "Inscripción histórica requiere revisión" :
              fulfillmentIssue === "active_access" ? "Ya existe acceso vigente; cobro requiere conciliación" : "Curso cerrado"}; acceso no activado.`
            : input.reason,
          createdAt: new Date(businessNow()).toISOString(),
          ...(input.actorId ? { actorId: input.actorId } : {}),
          ...(input.providerEventId ? { providerEventId: input.providerEventId } : {}),
          ...(input.providerPaymentId ? { providerPaymentId: input.providerPaymentId } : {}),
          ...(input.paymentStatus ? { paymentStatus: input.paymentStatus } : {}),
        };
        return repos.paymentEvents.create(event);
      });
      if (result) logger.debug("order_transition", { orderId: result.orderId, source: result.source,
        previousStatus: result.previousStatus, nextStatus: result.nextStatus, eventId: result.id });
      if (result && result.previousStatus !== result.nextStatus && result.nextStatus !== "Pagado") {
        try {
          const order = await repos.orders.findByReference(input.reference);
          if (order) publishChatAccessChanged({ kind: "room", courseId: order.courseId,
            studentEmail: order.email });
        } catch {
          // The payment already committed; the socket heartbeat remains a fallback.
          logger.warn("chat_access_notification_failed", { orderId: result.orderId });
        }
      }
      return result;
    } catch (error) {
      if ((error as { code?: number }).code === 11000 && attempt === 0) continue;
      if ((error as { code?: number }).code === 11000 && input.providerEventId &&
          await repos.paymentEvents.findByProviderEventId(input.providerEventId)) return null;
      throw error;
    }
  }
  return null;
}
