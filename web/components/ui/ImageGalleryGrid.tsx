"use client";

export type ImageGalleryAsset = {
  id: string;
  url: string;
  thumbnailUrl: string;
};

type ImageGalleryGridProps = {
  label: string;
  images: ImageGalleryAsset[];
  selectedUrl: string;
  loading: boolean;
  error?: string;
  hasMore: boolean;
  onSelect: (url: string) => void;
  onLoadMore: () => void;
};

/** UI-only image grid. Fetching and storage stay in the consuming app. */
export default function ImageGalleryGrid({
  label,
  images,
  selectedUrl,
  loading,
  error,
  hasMore,
  onSelect,
  onLoadMore,
}: ImageGalleryGridProps) {
  return (
    <div className="max-h-80 overflow-y-auto rounded border border-[#d6c7aa] p-3" aria-label={`Galería de ${label.toLowerCase()}`}>
      {loading && images.length === 0 && <p role="status" className="text-sm text-[#173B6C]">Cargando imágenes…</p>}
      {error && <p role="alert" className="mb-2 text-sm text-[#991b1b]">{error}</p>}
      {!loading && images.length === 0 && !error && <p className="text-sm text-[#5b6780]">Todavía no hay imágenes en esta carpeta.</p>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {images.map((image, index) => (
          <button
            key={image.id}
            type="button"
            onClick={() => onSelect(image.url)}
            aria-label={`Seleccionar imagen ${index + 1} de ${images.length}`}
            aria-pressed={selectedUrl === image.url}
            className={`min-h-20 overflow-hidden rounded border-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#173B6C] ${selectedUrl === image.url ? "border-[#B58A43]" : "border-transparent"}`}
          >
            <img src={image.thumbnailUrl} alt="" loading="lazy" className="aspect-[4/3] w-full object-cover" />
          </button>
        ))}
      </div>
      {hasMore && <button type="button" disabled={loading} onClick={onLoadMore} className="mt-3 min-h-11 w-full rounded border border-[#B58A43] px-4 text-sm text-[#173B6C] disabled:opacity-50">{loading ? "Cargando…" : "Ver más"}</button>}
    </div>
  );
}
