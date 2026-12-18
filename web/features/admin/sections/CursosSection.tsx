"use client";

import * as React from "react";
import type { AdminCursoDTO, AdminProfesorDTO, ArchivedCourseDTO, CourseDTO } from "@rozenblum/shared";
import { useAdminAction } from "../../../lib/use-admin-action";
import Modal from "../../../components/ui/Modal";
import Toast from "../../../components/ui/Toast";
import ImagePicker from "../../../components/ui/ImagePicker";
import { courseFormInput, courseUpdatePayload, emptyCourseForm, type CourseFormInput } from "../course-form";

type CursoFormInput = ReturnType<typeof courseUpdatePayload>;

type CursosSectionProps = {
  cursos: AdminCursoDTO[];
  profesores: AdminProfesorDTO[];
  onCreate: (input: CourseFormInput, idempotencyKey?: string) => Promise<void>;
  onDemandCourseCreationEnabled: boolean;
  onDemandSalesEnabled: boolean;
  onLoadCourse: (id: number) => Promise<CourseDTO>;
  onUpdate: (curso: AdminCursoDTO, patch: CursoFormInput) => Promise<void>;
  onToggleStatus: (curso: AdminCursoDTO) => Promise<void>;
  onDelete: (curso: AdminCursoDTO) => Promise<void>;
  onLoadArchives: (offset: number) => Promise<{ items: ArchivedCourseDTO[]; total: number }>;
};

function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
type ModalState = { type: "ver" | "crear" | "editar"; item?: AdminCursoDTO } | null;

