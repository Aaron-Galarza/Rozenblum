import { BRAND_HERO_URL, type HomeContentDTO, type PracticeAreaDTO, type TeamMemberDTO } from "@rozenblum/shared";
import { getRepositories } from "../repositories/index.js";
import { nowIso, slugify } from "../lib/utils.js";

const EMPTY_HOME: HomeContentDTO = {
  key: "home",
  brand: {
    locationLabel: "Resistencia, Chaco", foundedYear: "2004", heroImage: BRAND_HERO_URL,
    metrics: [], aboutParagraphs: [], footerTagline: "",
  },
  team: [],
  practiceAreas: [],
};

type LegacyMember = Partial<TeamMemberDTO> & { userId?: string; name?: string; role?: string; img?: string };
type LegacyArea = Partial<PracticeAreaDTO> & {
  title?: string; desc?: string; icon?: string; casos?: { id?: string; q: string; a: string; order?: number }[];
};
const legacyId = (kind: string, label: string, index: number) => `legacy-${kind}-${slugify(label).slice(0, 60) || "item"}-${index}`;

function normalizeHome(raw: HomeContentDTO | null): { content: HomeContentDTO; changed: boolean } {
  if (!raw) return { content: structuredClone(EMPTY_HOME), changed: true };
  const now = nowIso();
  let changed = false;
  const team: TeamMemberDTO[] = ((raw.team ?? []) as LegacyMember[]).map((member, index) => {
    if (!member.id || member.userId || member.title === undefined || member.specialty === undefined ||
        member.order === undefined || member.visible === undefined || !member.createdAt || !member.updatedAt) changed = true;
    return {
      id: member.id || legacyId("team", member.userId ?? member.name ?? "", index),
      name: member.name ?? "",
      title: member.title ?? "",
      role: member.role ?? "",
      specialty: member.specialty ?? "",
      ...(member.img ? { img: member.img } : {}),
      order: member.order ?? index,
      visible: member.visible ?? true,
      createdAt: member.createdAt ?? now,
      updatedAt: member.updatedAt ?? now,
    };
  }).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const practiceAreas: PracticeAreaDTO[] = ((raw.practiceAreas ?? []) as LegacyArea[]).map((area, index) => {
    if (!area.id || area.order === undefined || area.visible === undefined || !area.createdAt || !area.updatedAt) changed = true;
    return {
      id: area.id || legacyId("area", area.title ?? "", index),
      title: area.title ?? "",
      desc: area.desc ?? "",
      icon: (area.icon && ["briefcase", "family", "shield", "doc", "building"].includes(area.icon)
        ? area.icon : "doc") as PracticeAreaDTO["icon"],
      order: area.order ?? index,
      visible: area.visible ?? true,
      createdAt: area.createdAt ?? now,
      updatedAt: area.updatedAt ?? now,
      casos: (area.casos ?? []).map((item, caseIndex) => {
        if (!item.id || item.order === undefined) changed = true;
        return { id: item.id || legacyId("case", item.q, caseIndex), q: item.q, a: item.a, order: item.order ?? caseIndex };
      }).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
    };
  }).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  return { content: { ...raw, key: "home", team, practiceAreas }, changed };
}

export async function getManageableHome(repos = getRepositories(), persistMigration = true): Promise<HomeContentDTO> {
  const raw = await repos.home.get();
  const normalized = normalizeHome(raw);
  const legacyUserIds = [...new Set(((raw?.team ?? []) as LegacyMember[]).flatMap((member) => member.userId ? [member.userId] : []))];
  if (legacyUserIds.length) {
    const images = await repos.users.findProfessorImagesByIds(legacyUserIds);
    const imageById = new Map(images.map((item) => [item.id, item.img]));
    normalized.content.team = normalized.content.team.map((member, index) => {
      const legacyTeam = (raw?.team as LegacyMember[] | undefined) ?? [];
      const legacy = legacyTeam.find((candidate, legacyIndex) =>
        (candidate.id || legacyId("team", candidate.userId ?? candidate.name ?? "", legacyIndex)) === member.id,
      ) ?? legacyTeam[index];
      const linkedImage = legacy?.userId ? imageById.get(legacy.userId) : undefined;
      return linkedImage ? { ...member, img: linkedImage } : member;
    });
  }
  if (normalized.changed && persistMigration) await repos.home.save(normalized.content);
  return normalized.content;
}

export async function getHomeContent(): Promise<HomeContentDTO> {
  const content = await getManageableHome(getRepositories(), false);
  return {
    ...content,
    brand: { ...content.brand, heroImage: BRAND_HERO_URL },
    team: content.team.filter((member) => member.visible).sort((a, b) => a.order - b.order),
    practiceAreas: content.practiceAreas.filter((area) => area.visible).sort((a, b) => a.order - b.order),
  };
}
