import type { EnrollmentDTO } from "@rozenblum/shared";

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Keep the current object graph when a poll returns identical authorized data. */
export function reconcileEnrollments(previous: EnrollmentDTO[], incoming: EnrollmentDTO[]): EnrollmentDTO[] {
  if (sameValue(previous, incoming)) return previous;

  const previousById = new Map(previous.map((enrollment) => [enrollment.id, enrollment]));
  return incoming.map((enrollment) => {
    const oldEnrollment = previousById.get(enrollment.id);
    if (!oldEnrollment) return enrollment;
    const oldLessons = new Map(oldEnrollment.modules.flatMap((module) => module.lessons.map((lesson) => [lesson.id, lesson] as const)));
    return {
      ...enrollment,
      modules: enrollment.modules.map((module) => ({
        ...module,
        lessons: module.lessons.map((lesson) => {
          const oldLesson = oldLessons.get(lesson.id);
          if (!oldLesson?.document || !lesson.document || !sameValue(oldLesson.document, lesson.document)) return lesson;
          return { ...lesson, document: oldLesson.document };
        }),
      })),
    };
  });
}
