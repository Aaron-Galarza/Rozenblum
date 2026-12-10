"use client";

import type { LessonBlockDTO } from "@rozenblum/shared";
import dynamic from "next/dynamic";
import type { Lesson } from "../../types";
import { safeHttpUrl } from "../../lib/safe-url";

const RichLessonViewer = dynamic(() => import("./RichLessonViewer"), { ssr: false });

type LessonViewerProps = {
  selectedLesson: Lesson;
  courseTitle: string;
  professor: string;
  progress: number;
  completed: boolean;
  saving?: boolean;
  syncRequired?: boolean;
  progressError?: string;
  onRetrySync?: () => void;
  onToggleCompleted: () => void;
  onPrevLesson: () => void;
  onNextLesson: () => void;
  hasPrev: boolean;
  hasNext: boolean;
};

function Block({ block }: { block: LessonBlockDTO }) {
  const base = { color: "rgba(23,59,108,0.8)" };
  switch (block.type) {
    case "h1":
      return <h4 className="text-2xl font-medium mt-5 mb-2" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>{block.content}</h4>;
    case "h2":
      return <h5 className="text-xl font-medium mt-5 mb-2" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>{block.content}</h5>;
    case "h3":
      return <h6 className="text-base font-bold mt-4 mb-1.5" style={{ color: "#173B6C" }}>{block.content}</h6>;
    case "bullet":
      return (
        <ul className="list-disc pl-5 space-y-1 text-sm leading-relaxed" style={base}>
          {(block.items ?? [block.content]).filter(Boolean).map((item, index) => <li key={index}>{item}</li>)}
        </ul>
      );
    case "numbered":
      return (
        <ol className="list-decimal pl-5 space-y-1 text-sm leading-relaxed" style={base}>
          {(block.items ?? [block.content]).filter(Boolean).map((item, index) => <li key={index}>{item}</li>)}
        </ol>
      );
    case "quote":
      return (
        <blockquote className="border-l-4 pl-4 my-3 text-sm italic leading-relaxed" style={{ borderColor: "#B58A43", color: "rgba(23,59,108,0.75)" }}>
          {block.content}
        </blockquote>
      );
    case "toggle":
      return (
        <details className="my-3 p-3 rounded" style={{ backgroundColor: "rgba(23,59,108,0.03)", border: "1px solid rgba(23,59,108,0.08)" }}>
          <summary className="text-sm font-semibold cursor-pointer" style={{ color: "#173B6C" }}>{block.content}</summary>
          {block.toggleContent && <p className="text-sm leading-relaxed mt-2" style={base}>{block.toggleContent}</p>}
        </details>
      );
    case "link":
      return safeHttpUrl(block.content) ? (
        <a href={safeHttpUrl(block.content)} target="_blank" rel="noopener noreferrer" className="text-sm underline underline-offset-2" style={{ color: "#9A7435" }}>
          {block.content}
        </a>
      ) : <span className="text-sm">Enlace inválido</span>;
    case "code":
      return (
        <pre className="my-3 p-3 rounded text-xs overflow-x-auto" style={{ backgroundColor: "#173B6C", color: "#FAF8F5" }}>
          <code>{block.content}</code>
        </pre>
      );
    default:
      return <p className="text-sm leading-relaxed" style={base}>{block.content}</p>;
  }
}