export default function CursosSection({ cursos, profesores, onDemandCourseCreationEnabled, onDemandSalesEnabled, onCreate, onLoadCourse, onUpdate, onToggleStatus, onDelete, onLoadArchives }: CursosSectionProps) {
  const [modal, setModal] = React.useState<ModalState>(null);
  const [form, setForm] = React.useState(emptyCourseForm);
  const { busy, toast, showToast, run } = useAdminAction();
  const [formError, setFormError] = React.useState("");
  /** Stable across retries of the same creation, so a lost response cannot duplicate the course. */
  const createKey = React.useRef("");
  const [showArchives, setShowArchives] = React.useState(false);
  const [archives, setArchives] = React.useState<ArchivedCourseDTO[]>([]);
  const [archiveTotal, setArchiveTotal] = React.useState(0);
  const [archiveBusy, setArchiveBusy] = React.useState(false);
  const [archiveError, setArchiveError] = React.useState("");

  const loadArchives = async (offset: number) => {
    setArchiveBusy(true);
    setArchiveError("");
    try {
      const page = await onLoadArchives(offset);
      setArchives((previous) => offset === 0 ? page.items : [...previous, ...page.items]);
      setArchiveTotal(page.total);
    } catch {
      setArchiveError("No pudimos cargar los cursos finalizados. Intentá nuevamente.");
    } finally {
      setArchiveBusy(false);
    }
  };


  const toggleEstado = (c: AdminCursoDTO) =>
    run(async () => {
      await onToggleStatus(c);
      showToast(c.estado === "Publicado" ? "Curso despublicado" : "✓ Curso publicado");
    });

  const saveCurso = () => {
    let input: CourseFormInput;
    try {
      if (modal?.type === "crear" && form.lifecycle === "on-demand" && !onDemandCourseCreationEnabled) throw new Error("La creación de cursos on-demand está deshabilitada.");
      input = courseFormInput(form, profesores.filter((p) => p.estado === "Activo").map((p) => p.email),
        new Date(Date.now() - 3 * 60 * 60_000).toISOString().slice(0, 10));
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Revisá los datos del curso.");
      return;
    }
    setFormError("");
    void run(async () => {
      if (modal?.type === "editar" && modal.item) {
        await onUpdate(modal.item, courseUpdatePayload(input));
      } else {
        await onCreate(input, createKey.current || newIdempotencyKey());
      }
      setModal(null);
      showToast(modal?.type === "editar" ? "✓ Curso actualizado" : "✓ Curso creado en borrador");
    });
  };

  const editCurso = (curso: AdminCursoDTO) => {
    void run(async () => {
      const full = await onLoadCourse(curso.id);
      setForm({
        name: full.title,
        professorEmail: full.professorId ?? "",
        description: full.description,
        price: String(full.priceCents / 100),
        duration: full.duration,
        level: full.level,
        expiresOn: full.expiresOn ?? "",
        lifecycle: full.lifecycle === "on-demand" ? "on-demand" : "legacy",
        accessDurationMonths: full.accessDurationMonths === undefined ? "" : String(full.accessDurationMonths),
        img: full.img,
      });
      setFormError("");
      setModal({ type: "editar", item: { ...curso, revision: full.revision ?? curso.revision } });
    });
  };

  return (
    <>
      <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-3xl font-light" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>Gestión de Cursos</h2>
        <button disabled={!profesores.some((p) => p.estado === "Activo")} title={profesores.some((p) => p.estado === "Activo") ? undefined : "Primero creá un profesor activo"} onClick={() => { createKey.current = newIdempotencyKey(); setForm(emptyCourseForm()); setFormError(""); setModal({ type: "crear" }); }} className="min-h-11 self-start px-5 py-2.5 text-xs font-bold tracking-widest transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50" style={{ backgroundColor: "#B58A43", color: "#173B6C" }}>
          + CREAR NUEVO CURSO
        </button>
      </div>
      {!onDemandSalesEnabled && cursos.some((course) => course.lifecycle === "on-demand" && course.estado === "Publicado") && <p className="mb-5 rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">Las nuevas compras y renovaciones están pausadas. Los cursos existentes y los derechos vigentes se conservan.</p>}

      <div className="mt-6">
        <button type="button" onClick={() => {
          setShowArchives((previous) => !previous);
          if (!showArchives && archives.length === 0) void loadArchives(0);
        }} className="text-xs font-semibold underline underline-offset-2" style={{ color: "#173B6C" }}>
          {showArchives ? "Ocultar historial" : "Ver cursos finalizados"}
        </button>
        {showArchives && (
          <div className="mt-4 overflow-x-auto rounded-lg" style={{ border: "1px solid rgba(23,59,108,0.1)" }}>
            {archiveError && <p role="alert" className="p-4 text-xs" style={{ color: "#72132C" }}>{archiveError}</p>}
            <table className="w-full min-w-[700px] text-xs">
              <thead style={{ backgroundColor: "#173B6C", color: "#FAF8F5" }}><tr>
                {["Curso", "Profesor", "Venció", "Alumnos", "Finalizaron", "Avance", "Mensajes"].map((label) =>
                  <th key={label} className="px-4 py-3 text-left font-medium">{label}</th>)}
              </tr></thead>
              <tbody>
                {archives.map((archive) => <tr key={archive.id} className="border-t" style={{ color: "#173B6C" }}>
                  <td className="px-4 py-3 font-medium">{archive.title}</td>
                  <td className="px-4 py-3">{archive.professor}</td>
                  <td className="px-4 py-3">{archive.expiresOn.split("-").reverse().join("/")}</td>
                  <td className="px-4 py-3">{archive.enrollments}</td>
                  <td className="px-4 py-3">{archive.completed}</td>
                  <td className="px-4 py-3">{archive.completion}%</td>
                  <td className="px-4 py-3">{archive.messages}</td>
                </tr>)}
                {!archiveBusy && archives.length === 0 && <tr><td colSpan={7} className="p-5 text-center">No hay cursos finalizados.</td></tr>}
              </tbody>
            </table>
            {archives.length < archiveTotal && <button disabled={archiveBusy} onClick={() => void loadArchives(archives.length)}
              className="w-full p-3 text-xs font-semibold disabled:opacity-50" style={{ color: "#173B6C" }}>
              {archiveBusy ? "Cargando..." : "Cargar más"}
            </button>}
          </div>
        )}
      </div>
      {!profesores.some((p) => p.estado === "Activo") && <p className="mb-5 text-xs" style={{ color: "#72132C" }}>Creá un profesor activo antes de crear un curso.</p>}
      <div className="space-y-3 md:hidden">
        {cursos.length === 0 && <p className="rounded-lg bg-white p-5 text-sm text-[#173B6C]/60">Todavía no hay cursos cargados</p>}
        {cursos.map((c) => <article key={c.id} className="rounded-lg border border-[#173B6C]/10 bg-white p-4 text-[#173B6C] shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-semibold">{c.name}</h3><p className="mt-1 text-xs text-[#173B6C]/70">{c.profesor} · {c.lifecycle === "on-demand" ? "On-demand" : "Tradicional"}</p></div>
            <button disabled={busy} onClick={() => void toggleEstado(c)} className="min-h-11 rounded px-3 text-xs font-bold disabled:opacity-40" style={c.estado === "Publicado" ? { backgroundColor: "#dcfce7", color: "#166534" } : { backgroundColor: "#fef3c7", color: "#92400e" }}>{c.estado === "Borrador" && c.lifecycle === "on-demand" ? "Oculto / borrador" : c.estado}</button></div>
          <p className="mt-3 text-xs">{c.lifecycle === "on-demand" ? `Acceso: ${c.accessDurationMonths ?? "—"} meses por alumno` : `Vence: ${c.expiresOn ? c.expiresOn.split("-").reverse().join("/") : "Sin fecha"}`}</p>
          <p className="mt-1 text-xs">{c.alumnos} alumnos · {c.completion}% completado</p>
          <div className="mt-2 flex flex-wrap gap-x-5"><button disabled={busy} onClick={() => editCurso(c)} className="min-h-11 text-xs underline disabled:opacity-40">Editar</button><button onClick={() => setModal({ type: "ver", item: c })} className="min-h-11 text-xs underline">Ver</button><button disabled={busy} onClick={() => { if (window.confirm(`¿Eliminar definitivamente el curso “${c.name}” y su contenido? Esta acción no se puede deshacer. Si tiene inscripciones u órdenes, se conservará para proteger el historial.`)) void run(async () => { await onDelete(c); showToast("Curso eliminado"); }); }} className="min-h-11 text-xs text-[#72132C] underline disabled:opacity-40">Eliminar</button></div>
        </article>)}
      </div>
      <div className="hidden overflow-x-auto rounded-lg shadow-sm md:block" style={{ border: "1px solid rgba(23,59,108,0.08)" }}>
        <table className="min-w-[720px] w-full text-xs">
          <thead><tr style={{ backgroundColor: "#173B6C" }}>
            {["Nombre", "Profesor", "Alumnos", "Completion %", "Acceso", "Estado", "Acciones"].map((h) => (
              <th key={h} className="px-4 py-3 text-left font-medium" style={{ color: "#FAF8F5" }}>{h}</th>
            ))}
          </tr></thead>
          <tbody>
            {cursos.length === 0 ? (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-xs" style={{ color: "rgba(23,59,108,0.4)" }}>Todavía no hay cursos cargados</td></tr>
            ) : cursos.map((c, i) => (
              <tr key={c.id} style={{ backgroundColor: i % 2 === 0 ? "#FFFFFF" : "#F5F5F5" }}>
                <td className="px-4 py-3 font-medium" style={{ color: "#173B6C" }}>{c.name}<span className="mt-1 block text-[10px] font-normal opacity-70">{c.lifecycle === "on-demand" ? "On-demand" : "Tradicional"}</span></td>
                <td className="px-4 py-3" style={{ color: "rgba(23,59,108,0.65)" }}>{c.profesor}</td>
                <td className="px-4 py-3" style={{ color: "#173B6C" }}>{c.alumnos}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <div className="w-16 h-1.5 rounded-full" style={{ backgroundColor: "#E0E0E0" }}>
                      <div className="h-1.5 rounded-full" style={{ width: `${c.completion}%`, backgroundColor: "#B58A43" }} />
                    </div>
                    <span style={{ color: "#173B6C" }}>{c.completion}%</span>
                  </div>
                </td>
                <td className="px-4 py-3" style={{ color: c.expiresOn ? "#173B6C" : "#72132C" }}>
                  {c.lifecycle === "on-demand" ? `${c.accessDurationMonths ?? "—"} meses por alumno` : c.expiresOn ? c.expiresOn.split("-").reverse().join("/") : "Sin fecha"}
                </td>
                <td className="px-4 py-3">
                  <button disabled={busy} onClick={() => void toggleEstado(c)} className="px-2 py-0.5 rounded text-[10px] font-bold transition-opacity hover:opacity-70 disabled:opacity-40" style={c.estado === "Publicado" ? { backgroundColor: "#dcfce7", color: "#166534" } : { backgroundColor: "#fef3c7", color: "#92400e" }}>
                    {c.estado === "Borrador" && c.lifecycle === "on-demand" ? "Oculto / borrador" : c.estado}
                  </button>
                </td>
                <td className="px-4 py-3">
                  <div className="flex gap-2">
                    <button disabled={busy} onClick={() => editCurso(c)} className="text-xs underline underline-offset-1 hover:opacity-50 transition-opacity disabled:opacity-40" style={{ color: "#173B6C" }}>Editar</button>
                    <button onClick={() => setModal({ type: "ver", item: c })} className="text-xs underline underline-offset-1 hover:opacity-50 transition-opacity" style={{ color: "#173B6C" }}>Ver</button>
                    <button disabled={busy} onClick={() => { if (window.confirm(`¿Eliminar definitivamente el curso “${c.name}” y su contenido? Esta acción no se puede deshacer. Si tiene inscripciones u órdenes, se conservará para proteger el historial.`)) void run(async () => { await onDelete(c); showToast("Curso eliminado"); }); }} className="text-xs underline underline-offset-1 hover:opacity-50 transition-opacity disabled:opacity-40" style={{ color: "#72132C" }}>Eliminar</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {modal?.type === "ver" && modal.item && (
        <Modal title={modal.item.name} onClose={() => setModal(null)}>
          <div className="space-y-2 mb-5">
            {[["Profesor", modal.item.profesor], ["Alumnos", String(modal.item.alumnos)], ["Completion", `${modal.item.completion}%`], ["Modalidad", modal.item.lifecycle === "on-demand" ? "On-demand" : "Tradicional"], [modal.item.lifecycle === "on-demand" ? "Acceso por alumno" : "Vencimiento", modal.item.lifecycle === "on-demand" ? `${modal.item.accessDurationMonths ?? "—"} meses` : modal.item.expiresOn ?? "Sin fecha"], ["Estado", modal.item.estado]].map(([k, v]) => (
              <div key={k} className="flex justify-between py-2" style={{ borderBottom: "1px solid rgba(23,59,108,0.06)" }}>
                <span className="text-xs" style={{ color: "rgba(23,59,108,0.55)" }}>{k}</span>
                <span className="text-xs font-semibold" style={{ color: "#173B6C" }}>{v}</span>
              </div>
            ))}
          </div>
          <button onClick={() => setModal(null)} className="w-full py-2.5 text-xs font-bold tracking-widest hover:brightness-110 transition-all" style={{ backgroundColor: "#B58A43", color: "#173B6C" }}>CERRAR</button>
        </Modal>
      )}

      {(modal?.type === "crear" || modal?.type === "editar") && (
        <Modal title={modal.type === "crear" ? "Crear Nuevo Curso" : "Editar Curso"} onClose={() => setModal(null)}>
          <div className="space-y-4 mb-5">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="course-lifecycle" className="text-xs font-medium tracking-wide uppercase" style={{ color: "rgba(23,59,108,0.6)" }}>Modalidad</label>
              <select id="course-lifecycle" value={form.lifecycle} disabled={modal.type === "editar"} onChange={(event) => setForm((previous) => ({ ...previous, lifecycle: event.target.value === "on-demand" ? "on-demand" : "legacy" }))} className="min-h-11 border px-3 py-2.5 text-sm disabled:opacity-70" style={{ color: "#173B6C", backgroundColor: "#FAF8F5" }}>
                <option value="legacy">Curso tradicional</option>
                {(onDemandCourseCreationEnabled || form.lifecycle === "on-demand") && <option value="on-demand">Curso on-demand</option>}
              </select>
              <p className="text-[11px]" style={{ color: "rgba(23,59,108,0.65)" }}>{modal.type === "editar" ? "No se admite convertir la modalidad de un curso existente." : !onDemandCourseCreationEnabled ? "La creación on-demand está deshabilitada; los cursos existentes siguen administrables." : "La modalidad no se puede cambiar después de crear el curso."}</p>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="course-profesor" className="text-xs font-medium tracking-wide uppercase" style={{ color: "rgba(23,59,108,0.6)" }}>Profesor asignado *</label>
              <select id="course-profesor" required value={form.professorEmail} onChange={(e) => setForm((prev) => ({ ...prev, professorEmail: e.target.value }))} className="px-3 py-2.5 text-sm border" style={{ color: "#173B6C", backgroundColor: "#FAF8F5" }}>
                <option value="">Seleccioná un profesor</option>
                {profesores.filter((p) => p.estado === "Activo" || p.email === form.professorEmail).map((p) => <option key={p.id} value={p.email}>{p.name} ({p.email})</option>)}
              </select>
            </div>
            {[["Nombre del curso", "name", "text"], ["Descripción", "description", "text"], ["Precio en ARS", "price", "number"], ["Duración", "duration", "text"], ["Nivel", "level", "text"]].map(([label, key, type]) => (
              <div key={key} className="flex flex-col gap-1.5">
                <label htmlFor={`course-${key}`} className="text-xs font-medium tracking-wide uppercase" style={{ color: "rgba(23,59,108,0.6)" }}>{label}</label>
                <input
                  id={`course-${key}`}
                  autoFocus={key === "name"}
                  type={type}
                  min={key === "price" ? 0 : undefined}
                  step={key === "price" ? "0.01" : undefined}
                  value={form[key as keyof typeof form]}
                  onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                  className="px-3 py-2.5 text-sm outline-none"
                  style={{ border: "1px solid rgba(23,59,108,0.2)", borderRadius: 4, color: "#173B6C", backgroundColor: "#FAF8F5" }}
                  onFocus={(e) => (e.currentTarget.style.borderColor = "#B58A43")}
                  onBlur={(e) => (e.currentTarget.style.borderColor = "rgba(23,59,108,0.2)")}
                />
              </div>
            ))}
            {form.lifecycle === "on-demand" ? <div className="flex flex-col gap-1.5">
              <label htmlFor="course-access-months" className="text-xs font-medium tracking-wide uppercase" style={{ color: "rgba(23,59,108,0.6)" }}>Duración de acceso por alumno (meses) *</label>
              <input id="course-access-months" type="number" min={1} max={120} step={1} required value={form.accessDurationMonths} onChange={(event) => setForm((previous) => ({ ...previous, accessDurationMonths: event.target.value }))} className="min-h-11 rounded border px-3 py-2.5 text-sm" style={{ color: "#173B6C", backgroundColor: "#FAF8F5" }} />
              <p className="text-[11px]" style={{ color: "rgba(23,59,108,0.65)" }}>El plazo comienza cuando se confirma la compra del alumno. {modal.type === "editar" && "Los alumnos que ya pagaron conservan la duración contratada; el cambio afecta futuras compras."}</p>
            </div> : <div className="flex flex-col gap-1.5">
              <label htmlFor="course-expires-on" className="text-xs font-medium tracking-wide uppercase" style={{ color: "rgba(23,59,108,0.6)" }}>Último día disponible *</label>
              <input id="course-expires-on" type="date" required value={form.expiresOn}
                min={new Date(Date.now() - 3 * 60 * 60_000 + 86_400_000).toISOString().slice(0, 10)}
                onChange={(event) => setForm((previous) => ({ ...previous, expiresOn: event.target.value }))}
                className="px-3 py-2.5 text-sm outline-none"
                style={{ border: "1px solid rgba(23,59,108,0.2)", borderRadius: 4, color: "#173B6C", backgroundColor: "#FAF8F5" }} />
              <p className="text-[11px]" style={{ color: "rgba(23,59,108,0.55)" }}>Al terminar ese día se retirará el curso y el acceso de sus alumnos.</p>
            </div>}
            <ImagePicker category="courses" label="Imagen del curso" value={form.img} onChange={(img) => setForm((previous) => ({ ...previous, img }))} />
            {formError && <p role="alert" className="text-xs" style={{ color: "#991b1b" }}>{formError}</p>}
            <p className="text-[11px] leading-relaxed" style={{ color: "rgba(23,59,108,0.5)" }}>
              {modal.type === "crear" ? "Se crea como borrador. Agregá lecciones antes de publicarlo." : "Los cambios se aplicarán al curso existente."}
            </p>
          </div>
          <div className="flex gap-2">
            <button disabled={busy} onClick={saveCurso} className="flex-1 py-2.5 text-xs font-bold tracking-widest hover:brightness-110 transition-all disabled:opacity-50" style={{ backgroundColor: "#B58A43", color: "#173B6C" }}>{busy ? "GUARDANDO..." : modal.type === "crear" ? "CREAR" : "GUARDAR"}</button>
            <button onClick={() => setModal(null)} className="flex-1 py-2.5 text-xs font-medium border hover:opacity-70 transition-opacity" style={{ color: "#173B6C", borderColor: "#173B6C" }}>CANCELAR</button>
          </div>
        </Modal>
      )}

      {toast && <Toast message={toast.text} error={toast.error} />}
    </>
  );
}
