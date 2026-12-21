"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { EnrollmentDTO } from "@rozenblum/shared";
import type { CourseModuleView, Lesson } from "../../types";
import ClassroomHeader from "../../components/layout/ClassroomHeader";
import SimpleFooter from "../../components/layout/SimpleFooter";
import ModuleSidebar from "./ModuleSidebar";
import LessonViewer from "./LessonViewer";
import ChatSidebar from "./ChatSidebar";
import { ApiClientError, apiFetch, errorMessage, getSession } from "../../lib/api";
import { useSession } from "../../lib/use-session";
import { EmptyState, ErrorPanel, LoadingScreen } from "../../components/ui/AsyncState";
import Toast from "../../components/ui/Toast";
import { useToast } from "../../lib/use-toast";
import { useLiveChat } from "../../lib/use-live-chat";
import { IconGraduation } from "../../components/icons";
import { studentAccessView } from "./access-view";
import { reconcileEnrollments } from "./enrollment-reconciliation";
import { enrollmentBelongsToSession, toggleExpandedModule } from "../../lib/student-ui-state";

export default function AlumnoView() {
  const { session, ready } = useSession("alumno");
  const [enrollments, setEnrollments] = useState<EnrollmentDTO[]>([]);
  const [enrollmentSessionToken, setEnrollmentSessionToken] = useState("");
  const [selectedEnrollmentId, setSelectedEnrollmentId] = useState<string>("");
  const [selectedLessonId, setSelectedLessonId] = useState<string>("");
  const [mobilePanel, setMobilePanel] = useState<"program" | "lesson" | "chat">("lesson");
  const [chatMinimized, setChatMinimized] = useState(false);
  const [readMessageIds, setReadMessageIds] = useState<string[]>([]);
  const [expandedModules, setExpandedModules] = useState<number[]>([]);
  const [chatMsg, setChatMsg] = useState("");
  const [loading, setLoading] = useState(true);
  const [showCourses, setShowCourses] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [progressError, setProgressError] = useState("");
  const [syncRequired, setSyncRequired] = useState(false);
  const [now, setNow] = useState(0);
  const savingRef = useRef(false);
  const sessionTokenRef = useRef("");
  const { toast, showToast } = useToast(2600);

  const enrollment = useMemo(
    () => enrollments.find((item) => item.id === selectedEnrollmentId) ?? null,
    [enrollments, selectedEnrollmentId],
  );
  const expiry = enrollment?.expiresAt ? Date.parse(enrollment.expiresAt) : NaN;
  const accessExpired = Number.isFinite(expiry) && now > 0 && expiry <= now;
  useEffect(() => {
    const updateClock = () => setNow(Date.now());
    updateClock();
    const timer = window.setInterval(updateClock, 10_000);
    window.addEventListener("focus", updateClock);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", updateClock); };
  }, []);
  const chatPath = !loading && !showCourses && enrollment && !accessExpired && enrollment.status !== "Pendiente" && enrollment.status !== "Revocado" && (!enrollment.individualAccess || enrollment.individualAccess.state === "active")
    ? `/api/student/enrollments/${encodeURIComponent(enrollment.id)}/messages`
    : null;
  const { messages, loading: chatLoading, sending: chatSending, error: chatError, connectionState: chatConnectionState,
    sendMessage: postChatMessage, retry: retryChat } = useLiveChat(chatPath);
  const messageReadStorageKey = `rozenblum.student.read-messages.${session?.user.email ?? "guest"}.${enrollment?.id ?? "none"}`;

  useEffect(() => {
    try {
      const parsed: unknown = JSON.parse(window.localStorage.getItem(messageReadStorageKey) ?? "[]");
      setReadMessageIds(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
    } catch {
      setReadMessageIds([]);
    }
  }, [messageReadStorageKey]);

  const incomingMessages = chatPath ? messages.filter((message) => message.from === "prof") : [];
  const unreadMessages = incomingMessages.filter((message) => !readMessageIds.includes(message.id));
  const markMessagesRead = (ids: string[]) => {
    setReadMessageIds((current) => {
      const next = [...new Set([...current, ...ids])].slice(-500);
      try { window.localStorage.setItem(messageReadStorageKey, JSON.stringify(next)); } catch { /* Keep in-memory state if storage is unavailable. */ }
      return next;
    });
  };
  const openStudentMessages = (ids: string[] = []) => {
    markMessagesRead(ids);
    setMobilePanel("chat");
    setChatMinimized(false);
  };

  const modules: CourseModuleView[] = useMemo(
    () =>
      (enrollment?.modules ?? []).map((mod) => ({
        id: mod.id,
        title: mod.title,
        status: mod.status,
        lessons: mod.lessons.map((lesson) => ({
          id: lesson.id,
          title: lesson.title,
          type: lesson.type,
          done: lesson.done,
          highlight: lesson.highlight,
          content: lesson.content,
          document: lesson.document,
        })),
      })),
    [enrollment],
  );

  const availableLessons: Lesson[] = modules
    .filter((mod) => mod.status !== "locked")
    .flatMap((mod) => mod.lessons);

  const selectedLesson = availableLessons.find((lesson) => lesson.id === selectedLessonId) ?? availableLessons[0] ?? null;

  const loadSequence = useRef(0);
  const load = useCallback(async ({ preserveView = false }: { preserveView?: boolean } = {}) => {
    const requestSessionToken = getSession()?.token ?? "";
    if (!requestSessionToken) return;
    const sequence = ++loadSequence.current;
    if (!preserveView) {
      setLoading(true);
      setError("");
    }
    try {
      const data = await apiFetch<EnrollmentDTO[]>("/api/student/enrollments", { auth: true, cache: "no-store" });
      if (sequence !== loadSequence.current || getSession()?.token !== requestSessionToken) return;
      setEnrollments((current) => reconcileEnrollments(current, data));
      sessionTokenRef.current = requestSessionToken;
      setEnrollmentSessionToken(requestSessionToken);
      const first = data[0];
      if (first) {
        setSelectedEnrollmentId((current) => current || first.id);
        setExpandedModules((current) => current.length ? current : first.modules.filter((m) => m.status !== "locked").slice(0, 2).map((m) => m.id));
      }
    } catch (err) {
      if (sequence !== loadSequence.current) return;
      if (!preserveView || (err instanceof ApiClientError && (err.status === 403 || err.status === 404))) {
        setEnrollments([]);
        sessionTokenRef.current = requestSessionToken;
        setEnrollmentSessionToken(requestSessionToken);
        setError(errorMessage(err));
      }
    } finally {
      if (sequence === loadSequence.current && !preserveView) setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!Number.isFinite(expiry) || expiry <= Date.now()) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(expiry - Date.now() + 1, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [expiry]);

  useEffect(() => {
    const activeToken = session?.token;
    if (!ready || !activeToken) {
      loadSequence.current += 1;
      sessionTokenRef.current = "";
      setEnrollments([]);
      setEnrollmentSessionToken("");
      setSelectedEnrollmentId("");
      setSelectedLessonId("");
      setExpandedModules([]);
      setLoading(true);
      setError("");
      return;
    }
    if (sessionTokenRef.current && sessionTokenRef.current !== activeToken) {
      sessionTokenRef.current = "";
      setEnrollments([]);
      setEnrollmentSessionToken("");
      setSelectedEnrollmentId("");
      setSelectedLessonId("");
      setExpandedModules([]);
      setShowCourses(true);
    }
    void load();
  }, [ready, session?.token, load]);

  useEffect(() => {
    if (!ready) return;
    const revalidate = () => { if (document.visibilityState === "visible") void load({ preserveView: true }); };
    const pageShow = (event: PageTransitionEvent) => { if (event.persisted) revalidate(); };
    const pageHide = () => { loadSequence.current += 1; };
    window.addEventListener("focus", revalidate);
    window.addEventListener("pageshow", pageShow);
    window.addEventListener("pagehide", pageHide);
    document.addEventListener("visibilitychange", revalidate);
    const timer = window.setInterval(revalidate, 60_000);
    return () => { window.removeEventListener("focus", revalidate); window.removeEventListener("pageshow", pageShow); window.removeEventListener("pagehide", pageHide); document.removeEventListener("visibilitychange", revalidate); window.clearInterval(timer); };
  }, [ready, load]);

  useEffect(() => {
    if (ready && accessExpired && enrollment?.individualAccess?.state === "active") void load({ preserveView: true });
  }, [accessExpired, enrollment?.individualAccess?.state, ready, load]);

  useEffect(() => {
    if (!enrollment) return;
    const firstAvailable = enrollment.modules
      .filter((mod) => mod.status !== "locked")
      .flatMap((mod) => mod.lessons)[0];
    setSelectedLessonId((current) =>
      enrollment.modules.some((mod) => mod.status !== "locked" && mod.lessons.some((lesson) => lesson.id === current))
        ? current
        : firstAvailable?.id ?? "",
    );

  }, [enrollment]);

  const toggleModule = (id: number) =>
    setExpandedModules((prev) => toggleExpandedModule(prev, id));

  const selectLesson = (lesson: Lesson) => {
    setSelectedLessonId(lesson.id);
    setMobilePanel("lesson");
  };

  const currentIdx = selectedLesson
    ? availableLessons.findIndex((lesson) => lesson.id === selectedLesson.id)
    : -1;
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < availableLessons.length - 1;

  const goNext = () => { if (hasNext) setSelectedLessonId(availableLessons[currentIdx + 1].id); };
  const goPrev = () => { if (hasPrev) setSelectedLessonId(availableLessons[currentIdx - 1].id); };

  const refreshEnrollment = async (id: string) => {
    const current = await apiFetch<EnrollmentDTO>(`/api/student/enrollments/${encodeURIComponent(id)}`, { auth: true, cache: "no-store" });
    setEnrollments((prev) => reconcileEnrollments(prev, prev.map((item) => item.id === id ? { ...current, individualAccess: item.individualAccess } : item)));
    return current;
  };

  const syncProgress = async () => {
    if (!enrollment || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await refreshEnrollment(enrollment.id);
      setProgressError("");
      setSyncRequired(false);
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) void load();
      setProgressError(`No se pudo actualizar el estado desde el servidor. ${errorMessage(err)}`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleComplete = async () => {
    if (!enrollment || !selectedLesson || savingRef.current || syncRequired || accessExpired) return;
    savingRef.current = true;
    setSaving(true);
    setProgressError("");
    const completed = !selectedLesson.done;
    try {
      const updated = await apiFetch<EnrollmentDTO>(
        `/api/student/enrollments/${enrollment.id}/progress`,
        {
          method: "PATCH",
          auth: true,
          body: { lessonId: selectedLesson.id, completed },
        },
      );
      setEnrollments((prev) => reconcileEnrollments(prev, prev.map((item) => (item.id === updated.id ? { ...updated, individualAccess: item.individualAccess } : item))));
      const moduleId = updated.modules.find((mod) =>
        mod.lessons.some((lesson) => lesson.id === selectedLesson.id),
      )?.id;
      if (moduleId !== undefined) {
        setExpandedModules((prev) => (prev.includes(moduleId) ? prev : [...prev, moduleId]));
      }
      showToast(
        !completed ? `Lección desmarcada · ${updated.progress}% del curso` : updated.progress >= 100
          ? "Curso completado"
          : `✓ Lección completada · ${updated.progress}% del curso`,
      );
    } catch (err) {
      try {
        await refreshEnrollment(enrollment.id);
        setSyncRequired(false);
        setProgressError(`No se pudo confirmar el cambio. Se actualizó el estado desde el servidor. ${errorMessage(err)}`);
      } catch {
        setSyncRequired(true);
        void load();
        setProgressError(`No se pudo confirmar el cambio ni actualizar el estado. Comprobá la conexión y volvé a intentar. ${errorMessage(err)}`);
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const sendMessage = async () => {
    if (!enrollment || !chatMsg.trim() || chatSending) return;
    const text = chatMsg.trim();
    try {
      if (await postChatMessage(text)) setChatMsg((current) => current.trim() === text ? "" : current);
    } catch (err) {
      showToast(errorMessage(err), true);
    }
  };

  if (!ready || !session) return <LoadingScreen label="Verificando sesión..." />;
  if (!enrollmentBelongsToSession(enrollmentSessionToken, session.token)) return <LoadingScreen label="Cargando tu aula..." />;

  return (
    <div className="flex h-dvh flex-col overflow-hidden" style={{ backgroundColor: "#FAF8F5", fontFamily: "'Roboto', sans-serif" }}>
      <ClassroomHeader
        breadcrumb={
          !loading && !showCourses && !accessExpired && enrollment && selectedLesson && enrollment.status !== "Revocado" && enrollment.status !== "Pendiente" && (!enrollment.individualAccess || enrollment.individualAccess.state === "active") ? (
            <>
              Mis Cursos <span style={{ color: "#B58A43" }}>›</span> {enrollment.courseTitle} <span style={{ color: "#B58A43" }}>›</span> <span style={{ color: "#173B6C" }}>Lección {selectedLesson.id}</span>
            </>
          ) : (
            <>Mis Cursos</>
          )
        }
        notificationCount={unreadMessages.length}
        notificationsLabel="Mensajes del profesor"
        notificationPanel={
          <>
            <div className="flex items-center justify-between border-b border-[#173B6C]/10 px-4 py-3">
              <div><h2 className="text-sm font-semibold text-[#173B6C]">Mensajes del profesor</h2><p className="text-xs text-[#64748b]">Novedades de este curso</p></div>
              <button type="button" onClick={() => openStudentMessages(unreadMessages.map((message) => message.id))} className="min-h-10 rounded px-2 text-xs font-semibold text-[#173B6C] hover:bg-[#FAF8F5]">Abrir chat</button>
            </div>
            <div className="max-h-[min(55dvh,22rem)] overflow-y-auto overscroll-contain">
              {unreadMessages.length === 0 ? <p className="px-4 py-7 text-center text-sm text-[#64748b]">No hay mensajes nuevos.</p> : unreadMessages.slice(-8).reverse().map((message) => (
                <button key={message.id} type="button" onClick={() => openStudentMessages([message.id])} className="block min-h-14 w-full border-b border-[#173B6C]/5 px-4 py-3 text-left hover:bg-[#FAF8F5]">
                  <span className="block break-words text-sm font-medium text-[#173B6C]">{message.text}</span>
                  <span className="mt-1 block text-xs text-[#64748b]">{message.authorName} · {message.time}</span>
                </button>
              ))}
            </div>
            <div className="flex justify-between border-t border-[#173B6C]/10 bg-[#FAF8F5] p-2">
              <button type="button" onClick={() => openStudentMessages(unreadMessages.map((message) => message.id))} className="min-h-10 rounded px-3 text-xs font-semibold text-[#173B6C] hover:bg-white">Ver mensajes</button>
              <button type="button" disabled={!unreadMessages.length} onClick={() => markMessagesRead(incomingMessages.map((message) => message.id))} className="min-h-10 rounded px-3 text-xs font-semibold text-[#72132C] hover:bg-white disabled:opacity-40">Limpiar</button>
            </div>
          </>
        }
        userInitials={session?.user.initials ?? ""}
        userName={`Alumno: ${session?.user.name ?? ""}`}
      />

      {loading ? (
        <LoadingScreen label="Cargando tu aula..." />
      ) : error ? (
        <ErrorPanel message={error} onRetry={() => void load()} />
      ) : showCourses ? (
        <main className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="mx-auto max-w-5xl"><h1 className="text-3xl text-[#173B6C]" style={{ fontFamily: "'Cormorant Garamond', serif" }}>Mis cursos</h1>
            <p className="mt-1 text-sm text-[#173B6C]/70">Consultá tu progreso y el estado de acceso a cada curso.</p>
            {enrollments.length === 0 ? <EmptyState title="No hay cursos disponibles" message="Si esperabas ver una inscripción, consultá su estado o contactá al Estudio." /> :
              <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{enrollments.map((item) => {
                const access = item.individualAccess;
                const { state, label, canOpen, canRenew } = studentAccessView(item, now);
                const formatDate = (value: string) => new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" }).format(new Date(value));
                return <article key={item.id} className="flex flex-col rounded-lg border border-[#173B6C]/10 bg-white p-4 text-[#173B6C] shadow-sm">
                  <h2 className="text-lg font-semibold">{item.courseTitle}</h2><p className="mt-2 text-sm font-semibold">{label}</p>
                  {access?.activatedAt && <p className="mt-2 text-xs">Activado: {formatDate(access.activatedAt)} (hora argentina)</p>}
                  {access?.expiresAt && <p className="mt-1 text-xs">Vencimiento del acceso: {formatDate(access.expiresAt)} (hora argentina)</p>}
                  <p className="mt-2 text-sm">Progreso: {item.progress}%</p>
                  {state === "expired" && <p className="mt-2 text-xs">Venció el acceso a este curso; tu progreso se conserva.</p>}
                  {state === "review" && <p className="mt-2 text-xs">Tu pago o acceso requiere revisión. Contactá al Estudio.</p>}
                  {access?.paymentReview && state === "active" && <p className="mt-2 text-xs">Un pago requiere revisión y no concedió acceso adicional. Contactá al Estudio.</p>}
                  {state === "pending" && <p className="mt-2 text-xs">Esperá la confirmación del pago; el acceso no se activa al regresar del proveedor.</p>}
                  <div className="mt-auto pt-4">{canOpen ? <button onClick={() => { setSelectedEnrollmentId(item.id); setSelectedLessonId(""); setShowCourses(false); }} className="min-h-11 w-full rounded bg-[#173B6C] px-4 text-sm font-semibold text-white">Continuar estudiando</button> :
                    canRenew && <Link href={`/cursos/${encodeURIComponent(item.courseSlug)}?renovar=1`} className="flex min-h-11 items-center justify-center rounded bg-[#B58A43] px-4 text-sm font-semibold text-[#173B6C]">Renovar acceso</Link>}</div>
                </article>;
              })}</div>}
          </div>
        </main>
      ) : enrollment && (accessExpired || enrollment.status === "Pendiente" || enrollment.status === "Revocado" || (enrollment.individualAccess && enrollment.individualAccess.state !== "active")) ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {enrollments.length > 1 && <label className="mx-auto block max-w-md text-sm font-medium text-[#173B6C]">Mis cursos
            <select aria-label="Mis cursos" value={enrollment.id} onChange={(event) => { setSelectedEnrollmentId(event.target.value); setSelectedLessonId(""); }} className="mt-2 min-h-11 w-full rounded border border-[#d5dbe4] bg-white px-3 text-base">
              {enrollments.map((item) => <option key={item.id} value={item.id}>{item.courseTitle}</option>)}
            </select>
          </label>}
          <EmptyState
            title={accessExpired ? "La fecha de acceso registrada ya pasó" : enrollment.status === "Revocado" ? "Tu acceso no está disponible" : "Tu inscripción está pendiente"}
            message={accessExpired ? "La fecha de vencimiento informada por el servidor ya pasó. Contactá al Estudio para consultar tu situación." : enrollment.status === "Revocado"
              ? "El acceso puede haber vencido o haber sido revocado. Contactá al Estudio para consultar tu situación."
              : "Cuando se valide el pago, vas a poder acceder a las lecciones y conversar con el profesor."}
          />
          {enrollment.expiresAt && Number.isFinite(Date.parse(enrollment.expiresAt)) && <p className="text-center text-sm text-[#173B6C]">Fecha de vencimiento registrada: {new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" }).format(new Date(enrollment.expiresAt))} (hora argentina)</p>}
          <button onClick={() => setShowCourses(true)} className="mx-auto mt-4 block min-h-11 rounded bg-[#173B6C] px-5 text-sm font-semibold text-white">Volver a mis cursos</button>
          {enrollment.individualAccess?.canRenew && <Link href={`/cursos/${encodeURIComponent(enrollment.courseSlug)}?renovar=1`} className="mx-auto mt-3 flex min-h-11 max-w-xs items-center justify-center rounded bg-[#B58A43] px-4 text-sm font-semibold text-[#173B6C]">Renovar acceso</Link>}
        </div>
      ) : !enrollment || !selectedLesson ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {enrollment && enrollments.length > 1 && <label className="mx-auto block max-w-md text-sm font-medium text-[#173B6C]">Mis cursos
            <select aria-label="Mis cursos" value={enrollment.id} onChange={(event) => { setSelectedEnrollmentId(event.target.value); setSelectedLessonId(""); }} className="mt-2 min-h-11 w-full rounded border border-[#d5dbe4] bg-white px-3 text-base">
              {enrollments.map((item) => <option key={item.id} value={item.id}>{item.courseTitle}</option>)}
            </select>
          </label>}
          <EmptyState
            title={enrollment ? "No hay lecciones disponibles" : "No hay cursos disponibles"}
            message={enrollment ? "Este curso todavía no tiene lecciones accesibles. Contactá al Estudio si necesitás ayuda." : "Si esperabas ver una inscripción, consultá su estado o contactá al Estudio."}
          />
          <button onClick={() => setShowCourses(true)} className="mx-auto mt-4 block min-h-11 rounded bg-[#173B6C] px-5 text-sm font-semibold text-white">Volver a mis cursos</button>
        </div>
      ) : (
        <>
          <div className="flex shrink-0 flex-wrap items-center justify-between border-b border-[#e5ded2] bg-white px-4 text-[#173B6C]"><button onClick={() => setShowCourses(true)} className="min-h-11 text-left text-xs font-semibold">← Mis cursos</button>{enrollment.individualAccess?.expiresAt && <p className="py-2 text-xs">Acceso hasta {new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" }).format(new Date(enrollment.individualAccess.expiresAt))} (hora argentina)</p>}</div>
          <nav aria-label="Vistas del aula" className="flex shrink-0 gap-1 border-b border-[#e5ded2] bg-white p-2 lg:hidden">
            {([
              ["program", "Programa"],
              ["lesson", "Lección"],
              ["chat", "Mensajes"],
            ] as const).map(([panel, label]) => (
              <button
                key={panel}
                type="button"
                aria-pressed={mobilePanel === panel}
                onClick={() => setMobilePanel(panel)}
                className={`relative min-h-11 flex-1 rounded px-2 text-xs font-semibold transition-colors ${mobilePanel === panel ? "bg-[#173B6C] text-white" : "text-[#173B6C] hover:bg-[#f5f1e9]"}`}
              >
                {label}
                {panel === "chat" && unreadMessages.length > 0 && <span className="ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#B58A43] px-1 text-[10px] text-[#173B6C]">{unreadMessages.length > 99 ? "99+" : unreadMessages.length}</span>}
              </button>
            ))}
          </nav>

          <div className="flex min-h-0 flex-1 overflow-hidden lg:flex-row">
            <div className={`${mobilePanel === "program" ? "flex" : "hidden"} min-h-0 w-full shrink-0 flex-col lg:flex lg:w-72`}>
              <ModuleSidebar
                modules={modules}
                expandedModules={expandedModules}
                selectedLesson={selectedLesson}
                onToggleModule={toggleModule}
                onSelectLesson={selectLesson}
                courseTitle={enrollment.courseTitle}
                courseId={enrollment.courseId}
                courseImg={enrollment.courseImg}
                progress={enrollment.progress}
                statusLabel={enrollment.status === "Completado" ? "COMPLETADO" : "EN CURSO"}
                expiresAt={enrollment.expiresAt}
                courses={enrollments.map((item) => ({ id: item.courseId, title: item.courseTitle }))}
                onSelectCourse={(courseId) => {
                  const next = enrollments.find((item) => item.courseId === courseId);
                  if (next) {
                    setSelectedEnrollmentId(next.id);
                    setSelectedLessonId("");
                    setMobilePanel("lesson");
                  }
                }}
              />
            </div>

            <div className={`${mobilePanel === "lesson" ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 lg:flex`}>
              <LessonViewer
                selectedLesson={selectedLesson}
                courseTitle={enrollment.courseTitle}
                professor={enrollment.courseProfessor}
                progress={enrollment.progress}
                completed={selectedLesson.done}
                saving={saving}
                syncRequired={syncRequired}
                progressError={progressError}
                onRetrySync={() => void syncProgress()}
                onToggleCompleted={() => void handleComplete()}
                onPrevLesson={goPrev}
                onNextLesson={goNext}
                hasPrev={hasPrev}
                hasNext={hasNext}
              />
            </div>

            <div className={`${mobilePanel === "chat" ? "flex" : "hidden"} min-h-0 w-full shrink-0 flex-col lg:flex ${chatMinimized ? "lg:w-16" : "lg:w-80"}`}>
              <ChatSidebar
                conversationKey={chatPath}
                messages={messages}
                loading={chatLoading}
                sending={chatSending}
                error={chatError}
                connectionState={chatConnectionState}
                minimized={chatMinimized}
                onToggleMinimized={() => setChatMinimized((minimized) => !minimized)}
                onRetry={retryChat}
                chatMsg={chatMsg}
                onChatMsgChange={setChatMsg}
                onSend={() => void sendMessage()}
              />
            </div>
          </div>

          {enrollment.progress >= 100 && (
            <p className="flex items-center justify-center gap-2 px-6 py-2 text-xs text-center" style={{ color: "#173B6C", backgroundColor: "#F5EBD8" }}>
              <IconGraduation className="h-4 w-4 shrink-0" />
              Curso completado.
            </p>
          )}
        </>
      )}

      {toast && <Toast message={toast.text} error={toast.error} />}

      <SimpleFooter />
    </div>
  );
}
