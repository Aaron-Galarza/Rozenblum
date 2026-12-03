"use client";

import { useEffect, useId, useRef, useState } from "react";
import { apiFetch, errorMessage, uploadGalleryImage, type GalleryImage, type GalleryPage, type ImageCategory } from "../../lib/api";
import { optimizedImage } from "../../lib/images";
import ImageCropDialog, { type ImageCropShape } from "./ImageCropDialog";
import ImageGalleryGrid from "./ImageGalleryGrid";

type ImagePickerProps = {
  category: ImageCategory;
  label: string;
  value: string;
  onChange: (url: string) => void;
  onUploadStateChange?: (busy: boolean) => void;
};

const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/avif"];

export default function ImagePicker({ category, label, value, onChange, onUploadStateChange }: ImagePickerProps) {
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [images, setImages] = useState<GalleryImage[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [galleryError, setGalleryError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [cropSource, setCropSource] = useState("");
  const [cropFileName, setCropFileName] = useState("imagen");
  const [error, setError] = useState("");
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    if (cropSource.startsWith("blob:")) URL.revokeObjectURL(cropSource);
  }, [cropSource]);

  const loadGallery = async (cursor?: string) => {
    setGalleryLoading(true);
    setGalleryError("");
    try {
      const page = await apiFetch<GalleryPage>(`/api/media/${category}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, { auth: true });
      setImages((current) => cursor ? [...current, ...page.images] : page.images);
      setNextCursor(page.nextCursor);
    } catch (cause) {
      setGalleryError(errorMessage(cause));
    } finally {
      setGalleryLoading(false);
    }
  };

  useEffect(() => {
    if (!galleryOpen) return;
    setImages([]);
    setNextCursor(null);
    void loadGallery();
    // Only fetch when opening the gallery or switching storage folders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [galleryOpen, category]);

  const openCrop = (source: string, fileName = "imagen") => {
    setError("");
    setCropFileName(fileName);
    setCropSource(source);
  };

  const chooseFile = (file?: File) => {
    if (!file) return;
    if (!ACCEPTED_IMAGE_TYPES.includes(file.type) || file.size === 0 || file.size > MAX_SOURCE_BYTES) {
      setError("Elegí una imagen PNG, JPEG, WebP o AVIF de hasta 8 MB.");
      return;
    }
    openCrop(URL.createObjectURL(file), file.name);
  };

  const cancelCrop = () => {
    setCropSource("");
    if (inputRef.current) inputRef.current.value = "";
  };

  const uploadCrop = async (blob: Blob) => {
    setUploading(true);
    onUploadStateChange?.(true);
    try {
      const filename = cropFileName.replace(/\.[^.]+$/, "") || "imagen";
      const file = new File([blob], `${filename}-recortada.jpg`, { type: "image/jpeg", lastModified: Date.now() });
      const uploaded = await uploadGalleryImage(category, file);
      setImages((current) => [uploaded, ...current.filter((image) => image.id !== uploaded.id)]);
      onChange(uploaded.url);
    } finally {
      setUploading(false);
      onUploadStateChange?.(false);
    }
  };

  const initialShape: ImageCropShape = category === "professors" ? "circle" : "square";

  return (
    <div className="space-y-3">
      <p className="text-xs font-medium uppercase tracking-wide text-[#173B6C]">{label}</p>
      {value && <div className={`relative overflow-hidden border border-[#d6c7aa] bg-white ${category === "professors" ? "h-24 w-24 rounded-full" : "h-24 w-36 rounded"}`}>
        <img src={optimizedImage(value, 320)} alt="Imagen seleccionada" className="h-full w-full object-cover" />
        <button type="button" onClick={() => openCrop(value)} disabled={uploading} aria-label={`Recortar ${label.toLowerCase()}`} title="Recortar imagen" className="absolute right-1 top-1 flex h-9 w-9 items-center justify-center rounded-full border border-white/80 bg-[#173B6C]/90 text-white shadow hover:bg-[#173B6C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B58A43] disabled:opacity-50">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-5 w-5"><path d="M7 3v12a2 2 0 0 0 2 2h12M17 21V9a2 2 0 0 0-2-2H3"/><path d="M14 14h.01M10 10h.01"/></svg>
        </button>
      </div>}

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setGalleryOpen((current) => !current)} aria-expanded={galleryOpen} className="min-h-11 rounded border border-[#B58A43] px-4 text-sm font-medium text-[#173B6C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#173B6C]">
          {galleryOpen ? "Ocultar galería" : "Elegir de galería"}
        </button>
        <label htmlFor={inputId} className="inline-flex min-h-11 cursor-pointer items-center rounded bg-[#B58A43] px-4 text-sm font-medium text-[#173B6C] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#173B6C]">
          Subir imagen
        </label>
        <input ref={inputRef} id={inputId} type="file" accept={ACCEPTED_IMAGE_TYPES.join(",")} disabled={uploading} onChange={(event) => chooseFile(event.target.files?.[0])} className="sr-only" aria-label={`Subir ${label.toLowerCase()}`} />
      </div>
      <p className="text-xs text-[#5b6780]">PNG, JPEG, WebP o AVIF. Recortá antes de subir; el archivo se guarda en el almacenamiento configurado (máximo 8 MB).</p>
      {error && <p role="alert" className="text-sm text-[#991b1b]">{error}</p>}

      {galleryOpen && <ImageGalleryGrid
        label={label}
        images={images}
        selectedUrl={value}
        loading={galleryLoading}
        error={galleryError}
        hasMore={Boolean(nextCursor)}
        onSelect={onChange}
        onLoadMore={() => { if (nextCursor) void loadGallery(nextCursor); }}
      />}

      {cropSource && <ImageCropDialog
        source={cropSource}
        label={label}
        initialShape={initialShape}
        onCancel={cancelCrop}
        onConfirm={uploadCrop}
      />}
    </div>
  );
}
