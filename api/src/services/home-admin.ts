import { conflict, notFound } from "../lib/http.js";
import { newId, nowIso } from "../lib/utils.js";
import { getRepositories } from "../repositories/index.js";
import type { PracticeAreaDTO, PracticeAreaInputDTO, TeamMemberDTO, TeamMemberInputDTO } from "@rozenblum/shared";
import { getManageableHome } from "./home.js";

export type TeamMemberInput = TeamMemberInputDTO;
export type PracticeAreaInput = PracticeAreaInputDTO;

export async function listTeamMembers() {
  return (await getManageableHome()).team;
}

export async function createTeamMember(input: TeamMemberInput) {
  const repos = getRepositories();
  const home = await getManageableHome(repos);
  if (home.team.some((member) => member.name.trim().toLocaleLowerCase("es-AR") === input.name.trim().toLocaleLowerCase("es-AR"))) {
    throw conflict("Ya existe un integrante con ese nombre.");
  }
  const id = newId("team");
  const now = nowIso();
  const { img, ...fields } = input;
  const member: TeamMemberDTO = { ...fields, id, createdAt: now, updatedAt: now, ...(img ? { img } : {}) };
  home.team.push(member);
  home.team.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  await repos.home.saveTeam(home.team);
  return member;
}

export async function updateTeamMember(id: string, input: TeamMemberInput) {
  const repos = getRepositories();
  const home = await getManageableHome(repos);
  const index = home.team.findIndex((member) => member.id === id);
  if (index < 0) throw notFound("Integrante no encontrado.");
  if (home.team.some((member) => member.id !== id && member.name.trim().toLocaleLowerCase("es-AR") === input.name.trim().toLocaleLowerCase("es-AR"))) {
    throw conflict("Ya existe un integrante con ese nombre.");
  }
  const current = home.team[index]!;
  const { img, ...fields } = input;
  const nextImage = img === "" ? undefined : img ?? current.img;
  const updated = { ...fields, id, createdAt: current.createdAt, updatedAt: nowIso(), ...(nextImage ? { img: nextImage } : {}) };
  home.team[index] = updated;
  home.team.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  await repos.home.saveTeam(home.team);
  return updated;
}

export async function deleteTeamMember(id: string) {
  const repos = getRepositories();
  const home = await getManageableHome(repos);
  const next = home.team.filter((member) => member.id !== id);
  if (next.length === home.team.length) throw notFound("Integrante no encontrado.");
  await repos.home.saveTeam(next);
}

export async function listPracticeAreas() {
  return (await getManageableHome()).practiceAreas;
}

export async function createPracticeArea(input: PracticeAreaInput) {
  const repos = getRepositories();
  const home = await getManageableHome(repos);
  if (home.practiceAreas.some((area) => area.title.trim().toLocaleLowerCase("es-AR") === input.title.trim().toLocaleLowerCase("es-AR"))) {
    throw conflict("Ya existe un área con ese nombre.");
  }
  const id = newId("area");
  const now = nowIso();
  const area: PracticeAreaDTO = {
    ...input, id, createdAt: now, updatedAt: now,
    casos: input.casos.map((item, index) => ({ ...item, id: item.id || newId("case"), order: item.order ?? index })),
  };
  if (new Set(area.casos.map((item) => item.id)).size !== area.casos.length) {
    throw conflict("Cada caso debe tener un identificador único.");
  }
  home.practiceAreas.push(area);
  home.practiceAreas.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  await repos.home.savePracticeAreas(home.practiceAreas);
  return area;
}

export async function updatePracticeArea(id: string, input: PracticeAreaInput) {
  const repos = getRepositories();
  const home = await getManageableHome(repos);
  const index = home.practiceAreas.findIndex((area) => area.id === id);
  if (index < 0) throw notFound("Área de práctica no encontrada.");
  if (home.practiceAreas.some((area) => area.id !== id && area.title.trim().toLocaleLowerCase("es-AR") === input.title.trim().toLocaleLowerCase("es-AR"))) {
    throw conflict("Ya existe un área con ese nombre.");
  }
  const current = home.practiceAreas[index]!;
  const updated: PracticeAreaDTO = {
    ...input, id, createdAt: current.createdAt, updatedAt: nowIso(),
    casos: input.casos.map((item, caseIndex) => ({
      ...item,
      id: item.id || newId("case"),
      order: item.order ?? caseIndex,
    })),
  };
  const ids = updated.casos.map((item) => item.id);
  if (new Set(ids).size !== ids.length) throw conflict("Cada caso debe tener un identificador único.");
  home.practiceAreas[index] = updated;
  home.practiceAreas.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  await repos.home.savePracticeAreas(home.practiceAreas);
  return updated;
}

export async function deletePracticeArea(id: string) {
  const repos = getRepositories();
  const home = await getManageableHome(repos);
  const next = home.practiceAreas.filter((area) => area.id !== id);
  if (next.length === home.practiceAreas.length) throw notFound("Área de práctica no encontrada.");
  await repos.home.savePracticeAreas(next);
}
