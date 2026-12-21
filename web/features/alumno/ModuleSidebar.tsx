"use client";

import { useRouter } from "next/navigation";
import type { CourseModuleView, Lesson } from "../../types";
import { IconLock, TypeIcon } from "../../components/icons";
import { optimizedImage } from "../../lib/images";

type ModuleSidebarProps = {
  modules: CourseModuleView[];
  expandedModules: number[];
  selectedLesson: Lesson;
  onToggleModule: (id: number) => void;
  onSelectLesson: (lesson: Lesson) => void;
  courseTitle: string;
  courseId: number;
  courseImg: string;
  progress: number;
  statusLabel: string;
  expiresAt?: string;
  courses?: { id: number; title: string }[];
  onSelectCourse?: (id: number) => void;
};

export default function ModuleSidebar({
  modules,
  expandedModules,
  selectedLesson,
  onToggleModule,
  onSelectLesson,
  courseTitle,
  courseId,
  courseImg,
  progress,
  statusLabel,
  expiresAt,
  courses,
  onSelectCourse,
}: ModuleSidebarProps) {
  const router = useRouter();

  return (
    <aside className="h-full max-h-none w-full min-h-0 shrink-0 overflow-y-auto overscroll-contain lg:w-72" style={{ backgroundColor: "#FFFFFF", borderRight: "1px solid #E0E0E0" }}>
      <div className="p-4">
        <button
          onClick={() => router.push("/catalogo")}
          className="mb-2 flex min-h-11 items-center gap-1.5 text-xs font-medium underline underline-offset-2 transition-opacity hover:opacity-60"
          style={{ color: "#173B6C" }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5"><path d="M19 12H5M12 5l-7 7 7 7" /></svg>
          Ver catálogo
        </button>

        {courses && courses.length > 1 && onSelectCourse && (
          <div className="mb-4">
            <label htmlFor="student-course-select" className="text-[10px] font-bold tracking-widest uppercase mb-1 block" style={{ color: "#B58A43" }}>
              Mis cursos
            </label>
            <select
              id="student-course-select"
              value={courseId}
              onChange={(e) => onSelectCourse(Number(e.target.value))}
              className="min-h-11 w-full bg-white px-2 py-2 text-base outline-none sm:text-sm"
              style={{ border: "1px solid rgba(23,59,108,0.2)", borderRadius: 4, color: "#173B6C" }}
            >
              {courses.map((course) => (
                <option key={course.id} value={course.id}>{course.title}</option>
              ))}
            </select>
          </div>
        )}

        {/* Course thumbnail */}
        <div className="rounded p-3 mb-4" style={{ backgroundColor: "#F5F5F5", borderLeft: "4px solid #B58A43" }}>
          <div className="hidden h-24 w-full overflow-hidden rounded mb-2 lg:block" style={{ backgroundColor: "#D0D0D0" }}>
            {courseImg && (
              <img src={optimizedImage(courseImg, 320)} alt={courseTitle} className="w-full h-full object-cover" />
            )}
          </div>
          <p className="text-sm font-semibold" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>{courseTitle}</p>
          <div className="mt-2">
            <div className="w-full h-1.5 rounded-full" style={{ backgroundColor: "#E0E0E0" }}>
              <div className="h-1.5 rounded-full transition-all duration-500" style={{ width: `${progress}%`, backgroundColor: "#B58A43" }} />
            </div>
            <p className="text-xs mt-1" style={{ color: "#173B6C", opacity: 0.65 }}>{progress}% completado</p>
          </div>
          <span className="inline-block mt-2 px-2 py-0.5 text-[10px] font-bold tracking-widest" style={{ color: "#B58A43", backgroundColor: "#173B6C" }}>{statusLabel}</span>
          {expiresAt && Number.isFinite(Date.parse(expiresAt)) && <p className="mt-2 text-xs text-[#173B6C]/75">Acceso hasta: {new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" }).format(new Date(expiresAt))} (hora argentina)</p>}
        </div>

        {/* Module index */}
        <p className="text-[10px] font-bold tracking-widest uppercase mb-3 px-1" style={{ color: "#B58A43" }}>Índice del Curso</p>
        <div className="space-y-1">
          {modules.map((mod) => (
            <div key={mod.id}>
              <button
                type="button"
                onClick={() => mod.status !== "locked" && onToggleModule(mod.id)}
                disabled={mod.status === "locked"}
                aria-expanded={mod.status === "locked" ? undefined : expandedModules.includes(mod.id)}
                aria-controls={mod.status === "locked" ? undefined : `module-lessons-${mod.id}`}
                className="flex min-h-11 w-full items-center justify-between rounded px-2 py-2 text-left text-xs font-bold transition-colors"
                style={{ color: mod.status === "locked" ? "rgba(23,59,108,0.35)" : "#173B6C" }}
              >
                <span className="flex items-center gap-2">
                  {mod.status === "completed" && <span style={{ color: "#22c55e" }}>✓</span>}
                  {mod.status === "in_progress" && <span style={{ color: "#B58A43" }}>●</span>}
                  {mod.status === "locked" && <IconLock className="h-3.5 w-3.5 shrink-0 text-[#173B6C]/30" />}
                  <span className="leading-tight">{mod.title}</span>
                </span>
                {mod.status !== "locked" && (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={`w-3.5 h-3.5 transition-transform ${expandedModules.includes(mod.id) ? "rotate-180" : ""}`}><path d="M6 9l6 6 6-6" /></svg>
                )}
              </button>
              {mod.status === "locked" && (
                <p className="px-2 pb-2 text-[10px]" style={{ color: "rgba(23,59,108,0.45)" }}>Completa los módulos anteriores</p>
              )}
              {expandedModules.includes(mod.id) && <div id={`module-lessons-${mod.id}`}>
                {mod.lessons.map((lesson) => (
                <button
                  type="button"
                  key={lesson.id}
                  onClick={() => onSelectLesson(lesson)}
                  aria-current={selectedLesson.id === lesson.id ? "true" : undefined}
                  className="flex min-h-11 w-full items-center gap-2 rounded py-1.5 pl-6 pr-2 text-left text-xs transition-colors"
                  style={{
                    backgroundColor: lesson.highlight ? "#FFF9E6" : selectedLesson.id === lesson.id ? "rgba(181,138,67,0.1)" : "transparent",
                    color: "#173B6C",
                  }}
                >
                  {lesson.done
                    ? <span className="text-[10px]" style={{ color: "#22c55e" }}>✓</span>
                    : <span className="w-3 h-3 rounded-full border flex-shrink-0" style={{ borderColor: "rgba(23,59,108,0.3)" }} />}
                  <TypeIcon type={lesson.type} />
                  <span className="leading-tight">{lesson.id}: {lesson.title}</span>
                </button>
                ))}
              </div>}
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}
