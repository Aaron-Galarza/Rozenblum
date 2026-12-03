"use client";

import { useEffect, useRef, useState } from "react";
import Modal from "./Modal";

export type ImageCropShape = "square" | "circle";

type CropRect = { x: number; y: number; width: number; height: number };
type CropOffset = { x: number; y: number };
type CropHandle = "nw" | "ne" | "sw" | "se";
type CropGesture = {
  pointerId: number;
  mode: "move" | CropHandle;
  startX: number;
  startY: number;
  rect: CropRect;
};

type ImageCropDialogProps = {
  source: string;
  label: string;
  initialShape?: ImageCropShape;
  onCancel: () => void;
  onConfirm: (image: Blob) => Promise<void>;
};

const CANVAS_SIZE = 960;
const EMPTY_RECT: CropRect = { x: 0, y: 0, width: 1, height: 1 };
const SHAPES: { id: ImageCropShape; label: string }[] = [
  { id: "square", label: "Cuadrado" },
  { id: "circle", label: "Circular" },
];

function clampOffset(offset: CropOffset, width: number, height: number, drawWidth: number, drawHeight: number): CropOffset {
  const minX = drawWidth >= width ? width - drawWidth : -(width - drawWidth) / 2;
  const maxX = drawWidth >= width ? 0 : (width - drawWidth) / 2;
  const minY = drawHeight >= height ? height - drawHeight : -(height - drawHeight) / 2;
  const maxY = drawHeight >= height ? 0 : (height - drawHeight) / 2;
  return {
    x: Math.max(minX, Math.min(maxX, offset.x)),
    y: Math.max(minY, Math.min(maxY, offset.y)),
  };
}

function makeSquareCrop(canvas: HTMLCanvasElement, rect: CropRect): HTMLCanvasElement {
  const output = document.createElement("canvas");
  output.width = CANVAS_SIZE;
  output.height = CANVAS_SIZE;
  const context = output.getContext("2d");
  if (!context) throw new Error("No se pudo preparar el recorte.");
  context.fillStyle = "#FAF8F5";
  context.fillRect(0, 0, output.width, output.height);
  context.drawImage(
    canvas,
    Math.round(rect.x * canvas.width), Math.round(rect.y * canvas.height),
    Math.round(rect.width * canvas.width), Math.round(rect.height * canvas.height),
    0, 0, output.width, output.height,
  );
  return output;
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("No se pudo procesar la imagen.")), "image/jpeg", 0.92);
  });
}

function cropError(error: unknown) {
  if (error instanceof DOMException && error.name === "SecurityError") {
    return "Esta imagen no permite recorte desde el navegador. Elegí el archivo original para recortarlo.";
  }
  return error instanceof Error ? error.message : "No se pudo procesar la imagen.";
}