export default function LessonViewer({
  selectedLesson,
  courseTitle,
  professor,
  progress,
  completed,
  saving,
  syncRequired,
  progressError,
  onRetrySync,
  onToggleCompleted,
  onPrevLesson,
  onNextLesson,
  hasPrev,
  hasNext,
}: LessonViewerProps) {
  return (
    <main className="h-full min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
      {/* Course header gradient */}
      <div className="px-4 py-4 sm:px-10 sm:py-8" style={{ background: "linear-gradient(135deg, #173B6C 0%, #1e4d8c 100%)" }}>
        <h2 className="mb-1 break-words text-xl font-bold sm:text-3xl" style={{ color: "#FAF8F5", fontFamily: "'Cormorant Garamond', serif" }}>{courseTitle}</h2>
        <p className="mb-3 text-xs sm:mb-4 sm:text-sm" style={{ color: "rgba(250,248,245,0.85)" }}>{professor}</p>
        <div>
          <div role="progressbar" aria-label="Progreso del curso" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="w-full h-2 rounded-full" style={{ backgroundColor: "rgba(255,255,255,0.2)" }}>
            <div className="h-2 rounded-full transition-all duration-500" style={{ width: `${progress}%`, backgroundColor: "#B58A43" }} />
          </div>
          <p className="text-xs mt-2" style={{ color: "rgba(250,248,245,0.75)" }}>{progress}% completado</p>
        </div>
      </div>

      {/* Lesson content */}
      <div className="mx-auto w-full max-w-3xl px-3 py-3 sm:p-8">
        <div className="min-w-0 rounded-lg p-3 shadow-sm sm:p-8" style={{ backgroundColor: "#FFFFFF" }}>
          <div className="flex items-center gap-3 mb-6 flex-wrap">
            <h3 className="min-w-0 break-words text-xl font-medium sm:text-2xl" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>
              Lección {selectedLesson.id}: {selectedLesson.title}
            </h3>
          </div>

          {/* Notes */}
          <div className="mt-8">
            <p className="text-base font-bold mb-3" style={{ color: "#173B6C" }}>Notas de la lección</p>
            {selectedLesson.document?.blocks.length ? (
              <RichLessonViewer key={selectedLesson.id} document={selectedLesson.document} />
            ) : selectedLesson.content && selectedLesson.content.length > 0 ? (
              <div className="space-y-3">
                {selectedLesson.content.map((block) => <Block key={block.id} block={block} />)}
              </div>
            ) : (
              <p className="text-sm leading-relaxed" style={{ color: "rgba(23,59,108,0.75)" }}>
                Esta lección todavía no tiene notas cargadas. Escribile al profesor desde el panel de mensajes si necesitás ayuda.
              </p>
            )}
          </div>

          {/* Navigation */}
          {progressError && <div role="alert" className="mt-6 rounded border border-[#72132C]/30 bg-[#fff1f3] p-3 text-sm text-[#72132C]">
            <p>{progressError}</p>
            {onRetrySync && <button type="button" disabled={saving} onClick={onRetrySync} className="mt-2 min-h-11 font-medium underline underline-offset-2 disabled:opacity-50">Actualizar progreso</button>}
          </div>}
          <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <button
              onClick={onPrevLesson}
              disabled={!hasPrev}
              className="min-h-11 rounded border px-4 py-3 text-xs font-bold tracking-widest transition-all duration-200 hover:border-yellow-600 hover:text-yellow-700 disabled:cursor-not-allowed disabled:opacity-30"
              style={{ color: "#173B6C", borderColor: "#173B6C" }}
            >
              ← LECCIÓN ANTERIOR
            </button>
            <button
              onClick={onToggleCompleted}
              disabled={saving || syncRequired}
              aria-pressed={completed}
              className="min-h-11 rounded px-4 py-3 text-xs font-bold tracking-widest transition-all duration-200 hover:brightness-110 disabled:cursor-wait disabled:opacity-60"
              style={completed
                ? { color: "#22c55e", backgroundColor: "#FFFFFF", border: "2px solid #22c55e" }
                : { backgroundColor: "#B58A43", color: "#173B6C" }}
            >
              {saving ? "GUARDANDO..." : completed ? "✓ COMPLETADA · DESMARCAR" : "MARCAR COMO COMPLETADA"}
            </button>
            <button
              onClick={onNextLesson}
              disabled={!hasNext}
              className="min-h-11 rounded border px-4 py-3 text-xs font-bold tracking-widest transition-all duration-200 hover:border-yellow-600 hover:text-yellow-700 disabled:cursor-not-allowed disabled:opacity-30"
              style={{ color: "#173B6C", borderColor: "#173B6C" }}
            >
              SIGUIENTE LECCIÓN →
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
