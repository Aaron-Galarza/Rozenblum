import type { EnrollmentDTO } from "@rozenblum/shared";
import { ApiError, badRequest, forbidden, notFound } from "../lib/http.js";
import { isCourseEnrollmentOpen, isCourseExpired } from "../lib/course-expiry.js";
import { businessNow } from "../lib/business-clock.js";
import { getRepositories } from "../repositories/index.js";
import type { StoredEnrollment, StoredUser } from "../types.js";
import { authorizeStudentAccess } from "./student-access.js";
import {
  computeProgress,
  courseIndex,
  enrollmentToDTO,
  hasEnrollmentAccess,
  isEnrollmentExpired,
  moduleStatuses,
  totalLessons,
} from "./mappers.js";

/**
 * Rejects pending, revoked and expired enrollments. Callers pass the wording
 * that fits their flow so the same rule is not reimplemented in each service.
 */
export function assertEnrollmentAccess(
  enrollment: Pick<StoredEnrollment, "status" | "expiresAt">,
  messages: { expired: string; denied: string },
): void {
  if (!hasEnrollmentAccess(enrollment)) {
    throw forbidden(isEnrollmentExpired(enrollment) ? messages.expired : messages.denied);
  }
}

export async function loadEnrollment(courseIdOrEnrollmentId: string, user: StoredUser) {
  const repos = getRepositories();
  const isEnrollmentId = courseIdOrEnrollmentId.startsWith("enr_");
  const enrollment = isEnrollmentId
    ? await repos.enrollments.findById(courseIdOrEnrollmentId)
    : await repos.enrollments.findByStudentAndCourse(user.email, Number(courseIdOrEnrollmentId));

  if (!enrollment) {
    if (isEnrollmentId) throw notFound("Inscripción no encontrada.");
    throw forbidden("No tenés una inscripción a este curso.");
  }
  if (enrollment.studentEmail.toLowerCase() !== user.email.toLowerCase()) {
    throw notFound("Inscripción no encontrada.");
  }
  const course = await repos.courses.findById(enrollment.courseId);
  const archive = await repos.courseArchives.findByCourseId(enrollment.courseId);
  if (!course || archive || isCourseExpired(course)) {
    throw forbidden("Este curso ya finalizó.");
  }
  return enrollment;
}

export async function listStudentEnrollments(user: StoredUser): Promise<EnrollmentDTO[]> {
  const repos = getRepositories();
  const enrollments = await repos.enrollments.listByStudent(user.email);
  const courses = await repos.courses.list();
  const archives = await repos.courseArchives.list();
  const byId = courseIndex(courses);
  const archivedCourseIds = new Set(archives.map((archive) => archive.courseId));

  const views = await Promise.all(enrollments.map(async (enrollment) => {
      const course = byId.get(enrollment.courseId);
      const experimental = process.env.NODE_ENV !== "production" && process.env.ROZENBLUM_ACCESS_PERIODS_EXPERIMENT === "1" &&
        !!course && (enrollment.accessModel === "period-v1" || (course.lifecycle === "on-demand" && !!enrollment.pendingPeriodOrderId));
      if (experimental && course) {
        const [period, order] = await Promise.all([
          repos.accessPeriods.latestForEnrollment(enrollment.id),
          repos.orders.findLatestByStudentAndCourse(enrollment.studentEmail, enrollment.courseId),
        ]);
        let effective = enrollment;
        let authorized = false;
        if (!archivedCourseIds.has(course.legacyId) && !isCourseExpired(course) && enrollment.accessModel === "period-v1") {
          try {
            effective = await authorizeStudentAccess(user, course, enrollment);
            authorized = true;
          } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 403) throw error;
          }
        }
        const now = businessNow();
        const displayedPeriod = authorized ? await repos.accessPeriods.activeForEnrollment(enrollment.id, new Date(now).toISOString()) : period;
        const expired = !!period && period.status === "active" && Date.parse(period.expiresAt) <= now && enrollment.status !== "Revocado";
        const pending = order?.estado === "Pendiente" && (!order.paymentExpiresAt || Date.parse(order.paymentExpiresAt) > now);
        const review = order?.estado === "Pagado" && !!order.fulfillmentIssue;
        const state: NonNullable<EnrollmentDTO["individualAccess"]>["state"] = authorized ? "active" : archivedCourseIds.has(course.legacyId) ? "revoked" : review ? "review" : pending ? "pending" : expired ? "expired" : "revoked";
        const teacher = course.professorEmail ? await repos.users.findByEmail(course.professorEmail) : null;
        const canRenew = !authorized && !review && enrollment.status !== "Revocado" && (expired || (pending && !!period && period.status === "active" && Date.parse(period.expiresAt) <= now)) &&
          !archivedCourseIds.has(course.legacyId) && course.status === "published" && isCourseEnrollmentOpen(course) && teacher?.role === "profesor" && teacher.status === "Activo";
        const dto = enrollmentToDTO(authorized ? effective : { ...enrollment, status: "Revocado" }, course);
        return { ...dto, ...(displayedPeriod ? { expiresAt: displayedPeriod.expiresAt } : {}), modules: authorized ? dto.modules : [],
          individualAccess: { state, ...(displayedPeriod ? { activatedAt: displayedPeriod.activatedAt, expiresAt: displayedPeriod.expiresAt } : {}), canRenew: !!canRenew, ...(review ? { paymentReview: true } : {}) } };
      }
      if (enrollment.status === "Pendiente") return null;
      if (!course || archivedCourseIds.has(course.legacyId) || isCourseExpired(course)) return null;
      try {
        return enrollmentToDTO(await authorizeStudentAccess(user, course, enrollment), course);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 403) throw error;
        return enrollmentToDTO({ ...enrollment, status: "Revocado" }, course);
      }
    }));
  return views.filter((value): value is EnrollmentDTO => Boolean(value));
}

