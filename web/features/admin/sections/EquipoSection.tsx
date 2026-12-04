"use client";

import { useEffect, useState } from "react";
import type { TeamMemberDTO, TeamMemberInputDTO } from "@rozenblum/shared";
import ImagePicker from "../../../components/ui/ImagePicker";
import Modal from "../../../components/ui/Modal";
import Toast from "../../../components/ui/Toast";
import { apiFetch, errorMessage } from "../../../lib/api";
import { useAdminAction } from "../../../lib/use-admin-action";
import { optimizedImage } from "../../../lib/images";

const blank: TeamMemberInputDTO = { name: "", title: "", role: "", specialty: "", img: "", order: 0, visible: true };
const inputClass = "min-h-11 w-full min-w-0 rounded border border-[#d5dbe4] bg-white px-3 py-2 text-base text-[#173B6C] outline-none focus:border-[#B58A43] sm:text-sm";

export default function EquipoSection() {
  const [members, setMembers] = useState<TeamMemberDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<TeamMemberDTO | null | undefined>(undefined);
  const [form, setForm] = useState<TeamMemberInputDTO>(blank);
  const { busy, toast, showToast, run } = useAdminAction();

  const load = async () => {
    setError("");
    try { setMembers(await apiFetch<TeamMemberDTO[]>("/api/admin/team-members", { auth: true })); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const openNew = () => { setForm({ ...blank, order: members.length }); setEditing(null); };
  const openEdit = (member: TeamMemberDTO) => {
    const { id: _id, createdAt: _created, updatedAt: _updated, ...input } = member;
    setForm({ ...blank, ...input }); setEditing(member);
  };
  const save = () => {
    if (form.name.trim().length < 3 || form.role.trim().length < 2 || form.order < 0) {
      showToast("Completá nombre, cargo y un orden válido.", true); return;
    }
    void run(async () => {
      if (editing) await apiFetch(`/api/admin/team-members/${editing.id}`, { method: "PATCH", auth: true, body: form });
      else await apiFetch("/api/admin/team-members", { method: "POST", auth: true, body: form });
      setEditing(undefined); await load(); showToast(editing ? "Cambios guardados." : "Integrante creado.");
    });
  };
  const remove = (member: TeamMemberDTO) => {
    if (!window.confirm(`¿Eliminar a ${member.name} del equipo?`)) return;
    void run(async () => { await apiFetch(`/api/admin/team-members/${member.id}`, { method: "DELETE", auth: true }); await load(); showToast("Integrante eliminado."); });
  };
  const toggle = (member: TeamMemberDTO) => void run(async () => {
    const { id: _id, createdAt: _created, updatedAt: _updated, ...input } = member;
    await apiFetch(`/api/admin/team-members/${member.id}`, { method: "PATCH", auth: true, body: { ...input, visible: !member.visible } });
    await load(); showToast(member.visible ? "Integrante ocultado de la landing." : "Integrante publicado.");
  });
  const move = (index: number, offset: -1 | 1) => {
    const other = index + offset;
    if (other < 0 || other >= members.length) return;
    const next = [...members]; [next[index], next[other]] = [next[other]!, next[index]!];
    void run(async () => {
      for (const [order, member] of next.entries()) {
        const { id, createdAt: _created, updatedAt: _updated, ...input } = member;
        await apiFetch(`/api/admin/team-members/${id}`, { method: "PATCH", auth: true, body: { ...input, order } });
      }
      await load(); showToast("Orden actualizado.");
    });
  };

  return <section className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-3xl font-light text-[#173B6C]" style={{ fontFamily: "'Cormorant Garamond', serif" }}>Equipo del Estudio</h2><p className="mt-1 text-sm text-[#5b6780]">Administrá las tarjetas que aparecen en la landing.</p></div>
      <button type="button" onClick={openNew} className="min-h-11 rounded bg-[#B58A43] px-5 text-sm font-semibold text-[#173B6C]">+ Agregar integrante</button>
    </div>
    {error && <div role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error} <button type="button" className="ml-2 underline" onClick={() => { setLoading(true); void load(); }}>Reintentar</button></div>}
    {loading ? <p role="status" className="py-10 text-center text-sm text-[#5b6780]">Cargando equipo…</p> : members.length === 0 ? <p className="rounded border border-[#d5dbe4] bg-white p-8 text-center text-sm text-[#5b6780]">Todavía no hay integrantes cargados.</p> :
      <div className="space-y-3">{members.map((member, index) => <article key={member.id} className="flex flex-wrap items-center gap-4 rounded border border-[#e0e3e8] bg-white p-4 shadow-sm">
        {member.img ? <img src={optimizedImage(member.img, 160)} alt="" className="h-16 w-16 rounded-full border border-[#d5dbe4] object-cover" /> : <div aria-label="Sin fotografía" className="flex h-16 w-16 items-center justify-center rounded-full border border-[#d5dbe4] bg-[#FAF8F5] font-serif text-xl text-[#B58A43]">{member.name.trim().slice(0, 1).toUpperCase() || "R"}</div>}
        <div className="min-w-[140px] flex-1"><h3 className="font-medium text-[#173B6C]">{member.title && `${member.title} `}{member.name}</h3><p className="text-sm text-[#B58A43]">{member.role}{member.specialty && ` · ${member.specialty}`}</p><p className="text-xs text-[#5b6780]">Orden {member.order} · {member.visible ? "Visible" : "Oculto"}</p></div>
        <div className="flex flex-wrap gap-2"><button type="button" disabled={busy || index === 0} onClick={() => move(index, -1)} aria-label={`Subir a ${member.name}`} className="min-h-10 min-w-10 rounded border border-[#d5dbe4] text-[#173B6C] disabled:opacity-40">↑</button><button type="button" disabled={busy || index === members.length - 1} onClick={() => move(index, 1)} aria-label={`Bajar a ${member.name}`} className="min-h-10 min-w-10 rounded border border-[#d5dbe4] text-[#173B6C] disabled:opacity-40">↓</button><button type="button" disabled={busy} onClick={() => toggle(member)} className="min-h-10 rounded border border-[#d5dbe4] px-3 text-xs text-[#173B6C] disabled:opacity-50">{member.visible ? "Ocultar" : "Publicar"}</button><button type="button" disabled={busy} onClick={() => openEdit(member)} className="min-h-10 rounded border border-[#B58A43] px-3 text-xs text-[#173B6C] disabled:opacity-50">Editar</button><button type="button" disabled={busy} onClick={() => remove(member)} className="min-h-10 rounded border border-red-200 px-3 text-xs text-red-800 disabled:opacity-50">Eliminar</button></div>
      </article>)}</div>}
    {editing !== undefined && <Modal title={editing ? "Editar integrante" : "Agregar integrante"} onClose={() => { if (!busy) setEditing(undefined); }}>
      <div className="space-y-4">
        <label className="block text-xs font-medium text-[#173B6C]">Nombre completo<input autoFocus className={inputClass} maxLength={120} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
        <label className="block text-xs font-medium text-[#173B6C]">Tratamiento o título profesional<input className={inputClass} placeholder="Abg., Dra., Dr.…" maxLength={40} value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} /></label>
        <label className="block text-xs font-medium text-[#173B6C]">Cargo en el Estudio<input className={inputClass} maxLength={120} value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })} /></label>
        <label className="block text-xs font-medium text-[#173B6C]">Especialidad principal<input className={inputClass} maxLength={160} value={form.specialty} onChange={(event) => setForm({ ...form, specialty: event.target.value })} /></label>
        <ImagePicker category="professors" label="Fotografía" value={form.img ?? ""} onChange={(img) => setForm({ ...form, img })} />
        <div className="grid grid-cols-2 gap-3"><label className="text-xs font-medium text-[#173B6C]">Orden<input type="number" min={0} max={10000} className={inputClass} value={form.order} onChange={(event) => setForm({ ...form, order: Number(event.target.value) })} /></label><label className="flex min-h-11 items-center gap-2 pt-5 text-sm text-[#173B6C]"><input type="checkbox" checked={form.visible} onChange={(event) => setForm({ ...form, visible: event.target.checked })} /> Visible en landing</label></div>
        <div className="flex gap-2"><button type="button" disabled={busy} onClick={save} className="min-h-11 flex-1 rounded bg-[#B58A43] px-4 text-sm font-semibold text-[#173B6C] disabled:opacity-50">{busy ? "Guardando…" : "Guardar"}</button><button type="button" disabled={busy} onClick={() => setEditing(undefined)} className="min-h-11 flex-1 rounded border border-[#173B6C] px-4 text-sm text-[#173B6C]">Cancelar</button></div>
      </div>
    </Modal>}
    {toast && <Toast message={toast.text} error={toast.error} />}
  </section>;
}
