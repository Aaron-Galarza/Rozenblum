import { randomUUID } from "node:crypto";
import { forbidden, notFound } from "../lib/http.js";
import { getRepositories } from "../repositories/index.js";
import type { StoredCourse, StoredUser } from "../types.js";
import { assertEnrollmentAccess, loadEnrollment } from "./classroom.js";
import { moduleStatuses } from "./mappers.js";
import { loadManagedCourse } from "./courses.js";
import { authorizeStudentAccess } from "./student-access.js";
import { protectedMaterialDownloadUrl, uploadProtectedMaterial } from "./media.js";

export async function uploadCourseMaterial(
  courseId: number,
  user: StoredUser,
  bytes: Buffer,
  filename: string,
  contentType: string,
) {
  await loadManagedCourse(courseId, user);
  const resourceId = randomUUID();
  return uploadProtectedMaterial(bytes, courseId, resourceId, filename, contentType);
}

export async function getCourseMaterialDownload(
  courseId: number,
  resourceId: string,
  user: StoredUser,
) {
  const repos = getRepositories();
  const course = user.role === "alumno"
    ? await repos.courses.findById(courseId)
    : await loadManagedCourse(courseId, user);
  if (!course) throw notFound("Curso no encontrado.");

  let readableModuleIds: Set<number> | undefined;
  if (user.role === "alumno") {
    const enrollment = await authorizeStudentAccess(user, course, await loadEnrollment(String(courseId), user));
    assertEnrollmentAccess(enrollment, {
      expired: "Tu acceso a este curso venció.",
      denied: "Tu inscripción no tiene acceso activo.",
    });
    readableModuleIds = new Set([...moduleStatuses(course, enrollment.completedLessonIds)]
      .filter(([, status]) => status !== "locked")
      .map(([moduleId]) => moduleId));
  }

  const resourceBlock = findResource(course, resourceId, readableModuleIds);
  if (!resourceBlock) {
    throw forbidden("No tenés acceso a este recurso.");
  }
  return protectedMaterialDownloadUrl(
    courseId,
    resourceId,
    String(resourceBlock.name ?? "material"),
    String(resourceBlock.contentType ?? ""),
  );
}

function findResource(course: StoredCourse, resourceId: string, readableModuleIds?: Set<number>) {
  for (const module of course.modules) {
    if (readableModuleIds && !readableModuleIds.has(module.id)) continue;
    for (const lesson of module.lessons) {
      const pending = [...(lesson.document?.blocks ?? [])];
      while (pending.length) {
        const value = pending.pop();
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        const record = value as Record<string, unknown>;
        const props = record.props && typeof record.props === "object"
          ? record.props as Record<string, unknown> : undefined;
        if (record.type === "file" && props?.protectedResourceId === resourceId) {
          return {
            name: props.name,
            contentType: props.contentType,
          };
        }
        for (const child of Object.values(record)) {
          if (Array.isArray(child)) pending.push(...child);
          else if (child && typeof child === "object") pending.push(child as Record<string, unknown>);
        }
      }
    }
  }
  return null;
}
