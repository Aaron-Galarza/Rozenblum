import { conflict, forbidden, notFound } from "../lib/http.js";
import { businessNow } from "../lib/business-clock.js";
import { onDemandSalesEnabled } from "../lib/access-capabilities.js";
import { getRepositories } from "../repositories/index.js";
import type { StoredEnrollment, StoredOrder } from "../types.js";

export async function persistCheckoutRecords(
  order: StoredOrder,
): Promise<{ createdOrder: StoredOrder; enrollment: StoredEnrollment }> {
  const repos = getRepositories();
  try {
    return await repos.withTransaction(async () => {
      // Close the race where commercial sales are paused after the provider
      // preference was requested but before the local order is persisted.
      if (order.accessDurationMonths !== undefined && !onDemandSalesEnabled()) {
        throw forbidden("Las ventas on-demand están temporalmente pausadas.");
      }
      // The preference is created outside MongoDB. Recheck before storing the
      // order because a course can expire or be archived during that call.
      if (await repos.courseArchives.findByCourseId(order.courseId) || !await repos.courses.claimForCheckout(order.courseId)) {
        throw notFound("El curso solicitado no está disponible.");
      }
      const existing = await repos.enrollments.findByStudentAndCourse(order.email, order.courseId);
      if (existing) {
        if (order.accessDurationMonths === undefined || existing.accessModel !== "period-v1" || existing.status === "Pendiente" || existing.status === "Revocado") {
          throw conflict("Ya existe una inscripción para este curso y correo.");
        }
        const period = await repos.accessPeriods.latestForEnrollment(existing.id);
        const latestOrder = await repos.orders.findLatestByStudentAndCourse(order.email, order.courseId);
        if (!period || period.status !== "active" || Date.parse(period.expiresAt) > businessNow() ||
          (latestOrder && ["Pendiente", "Rechazado"].includes(latestOrder.estado) &&
            latestOrder.paymentExpiresAt && Date.parse(latestOrder.paymentExpiresAt) > businessNow())) {
          throw conflict("Ya existe acceso o una renovación pendiente para este curso.");
        }
        const createdOrder = await repos.orders.create(order);
        return { createdOrder, enrollment: existing };
      }
      const createdOrder = await repos.orders.create(order);
      const enrollment = await repos.enrollments.create({
        studentEmail: order.email,
        studentName: order.alumno,
        courseId: order.courseId,
        status: "Pendiente",
        completedLessonIds: [],
        ...(order.accessDurationMonths !== undefined ? { pendingPeriodOrderId: order.id } : {}),
      });
      return { createdOrder, enrollment };
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      throw conflict("Ya existe una inscripción para este curso y correo.");
    }
    throw error;
  }
}
