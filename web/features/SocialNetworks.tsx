"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SocialPreview } from "../app/redes/route";
import { IconArrowUpRight, IconInstagram } from "../components/icons";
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

function EmbeddedProfile({ network, href, src, icon }: {
  network: string; href: string; src: string; icon: ReactNode;
}) {
  const handle = new URL(href).pathname.split("/")[1].replace(/^@/, "");
  return (
    <article className="flex min-w-0 flex-col border border-navy/15 bg-white p-4 shadow-sm">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-medium">{icon}{network}</h3>
      <iframe title={`Perfil y publicaciones de ${network} de @${handle}`} src={src} loading="lazy"
        className="-mx-3 h-[515px] w-[calc(100%+1.5rem)] max-w-none! border-0 sm:mx-auto sm:w-full lg:-mx-3 lg:w-[calc(100%+1.5rem)]" />
      <p className="mb-4 mt-auto text-center text-xs text-navy/75 [overflow-wrap:anywhere]">@{handle}</p>
      <ProfileLink network={network} href={href} />
    </article>
  );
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

export default function SocialNetworks() {
  const section = useRef<HTMLElement>(null);
  const [data, setData] = useState<SocialPreview>();
  useEffect(() => {
    const controller = new AbortController();
    const loadVideos = () => fetch("/redes", { signal: controller.signal })
      .then(response => response.ok ? response.json() : undefined)
      .then(setData)
      .catch(() => { /* Keep the direct profile links available offline. */ });
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void loadVideos();
    }, { rootMargin: "600px" });
    if (section.current) observer.observe(section.current);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, []);

  const { yt, videos } = data ?? {};
  return (
    <section ref={section} id="redes-sociales" aria-labelledby="redes-title" className="border-t border-navy/10 bg-antique-white py-14 text-navy sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="mb-4 flex items-center justify-center gap-3 text-xs font-medium uppercase tracking-[0.2em] text-gold-dark">
          <span className="h-px w-10 bg-gold" />Seguinos<span className="h-px w-10 bg-gold" />
        </div>
        <h2 id="redes-title" className="mb-10 text-center font-serif text-3xl font-light sm:text-4xl lg:text-5xl">Redes sociales</h2>
        <div className="mx-auto grid max-w-md gap-6 lg:max-w-none lg:grid-cols-3">
          <EmbeddedProfile network="Instagram" href={INSTITUTIONAL.instagramHref}
            src={INSTITUTIONAL.instagramHref + "embed/"} icon={<IconInstagram className="size-6 text-[#bc3069]" />} />
          <EmbeddedProfile network="TikTok" href={INSTITUTIONAL.tiktokHref}
            src={INSTITUTIONAL.tiktokHref.replace("/@", "/embed/@") + "?lang=es"}
            icon={<svg viewBox="0 0 24 24" className="size-6 fill-black" aria-hidden="true">
              <path d="M13 2h4a5 5 0 0 0 5 5v4a9 9 0 0 1-5-1.5V16a7 7 0 1 1-7-7v4a3 3 0 1 0 3 3z" />
            </svg>} />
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
