"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { clearSession } from "../../lib/api";
import { BRAND_NAME } from "@rozenblum/shared";
import BrandLogo from "../ui/BrandLogo";

type ClassroomHeaderProps = {
  breadcrumb?: React.ReactNode;
  notificationCount?: number;
  notificationPanel?: React.ReactNode;
  notificationsLabel?: string;
  userInitials: string;
  userName: string;
};

export default function ClassroomHeader({ breadcrumb, notificationCount = 0, notificationPanel, notificationsLabel = "Notificaciones", userInitials, userName }: ClassroomHeaderProps) {
  const router = useRouter();
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const notificationRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showNotifications) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !notificationRef.current?.contains(event.target)) setShowNotifications(false);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowNotifications(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeEscape);
    };
  }, [showNotifications]);

  const logout = () => {
    clearSession();
    router.push("/");
  };

  return (
      <header className="relative z-40 flex h-[64px] shrink-0 items-center justify-between gap-2 px-3 sm:h-[70px] sm:px-6" style={{ backgroundColor: "#FAF8F5", borderBottom: "2px solid #B58A43" }}>
      <button onClick={() => router.push("/")} className="flex items-center gap-3">
        <BrandLogo className="h-9 w-auto object-contain" />
        <span className="hidden sm:block text-sm font-medium" style={{ color: "#173B6C", fontFamily: "'Cormorant Garamond', serif" }}>{BRAND_NAME}</span>
      </button>
      {breadcrumb && (
        <p className="text-xs hidden md:block" style={{ color: "#173B6C", opacity: 0.7 }}>
          {breadcrumb}
        </p>
      )}
      <div className="flex items-center gap-1 sm:gap-4">
        <div ref={notificationRef} className="relative">
          <button type="button" onClick={() => setShowNotifications((open) => !open)} aria-label={`${notificationsLabel}${notificationCount ? `, ${notificationCount} sin leer` : ""}`} aria-expanded={showNotifications} aria-haspopup="dialog" className="relative flex h-11 w-11 items-center justify-center rounded-full text-[#173B6C] transition-colors hover:bg-[#173B6C]/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#B58A43]">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-6 w-6" aria-hidden="true"><path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 01-3.46 0" /></svg>
          {notificationCount > 0 && (
            <span className="absolute right-0.5 top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#B58A43] px-1 text-[10px] font-bold text-[#FAF8F5]">{notificationCount > 99 ? "99+" : notificationCount}</span>
          )}
          </button>
          {showNotifications && <section role="dialog" aria-label={notificationsLabel} className="absolute right-0 top-12 z-[60] w-[min(22rem,calc(100vw-1rem))] overflow-hidden rounded-xl border border-[#173B6C]/10 bg-white shadow-2xl">{notificationPanel ?? <p className="px-4 py-6 text-center text-sm text-[#64748b]">No hay notificaciones.</p>}</section>}
        </div>
        <div className="relative">
            <button onClick={() => setShowUserMenu(!showUserMenu)} aria-label="Menú de usuario" aria-expanded={showUserMenu} className="flex min-h-11 items-center gap-2">
            <div className="w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold" style={{ backgroundColor: "#173B6C", color: "#B58A43" }}>{userInitials}</div>
            <span className="hidden sm:block text-xs" style={{ color: "#173B6C" }}>{userName}</span>
            <svg viewBox="0 0 24 24" fill="none" stroke="#173B6C" strokeWidth="2" className="w-4 h-4"><path d="M6 9l6 6 6-6" /></svg>
          </button>
          {showUserMenu && (
            <div className="absolute right-0 top-12 w-48 z-50 shadow-xl" style={{ backgroundColor: "#FAF8F5", border: "1px solid rgba(23,59,108,0.15)" }}>
              <button onClick={logout} className="block w-full text-left px-4 py-2.5 text-xs font-medium" style={{ color: "#B58A43" }}>Logout</button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
