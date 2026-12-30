"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { HomeContentDTO } from "@rozenblum/shared";
import type { SocialPreview } from "../app/redes/route";
import { IconArrowUpRight, IconInstagram, IconMapPin } from "../components/icons";
import { INSTITUTIONAL } from "../lib/institutional";

function ProfileLink({ href, network }: { href: string; network: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="flex min-h-12 items-center justify-center gap-2 bg-navy px-2 text-xs font-medium uppercase tracking-widest text-white transition-colors hover:bg-[#234e84] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold-dark">
    Ver {network} <IconArrowUpRight className="size-4" />
  </a>
  );
}

function VideoPreview({ videos }: { videos: SocialPreview["videos"] }) {
  const [playing, setPlaying] = useState<string>();
  return videos.map(({ id, title }, index) => (
    <div key={id} className="mt-3">
      {playing === id ? (
        <iframe title={title} src={"https://www.youtube-nocookie.com/embed/" + id + "?autoplay=1"}
          allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen
          className="aspect-video min-h-[200px] w-full border-0" />
      ) : (
        <button type="button" onClick={() => setPlaying(id)} aria-label={"Reproducir " + title}
          className={"group flex w-full items-center gap-3 text-left " + (index === 0 && !playing ? "flex-col" : "")}>
          <span className={"relative shrink-0 overflow-hidden bg-navy " + (index === 0 && !playing ? "w-full" : "w-20")}>
            <img src={"https://i.ytimg.com/vi/" + id + "/mqdefault.jpg"} loading="lazy" alt="" className="aspect-video w-full object-cover" />
            <svg aria-hidden="true" viewBox="0 0 24 24" className="absolute inset-0 m-auto size-8 rounded-full bg-black/65 fill-white group-hover:bg-red-700"><path d="M9 6l10 6-10 6z"/></svg>
          </span>
          <span className="line-clamp-2 text-xs font-medium group-hover:underline">{title}</span>
        </button>
      )}
      {playing === id && <a className="mt-1 block text-xs underline" target="_blank" rel="noopener noreferrer"
        href={"https://www.youtube.com/watch?v=" + id}>Abrir video en YouTube</a>}
    </div>
  ));
}

function ProfileCard({ network, name, href, handle, photo, icon, children }: {
  network: string; name: string; href: string; handle: string; photo?: string;
  icon: ReactNode; children: ReactNode;
}) {
  return (
    <article className="flex min-w-0 flex-col border border-navy/15 bg-white p-4 shadow-sm">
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
      <ProfileLink href={href} network={network} />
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
  const { fb, yt, videos } = data ?? {};
  return (
    <section id="redes-sociales" aria-labelledby="redes-title" className="border-t border-navy/10 bg-antique-white py-14 text-navy sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="mb-4 flex items-center justify-center gap-3 text-xs font-medium uppercase tracking-[0.2em] text-gold-dark">
          <span className="h-px w-10 bg-gold" />Seguinos<span className="h-px w-10 bg-gold" />
        </div>
        <h2 id="redes-title" className="mb-10 text-center font-serif text-3xl font-light sm:text-4xl lg:text-5xl">Redes sociales</h2>
        <div className="mx-auto grid max-w-md gap-6 lg:max-w-none lg:grid-cols-3">
          <article className="flex min-w-0 flex-col border border-navy/15 bg-white p-4 shadow-sm">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-medium">
              <IconInstagram className="size-6 text-[#bc3069]" /> Instagram
            </h3>
            <iframe title="Perfil y publicaciones de Instagram del Estudio Rozenblum"
              src={INSTITUTIONAL.instagramHref + "embed/"} loading="lazy"
              className="-mx-3 h-[515px] w-[calc(100%+1.5rem)] max-w-none! border-0 sm:mx-auto sm:w-full lg:-mx-3 lg:w-[calc(100%+1.5rem)]" />
            <p className="mb-4 mt-auto text-center text-xs text-navy/75 [overflow-wrap:anywhere]">@estudio_juridico_rozenblum_</p>
            <ProfileLink network="Instagram" href={INSTITUTIONAL.instagramHref} />
          </article>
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
            {videos && <VideoPreview videos={videos} />}
          </ProfileCard>
        </div>
      </div>
    </section>
  );
}
