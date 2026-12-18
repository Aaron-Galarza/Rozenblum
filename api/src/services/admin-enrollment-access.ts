import { businessNow } from "../lib/business-clock.js";
import { isCourseExpired } from "../lib/course-expiry.js";
import { ApiError } from "../lib/http.js";
import { getRepositories } from "../repositories/index.js";
import type { StoredAccessPeriod, StoredCourse, StoredEnrollment, StoredOrder, StoredUser } from "../types.js";
import { authorizeStudentAccess, type StudentAccessLookup } from "./student-access.js";
import { hasEnrollmentAccess } from "./mappers.js";

export type EffectiveAdminAccess = "active" | "expired" | "revoked" | "review";
export const periodExperimentEnabled = () => process.env.NODE_ENV !== "production" && process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT === "1";

export type AdminAccessBatch = {
  users: Map<string, StoredUser>;
  latest: Map<string, StoredAccessPeriod>;
  orders: Map<string, StoredOrder>;
  lookup: StudentAccessLookup;
};

/** A bounded batch shares the same authorization policy as a live classroom. */
export async function loadAdminAccessBatch(enrollments: StoredEnrollment[], now: number): Promise<AdminAccessBatch> {
  const repos = getRepositories();
  const relevant = enrollments.filter((item) => item.accessModel !== undefined || item.pendingPeriodOrderId);
  const [users, periods] = await Promise.all([
    repos.users.findByEmails(relevant.map((item) => item.studentEmail)),
    repos.accessPeriods.listForEnrollments(relevant.map((item) => item.id)),
  ]);
  const orders = await repos.orders.findByIds([...new Set(periods.map((period) => period.orderId))]);
  const latest = new Map<string, StoredAccessPeriod>();
  const active = new Map<string, StoredAccessPeriod>();
  const tiedActive = new Set<string>();
  const nowIso = new Date(now).toISOString();
  for (const period of periods) {
    const previous = latest.get(period.enrollmentId);
    if (!previous || period.activatedAt > previous.activatedAt || (period.activatedAt === previous.activatedAt && period.id > previous.id)) latest.set(period.enrollmentId, period);
    if (period.status === "active" && period.activatedAt <= nowIso && period.expiresAt > nowIso) {
      const selected = active.get(period.enrollmentId);
      if (!selected) active.set(period.enrollmentId, period);
      else if (selected.expiresAt === period.expiresAt) tiedActive.add(period.enrollmentId);
    }
  }
  const byOrder = new Map(orders.map((order) => [order.id, order]));
  const collisions = new Set(orders.filter((order) => order.id !== order.externalReference).map((order) => order.externalReference));
  return { users: new Map(users.map((user) => [user.email.toLowerCase(), user])), latest, orders: byOrder,
    lookup: { async activeForEnrollment(id, at) {
      return tiedActive.has(id) ? repos.accessPeriods.activeForEnrollment(id, at) : active.get(id) ?? null;
    }, async findOrder(id) {
      return collisions.has(id) ? repos.orders.findByReference(id) : byOrder.get(id) ?? null;
    } } };
}

/** Null means legacy: do not infer or migrate a historical entitlement. */
export async function adminEnrollmentAccess(enrollment: StoredEnrollment, course: StoredCourse | undefined,
  archived: boolean, now = businessNow(), batch?: AdminAccessBatch): Promise<{ state: EffectiveAdminAccess; effective: StoredEnrollment } | null> {
  if (!periodExperimentEnabled() || (enrollment.accessModel === undefined && !enrollment.pendingPeriodOrderId)) return null;
  if (!course || archived || isCourseExpired(course, now) || enrollment.status === "Revocado") return { state: "revoked", effective: enrollment };
  const repos = getRepositories();
  const user = batch ? batch.users.get(enrollment.studentEmail.toLowerCase()) : await repos.users.findByEmail(enrollment.studentEmail);
  if (!user || user.role !== "alumno" || user.status !== "Activo") return { state: "revoked", effective: enrollment };
  if (enrollment.accessModel !== "period-v1") return { state: "review", effective: enrollment };
  try {
    const effective = await authorizeStudentAccess(user, course, enrollment, now, batch?.lookup);
    return { state: hasEnrollmentAccess(effective, now) ? "active" : "revoked", effective };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 403) throw error;
    const period = batch ? batch.latest.get(enrollment.id) : await repos.accessPeriods.latestForEnrollment(enrollment.id);
    if (period?.status === "active" && Date.parse(period.expiresAt) <= now) {
      const order = batch ? await batch.lookup.findOrder(period.orderId) : await repos.orders.findByReference(period.orderId);
      if (order && order.id === period.orderId && order.email.toLowerCase() === enrollment.studentEmail.toLowerCase() &&
          order.courseId === enrollment.courseId && order.estado === "Pagado" && !order.fulfillmentIssue &&
          order.accessDurationMonths === period.durationMonths && (order.paymentProvider !== "mercadopago" || !!order.paymentId)) {
        return { state: "expired", effective: { ...enrollment, expiresAt: period.expiresAt } };
      }
    }
    return { state: "revoked", effective: enrollment };
  }
}
