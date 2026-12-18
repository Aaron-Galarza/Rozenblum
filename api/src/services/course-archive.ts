import { isCourseExpired } from "../lib/course-expiry.js";
import { businessNow } from "../lib/business-clock.js";
import { publishCourseRemoved } from "../lib/chat-events.js";
import type { ArchivedCourseDTO } from "@rozenblum/shared";
import type { Pagination } from "../lib/pagination.js";
import { logger } from "../lib/logger.js";
import { newId } from "../lib/utils.js";
import { getRepositories } from "../repositories/index.js";
import type { StoredCourseArchive } from "../types.js";
import { safeCourseState } from "./audit.js";

export type ArchiveResult = "archived" | "not_due" | "changed";

export async function listArchivedCourses(page?: Pagination): Promise<{
  items: ArchivedCourseDTO[]; total: number;
}> {
  const repo = getRepositories().courseArchives;
  const [archives, total] = await Promise.all([repo.list(page), repo.count()]);
  return {
    total,
    items: archives.map((archive) => ({
      id: archive.courseId, title: archive.title, professor: archive.professor,
      expiresOn: archive.expiresOn, archivedAt: archive.archivedAt,
      enrollments: archive.enrollmentCount, completed: archive.completedCount,
      completion: archive.lessonCount > 0
        ? Math.round(archive.averageCompletedLessons / archive.lessonCount * 100) : 0,
      conversations: archive.conversationCount, messages: archive.messageCount,
    })),
  };
}

/** Record the expired course without deleting its content, enrollments or conversations. */
export async function archiveExpiredCourse(courseId: number): Promise<ArchiveResult> {
  const repos = getRepositories();
  const result = await repos.withTransaction(async () => {
    const course = await repos.courses.findById(courseId);
    if (!course?.expiresOn || course.lifecycle === "on-demand" || !isCourseExpired(course)) return "not_due";
    if (await repos.courseArchives.findByCourseId(courseId)) return "not_due";
    const enrollment = await repos.enrollments.archiveSummary(courseId);
    const chat = await repos.conversations.archiveSummary(courseId);
    const archive: StoredCourseArchive = {
      courseId, slug: course.slug, title: course.title,
      professor: course.professor, professorEmail: course.professorEmail,
      priceCents: course.priceCents, createdAt: course.createdAt,
      expiresOn: course.expiresOn, archivedAt: new Date(businessNow()).toISOString(),
      lessonCount: course.modules.reduce((total, mod) => total + mod.lessons.length, 0),
      ...enrollment, ...chat,
      historyPreserved: true,
    };
    // Fence concurrent edits; an extension must not be archived using a stale snapshot.
    if (!await repos.courses.update(courseId, {}, course.revision ?? 0)) {
      return "changed";
    }
    await repos.courseArchives.create(archive);
    await repos.orders.closePendingByCourse(courseId);
    await repos.adminEvents.create({
      id: newId("aud"), actorId: "system", actorEmail: "sistema",
      action: "update", entity: "course", entityId: String(courseId),
      previousState: safeCourseState(course),
      nextState: { archived: true, archiveId: courseId },
      reason: "Retiro automático por vencimiento.", createdAt: new Date(businessNow()).toISOString(),
    });
    return "archived";
  });
  if (result === "archived") publishCourseRemoved(courseId);
  return result;
}

/** Re-run from the first ID each pass; this also catches expiries while the API was down. */
export async function archiveDueCourses(): Promise<void> {
  const repos = getRepositories();
  let afterId = 0;
  while (true) {
    const ids = await repos.courses.listExpiredIds(afterId, 100);
    if (ids.length === 0) return;
    for (const id of ids) {
      try {
        const result = await archiveExpiredCourse(id);
        if (result === "archived") logger.info("course_archived", { courseId: id });
      } catch (error) {
        logger.error("course_archive_failed", {
          courseId: id, message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    afterId = ids[ids.length - 1];
  }
}
