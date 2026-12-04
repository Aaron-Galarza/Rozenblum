"use client";

import { useRouter } from "next/navigation";
import { BRAND_NAME } from "@rozenblum/shared";
import BrandLogo from "../ui/BrandLogo";

type PublicHeaderProps = {
  onLogoClick?: () => void;
  rightSlot?: React.ReactNode;
};

export default function PublicHeader({ onLogoClick, rightSlot }: PublicHeaderProps) {
  const router = useRouter();

  return (
    <header
      className="sticky top-0 z-50 flex h-[68px] items-center justify-between gap-2 px-3 sm:px-6"
      style={{ backgroundColor: "#FAF8F5", borderBottom: "1px solid rgba(23,59,108,0.1)" }}
    >
      <button onClick={onLogoClick ?? (() => router.push("/"))} aria-label="Ir al inicio" className="flex min-h-11 min-w-0 shrink items-center gap-3">
        <BrandLogo className="h-9 w-auto max-w-[90px] object-contain sm:h-10 sm:max-w-none" />
        <span className="hidden sm:block text-sm font-medium" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>
          {BRAND_NAME}
        </span>
      </button>

      <div className="flex shrink-0 items-center gap-2 sm:gap-3">
        <button
          onClick={() => router.push("/")}
          className="flex min-h-11 items-center gap-1 text-xs font-medium underline underline-offset-2 transition-opacity hover:opacity-60"
          style={{ color: "#173B6C" }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5"><path d="M19 12H5M12 5l-7 7 7 7" /></svg>
          <span className="hidden min-[400px]:inline">Volver a Inicio</span><span className="min-[400px]:hidden">Inicio</span>
        </button>
        {rightSlot}
      </div>
    </header>
  );
}
