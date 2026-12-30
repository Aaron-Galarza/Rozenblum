import type { PracticeAreaDTO } from "@rozenblum/shared";

export const navigation = [
  ["Inicio", "#inicio"], ["Áreas", "#areas"], ["Nosotros", "#nosotros"],
  ["Equipo", "#equipo"], ["Cursos", "/catalogo"], ["Contacto", "#contacto"],
] as const;

export function areaSlug(area: PracticeAreaDTO) {
  const slug = area.title.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug || area.id;
}

export function areaPath(area: PracticeAreaDTO) {
  return "/areas/" + encodeURIComponent(areaSlug(area));
}

export function coursePath(slug: string) {
  return "/cursos/" + encodeURIComponent(slug);
}