export default function ImageCropDialog({ source, label, initialShape = "square", onCancel, onConfirm }: ImageCropDialogProps) {
  const [workingSource, setWorkingSource] = useState(source);
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);
  const [shape, setShape] = useState<ImageCropShape>(initialShape);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<CropOffset>({ x: 0, y: 0 });
  const [cropRect, setCropRect] = useState<CropRect>(EMPTY_RECT);
  const [cropMode, setCropMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const imageDragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const cropGestureRef = useRef<CropGesture | null>(null);
  const committedUrlRef = useRef<string | null>(null);

  useEffect(() => () => {
    if (committedUrlRef.current) URL.revokeObjectURL(committedUrlRef.current);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const image = imageRef.current;
    if (!canvas || !image || !imageSize || !image.complete) return;
    canvas.width = CANVAS_SIZE;
    canvas.height = CANVAS_SIZE;
    const context = canvas.getContext("2d");
    if (!context) return;
    const scale = Math.max(CANVAS_SIZE / imageSize.width, CANVAS_SIZE / imageSize.height) * zoom;
    const drawWidth = imageSize.width * scale;
    const drawHeight = imageSize.height * scale;
    const bounded = clampOffset(offset, CANVAS_SIZE, CANVAS_SIZE, drawWidth, drawHeight);
    context.fillStyle = "#FAF8F5";
    context.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    context.drawImage(image, (CANVAS_SIZE - drawWidth) / 2 + bounded.x, (CANVAS_SIZE - drawHeight) / 2 + bounded.y, drawWidth, drawHeight);
  }, [imageSize, zoom, offset, workingSource]);

  const startCropGesture = (event: React.PointerEvent<HTMLElement>, mode: CropGesture["mode"]) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    cropGestureRef.current = {
      pointerId: event.pointerId,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      rect: {
        x: cropRect.x * canvas.width,
        y: cropRect.y * canvas.height,
        width: cropRect.width * canvas.width,
        height: cropRect.height * canvas.height,
      },
    };
  };

  const moveCropGesture = (event: React.PointerEvent<HTMLElement>) => {
    const gesture = cropGestureRef.current;
    const canvas = canvasRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId || !canvas) return;
    const bounds = canvas.getBoundingClientRect();
    const dx = (event.clientX - gesture.startX) * canvas.width / bounds.width;
    const dy = (event.clientY - gesture.startY) * canvas.height / bounds.height;
    const { rect, mode } = gesture;
    let next: CropRect;

    if (mode === "move") {
      next = {
        x: Math.max(0, Math.min(canvas.width - rect.width, rect.x + dx)),
        y: Math.max(0, Math.min(canvas.height - rect.height, rect.y + dy)),
        width: rect.width,
        height: rect.height,
      };
    } else {
      const east = mode.endsWith("e");
      const south = mode.startsWith("s");
      const anchorX = east ? rect.x : rect.x + rect.width;
      const anchorY = south ? rect.y : rect.y + rect.height;
      const proposedWidth = rect.width + (east ? dx : -dx);
      const proposedHeight = rect.height + (south ? dy : -dy);
      const maxSize = Math.min(
        east ? canvas.width - anchorX : anchorX,
        south ? canvas.height - anchorY : anchorY,
      );
      const side = Math.max(Math.min(72, maxSize), Math.min(maxSize, Math.abs(proposedWidth - rect.width) >= Math.abs(proposedHeight - rect.height) ? proposedWidth : proposedHeight));
      next = { x: east ? anchorX : anchorX - side, y: south ? anchorY : anchorY - side, width: side, height: side };
    }

    setCropRect({ x: next.x / canvas.width, y: next.y / canvas.height, width: next.width / canvas.width, height: next.height / canvas.height });
  };

  const applyCrop = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !imageSize) return;
    setBusy(true);
    setError("");
    try {
      const blob = await canvasBlob(makeSquareCrop(canvas, cropRect));
      const nextUrl = URL.createObjectURL(blob);
      if (committedUrlRef.current) URL.revokeObjectURL(committedUrlRef.current);
      committedUrlRef.current = nextUrl;
      setWorkingSource(nextUrl);
      setImageSize(null);
      setOffset({ x: 0, y: 0 });
      setCropRect(EMPTY_RECT);
      setCropMode(false);
    } catch (cause) {
      setError(cropError(cause));
    } finally {
      setBusy(false);
    }
  };

  const saveCrop = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !imageSize) return;
    setBusy(true);
    setError("");
    try {
      const blob = await canvasBlob(makeSquareCrop(canvas, cropRect));
      await onConfirm(blob);
      onCancel();
    } catch (cause) {
      setError(cropError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Recortar ${label.toLowerCase()}`} onClose={() => { if (!busy) onCancel(); }}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium text-[#173B6C]">Ajustá el encuadre</p>
            <p className="text-xs text-[#5b6780]">Arrastrá la imagen o el área de recorte; acercá o alejála con el zoom.</p>
          </div>
          <button type="button" disabled={busy} onClick={() => { setZoom(1); setOffset({ x: 0, y: 0 }); }} className="min-h-10 rounded border border-[#B58A43] px-3 text-xs text-[#173B6C] disabled:opacity-50">Centrar</button>
        </div>

        <div className="flex flex-wrap gap-2" role="group" aria-label="Presentación de la imagen">
          {SHAPES.map((option) => <button key={option.id} type="button" aria-pressed={shape === option.id} disabled={busy} onClick={() => setShape(option.id)} className={`min-h-10 rounded border px-3 text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#173B6C] ${shape === option.id ? "border-[#B58A43] bg-white font-semibold text-[#173B6C]" : "border-[#d5dbe4] text-[#5b6780]"}`}>{option.label}</button>)}
        </div>

        <div className="relative mx-auto w-full max-w-[360px] overflow-hidden border border-[#b7c1ce] bg-[#FAF8F5] shadow-inner" style={{ aspectRatio: "1", borderRadius: shape === "circle" ? "50%" : "4px", touchAction: "none" }}>
          <img ref={imageRef} src={workingSource} crossOrigin="anonymous" alt="" aria-hidden="true" onLoad={(event) => setImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} onError={() => setError("No se pudo abrir la imagen. Probá eligiendo el archivo original.")} className="hidden" />
          <canvas
            ref={canvasRef}
            aria-label={`${shape === "circle" ? "Circular" : "Cuadrado"}. Arrastrá para ajustar el encuadre.`}
            role="img"
            className="block h-full w-full cursor-grab object-contain active:cursor-grabbing"
            onPointerDown={(event) => { if (!cropMode) { event.currentTarget.setPointerCapture(event.pointerId); imageDragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }; } }}
            onPointerMove={(event) => {
              const drag = imageDragRef.current;
              if (!drag || drag.pointerId !== event.pointerId || !canvasRef.current || !imageSize) return;
              const rect = event.currentTarget.getBoundingClientRect();
              const scale = Math.max(CANVAS_SIZE / imageSize.width, CANVAS_SIZE / imageSize.height) * zoom;
              const next = {
                x: offset.x + (event.clientX - drag.x) * (CANVAS_SIZE / rect.width),
                y: offset.y + (event.clientY - drag.y) * (CANVAS_SIZE / rect.height),
              };
              setOffset(clampOffset(next, CANVAS_SIZE, CANVAS_SIZE, imageSize.width * scale, imageSize.height * scale));
              imageDragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
            }}
            onPointerUp={(event) => { imageDragRef.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
            onPointerCancel={() => { imageDragRef.current = null; }}
          />

          {cropMode && <div className="absolute inset-0 select-none" onPointerMove={moveCropGesture} onPointerUp={() => { cropGestureRef.current = null; }} onPointerCancel={() => { cropGestureRef.current = null; }} onLostPointerCapture={() => { cropGestureRef.current = null; }}>
            <div aria-hidden="true" className="pointer-events-none absolute bg-black/45" style={{ inset: 0, bottom: `${(1 - cropRect.y) * 100}%` }} />
            <div aria-hidden="true" className="pointer-events-none absolute bg-black/45" style={{ inset: 0, top: `${(cropRect.y + cropRect.height) * 100}%` }} />
            <div aria-hidden="true" className="pointer-events-none absolute bg-black/45" style={{ left: 0, top: `${cropRect.y * 100}%`, width: `${cropRect.x * 100}%`, height: `${cropRect.height * 100}%` }} />
            <div aria-hidden="true" className="pointer-events-none absolute bg-black/45" style={{ left: `${(cropRect.x + cropRect.width) * 100}%`, right: 0, top: `${cropRect.y * 100}%`, height: `${cropRect.height * 100}%` }} />
            <div role="group" aria-label="Área que se conservará" onPointerDown={(event) => startCropGesture(event, "move")} className="absolute cursor-move border-2 border-white" style={{ left: `${cropRect.x * 100}%`, top: `${cropRect.y * 100}%`, width: `${cropRect.width * 100}%`, height: `${cropRect.height * 100}%`, touchAction: "none" }}>
              {(["nw", "ne", "sw", "se"] as const).map((handle) => <button key={handle} type="button" aria-label={`Ajustar esquina ${handle === "nw" ? "superior izquierda" : handle === "ne" ? "superior derecha" : handle === "sw" ? "inferior izquierda" : "inferior derecha"} del recorte`} onPointerDown={(event) => startCropGesture(event, handle)} className="absolute z-10 h-5 w-5 rounded-full border-2 border-[#173B6C] bg-white shadow sm:h-4 sm:w-4" style={{ left: handle.endsWith("w") ? 0 : "100%", top: handle.startsWith("n") ? 0 : "100%", transform: "translate(-50%, -50%)", touchAction: "none", cursor: `${handle}-resize` }} />)}
            </div>
          </div>}
        </div>

        {shape === "circle" && <p className="text-center text-xs text-[#5b6780]">Se sube una imagen cuadrada; la presentación circular es solo una máscara visual.</p>}
        <label className="block text-xs font-medium text-[#173B6C]">Zoom
          <span className="mt-1 flex items-center gap-3"><span aria-hidden="true">−</span><input type="range" min="0.5" max="3" step="0.01" value={zoom} disabled={busy} onChange={(event) => setZoom(Number(event.target.value))} aria-label="Zoom del recorte" className="block min-h-8 w-full accent-[#B58A43]" /><span aria-hidden="true">+</span></span>
        </label>
        <div className="rounded border border-[#d5dbe4] bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><p className="text-xs font-semibold text-[#173B6C]">Recorte manual</p><p className="text-xs text-[#5b6780]">Redimensioná el marco desde sus esquinas y movelo sobre la imagen.</p></div>
            <button type="button" aria-pressed={cropMode} disabled={busy} onClick={() => cropMode ? void applyCrop() : setCropMode(true)} className={`min-h-10 rounded px-3 text-xs font-medium ${cropMode ? "bg-[#173B6C] text-white" : "border border-[#B58A43] text-[#173B6C]"}`}>{busy && cropMode ? "Aplicando…" : cropMode ? "Terminar recorte" : "Recortar área"}</button>
          </div>
        </div>
        {error && <p role="alert" className="text-sm text-[#991b1b]">{error}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <button type="button" disabled={busy} onClick={onCancel} className="min-h-11 flex-1 rounded border border-[#173B6C] px-4 text-sm text-[#173B6C] disabled:opacity-50">Cancelar</button>
          <button type="button" disabled={busy || !imageSize} onClick={() => void saveCrop()} className="min-h-11 flex-1 rounded bg-[#B58A43] px-4 text-sm font-semibold text-[#173B6C] disabled:opacity-50">{busy && !cropMode ? "Subiendo…" : "Guardar recorte"}</button>
        </div>
      </div>
    </Modal>
  );
}
