"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { HomeContentDTO } from "@rozenblum/shared";
import type { SocialPreview } from "../app/redes/route";
import { IconArrowUpRight, IconInstagram, IconMapPin } from "../components/icons";
import { INSTITUTIONAL } from "../lib/institutional";

function ProfileCard({ network, name, href, handle, photo, icon, children }: {
  network: string; name: string; href: string; handle: string; photo?: string;
  icon: ReactNode; children: ReactNode;
}) {
  return (
    <article className="flex min-w-0 flex-col border border-navy/15 bg-white p-6 shadow-sm xl:p-8">
      <div className="mb-5 flex items-center justify-between">
        <div className="relative grid size-20 shrink-0 place-items-center overflow-hidden rounded-full bg-antique-white font-serif text-3xl text-gold-dark ring-1 ring-navy/10" aria-hidden="true">
          {name[0]}
          {photo && <img src={photo} alt="" referrerPolicy="no-referrer" loading="lazy"
            className="absolute inset-0 size-full object-cover" onError={event => { event.currentTarget.style.display = "none"; }} />}
        </div>
        <span className="flex items-center gap-2 text-sm font-medium">{icon}{network}</span>
      </div>
      <h3 className="text-balance font-serif text-2xl font-medium leading-tight [overflow-wrap:anywhere]">{name}</h3>
      <p className="mt-1 text-sm text-navy/70 [overflow-wrap:anywhere]">@{handle}</p>
      <div className="my-5 flex-1 border-t border-navy/10 pt-5 text-sm leading-relaxed text-navy/85">{children}</div>
      <a href={href} target="_blank" rel="noopener noreferrer" className="flex min-h-12 items-center justify-center gap-2 bg-navy px-2 text-xs font-medium uppercase tracking-widest text-white transition-colors hover:bg-[#234e84] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold-dark">
        Ver {network} <IconArrowUpRight className="size-4" />
      </a>
    </article>
  );
}

export default function SocialNetworks({ team }: { team: HomeContentDTO["team"] }) {
  const [data, setData] = useState<SocialPreview>();
  useEffect(() => {
    const controller = new AbortController();
    fetch("/redes", { signal: controller.signal })
      .then(response => response.ok ? response.json() : undefined)
      .then(setData)
      .catch(() => { /* Keep the direct profile links available offline. */ });
    return () => controller.abort();
  }, []);

  const karin = team.find(member => /\bkarin\b.*\brozenblum\b/i.test(member.name));
  const { ig, fb, yt, videos } = data ?? {};
  return (
    <section id="redes-sociales" aria-labelledby="redes-title" className="border-t border-navy/10 bg-antique-white py-14 text-navy sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="mb-4 flex items-center justify-center gap-3 text-xs font-medium uppercase tracking-[0.2em] text-gold-dark">
          <span className="h-px w-10 bg-gold" />Seguinos<span className="h-px w-10 bg-gold" />
        </div>
        <h2 id="redes-title" className="mb-10 text-center font-serif text-3xl font-light sm:text-4xl lg:text-5xl">Redes sociales</h2>
        <div className="mx-auto grid max-w-md gap-6 lg:max-w-none lg:grid-cols-3">
          <ProfileCard network="Instagram" href={INSTITUTIONAL.instagramHref} handle="estudio_juridico_rozenblum_"
            name={ig?.name.replace(" | ", " · ") || INSTITUTIONAL.name} photo={ig?.photo ?? karin?.img}
            icon={<IconInstagram className="size-6 text-[#bc3069]" />}>
            {ig?.stats && <dl className="mb-4 flex flex-wrap justify-between gap-2">
              {["Seguidores", "Seguidos", "Publicaciones"].map((label, i) => (
                <div key={label} className="flex flex-col-reverse">
                  <dt className="text-xs">{label}</dt><dd className="text-lg font-medium text-navy">{ig.stats?.[i]}</dd>
                </div>
              ))}
            </dl>}
            <p className="whitespace-pre-line">{ig?.bio || "Publicaciones y novedades del Estudio Jurídico Rozenblum."}</p>
          </ProfileCard>
          <ProfileCard network="Facebook" href={INSTITUTIONAL.facebookHref} handle="krozenblumrey"
            name={fb?.name || "Karin Rozenblum Rey"} photo={fb?.photo ?? karin?.img}
            icon={<svg viewBox="0 0 24 24" className="size-6" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#1877f2"/><path fill="white" d="M14 24V15h3l.5-3.5H14V9c0-1 .4-1.6 1.8-1.6H18V4.2c-.6-.1-1.7-.2-2.9-.2C12 4 10 5.9 10 9v2.5H7V15h3v9z"/></svg>}>
            <p className="font-medium">{INSTITUTIONAL.name}</p>
            {karin && <p className="mt-2">{[karin.role, karin.specialty].filter(Boolean).join(" · ")}</p>}
            <p className="mt-5 flex items-center gap-2"><IconMapPin className="size-4 shrink-0 text-gold-dark" />{INSTITUTIONAL.address}</p>
          </ProfileCard>
          <ProfileCard network="YouTube" href={INSTITUTIONAL.youtubeHref} handle="karinrozenblum8376"
            name={yt?.name || "Dcho_sinvueltas"} photo={yt?.photo}
            icon={<svg viewBox="0 0 28 20" className="w-7" aria-hidden="true"><rect width="28" height="20" rx="5" fill="#e00000"/><path d="M11 5l8 5-8 5z" fill="white"/></svg>}>
            <p className="mb-3">{yt?.subscribers ? yt.subscribers + " suscriptores · " + yt.videos + " videos" : "Derecho sin vueltas con Karin"}</p>
            {videos?.map(({ id, title }) => (
              <a key={id} href={"https://www.youtube.com/watch?v=" + id} target="_blank" rel="noopener noreferrer"
                className="mt-2 flex items-center gap-3 text-xs font-medium hover:underline" title={title}>
                <img src={"https://i.ytimg.com/vi/" + id + "/mqdefault.jpg"} loading="lazy" alt="" className="aspect-video w-20 shrink-0 object-cover" />
                <span className="line-clamp-2 [overflow-wrap:anywhere]">{title}</span>
              </a>
            ))}
          </ProfileCard>
        </div>
      </div>
    </section>
  );
}
