import type { AdminSection } from "../../types";

export const NAV_ITEMS: { key: AdminSection; label: string }[] = [
  { key: "dashboard", label: "Dashboard" },
  { key: "profesores", label: "Profesores" },
  { key: "equipo", label: "Equipo del Estudio" },
  { key: "areas", label: "Áreas de Práctica" },
  { key: "alumnos", label: "Alumnos" },
  { key: "cursos", label: "Cursos" },
  { key: "pagos", label: "Pagos / Órdenes" },
  { key: "conciliaciones", label: "Conciliaciones" },
  { key: "consultas", label: "Consultas" },
  { key: "reportes", label: "Reportes" },
];
