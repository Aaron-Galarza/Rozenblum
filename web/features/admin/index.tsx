"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { AdminAlumnoDTO, AdminOverviewDTO, AdminProfesorDTO, ArchivedCourseDTO, CourseDTO, CourseDetailDTO, OrderDTO, OrderStatus } from "@rozenblum/shared";
import type { AdminSection } from "../../types";
import { NAV_ITEMS } from "./nav";
import { IconAdminNav, IconBell } from "../../components/icons";
import BrandLogo from "../../components/ui/BrandLogo";
import SimpleFooter from "../../components/layout/SimpleFooter";
import { ApiClientError, apiFetch, apiFetchWithMeta, clearSession, errorMessage } from "../../lib/api";
import { useSession } from "../../lib/use-session";
import { ErrorPanel, LoadingScreen } from "../../components/ui/AsyncState";
import DashboardSection from "./sections/DashboardSection";
import ProfesoresSection from "./sections/ProfesoresSection";
import AlumnosSection from "./sections/AlumnosSection";
import CursosSection from "./sections/CursosSection";
import PagosSection from "./sections/PagosSection";
import ConsultasSection from "./sections/ConsultasSection";
import ReportesSection from "./sections/ReportesSection";
import EquipoSection from "./sections/EquipoSection";
import AreasSection from "./sections/AreasSection";
import ConciliacionesSection from "./sections/ConciliacionesSection";

const ADMIN_READ_NOTIFICATIONS_KEY = "rozenblum.admin.read-enrollments";

