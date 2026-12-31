import type { PracticeAreaIcon } from "@rozenblum/shared";

const IconBriefcase = ({ medical = false }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" className="w-9 h-9">
    <rect x="2" y="7" width="20" height="14" rx="2" />
    <path d="M16 7V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2" />
    <path d={medical ? "M12 11v6m-3-3h6" : "M2 12h8m4 0h8M10 11h4v3h-4z"} />
  </svg>
);

const IconFamily = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" className="w-9 h-9">
    <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2" /><circle cx="9" cy="7" r="4" />
    <path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75" />
  </svg>
);

const IconShield = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" className="w-9 h-9">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
  </svg>
);

const IconDoc = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" className="w-9 h-9">
    <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" />
  </svg>
);

function Outline({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="w-9 h-9">
      <path d={d} />
    </svg>
  );
}

export const AREA_ICONS = {
  briefcase: { name: "Maletín", icon: <IconBriefcase /> },
  medical: { name: "Botiquín", icon: <IconBriefcase medical /> },
  family: { name: "Familia", icon: <IconFamily /> },
  shield: { name: "Escudo", icon: <IconShield /> },
  doc: { name: "Documento", icon: <IconDoc /> },
  building: { name: "Edificio", icon: <Outline d="M2 22h20M5 22V2h14v20M9 6h1m4 0h1m-6 4h1m4 0h1m-6 4h1m4 0h1m-5 8v-4h4v4" /> },
  badge: { name: "Credencial", icon: <Outline d="M9 6H2v15h20V6h-7M10 3h4v5h-4zM6 13a2 2 0 1 0 4 0 2 2 0 1 0-4 0M5 18q3-5 6 0m3-6h5m-5 4h4" /> },
  lock: { name: "Candado", icon: <Outline d="M7 10V7a5 5 0 0 1 10 0v3M6 10h12q2 0 2 2v8q0 2-2 2H6q-2 0-2-2v-8q0-2 2-2M12 15v3" /> },
  scales: { name: "Balanza", icon: <Outline d="M12 2v19m-5 0h10M4 6l8-2 8 2M5 6l-4 9h8L5 6m14 0-4 9h8l-4-9M1 15q4 6 8 0m6 0q4 6 8 0" /> },
} satisfies Record<PracticeAreaIcon, { name: string; icon: React.ReactNode }>;
