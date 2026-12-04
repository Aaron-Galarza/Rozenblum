"use client";

import { useEffect, useState } from "react";
import type { PracticeAreaDTO, PracticeAreaIcon, PracticeAreaInputDTO } from "@rozenblum/shared";
import { IconBriefcase, IconBuilding, IconDoc, IconFamily, IconShield } from "../../../components/icons";
import Toast from "../../../components/ui/Toast";
import { apiFetch, errorMessage } from "../../../lib/api";
import { useAdminAction } from "../../../lib/use-admin-action";

const ICONS: { key: PracticeAreaIcon; name: string; icon: React.ReactNode }[] = [
  { key: "briefcase", name: "Maletín", icon: <IconBriefcase /> },
  { key: "family", name: "Familia", icon: <IconFamily /> },
  { key: "shield", name: "Escudo", icon: <IconShield /> },
  { key: "doc", name: "Documento", icon: <IconDoc /> },
  { key: "building", name: "Edificio", icon: <IconBuilding /> },
];
const inputClass = "min-h-11 w-full min-w-0 rounded border border-[#d5dbe4] bg-white px-3 py-2 text-base text-[#173B6C] outline-none focus:border-[#B58A43] sm:text-sm";
const empty: PracticeAreaInputDTO = { title: "", desc: "", icon: "briefcase", order: 0, visible: true, casos: [] };

