import { cache } from "react";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import type { CourseDTO, CourseDetailDTO, HomeContentDTO } from "@rozenblum/shared";

const api = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

// A sleeping Render instance can take longer to respond during static generation.
const timeout = process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD ? 55_000 : 4_500;

// Only public DTOs. Never forward a visitor's cookies or authorization headers.
async function read<T>(path: string): Promise<T | null | undefined> {
  try {
    const response = await fetch(new URL(path, api), {
      redirect: "error", next: { revalidate: 300 }, signal: AbortSignal.timeout(timeout),
    });
    if (response.status === 404) return null;
    if (!response.ok) return undefined;
    const payload = await response.json();
    return payload.data ?? undefined;
  } catch {
    return undefined;
  }
}

export const getHome = cache(() => read<HomeContentDTO>("/api/content/home"));
export const getCourses = cache(async () => {
  const list = await read<CourseDTO[]>("/api/courses");
  return list?.filter(course => course.status === "published" && course.slug);
});

export const getCourse = cache(async (slug: string) => {
  if (!slug || slug === "." || slug === "..") return null;
  const detail = await read<CourseDetailDTO>("/api/courses/" + encodeURIComponent(slug));
  if (detail && (detail.course.status !== "published" || detail.course.slug !== slug)) return null;
  return detail;
});

export async function getFeatured() {
  const latest = await read<CourseDetailDTO>("/api/courses/latest");
  return latest === undefined ? undefined : latest?.course ?? null;
}

export function indexableCourse(course: CourseDTO) {
  return course.status === "published" && course.slug !== "curso-de-prueba";
}