export default function AdminView() {
  const router = useRouter();
  const { session, ready } = useSession("admin");
  const [section, setSection] = useState<AdminSection>("dashboard");
  const [tableTab, setTableTab] = useState<"ordenes" | "inscripciones">("ordenes");
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [readNotificationIds, setReadNotificationIds] = useState<string[]>([]);
  const notificationsRef = useRef<HTMLDivElement>(null);
  const [overview, setOverview] = useState<AdminOverviewDTO | null>(null);
  const [userTotals, setUserTotals] = useState({ alumnos: 0, profesores: 0 });
  const [ordersTotal, setOrdersTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const { data, meta } = await apiFetchWithMeta<AdminOverviewDTO>("/api/admin/overview", { auth: true });
      setOverview(data);
      setOrdersTotal(Number(meta.headers.get("x-total-orders") ?? data.orders.length));
      setUserTotals({
        alumnos: Number(meta.headers.get("x-total-students") ?? data.alumnos.length),
        profesores: Number(meta.headers.get("x-total-professors") ?? data.profesores.length),
      });
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    setLoading(true);
    void load().finally(() => setLoading(false));
  }, [ready, load]);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(ADMIN_READ_NOTIFICATIONS_KEY);
      const parsed: unknown = stored ? JSON.parse(stored) : [];
      if (Array.isArray(parsed)) setReadNotificationIds(parsed.filter((id): id is string => typeof id === "string"));
    } catch {
      setReadNotificationIds([]);
    }
  }, []);

  useEffect(() => {
    if (!notificationsOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !notificationsRef.current?.contains(event.target)) setNotificationsOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNotificationsOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [notificationsOpen]);

  const pageTitle = NAV_ITEMS.find((n) => n.key === section)?.label ?? "Dashboard";
  const notifications = overview?.dashboard.inscripciones.slice(0, Math.min(20, overview.dashboard.nuevasInscripciones)) ?? [];
  const unreadNotifications = notifications.filter((notification) => !readNotificationIds.includes(notification.id));
  const markNotificationsRead = (ids: string[]) => {
    setReadNotificationIds((current) => {
      const next = [...new Set([...current, ...ids])].slice(-500);
      try { window.localStorage.setItem(ADMIN_READ_NOTIFICATIONS_KEY, JSON.stringify(next)); } catch { /* Keep in-memory state if storage is unavailable. */ }
      return next;
    });
  };

  const openInscripciones = () => {
    setSection("dashboard");
    setTableTab("inscripciones");
    setNotificationsOpen(false);
  };

  const logout = () => {
    clearSession();
    router.push("/");
  };

  if (!ready) return <LoadingScreen label="Verificando sesión..." />;

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col overflow-hidden" style={{ backgroundColor: "#FAF8F5", fontFamily: "'Roboto', sans-serif" }}>
      {/* ── HEADER ── */}
        <header className="z-40 flex h-[64px] shrink-0 items-center justify-between gap-2 px-3 sm:h-[70px] sm:gap-3 sm:px-6" style={{ backgroundColor: "#FAF8F5", borderBottom: "2px solid #B58A43" }}>
        <button onClick={() => router.push("/")} className="flex items-center gap-3">
          <BrandLogo className="h-9 w-auto object-contain" />
        </button>
          <h1 className="min-w-0 flex-1 truncate px-1 text-center text-sm font-medium sm:flex-none sm:px-0 sm:text-lg" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>{pageTitle}</h1>
          <div className="flex shrink-0 items-center gap-1 sm:gap-4">
          <div ref={notificationsRef} className="relative">
            <button
              type="button"
              onClick={() => setNotificationsOpen((open) => !open)}
              aria-label={`Notificaciones${unreadNotifications.length ? `, ${unreadNotifications.length} sin leer` : ""}`}
              aria-expanded={notificationsOpen}
              aria-controls="admin-notifications-panel"
              className="relative flex h-11 w-11 items-center justify-center rounded-full text-[#173B6C] transition-colors hover:bg-[#173B6C]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#B58A43]"
            >
              <IconBell className="h-5 w-5" />
              {unreadNotifications.length > 0 && <span className="absolute right-0.5 top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#B58A43] px-1 text-[10px] font-bold text-[#FAF8F5]">{unreadNotifications.length > 99 ? "99+" : unreadNotifications.length}</span>}
            </button>
            {notificationsOpen && <section id="admin-notifications-panel" role="dialog" aria-label="Notificaciones de inscripciones" className="absolute right-0 top-12 z-[60] w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-[#173B6C]/10 bg-white shadow-2xl">
              <div className="flex items-center justify-between border-b border-[#173B6C]/10 px-4 py-3">
                <div>
                  <h2 className="text-sm font-semibold text-[#173B6C]">Notificaciones</h2>
                  <p className="text-xs text-[#64748b]">Inscripciones de los últimos 7 días</p>
                </div>
                <button type="button" onClick={() => setNotificationsOpen(false)} aria-label="Cerrar notificaciones" className="flex h-10 w-10 items-center justify-center rounded-full text-xl text-[#64748b] hover:bg-slate-100">×</button>
              </div>
              <div className="max-h-[min(60dvh,24rem)] overflow-y-auto overscroll-contain">
                {unreadNotifications.length === 0 ? <p className="px-4 py-8 text-center text-sm text-[#64748b]">No hay notificaciones nuevas.</p> : unreadNotifications.map((notification) => (
                  <button key={notification.id} type="button" onClick={() => { markNotificationsRead([notification.id]); openInscripciones(); }} className="flex min-h-16 w-full items-start gap-3 border-b border-[#173B6C]/5 px-4 py-3 text-left transition-colors hover:bg-[#FAF8F5] focus-visible:bg-[#FAF8F5] focus-visible:outline-none">
                    <span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[#B58A43]" />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-medium text-[#173B6C]">Nueva inscripción: {notification.alumno}</span>
                      <span className="mt-0.5 block break-words text-xs text-[#64748b]">{notification.curso} · {notification.fecha}</span>
                    </span>
                    <span className="mt-1 text-xs font-semibold text-[#9A7435]">Abrir</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-[#173B6C]/10 bg-[#FAF8F5] p-2">
                <button type="button" onClick={openInscripciones} className="min-h-10 rounded px-3 text-xs font-semibold text-[#173B6C] hover:bg-white">Ver inscripciones</button>
                <button type="button" disabled={unreadNotifications.length === 0} onClick={() => markNotificationsRead(notifications.map((notification) => notification.id))} className="min-h-10 rounded px-3 text-xs font-semibold text-[#72132C] hover:bg-white disabled:cursor-not-allowed disabled:opacity-40">Limpiar</button>
              </div>
            </section>}
          </div>
          <div className="relative">
            <button onClick={() => setShowUserMenu(!showUserMenu)} aria-label="Menú de usuario" aria-expanded={showUserMenu} className="flex min-h-11 items-center gap-2">
              <div className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold" style={{ backgroundColor: "#173B6C", color: "#B58A43" }}>{session?.user.initials ?? "AD"}</div>
              <span className="hidden sm:block text-xs" style={{ color: "#173B6C" }}>{session?.user.name ?? "Admin"}</span>
              <svg viewBox="0 0 24 24" fill="none" stroke="#173B6C" strokeWidth="2" className="w-4 h-4"><path d="M6 9l6 6 6-6" /></svg>
            </button>
            {showUserMenu && (
              <div className="absolute right-0 top-12 w-40 z-50 shadow-xl" style={{ backgroundColor: "#FAF8F5", border: "1px solid rgba(23,59,108,0.15)" }}>
                <button onClick={logout} className="block w-full text-left px-4 py-2.5 text-xs font-medium" style={{ color: "#B58A43" }}>Logout</button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        {/* ── SIDEBAR ── */}
        <aside className="w-full shrink-0 overflow-x-auto overscroll-x-contain lg:w-60 lg:overflow-x-hidden lg:overflow-y-auto" style={{ backgroundColor: "#173B6C" }}>
          <nav aria-label="Secciones de administración" className="flex w-max snap-x snap-mandatory py-1.5 lg:block lg:w-auto lg:snap-none lg:py-6">
            {NAV_ITEMS.filter(({ key }) => key !== "conciliaciones" || overview?.capabilities?.paymentReconciliations === true).map(({ key, label }) => (
              <button
                key={key}
                onClick={() => setSection(key)}
                aria-current={section === key ? "page" : undefined}
                className="flex min-h-11 w-auto shrink-0 snap-start items-center gap-2 whitespace-nowrap px-3 py-3 text-xs text-left transition-all duration-150 sm:px-4 lg:w-full lg:gap-3 lg:px-5 lg:py-3.5 lg:text-sm"
                style={{
                  color: section === key ? "#B58A43" : "rgba(250,248,245,0.65)",
                  backgroundColor: section === key ? "rgba(255,255,255,0.08)" : "transparent",
                  borderLeft: section === key ? "4px solid #B58A43" : "4px solid transparent",
                  fontFamily: "'Roboto', sans-serif",
                }}
              >
                <IconAdminNav name={key} className="h-4 w-4 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        </aside>

        {/* ── MAIN ── */}
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-6 lg:p-8">
          {loading ? (
            <LoadingScreen label="Cargando panel..." />
          ) : error && !overview ? (
            <ErrorPanel message={error} onRetry={() => { setLoading(true); void load().finally(() => setLoading(false)); }} />
          ) : overview ? (
            <>
              {error && (
                <div className="mb-5 px-4 py-2.5 text-xs rounded" style={{ backgroundColor: "#fee2e2", color: "#991b1b", border: "1px solid rgba(153,27,27,0.25)" }}>
                  {error}
                </div>
              )}
              {section === "dashboard" && (
                <DashboardSection
                  dashboard={overview.dashboard}
                  tableTab={tableTab}
                  onTableTabChange={setTableTab}
                />
              )}
              {section === "profesores" && (
                <ProfesoresSection
                  profesores={overview.profesores}
                  total={userTotals.profesores}
                  onLoadMore={async (offset) => {
                    const { data } = await apiFetchWithMeta<AdminProfesorDTO[]>(`/api/admin/users?role=profesor&limit=50&offset=${offset}`, { auth: true });
                    setOverview((current) => current ? { ...current, profesores: [...current.profesores, ...data] } : current);
                  }}
                  onCreate={async ({ name, email, password, img }) => {
                    await apiFetch("/api/admin/users", { method: "POST", auth: true, body: { role: "profesor", name, email, password, ...(img ? { img } : {}) } });
                    await load();
                  }}
                  onUpdate={async (id, patch) => {
                    await apiFetch(`/api/admin/users/${id}`, { method: "PATCH", auth: true, body: patch });
                    await load();
                  }}
                  onToggleStatus={async (profesor) => {
                    await apiFetch(`/api/admin/users/${profesor.id}`, { method: "PATCH", auth: true, body: { status: profesor.estado === "Activo" ? "Suspendido" : "Activo" } });
                    await load();
                  }}
                  onDelete={async (profesor) => {
                    await apiFetch(`/api/admin/users/${profesor.id}`, { method: "DELETE", auth: true });
                    await load();
                  }}
                />
              )}
              {section === "equipo" && <EquipoSection />}
              {section === "areas" && <AreasSection />}
              {section === "alumnos" && (
                <AlumnosSection
                  alumnos={overview.alumnos}
                  total={userTotals.alumnos}
                  onLoadMore={async (offset) => {
                    const { data } = await apiFetchWithMeta<AdminAlumnoDTO[]>(`/api/admin/users?role=alumno&limit=50&offset=${offset}`, { auth: true });
                    setOverview((current) => current ? { ...current, alumnos: [...current.alumnos, ...data] } : current);
                  }}
                  onUpdate={async (id, patch) => {
                    await apiFetch(`/api/admin/users/${id}`, { method: "PATCH", auth: true, body: patch });
                    await load();
                  }}
                  onToggleStatus={async (alumno) => {
                    await apiFetch(`/api/admin/users/${alumno.id}`, { method: "PATCH", auth: true, body: { status: alumno.estado === "Activo" ? "Suspendido" : "Activo" } });
                    await load();
                  }}
                  onDelete={async (alumno) => {
                    await apiFetch(`/api/admin/users/${alumno.id}`, { method: "DELETE", auth: true });
                    await load();
                  }}
                />
              )}
              {section === "cursos" && (
                <CursosSection
                  cursos={overview.cursos}
                  profesores={overview.profesores}
                  onDemandCourseCreationEnabled={overview.capabilities?.onDemandCourseCreation === true}
                  onDemandSalesEnabled={overview.capabilities?.onDemandSales === true}
                  onCreate={async ({ name, ...input }, idempotencyKey) => {
                    try {
                      await apiFetch("/api/admin/courses", {
                        method: "POST",
                        auth: true,
                        headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : undefined,
                        body: {
                          title: name,
                          ...input,
                          status: "draft",
                        },
                      });
                    } catch (error) {
                      const mayHaveCommitted = error instanceof ApiClientError &&
                        (error.status === 0 || error.status >= 500 || error.code === "INVALID_RESPONSE");
                      if (!idempotencyKey || !mayHaveCommitted) throw error;
                      try {
                        await apiFetch<CourseDTO>(`/api/admin/courses/by-request-id/${encodeURIComponent(idempotencyKey)}`, { auth: true });
                      } catch {
                        throw error;
                      }
                    }
                    await load();
                  }}
                  onToggleStatus={async (curso) => {
                    await apiFetch(`/api/admin/courses/${curso.id}`, {
                      method: "PATCH",
                      auth: true,
                      headers: { "if-match": String(curso.revision ?? 0) },
                      body: { status: curso.estado === "Publicado" ? "draft" : "published" },
                    });
                    await load();
                  }}
                  onLoadCourse={async (id) => (await apiFetch<CourseDetailDTO>(`/api/teacher/courses/${id}`, { auth: true })).course}
                  onUpdate={async (curso, patch) => {
                    await apiFetch<CourseDTO>(`/api/admin/courses/${curso.id}`, {
                      method: "PATCH",
                      auth: true,
                      headers: { "if-match": String(curso.revision ?? 0) },
                      body: patch,
                    });
                    await load();
                  }}
                  onDelete={async (curso) => {
                    await apiFetch(`/api/admin/courses/${curso.id}`, {
                      method: "DELETE",
                      auth: true,
                      headers: { "if-match": String(curso.revision ?? 0) },
                    });
                    await load();
                  }}
                  onLoadArchives={async (offset) => {
                    const { data, meta } = await apiFetchWithMeta<ArchivedCourseDTO[]>(
                      `/api/admin/courses/archived?limit=50&offset=${offset}`, { auth: true });
                    return { items: data, total: Number(meta.headers.get("x-total-count") ?? data.length) };
                  }}
                />
              )}
              {section === "pagos" && (
                <PagosSection
                  orders={overview.orders}
                  totalOrders={ordersTotal}
                  onLoadPage={async (offset) => {
                    const { data, meta } = await apiFetchWithMeta<OrderDTO[]>(`/api/admin/orders?limit=50&offset=${offset}`, { auth: true });
                    return { orders: data, total: Number(meta.headers.get("x-total-count") ?? data.length) };
                  }}
                  onStatusChange={async (id: string, estado: OrderStatus, motivo: string) => {
                    await apiFetch(`/api/admin/orders/${id}`, { method: "PATCH", auth: true, body: { estado, motivo } });
                    await load();
                  }}
                />
              )}
              {section === "conciliaciones" && overview.capabilities?.paymentReconciliations === true && <ConciliacionesSection />}
              {section === "consultas" && <ConsultasSection />}
              {section === "reportes" && <ReportesSection reportes={overview.reportes} />}
            </>
          ) : null}
        </main>
      </div>

      <SimpleFooter />
    </div>
  );
}
