"use client";

import { useCallback, useEffect, useState } from "react";
import type { OrderStatus } from "@rozenblum/shared";
import { apiFetch, apiFetchWithMeta, errorMessage } from "../../../lib/api";
import { accessName, financeMessage, issueName } from "../reconciliation-view";

type Row = {
  id: string; reference: string; paymentId?: string; alumno: string; curso: string; operationAt: string;
  financialStatus: OrderStatus; fulfillmentIssue: "active_access" | "legacy_access_review";
  accessStatus: "review" | "not_granted" | "active" | "revoked" | "none";
  enrollmentId?: string; period?: { id: string; status: "active" | "disputed" | "refunded"; expiresAt: string };
};
type Detail = Row & { events: { id: string; source: string; providerEventId?: string; providerPaymentId?: string;
  previousStatus: OrderStatus; nextStatus: OrderStatus; paymentStatus?: string; reason: string; createdAt: string }[] };

const date = (value: string) => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("es-AR") : value;

export default function ConciliacionesSection() {
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [issue, setIssue] = useState("");
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const limit = 20;

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
      if (issue) query.set("issue", issue);
      if (status) query.set("status", status);
      const { data, meta } = await apiFetchWithMeta<Row[]>(`/api/admin/reconciliations?${query}`, { auth: true });
      setRows(data); setTotal(Number(meta.headers.get("x-total-count") ?? data.length));
    } catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  }, [issue, status, offset]);

  useEffect(() => { void load(); }, [load]);

  const openDetail = async (row: Row) => {
    setError("");
    try { setSelected(await apiFetch<Detail>(`/api/admin/reconciliations/${encodeURIComponent(row.id)}`, { auth: true })); }
    catch (err) { setError(errorMessage(err)); }
  };

  const selectStyle = "min-h-11 rounded border border-[#173B6C]/20 bg-white px-3 text-sm text-[#173B6C]";
  return <section className="space-y-5">
    <header><h2 className="text-3xl font-light text-[#173B6C]" style={{ fontFamily: "'Cormorant Garamond', serif" }}>Conciliaciones</h2>
      <p className="mt-1 text-sm text-slate-600">Órdenes con una incidencia registrada en la concesión de acceso. Esta vista es de consulta.</p></header>
    <div className="flex flex-wrap gap-3">
      <label className="sr-only" htmlFor="reconciliation-issue">Filtrar incidencia</label>
      <select id="reconciliation-issue" className={selectStyle} value={issue} onChange={(event) => { setOffset(0); setIssue(event.target.value); }}>
        <option value="">Todas las incidencias</option><option value="active_access">Acceso ya vigente</option><option value="legacy_access_review">Revisión histórica</option>
      </select>
      <label className="sr-only" htmlFor="reconciliation-status">Filtrar estado financiero</label>
      <select id="reconciliation-status" className={selectStyle} value={status} onChange={(event) => { setOffset(0); setStatus(event.target.value); }}>
        <option value="">Todos los estados financieros</option>{["Pagado", "En disputa", "Reembolsado", "Pendiente", "Rechazado", "Vencido"].map((item) => <option key={item}>{item}</option>)}
      </select>
      <button type="button" onClick={() => { void load(); }} className="min-h-11 rounded border border-[#173B6C] px-4 text-sm font-medium text-[#173B6C]">Actualizar</button>
    </div>
    {error && <div role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}
    {loading ? <p role="status" className="py-8 text-center text-sm text-slate-500">Cargando conciliaciones…</p> : rows.length === 0 ?
      <div className="rounded-lg border border-[#173B6C]/10 bg-white p-8 text-center text-sm text-slate-600">No hay órdenes que coincidan con estos filtros.</div> : <>
      <div className="grid gap-3 lg:hidden">{rows.map((row) => <button key={row.id} type="button" onClick={() => void openDetail(row)} className="rounded-lg border border-[#173B6C]/10 bg-white p-4 text-left shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="break-all font-mono text-xs text-[#173B6C]">{row.reference}</span><span className="rounded-full bg-[#173B6C]/5 px-2 py-1 text-xs font-semibold text-[#173B6C]">{row.financialStatus}</span></div>
        <p className="mt-2 text-sm font-medium text-[#173B6C]">{row.alumno} · {row.curso}</p><p className="mt-1 text-xs text-slate-500">{date(row.operationAt)}</p>
        <p className="mt-2 text-xs font-semibold text-[#72132C]">{financeMessage(row.financialStatus)}</p><p className="mt-1 text-xs text-slate-600">Acceso: {accessName(row.accessStatus)}</p>
      </button>)}</div>
      <div className="hidden overflow-x-auto rounded-lg border border-[#173B6C]/10 bg-white shadow-sm lg:block"><table className="w-full text-sm"><thead className="bg-[#173B6C] text-left text-white"><tr>{["Referencia / fecha", "Alumno / curso", "Estado financiero", "Estado de acceso", "Incidencia"].map((heading) => <th key={heading} className="px-4 py-3 font-medium">{heading}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id} className="border-t border-slate-100"><td className="px-4 py-3"><button type="button" onClick={() => void openDetail(row)} className="break-all font-mono text-xs text-[#173B6C] underline">{row.reference}</button><span className="mt-1 block text-xs text-slate-500">{date(row.operationAt)}</span></td><td className="px-4 py-3 text-[#173B6C]">{row.alumno}<span className="block text-xs text-slate-500">{row.curso}</span></td><td className="px-4 py-3">{row.financialStatus}<span className="block text-[11px] text-slate-500">{financeMessage(row.financialStatus)}</span></td><td className="px-4 py-3">{accessName(row.accessStatus)}</td><td className="px-4 py-3">{issueName(row.fulfillmentIssue)}</td></tr>)}</tbody></table></div>
      <div className="flex items-center justify-between gap-3 text-sm text-slate-600"><span>{total ? offset + 1 : 0}–{Math.min(offset + rows.length, total)} de {total}</span><div className="flex gap-2"><button className="min-h-11 rounded border px-3 disabled:opacity-40" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>Anterior</button><button className="min-h-11 rounded border px-3 disabled:opacity-40" disabled={offset + rows.length >= total} onClick={() => setOffset(offset + limit)}>Siguiente</button></div></div>
    </>}
    {selected && <div role="dialog" aria-modal="true" aria-labelledby="reconciliation-detail-title" className="fixed inset-0 z-[80] flex items-end justify-center bg-slate-950/40 sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(null); }}>
      <section className="max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl bg-[#FAF8F5] p-5 shadow-2xl sm:max-w-2xl sm:rounded-2xl sm:p-7">
        <div className="flex items-start justify-between gap-3"><div><h3 id="reconciliation-detail-title" className="text-2xl text-[#173B6C]" style={{ fontFamily: "'Cormorant Garamond', serif" }}>Detalle de conciliación</h3><p className="mt-1 break-all font-mono text-xs text-slate-600">{selected.reference}</p></div><button type="button" aria-label="Cerrar detalle" className="min-h-11 min-w-11 rounded-full text-2xl text-[#173B6C]" onClick={() => setSelected(null)}>×</button></div>
        <p className="mt-4 rounded bg-[#173B6C]/5 p-3 text-sm font-semibold text-[#173B6C]">{financeMessage(selected.financialStatus)}</p>
        <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">{[["Estado financiero", selected.financialStatus], ["Estado de acceso", accessName(selected.accessStatus)], ["Incidencia", issueName(selected.fulfillmentIssue)], ["Alumno", selected.alumno], ["Curso", selected.curso], ["Fecha de operación", date(selected.operationAt)], ["paymentId", selected.paymentId ?? "No disponible"], ["Inscripción", selected.enrollmentId ?? "No asociada"], ["Período", selected.period ? `${selected.period.id} · ${selected.period.status} · vence ${date(selected.period.expiresAt)}` : "No existe período asociado"]].map(([label, value]) => <div key={label}><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-0.5 break-words font-medium text-[#173B6C]">{value}</dd></div>)}</dl>
        <h4 className="mt-6 border-b border-[#173B6C]/10 pb-2 text-sm font-semibold text-[#173B6C]">Historial financiero</h4>
        {selected.events.length === 0 ? <p className="py-5 text-sm text-slate-500">No hay eventos financieros registrados.</p> : <ol className="mt-3 space-y-3">{selected.events.map((event) => <li key={event.id} className="border-l-2 border-[#B58A43] pl-3"><p className="text-sm font-medium text-[#173B6C]">{event.previousStatus} → {event.nextStatus}{event.paymentStatus ? ` · proveedor: ${event.paymentStatus}` : ""}</p><p className="mt-0.5 text-xs text-slate-500">{date(event.createdAt)} · {event.source}{event.providerPaymentId ? ` · pago ${event.providerPaymentId}` : ""}</p><p className="mt-1 break-words text-sm text-slate-700">{event.reason}</p></li>)}</ol>}
        <p className="mt-5 text-xs text-slate-500">Vista de solo lectura. No concede acceso ni modifica órdenes o pagos.</p>
      </section>
    </div>}
  </section>;
}
