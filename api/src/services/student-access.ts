import { forbidden } from "../lib/http.js";
import { businessNow } from "../lib/business-clock.js";
import { getRepositories } from "../repositories/index.js";
import type { StoredAccessPeriod, StoredCourse, StoredEnrollment, StoredOrder, StoredUser } from "../types.js";

export type StudentAccessLookup = {
  activeForEnrollment(id: string, now: string): Promise<StoredAccessPeriod | null>;
  findOrder(id: string): Promise<StoredOrder | null>;
};

/** Returns an enrollment with the effective expiry, or rejects experimental access. */
export async function authorizeStudentAccess(
  user: StoredUser,
  course: StoredCourse,
  enrollment: StoredEnrollment,
  evaluationTime = businessNow(),
  lookup?: StudentAccessLookup,
): Promise<StoredEnrollment> {
  const enabled = process.env.NODE_ENV !== "production" && process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT === "1";
  if (!enabled || enrollment.accessModel === undefined) return enrollment;
  if (enrollment.accessModel !== "period-v1") throw forbidden("Tu inscripción necesita revisión.");
  if (user.role !== "alumno" || user.status !== "Activo" || user.email.toLowerCase() !== enrollment.studentEmail.toLowerCase() ||
      enrollment.courseId !== course.legacyId || enrollment.status === "Pendiente" || enrollment.status === "Revocado") {
    throw forbidden("Tu inscripción no tiene acceso activo.");
  }
  const repos = getRepositories();
  const now = new Date(evaluationTime).toISOString();
  const period = await (lookup ? lookup.activeForEnrollment(enrollment.id, now) : repos.accessPeriods.activeForEnrollment(enrollment.id, now));
  if (!period) throw forbidden("Tu acceso a este curso venció o no está disponible.");
  const order = await (lookup ? lookup.findOrder(period.orderId) : repos.orders.findByReference(period.orderId));
  if (!order || order.id !== period.orderId || order.email.toLowerCase() !== enrollment.studentEmail.toLowerCase() ||
      order.courseId !== course.legacyId || order.estado !== "Pagado" || order.fulfillmentIssue ||
      order.accessDurationMonths !== period.durationMonths ||
      (order.paymentProvider === "mercadopago" && !order.paymentId)) {
    throw forbidden("Tu inscripción no tiene acceso activo.");
  }
  return { ...enrollment, expiresAt: period.expiresAt };
}
