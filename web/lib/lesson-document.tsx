"use client";

import { BlockNoteSchema, defaultProps } from "@blocknote/core";
import { createReactBlockSpec } from "@blocknote/react";
import { useId, useRef, useState } from "react";
import type { LessonBlockDTO, RichLessonDocument } from "@rozenblum/shared";
import { apiFetch, getSession } from "./api";
import { safeHttpUrl } from "./safe-url";
import { useModalA11y } from "./use-modal-a11y";
import { toggleDocumentAccordion, togglePdfExpanded } from "./student-ui-state";

export function youtubeId(value: string): string | null {
  try {
    const url = new URL(value);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    let id: string | null = null;
    if (host === "youtu.be" || host === "www.youtu.be") id = url.pathname.slice(1);
    if (host === "youtube.com" || host === "www.youtube.com" || host === "m.youtube.com") {
      id = url.pathname.startsWith("/embed/") || url.pathname.startsWith("/shorts/")
        ? url.pathname.split("/")[2]
        : url.searchParams.get("v");
    }
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function YouTubeEmbed({ videoId, title, channel }: { videoId: string; title: string; channel: string }) {
  const validId = /^[A-Za-z0-9_-]{11}$/.test(videoId);
  const [embedError, setEmbedError] = useState(false);
  if (!validId) return <p role="alert" className="p-5 text-white">Video inválido.</p>;
  return <>
    <div className="aspect-video w-full">
      <iframe className="h-full w-full" src={`https://www.youtube-nocookie.com/embed/${videoId}`} title={title || "Video de YouTube"} allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" loading="lazy" onError={() => setEmbedError(true)} />
    </div>
    <div className="px-4 py-2 text-xs text-slate-300">
      <p>{embedError ? "No se pudo cargar el reproductor." : "Si el video no está disponible, tiene restricciones o no permite inserción, abrilo en YouTube."}</p>
      <a className="mt-1 inline-block min-h-11 py-3 text-white underline" href={`https://www.youtube.com/watch?v=${videoId}`} target="_blank" rel="noopener noreferrer">Abrir en YouTube</a>
    </div>
    {title && <div className="px-4 py-3 text-sm text-white"><p className="font-semibold">{title}</p>{channel && <p className="text-xs text-slate-300">{channel}</p>}</div>}
  </>;
}

const YouTubeBlock = createReactBlockSpec(
  {
    type: "youtube",
    propSchema: { videoId: { default: "" }, title: { default: "" }, channel: { default: "" } },
    content: "none",
  },
  {
    render: ({ block }) => {
      return <div contentEditable={false} className="my-3 w-full min-w-0 overflow-hidden rounded-lg bg-slate-900">
        <YouTubeEmbed videoId={block.props.videoId} title={block.props.title} channel={block.props.channel} />
      </div>;
    },
  },
);

const BookmarkBlock = createReactBlockSpec(
  { type: "bookmark", propSchema: { url: { default: "" }, title: { default: "" }, channel: { default: "" }, videoId: { default: "" } }, content: "none" },
  { render: ({ block }) => {
    const { url, title } = block.props;
    const safe = safeHttpUrl(url);
    return <div contentEditable={false} className="my-3 w-full min-w-0 overflow-hidden rounded-lg border border-[#d8c6aa] bg-white">
      {safe ? <a href={safe} target="_blank" rel="noopener noreferrer" className="flex min-w-0 flex-col gap-4 p-3 text-[#173B6C] no-underline hover:bg-[#faf8f5] sm:flex-row">
        {/^[A-Za-z0-9_-]{11}$/.test(block.props.videoId) && <img src={`https://i.ytimg.com/vi/${block.props.videoId}/hqdefault.jpg`} alt="" loading="lazy" className="aspect-video w-full shrink-0 rounded object-cover sm:w-44" />}
        <span className="min-w-0 self-center"><strong className="block break-words text-sm leading-snug">{title || url}</strong>{block.props.channel && <span className="mt-1 block text-xs text-[#64748b]">{block.props.channel}</span>}<span className="mt-2 block break-all text-[11px] text-[#7a8493]">{url}</span></span>
      </a> : <span className="block p-4">Enlace inválido</span>}
    </div>;
  } },
);

function ExternalFileCard({ url, name, caption }: { url: string; name: string; caption?: string }) {
  const safe = safeHttpUrl(url);
  const pdf = name.toLowerCase().endsWith(".pdf") || Boolean(safe && new URL(safe).pathname.toLowerCase().endsWith(".pdf"));
  const sameOrigin = Boolean(safe && typeof window !== "undefined" && new URL(safe).origin === window.location.origin);
  return <div className="my-3 w-full min-w-0 overflow-hidden rounded-lg border border-[#d8c6aa] bg-white">
    {safe ? <a href={safe} target={sameOrigin ? undefined : "_blank"} rel={sameOrigin ? undefined : "noopener noreferrer"} download={sameOrigin ? name || true : undefined} className="flex min-h-16 min-w-0 items-center gap-3 p-4 text-[#173B6C] no-underline transition-colors hover:bg-[#faf8f5]">
      <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center bg-[#f4ead8] text-xs font-bold text-[#9A7435]">{pdf ? "PDF" : "↗"}</span>
      <span className="min-w-0 flex-1"><strong className="block break-words text-sm leading-snug">{name || "Archivo adjunto"}</strong><span className="mt-1 block text-xs text-[#64748b]">{sameOrigin ? "Descargar archivo" : pdf ? "Abrir PDF" : "Abrir archivo"}</span></span>
      <span className="shrink-0 text-xs font-medium text-[#9A7435]">{sameOrigin ? "Descargar" : "Abrir"}</span>
    </a> : <p role="alert" className="p-4 text-sm text-[#72132C]">El enlace de este archivo no es válido.</p>}
    {caption && <p className="border-t border-[#e5ded2] px-4 py-2 text-xs text-[#64748b]">{caption}</p>}
  </div>;
}

function ProtectedMaterialCard({ courseId, resourceId, name, contentType }: { courseId: number; resourceId: string; name: string; contentType: string }) {
  const [temporaryUrl, setTemporaryUrl] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const panelId = useId();
  const viewerRef = useRef<HTMLDivElement>(null);
  const closeExpanded = () => {
    if (document.fullscreenElement === viewerRef.current) void document.exitFullscreen?.().catch(() => undefined);
    setFullscreen(false);
  };
  const viewerDialogRef = useModalA11y<HTMLDivElement>(closeExpanded, fullscreen);
  const refresh = async () => {
    setLoading(true);
    setError("");
    setTemporaryUrl("");
    try {
      const role = getSession()?.user.role;
      const prefix = role === "alumno" ? "student" : "teacher";
      const result = await apiFetch<{ url: string; expiresAt: string }>(
        `/api/${prefix}/courses/${courseId}/materials/${encodeURIComponent(resourceId)}/access`,
        { auth: true },
      );
      setTemporaryUrl(result.url);
      setExpiresAt(result.expiresAt);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo abrir el PDF.");
    } finally {
      setLoading(false);
    }
  };
  const toggleAccordion = () => {
    const opening = !isOpen;
    setIsOpen(toggleDocumentAccordion(isOpen));
    if (opening && isPdf && !temporaryUrl && !loading) void refresh();
    if (!opening && fullscreen) closeExpanded();
  };
  const isPdf = contentType === "application/pdf";
  const extension = name.split(".").pop()?.toUpperCase() || "FILE";
  return <div className="my-3 w-full min-w-0 overflow-hidden rounded-lg border border-[#d8c6aa] bg-white p-3 text-[#173B6C]">
    <div className="flex flex-wrap items-center gap-3">
      <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center bg-[#f4ead8] text-[10px] font-bold text-[#9A7435]">{extension}</span>
      <button type="button" onClick={toggleAccordion} aria-expanded={isOpen} aria-controls={panelId} className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-3 rounded px-2 text-left text-sm font-semibold hover:bg-[#faf8f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#B58A43]">
        <span className="min-w-0 break-words">{name || "PDF del curso"}</span>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={`h-4 w-4 shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`}><path d="m6 9 6 6 6-6" /></svg>
      </button>
      <button type="button" onClick={() => void refresh()} disabled={loading} className="min-h-11 rounded border border-[#173B6C] px-3 text-sm font-medium disabled:opacity-60">
        {loading ? "Cargando…" : temporaryUrl ? "Renovar acceso" : isPdf ? "Obtener acceso" : "Preparar descarga"}
      </button>
    </div>
    <div id={panelId} hidden={!isOpen}>
      {isOpen && error && <p role="alert" className="mt-2 text-sm text-[#72132C]">{error} <button type="button" onClick={() => void refresh()} className="min-h-11 underline">Reintentar</button></p>}
      {isOpen && loading && !temporaryUrl && <p className="mt-2 text-sm text-[#64748b]">Preparando el documento…</p>}
      {temporaryUrl && <>
      <p className="mt-2 text-xs text-[#64748b]">Enlace temporal hasta {new Intl.DateTimeFormat("es-AR", { timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" }).format(new Date(expiresAt))}. Si vence, renová el acceso.</p>
      {isPdf
        ? <>
          <div
            ref={(node) => {
              viewerRef.current = node;
              viewerDialogRef.current = node;
            }}
            role={fullscreen ? "dialog" : undefined}
            aria-modal={fullscreen || undefined}
            aria-label={`${name || "PDF del curso"} — visor ampliado`}
            tabIndex={fullscreen ? -1 : undefined}
            className={fullscreen
              ? "fixed inset-0 z-[1000] flex min-h-0 flex-col bg-[#17212f] p-2 sm:p-4"
              : "mt-3 flex min-h-0 flex-col overflow-hidden rounded border border-[#e5ded2] bg-white"}
          >
            <div className={`flex shrink-0 items-center justify-between gap-2 ${fullscreen ? "pb-2 text-white" : "border-b border-[#e5ded2] px-3 py-2 text-[#173B6C]"}`}>
              <span className="min-w-0 truncate text-sm font-medium">{name || "PDF del curso"}</span>
              <div className="flex shrink-0 items-center gap-2">
                {fullscreen && <button type="button" onClick={() => {
                  const target = viewerRef.current as (HTMLDivElement & { requestFullscreen?: () => Promise<void> }) | null;
                  void target?.requestFullscreen?.().catch(() => undefined);
                }} className="min-h-10 rounded border border-white/40 px-3 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#B58A43]">Pantalla completa</button>}
                <button type="button" onClick={() => fullscreen ? closeExpanded() : setFullscreen((value) => togglePdfExpanded(value))} aria-label={fullscreen ? "Reducir visor PDF" : "Ampliar visor PDF"} className="min-h-10 rounded border border-current px-3 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#B58A43]">
                  {fullscreen ? "Volver al curso" : "Ampliar PDF"}
                </button>
              </div>
            </div>
            <iframe title={name || "PDF del curso"} src={temporaryUrl} referrerPolicy="no-referrer" className={fullscreen ? "min-h-0 flex-1 w-full rounded bg-white" : "h-[65dvh] min-h-96 w-full bg-white sm:h-[70dvh]"} />
          </div>
        </>
        : <a href={temporaryUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex min-h-11 items-center rounded bg-[#173B6C] px-4 text-sm font-semibold text-white">Descargar archivo</a>}
      </>}
    </div>
  </div>;
}

const FileBlock = createReactBlockSpec(
  { type: "file", propSchema: { backgroundColor: defaultProps.backgroundColor, name: { default: "" }, url: { default: "" }, caption: { default: "" }, protectedResourceId: { default: "" }, contentType: { default: "" }, size: { default: 0, type: "number" }, courseId: { default: 0, type: "number" } }, content: "none" },
  { render: ({ block }) => block.props.protectedResourceId
    ? <ProtectedMaterialCard key={`${block.id}:${block.props.protectedResourceId}`} courseId={Number(block.props.courseId)} resourceId={block.props.protectedResourceId} name={block.props.name} contentType={block.props.contentType} />
    : <ExternalFileCard url={block.props.url} name={block.props.name} caption={block.props.caption} /> },
);

const VideoBlock = createReactBlockSpec(
  {
    type: "video",
    propSchema: {
      textAlignment: defaultProps.textAlignment,
      backgroundColor: defaultProps.backgroundColor,
      name: { default: "" },
      url: { default: "" },
      caption: { default: "" },
      showPreview: { default: true },
      previewWidth: { default: undefined, type: "number" },
    },
    content: "none",
  },
  { render: ({ block }) => {
    const safe = safeHttpUrl(block.props.url);
    if (!safe) return <p role="alert" className="my-3 rounded border border-[#d8c6aa] bg-white p-4 text-sm text-[#72132C]">El enlace de este video no es válido.</p>;
    if (!block.props.showPreview) return <ExternalFileCard url={safe} name={block.props.name || "Video"} caption={block.props.caption} />;
    return <div className="my-3 w-full min-w-0 overflow-hidden" style={{ maxWidth: block.props.previewWidth || "100%" }}>
      <figure className="overflow-hidden rounded-lg bg-slate-900">
        <video src={safe} controls preload="metadata" className="block max-h-[70vh] w-full" />
        {block.props.caption && <figcaption className="px-4 py-2 text-xs text-white">{block.props.caption}</figcaption>}
      </figure>
      <ExternalFileCard url={safe} name={block.props.name || "Video original"} caption="La apertura o descarga depende del servicio que aloja el video." />
    </div>;
  } },
);

export const lessonSchema = BlockNoteSchema.create().extend({ blockSpecs: { youtube: YouTubeBlock(), bookmark: BookmarkBlock(), file: FileBlock(), video: VideoBlock() } });
export type LessonNoteBlock = typeof lessonSchema.Block;
export type LessonPartialBlock = typeof lessonSchema.PartialBlock;

export function legacyToBlockNote(blocks: LessonBlockDTO[] = []): LessonPartialBlock[] {
  const mapped = blocks.flatMap((block): LessonPartialBlock[] => {
    const content = block.content || "";
    switch (block.type) {
      case "h1": return [{ type: "heading", props: { level: 1 }, content }];
      case "h2": return [{ type: "heading", props: { level: 2 }, content }];
      case "h3": return [{ type: "heading", props: { level: 3 }, content }];
      case "bullet": return (block.items ?? [content]).map((item) => ({ type: "bulletListItem", content: item }));
      case "numbered": return (block.items ?? [content]).map((item) => ({ type: "numberedListItem", content: item }));
      case "quote": return [{ type: "quote", content }];
      case "code": return [{ type: "codeBlock", content }];
      case "toggle": return [{ type: "toggleListItem", content, children: block.toggleContent ? [{ type: "paragraph", content: block.toggleContent }] : [] }];
      case "link": return safeHttpUrl(content)
        ? [{ type: "paragraph", content: [{ type: "link", href: content, content }] }]
        : [{ type: "paragraph", content }];
      default: return [{ type: "paragraph", content }];
    }
  });
  return mapped.length ? mapped : [{ type: "paragraph" }];
}

export function noteBlocks(document?: RichLessonDocument, legacy: LessonBlockDTO[] = []): LessonPartialBlock[] {
  if (document?.version === 1 && document.blocks.length > 0) {
    return document.blocks as LessonPartialBlock[];
  }
  return legacyToBlockNote(legacy);
}

export function serializeNote(blocks: readonly LessonNoteBlock[]): RichLessonDocument {
  return { version: 1, blocks: JSON.parse(JSON.stringify(blocks)) as Record<string, unknown>[] };
}
