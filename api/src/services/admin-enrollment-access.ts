import { businessNow } from "../lib/business-clock.js";
import { isCourseExpired } from "../lib/course-expiry.js";
import { ApiError } from "../lib/http.js";
import { getRepositories } from "../repositories/index.js";
import type { StoredCourse, StoredEnrollment } from "../types.js";
import { authorizeStudentAccess } from "./student-access.js";
import { hasEnrollmentAccess } from "./mappers.js";

export type EffectiveAdminAccess = "active" | "expired" | "revoked" | "review";
export const periodExperimentEnabled = () => process.env.NODE_ENV !== "production" && process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT === "1";

/** Null means legacy: do not infer or migrate a historical entitlement. */
export async function adminEnrollmentAccess(enrollment: StoredEnrollment, course: StoredCourse | undefined,
  archived: boolean, now = businessNow()): Promise<{ state: EffectiveAdminAccess; effective: StoredEnrollment } | null> {
  if (!periodExperimentEnabled() || (enrollment.accessModel === undefined && !enrollment.pendingPeriodOrderId)) return null;
  if (!course || archived || isCourseExpired(course, now) || enrollment.status === "Revocado") return { state: "revoked", effective: enrollment };
  const repos = getRepositories();
  const user = await repos.users.findByEmail(enrollment.studentEmail);
  if (!user || user.role !== "alumno" || user.status !== "Activo") return { state: "revoked", effective: enrollment };
  if (enrollment.accessModel !== "period-v1") return { state: "review", effective: enrollment };
  try {
    const effective = await authorizeStudentAccess(user, course, enrollment, now);
    return { state: hasEnrollmentAccess(effective, now) ? "active" : "revoked", effective };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 403) throw error;
    const period = await repos.accessPeriods.latestForEnrollment(enrollment.id);
    if (period?.status === "active" && Date.parse(period.expiresAt) <= now) {
      const order = await repos.orders.findByReference(period.orderId);
      if (order && order.id === period.orderId && order.email.toLowerCase() === enrollment.studentEmail.toLowerCase() &&
          order.courseId === enrollment.courseId && order.estado === "Pagado" && !order.fulfillmentIssue &&
          order.accessDurationMonths === period.durationMonths && (order.paymentProvider !== "mercadopago" || !!order.paymentId)) {
        return { state: "expired", effective: { ...enrollment, expiresAt: period.expiresAt } };
      }
    }
    return { state: "revoked", effective: enrollment };
  }
}