export default function AreasSection() {
  const [areas, setAreas] = useState<PracticeAreaDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<PracticeAreaInputDTO>(empty);
  const [caseDraft, setCaseDraft] = useState<{ id?: string; q: string; a: string } | null>(null);
  const { busy, toast, showToast, run } = useAdminAction();

  const load = async () => {
    setError("");
    try { setAreas(await apiFetch<PracticeAreaDTO[]>("/api/admin/practice-areas", { auth: true })); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const startCreate = () => { setEditingId(""); setForm({ ...empty, order: areas.length }); setCaseDraft(null); };
  const startEdit = (area: PracticeAreaDTO) => {
    const { id, createdAt: _created, updatedAt: _updated, ...input } = area;
    setEditingId(id); setForm({ ...input, casos: input.casos.map((item) => ({ ...item })) }); setCaseDraft(null);
  };
  const save = () => {
    if (form.title.trim().length < 3 || form.desc.trim().length < 3) { showToast("Completá nombre y descripción del área.", true); return; }
    if (caseDraft) { showToast("Guardá o descartá el caso que estás editando antes de guardar el área.", true); return; }
    void run(async () => {
      if (editingId) await apiFetch(`/api/admin/practice-areas/${editingId}`, { method: "PATCH", auth: true, body: form });
      else await apiFetch("/api/admin/practice-areas", { method: "POST", auth: true, body: form });
      setEditingId(null); await load(); showToast("Área y casos guardados correctamente.");
    });
  };
  const toggle = (area: PracticeAreaDTO) => void run(async () => {
    const { id, createdAt: _created, updatedAt: _updated, ...input } = area;
    await apiFetch(`/api/admin/practice-areas/${id}`, { method: "PATCH", auth: true, body: { ...input, visible: !area.visible } });
    await load(); showToast(area.visible ? "Área ocultada de la landing." : "Área publicada.");
  });
  const remove = (area: PracticeAreaDTO) => {
    if (!window.confirm(`¿Eliminar el área “${area.title}” y sus casos comunes?`)) return;
    void run(async () => { await apiFetch(`/api/admin/practice-areas/${area.id}`, { method: "DELETE", auth: true }); await load(); showToast("Área eliminada."); });
  };
  const move = (index: number, offset: -1 | 1) => {
    const other = index + offset;
    if (other < 0 || other >= areas.length) return;
    const next = [...areas]; [next[index], next[other]] = [next[other]!, next[index]!];
    void run(async () => {
      for (const [order, area] of next.entries()) {
        const { id, createdAt: _created, updatedAt: _updated, ...input } = area;
        await apiFetch(`/api/admin/practice-areas/${id}`, { method: "PATCH", auth: true, body: { ...input, order } });
      }
      await load(); showToast("Orden actualizado.");
    });
  };
  const saveCase = () => {
    if (!caseDraft || caseDraft.q.trim().length < 3 || caseDraft.a.trim().length < 3) { showToast("La pregunta y explicación deben tener al menos 3 caracteres.", true); return; }
    const existing = caseDraft.id ? form.casos.findIndex((item) => item.id === caseDraft.id) : -1;
    const item: PracticeAreaInputDTO["casos"][number] = { ...caseDraft, id: caseDraft.id ?? crypto.randomUUID(), q: caseDraft.q.trim(), a: caseDraft.a.trim(), order: existing < 0 ? form.casos.length : form.casos[existing]!.order };
    const casos = [...form.casos];
    if (existing < 0) casos.push(item); else casos[existing] = item;
    setForm({ ...form, casos: casos.map((entry, order) => ({ ...entry, order })) }); setCaseDraft(null);
  };
  const removeCase = (item: PracticeAreaInputDTO["casos"][number]) => {
    if (!window.confirm("¿Eliminar este caso común?")) return;
    setForm({ ...form, casos: form.casos.filter((entry) => entry.id !== item.id).map((entry, order) => ({ ...entry, order })) });
  };
  const moveCase = (index: number, offset: -1 | 1) => {
    const other = index + offset;
    if (other < 0 || other >= form.casos.length) return;
    const casos = [...form.casos]; [casos[index], casos[other]] = [casos[other]!, casos[index]!];
    setForm({ ...form, casos: casos.map((item, order) => ({ ...item, order })) });
  };

  return <section className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-3xl font-light text-[#173B6C]" style={{ fontFamily: "'Cormorant Garamond', serif" }}>Áreas de Práctica</h2><p className="mt-1 text-sm text-[#5b6780]">Administrá tarjetas públicas y casos comunes.</p></div><button type="button" onClick={startCreate} className="min-h-11 rounded bg-[#B58A43] px-5 text-sm font-semibold text-[#173B6C]">+ Agregar área</button></div>
    {error && <div role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button type="button" className="ml-2 underline" onClick={() => { setLoading(true); void load(); }}>Reintentar</button></div>}
    {loading ? <p role="status" className="py-10 text-center text-sm text-[#5b6780]">Cargando áreas…</p> : areas.length === 0 ? <p className="rounded border border-[#d5dbe4] bg-white p-8 text-center text-sm text-[#5b6780]">Todavía no hay áreas cargadas.</p> : <div className="grid gap-3 xl:grid-cols-2">{areas.map((area, index) => <article key={area.id} className="flex min-w-0 flex-col gap-4 rounded border border-[#e0e3e8] bg-white p-4 shadow-sm sm:flex-row sm:items-center">
      <div className="flex h-14 w-14 shrink-0 items-center justify-center bg-[#173B6C] text-[#B58A43]">{ICONS.find(({ key }) => key === area.icon)?.icon}</div><div className="min-w-0 flex-1"><h3 className="font-serif text-xl text-[#173B6C]">{area.title}</h3><p className="line-clamp-2 text-sm text-[#5b6780]">{area.desc}</p><p className="mt-1 text-xs text-[#B58A43]">{area.casos.length} casos · Orden {area.order} · {area.visible ? "Visible" : "Oculta"}</p></div>
      <div className="flex flex-wrap gap-2"><button type="button" disabled={busy || index === 0} onClick={() => move(index, -1)} aria-label={`Subir ${area.title}`} className="min-h-10 min-w-10 rounded border border-[#d5dbe4] text-[#173B6C] disabled:opacity-40">↑</button><button type="button" disabled={busy || index === areas.length - 1} onClick={() => move(index, 1)} aria-label={`Bajar ${area.title}`} className="min-h-10 min-w-10 rounded border border-[#d5dbe4] text-[#173B6C] disabled:opacity-40">↓</button><button type="button" disabled={busy} onClick={() => toggle(area)} className="min-h-10 rounded border border-[#d5dbe4] px-3 text-xs text-[#173B6C]">{area.visible ? "Ocultar" : "Publicar"}</button><button type="button" disabled={busy} onClick={() => startEdit(area)} className="min-h-10 rounded border border-[#B58A43] px-3 text-xs text-[#173B6C]">Editar</button><button type="button" disabled={busy} onClick={() => remove(area)} className="min-h-10 rounded border border-red-200 px-3 text-xs text-red-800">Eliminar</button></div>
    </article>)}</div>}
    {editingId !== null && <div className="rounded border border-[#d5dbe4] bg-white p-4 shadow-sm sm:p-6">
      <div className="mb-5 flex items-start justify-between gap-3"><div><h3 className="font-serif text-2xl text-[#173B6C]">{editingId ? "Editar área" : "Nueva área"}</h3><p className="text-sm text-[#5b6780]">La vista previa usa la paleta pública del Estudio.</p></div><button type="button" className="min-h-10 rounded border border-[#d5dbe4] px-3 text-sm text-[#173B6C]" onClick={() => setEditingId(null)}>Cerrar</button></div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="space-y-4">
          <label className="block text-xs font-medium text-[#173B6C]">Nombre<input autoFocus className={inputClass} maxLength={120} value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} /></label>
          <label className="block text-xs font-medium text-[#173B6C]">Descripción<textarea className={`${inputClass} min-h-24`} maxLength={500} value={form.desc} onChange={(event) => setForm({ ...form, desc: event.target.value })} /></label>
          <fieldset><legend className="mb-2 text-xs font-medium text-[#173B6C]">Ícono</legend><div className="grid grid-cols-2 gap-2 sm:grid-cols-5">{ICONS.map(({ key, name, icon }) => <button type="button" key={key} aria-pressed={form.icon === key} onClick={() => setForm({ ...form, icon: key })} className={`flex min-h-16 flex-col items-center justify-center gap-1 rounded border px-2 text-xs ${form.icon === key ? "border-[#B58A43] bg-[#FAF8F5]" : "border-[#d5dbe4]"}`}><span className="text-[#B58A43]">{icon}</span><span className="text-[#173B6C]">{name}</span></button>)}</div></fieldset>
          <div className="grid grid-cols-2 gap-3"><label className="text-xs font-medium text-[#173B6C]">Orden<input type="number" min={0} max={10000} className={inputClass} value={form.order} onChange={(event) => setForm({ ...form, order: Number(event.target.value) })} /></label><label className="flex min-h-11 items-center gap-2 pt-5 text-sm text-[#173B6C]"><input type="checkbox" checked={form.visible} onChange={(event) => setForm({ ...form, visible: event.target.checked })} /> Visible en landing</label></div>
        </div>
        <div className="flex min-h-48 flex-col gap-4 bg-[#173B6C] p-5 text-[#FAF8F5]"><div className="text-[#B58A43]">{ICONS.find(({ key }) => key === form.icon)?.icon}</div><h4 className="font-serif text-xl">{form.title || "Nombre del área"}</h4><p className="text-xs leading-relaxed text-white/70">{form.desc || "La descripción se verá aquí."}</p><p className="mt-auto border-t border-[#B58A43]/30 pt-3 text-xs text-[#B58A43]">Ver casos comunes →</p></div>
      </div>
      <div className="mt-7 border-t border-[#e0e3e8] pt-5"><div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div><h4 className="font-serif text-xl text-[#173B6C]">Casos comunes</h4><p className="text-xs text-[#5b6780]">Los textos se mantienen editables; no se agregaron afirmaciones jurídicas.</p></div><button type="button" disabled={Boolean(caseDraft)} onClick={() => setCaseDraft({ q: "", a: "" })} className="min-h-10 rounded border border-[#B58A43] px-3 text-sm text-[#173B6C] disabled:opacity-50">+ Agregar caso</button></div>
        {form.casos.length === 0 && !caseDraft && <p className="rounded bg-[#FAF8F5] p-4 text-sm text-[#5b6780]">No hay casos comunes. Podés agregarlos cuando el Estudio tenga textos aprobados.</p>}
        <div className="space-y-2">{form.casos.map((item, index) => <div key={item.id ?? `case-${index}`} className="flex flex-wrap items-center gap-2 rounded border border-[#e0e3e8] p-3"><div className="min-w-[140px] flex-1"><p className="text-sm font-medium text-[#173B6C]">{item.q}</p><p className="line-clamp-2 text-xs text-[#5b6780]">{item.a}</p></div><button type="button" disabled={index === 0} aria-label="Subir caso" onClick={() => moveCase(index, -1)} className="min-h-9 min-w-9 rounded border text-[#173B6C] disabled:opacity-40">↑</button><button type="button" disabled={index === form.casos.length - 1} aria-label="Bajar caso" onClick={() => moveCase(index, 1)} className="min-h-9 min-w-9 rounded border text-[#173B6C] disabled:opacity-40">↓</button><button type="button" onClick={() => setCaseDraft({ id: item.id, q: item.q, a: item.a })} className="min-h-9 rounded border border-[#B58A43] px-3 text-xs text-[#173B6C]">Editar</button><button type="button" onClick={() => removeCase(item)} className="min-h-9 rounded border border-red-200 px-3 text-xs text-red-800">Quitar</button></div>)}</div>
        {caseDraft && <div className="mt-3 space-y-3 rounded border border-[#B58A43] bg-[#FAF8F5] p-3"><label className="block text-xs font-medium text-[#173B6C]">Pregunta o título<input autoFocus maxLength={240} className={inputClass} value={caseDraft.q} onChange={(event) => setCaseDraft({ ...caseDraft, q: event.target.value })} /></label><label className="block text-xs font-medium text-[#173B6C]">Explicación<textarea maxLength={3000} className={`${inputClass} min-h-24`} value={caseDraft.a} onChange={(event) => setCaseDraft({ ...caseDraft, a: event.target.value })} /></label><div className="flex gap-2"><button type="button" onClick={saveCase} className="min-h-10 rounded bg-[#B58A43] px-4 text-sm font-medium text-[#173B6C]">Aplicar caso</button><button type="button" onClick={() => setCaseDraft(null)} className="min-h-10 rounded border border-[#173B6C] px-4 text-sm text-[#173B6C]">Descartar</button></div></div>}
      </div>
      <div className="mt-5 flex gap-2"><button type="button" disabled={busy} onClick={save} className="min-h-11 flex-1 rounded bg-[#B58A43] px-4 text-sm font-semibold text-[#173B6C] disabled:opacity-50">{busy ? "Guardando…" : "Guardar área y casos"}</button><button type="button" disabled={busy} onClick={() => setEditingId(null)} className="min-h-11 rounded border border-[#173B6C] px-5 text-sm text-[#173B6C]">Cancelar</button></div>
    </div>}
    {toast && <Toast message={toast.text} error={toast.error} />}
  </section>;
}
