"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CourseDTO,
  ModuleDTO,
  TeacherDashboardDTO,
  TeacherNotificationDTO,
  TeacherStudentDTO,
} from "@rozenblum/shared";
import type { EditableModule, ProfesorCourse, ProfesorTab, SortDir } from "../../types";
import ClassroomHeader from "../../components/layout/ClassroomHeader";
import { IconBell, IconMail } from "../../components/icons";
import SimpleFooter from "../../components/layout/SimpleFooter";
import ProfesorDashboard from "./ProfesorDashboard";
import CourseEditor from "./CourseEditor";
import { apiFetch, apiFetchWithMeta, errorMessage, type ApiResponseMeta } from "../../lib/api";
import { useSession } from "../../lib/use-session";
import { EmptyState, ErrorPanel, LoadingScreen } from "../../components/ui/AsyncState";
import { moveIdInOrder } from "../../lib/editor-operations";
import { useTeacherNotifications } from "../../lib/use-teacher-notifications";

type Structure = { course: CourseDTO; modules: ModuleDTO[] };

function revisionFrom(meta: ApiResponseMeta, dto?: { revision?: number }): number | undefined {
  if (typeof dto?.revision === "number") return dto.revision;
  const raw = meta.headers.get("x-course-revision") ?? meta.headers.get("etag");
  const parsed = Number(String(raw ?? "").replace(/"/g, ""));
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function toEditableModules(modules: ModuleDTO[]): EditableModule[] {
  return modules.map((mod) => ({
    id: mod.id,
    title: mod.title,
    lessons: mod.lessons.map((lesson) => ({
      id: lesson.id,
      title: lesson.title,
      type: lesson.type,
      content: lesson.content,
        document: lesson.document,
    })),
  }));
}

export default function ProfesorView() {
  const { session, ready } = useSession("profesor");
  const [tab, setTab] = useState<ProfesorTab>("dashboard");
  const [dashboard, setDashboard] = useState<TeacherDashboardDTO | null>(null);
  const [readNotificationIds, setReadNotificationIds] = useState<string[]>([]);
  const [liveNotifications, setLiveNotifications] = useState<TeacherNotificationDTO[]>([]);
  const [chatEnrollmentToOpen, setChatEnrollmentToOpen] = useState<string | null>(null);
  const [selectedCourseId, setSelectedCourseId] = useState<number | null>(null);
  const [structure, setStructure] = useState<Structure | null>(null);
  const [students, setStudents] = useState<TeacherStudentDTO[]>([]);
  const [expandedModules, setExpandedModules] = useState<number[]>([]);
  const [sortCol, setSortCol] = useState("name");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [loading, setLoading] = useState(true);
  const [courseLoading, setCourseLoading] = useState(false);
  const [error, setError] = useState("");
  const [courseError, setCourseError] = useState("");
  /** Latest known revision per course, used for each authoring mutation. */
  const revisionByCourseRef = useRef(new Map<number, number>());
  const activeCourseIdRef = useRef<number | null>(null);
  const notificationStorageKey = `rozenblum.teacher.read-notifications.${session?.user.email ?? "guest"}`;

  useEffect(() => {
    try {
      const parsed: unknown = JSON.parse(window.localStorage.getItem(notificationStorageKey) ?? "[]");
      setReadNotificationIds(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
    } catch {
      setReadNotificationIds([]);
    }
  }, [notificationStorageKey]);

  const loadDashboard = async () => {
    setLoading(true);
    setError("");
    try {
      const dashboardData = await apiFetch<TeacherDashboardDTO>("/api/teacher/dashboard", { auth: true });
      setDashboard(dashboardData);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (ready) void loadDashboard();
  }, [ready]);

  const openCourse = async (courseId: number) => {
    activeCourseIdRef.current = courseId;
    setSelectedCourseId(courseId);
    setTab("course");
    setCourseLoading(true);
    setCourseError("");
    try {
      const [structureData, studentData] = await Promise.all([
        apiFetch<Structure>(`/api/teacher/courses/${courseId}`, { auth: true }),
        apiFetch<TeacherStudentDTO[]>(`/api/teacher/courses/${courseId}/students`, { auth: true }),
      ]);
      if (activeCourseIdRef.current !== courseId) return;
      revisionByCourseRef.current.set(courseId, structureData.course.revision ?? 0);
      setStructure(structureData);
      setStudents(studentData);
      setExpandedModules(structureData.modules.slice(0, 1).map((mod) => mod.id));
    } catch (err) {
      if (activeCourseIdRef.current !== courseId) return;
      setCourseError(errorMessage(err));
    } finally {
      if (activeCourseIdRef.current === courseId) setCourseLoading(false);
    }
  };

  const toggleModule = (id: number) =>
    setExpandedModules((prev) => (prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]));

  const handleSort = (col: string) => {
    if (sortCol === col) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortCol(col); setSortDir("asc"); }
  };

  const sortedStudents = useMemo(() => {
    const key = sortCol === "progress" || sortCol === "% progreso" ? "progress" : sortCol === "mensajes" ? "msgs" : sortCol === "email" ? "email" : "name";
    return [...students].sort((a, b) => {
      const av = a[key as keyof TeacherStudentDTO];
      const bv = b[key as keyof TeacherStudentDTO];
      if (av < bv) return sortDir === "asc" ? -1 : 1;
      if (av > bv) return sortDir === "asc" ? 1 : -1;
      return 0;
    });
  }, [students, sortCol, sortDir]);

  const teacherCourses: ProfesorCourse[] = (dashboard?.courses ?? []).map((course) => ({
    id: course.id,
    title: course.title,
    students: course.students,
    completion: course.completion,
    img: course.img,
  }));

  const notificationById = new Map<string, TeacherNotificationDTO>();
  for (const notification of [...liveNotifications, ...(dashboard?.notifications ?? [])]) {
    if (!notificationById.has(notification.id)) notificationById.set(notification.id, notification);
  }
  const notifications = [...notificationById.values()];
  const unreadNotifications = notifications.filter((notification) => !readNotificationIds.includes(notification.id));
  const markNotificationsRead = (ids: string[]) => {
    setReadNotificationIds((current) => {
      const next = [...new Set([...current, ...ids])].slice(-500);
      try { window.localStorage.setItem(notificationStorageKey, JSON.stringify(next)); } catch { /* Keep in-memory state if storage is unavailable. */ }
      return next;
    });
  };

  const receiveNotification = (notification: TeacherNotificationDTO) => {
    setLiveNotifications((current) => current.some((item) => item.id === notification.id)
      ? current : [notification, ...current].slice(0, 50));
  };
  useTeacherNotifications(receiveNotification, () => { void loadDashboard(); });
  const openTeacherNotification = (notification: TeacherNotificationDTO) => {
    markNotificationsRead([notification.id]);
    if (notification.enrollmentId) setChatEnrollmentToOpen(notification.enrollmentId);
    void openCourse(notification.courseId);
  };

  const setModules = (modules: ModuleDTO[]) =>
    setStructure((prev) => (prev && prev.course.id === selectedCourseId ? { ...prev, modules } : prev));

  const moduleApi = async (
    path: string,
    method: string,
    body?: unknown,
    idempotencyKey?: string,
  ) => {
    if (selectedCourseId === null) throw new Error("Seleccioná un curso antes de editarlo.");
    const courseId = selectedCourseId;
    const { data, meta } = await apiFetchWithMeta<ModuleDTO[]>(
      `/api/teacher/courses/${courseId}${path}`,
      {
        method,
        auth: true,
        body,
        headers: {
          "if-match": String(revisionByCourseRef.current.get(courseId) ?? structure?.course.revision ?? 0),
          ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        },
      },
    );
    const revision = revisionFrom(meta);
    if (revision !== undefined) revisionByCourseRef.current.set(courseId, revision);
    return data;
  };

  if (!ready) return <LoadingScreen label="Verificando sesión..." />;

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col overflow-hidden" style={{ backgroundColor: "#FAF8F5", fontFamily: "'Roboto', sans-serif" }}>
      <ClassroomHeader
        breadcrumb={
          <>
            Mis Cursos <span style={{ color: "#B58A43" }}>›</span>{" "}
            <span style={{ color: "#173B6C" }}>{structure?.course.title ?? "Dashboard"}</span>
          </>
        }
        notificationCount={0}
        notificationsLabel="Notificaciones del profesor"
        notificationPanel={
          <>
            <div className="flex items-center justify-between border-b border-[#173B6C]/10 px-4 py-3">
              <div><h2 className="text-sm font-semibold text-[#173B6C]">Notificaciones</h2><p className="text-xs text-[#64748b]">Inscripciones y mensajes de tus cursos</p></div>
              <button type="button" onClick={() => markNotificationsRead(unreadNotifications.map((notification) => notification.id))} disabled={!unreadNotifications.length} className="min-h-10 rounded px-2 text-xs font-semibold text-[#72132C] hover:bg-[#FAF8F5] disabled:opacity-40">Limpiar</button>
            </div>
            <div className="max-h-[min(55dvh,22rem)] overflow-y-auto overscroll-contain">
              {unreadNotifications.length === 0 ? <p className="px-4 py-7 text-center text-sm text-[#64748b]">No hay notificaciones nuevas.</p> : unreadNotifications.map((notification) => (
                <button key={notification.id} type="button" onClick={() => openTeacherNotification(notification)} className="flex min-h-16 w-full items-start gap-3 border-b border-[#173B6C]/5 px-4 py-3 text-left hover:bg-[#FAF8F5]">
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-[#B58A43]">{notification.icon === "message" ? <IconMail className="h-4 w-4" /> : <IconBell className="h-4 w-4" />}</span>
                  <span className="min-w-0 flex-1"><span className="block break-words text-sm font-medium text-[#173B6C]">{notification.text}</span>{notification.courseTitle && <span className="mt-1 block text-xs text-[#64748b]">{notification.courseTitle}</span>}{notification.preview && <span className="mt-1 block break-words text-xs text-[#475569]">{notification.preview}</span>}<span className="mt-1 block text-xs text-[#64748b]">{notification.time} · {notification.preview ? "Abrir conversación" : "Abrir curso"}</span></span>
                </button>
              ))}
            </div>
          </>
        }
        userInitials={session?.user.initials ?? ""}
        userName={`Profesor: ${session?.user.name ?? ""}`}
      />

      {/* ── BODY ── */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        {/* ── SIDEBAR ── */}
        <aside className="w-full shrink-0 overflow-x-auto border-b border-[#e5ded2] lg:w-72 lg:overflow-x-hidden lg:overflow-y-auto lg:border-b-0" style={{ backgroundColor: "#FFFFFF", borderRight: "1px solid #E0E0E0" }}>
          <nav aria-label="Cursos del profesor" className="flex w-max snap-x snap-mandatory items-center gap-2 p-2 lg:block lg:w-auto lg:snap-none lg:p-5">
            <p className="mb-4 hidden text-[10px] font-bold uppercase tracking-widest lg:block" style={{ color: "#B58A43" }}>Mis Cursos</p>
            <button onClick={() => setTab("dashboard")} aria-current={tab === "dashboard" ? "page" : undefined} className="order-first min-h-14 w-28 shrink-0 snap-start rounded-lg px-3 py-2.5 text-xs font-semibold tracking-wide transition-all hover:brightness-110 lg:order-last lg:mt-6 lg:min-h-11 lg:w-full lg:rounded-none" style={{ backgroundColor: "#B58A43", color: "#FAF8F5", outline: tab === "dashboard" ? "2px solid #173B6C" : undefined, outlineOffset: tab === "dashboard" ? "2px" : undefined }}>
              DASHBOARD
            </button>
            <div className="contents lg:block lg:space-y-3">
              {teacherCourses.map((course) => (
                <button
                  key={course.id}
                  onClick={() => void openCourse(course.id)}
                  aria-current={tab === "course" && selectedCourseId === course.id ? "page" : undefined}
                  className="min-h-14 w-52 shrink-0 snap-start rounded-lg border p-3 text-left transition-colors hover:opacity-80 lg:min-h-11 lg:w-full lg:rounded lg:border-0"
                  style={{
                    backgroundColor: tab === "course" && selectedCourseId === course.id ? "rgba(181,138,67,0.08)" : "transparent",
                    borderLeft: tab === "course" && selectedCourseId === course.id ? "4px solid #B58A43" : "4px solid transparent",
                    borderColor: tab === "course" && selectedCourseId === course.id ? "rgba(181,138,67,0.5)" : "rgba(23,59,108,0.1)",
                  }}
                >
                  <p className="truncate text-sm font-semibold" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>{course.title}</p>
                  <p className="mt-0.5 text-[11px] lg:text-xs" style={{ color: "rgba(23,59,108,0.55)" }}>{course.students} alumnos · {course.completion}% completado</p>
                </button>
              ))}
            </div>
          </nav>
        </aside>

        {/* ── MAIN ── */}
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-6 lg:p-8">
          {loading ? (
            <LoadingScreen label="Cargando panel..." />
          ) : error ? (
            <ErrorPanel message={error} onRetry={() => void loadDashboard()} />
          ) : tab === "dashboard" ? (
            <ProfesorDashboard
              courses={teacherCourses}
              stats={{
                activeStudents: dashboard?.activeStudents ?? 0,
                averageProgress: dashboard?.averageProgress ?? 0,
                newEnrollments: dashboard?.newEnrollments ?? 0,
              }}
              onOpenCourse={(courseId) => void openCourse(courseId)}
            />
          ) : courseLoading ? (
            <LoadingScreen label="Cargando curso..." />
          ) : courseError ? (
            <ErrorPanel message={courseError} onRetry={() => selectedCourseId && void openCourse(selectedCourseId)} />
          ) : structure && selectedCourseId ? (
            <CourseEditor
              courseId={selectedCourseId}
              courseTitle={structure.course.title}
              courseDescription={structure.course.description}
              courseImage={structure.course.img}
              published={structure.course.status === "published"}
              modules={toEditableModules(structure.modules)}
              students={sortedStudents}
              initialChatEnrollmentId={chatEnrollmentToOpen}
              onInitialChatOpened={() => setChatEnrollmentToOpen(null)}
              expandedModules={expandedModules}
              sortCol={sortCol}
              sortDir={sortDir}
              onToggleModule={toggleModule}
              onSort={handleSort}
              onTogglePublish={async () => {
                const courseId = selectedCourseId;
                if (courseId === null) throw new Error("Seleccioná un curso antes de editarlo.");
                const nextStatus = structure.course.status === "published" ? "draft" : "published";
                const { data: updated, meta } = await apiFetchWithMeta<CourseDTO>(
                  `/api/teacher/courses/${courseId}`,
                  {
                    method: "PATCH",
                    auth: true,
                    body: { status: nextStatus },
                    headers: { "if-match": String(revisionByCourseRef.current.get(courseId) ?? structure.course.revision ?? 0) },
                  },
                );
                const revision = revisionFrom(meta, updated);
                if (revision !== undefined) revisionByCourseRef.current.set(courseId, revision);
                setStructure((prev) => prev?.course.id === courseId ? { ...prev, course: updated } : prev);
              }}
              onUpdateCourse={async (patch) => {
                const courseId = selectedCourseId;
                if (courseId === null) throw new Error("Seleccioná un curso antes de editarlo.");
                const { data: updated, meta } = await apiFetchWithMeta<CourseDTO>(
                  `/api/teacher/courses/${courseId}`,
                  {
                    method: "PATCH",
                    auth: true,
                    body: patch,
                    headers: { "if-match": String(revisionByCourseRef.current.get(courseId) ?? structure.course.revision ?? 0) },
                  },
                );
                const revision = revisionFrom(meta, updated);
                if (revision !== undefined) revisionByCourseRef.current.set(courseId, revision);
                setStructure((prev) => prev?.course.id === courseId ? { ...prev, course: updated } : prev);
                await loadDashboard();
              }}
              onAddModule={async (title, idempotencyKey) =>
                setModules(await moduleApi("/modules", "POST", { title }, idempotencyKey))
              }
              onRenameModule={async (id, title) => setModules(await moduleApi(`/modules/${id}`, "PATCH", { title }))}
              onDeleteModule={async (id) => setModules(await moduleApi(`/modules/${id}`, "DELETE"))}
              onMoveModule={async (id, dir) => {
                const ids = structure.modules.map((mod) => mod.id);
                const orderedIds = moveIdInOrder(ids, id, dir);
                if (!orderedIds) return;
                setModules(await moduleApi("/modules/reorder", "PUT", { ids: orderedIds }));
              }}
              onAddLesson={async (moduleId, payload, idempotencyKey) =>
                setModules(
                  await moduleApi(
                    `/modules/${moduleId}/lessons`,
                    "POST",
                    payload,
                    idempotencyKey,
                  ),
                )
              }
              onUpdateLesson={async (moduleId, lessonId, payload) =>
                setModules(
                  await moduleApi(`/modules/${moduleId}/lessons/${encodeURIComponent(lessonId)}`, "PATCH", payload),
                )
              }
              onDeleteLesson={async (moduleId, lessonId) =>
                setModules(
                  await moduleApi(`/modules/${moduleId}/lessons/${encodeURIComponent(lessonId)}`, "DELETE"),
                )
              }
              onMoveLesson={async (moduleId, lessonId, dir) => {
                const mod = structure.modules.find((item) => item.id === moduleId);
                if (!mod) return;
                const ids = mod.lessons.map((lesson) => lesson.id);
                const orderedIds = moveIdInOrder(ids, lessonId, dir);
                if (!orderedIds) return;
                setModules(
                  await moduleApi(`/modules/${moduleId}/lessons/reorder`, "PUT", { ids: orderedIds }),
                );
              }}
            />
          ) : (
            <EmptyState
              title="Seleccioná un curso"
              message="Elegí uno de tus cursos en la barra lateral para editar su estructura y ver a los alumnos."
            />
          )}
        </main>

        {/* ── NOTIFICATIONS PANEL ── */}
        <aside className="hidden w-72 shrink-0 overflow-y-auto xl:block" style={{ backgroundColor: "#FFFFFF", borderLeft: "2px solid #B58A43" }}>
          <div className="px-5 py-4" style={{ borderBottom: "1px solid rgba(23,59,108,0.08)" }}>
            <h4 className="text-lg font-semibold" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>Notificaciones</h4>
          </div>
          <div className="divide-y" style={{ borderColor: "rgba(23,59,108,0.06)" }}>
            {unreadNotifications.length === 0 && (
              <p className="px-5 py-4 text-xs" style={{ color: "rgba(23,59,108,0.5)" }}>Sin novedades por ahora.</p>
            )}
            {unreadNotifications.map((n) => (
              <button type="button" key={n.id} onClick={() => openTeacherNotification(n)} className="flex w-full items-start gap-3 px-5 py-4 text-left transition-colors hover:bg-[#FAF8F5]" style={{ backgroundColor: "transparent" }}>
                <span className="mt-0.5 shrink-0 text-[#B58A43]" aria-hidden="true">{n.icon === "message" ? <IconMail className="h-4 w-4" /> : <IconBell className="h-4 w-4" />}</span>
                <span className="min-w-0 flex-1">
                  <p className="text-xs leading-relaxed" style={{ color: "#173B6C" }}>{n.text}</p>
                  {n.courseTitle && <p className="mt-1 text-[10px]" style={{ color: "rgba(23,59,108,0.55)" }}>{n.courseTitle}</p>}
                  {n.preview && <p className="mt-1 line-clamp-2 break-words text-[11px]" style={{ color: "#475569" }}>{n.preview}</p>}
                  <p className="text-[10px] mt-1" style={{ color: "rgba(23,59,108,0.45)" }}>{n.time}</p>
                </span>
              </button>
            ))}
          </div>
          <button type="button" disabled={!unreadNotifications.length} onClick={() => markNotificationsRead(unreadNotifications.map((notification) => notification.id))} className="min-h-11 w-full border-t px-5 text-left text-xs font-semibold text-[#72132C] hover:bg-[#FAF8F5] disabled:opacity-40" style={{ borderColor: "rgba(23,59,108,0.08)" }}>Limpiar notificaciones</button>
        </aside>
      </div>

      <SimpleFooter />
    </div>
  );
}