export async function getStudentEnrollment(
  user: StoredUser,
  courseSlugOrId: string,
): Promise<EnrollmentDTO> {
  const repos = getRepositories();
  const course = courseSlugOrId.startsWith("enr_")
    ? null
    : Number.isFinite(Number(courseSlugOrId))
      ? await repos.courses.findById(Number(courseSlugOrId))
      : await repos.courses.findBySlug(courseSlugOrId);

  if (courseSlugOrId.startsWith("enr_")) {
    const enrollment = await loadEnrollment(courseSlugOrId, user);
    const enrollmentCourse = await repos.courses.findById(enrollment.courseId);
    if (!enrollmentCourse) throw notFound("Curso no encontrado.");
    return enrollmentToDTO(await authorizeStudentAccess(user, enrollmentCourse, enrollment), enrollmentCourse);
  }

  if (!course) throw notFound("Curso no encontrado.");
  const enrollment = await loadEnrollment(String(course.legacyId), user);
  return enrollmentToDTO(await authorizeStudentAccess(user, course, enrollment), course);
}

export async function setLessonProgress(
  user: StoredUser,
  enrollmentId: string,
  lessonId: string,
  completed: boolean,
): Promise<EnrollmentDTO> {
  const repos = getRepositories();
  const enrollment = await loadEnrollment(enrollmentId, user);
  const course = await repos.courses.findById(enrollment.courseId);
  if (!course) throw notFound("Curso no encontrado.");
  const authorized = await authorizeStudentAccess(user, course, enrollment);
  assertEnrollmentAccess(authorized, {
    expired: "Tu acceso a este curso venció.",
    denied: "Tu inscripción no tiene acceso activo.",
  });

  const module = course.modules.find((mod) => mod.lessons.some((lesson) => lesson.id === lessonId));
  if (!module) {
    throw badRequest("La lección no pertenece a este curso.");
  }
  if (completed && moduleStatuses(course, enrollment.completedLessonIds).get(module.id) === "locked") {
    throw forbidden("Completá los módulos anteriores para acceder a esta lección.");
  }

  const saved = await repos.enrollments.updateCompletedLesson(enrollment.id, lessonId, completed);
  if (!saved) throw notFound("Inscripción no encontrada.");

  const progress = computeProgress(course, saved.completedLessonIds);
  const total = totalLessons(course);
  const status =
    total > 0 && progress >= 100 ? "Completado" : saved.status === "Pendiente" ? "Pendiente" : "Activo";
  const withStatus = await repos.enrollments.updateStatus(saved.id, status);

  return enrollmentToDTO({ ...(withStatus ?? saved), expiresAt: authorized.expiresAt }, course);
}
