"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { CourseDetailDTO } from "@rozenblum/shared";
import type { Course } from "../../types";
import PublicHeader from "../../components/layout/PublicHeader";
import CourseDetail from "./CourseDetail";
import CheckoutModal from "./CheckoutModal";
import { courseFromDTO } from "./index";
import { apiFetch, errorMessage } from "../../lib/api";
import { ErrorPanel, LoadingScreen } from "../../components/ui/AsyncState";

export default function CourseDetailPage({ slug, initialDetail }: { slug: string; initialDetail?: CourseDetailDTO }) {
  const [course, setCourse] = useState<Course | null>(() => initialDetail ? courseFromDTO(initialDetail.course) : null);
  const [professor, setProfessor] = useState<CourseDetailDTO["professor"] | null>(initialDetail?.professor ?? null);
  const [loading, setLoading] = useState(!initialDetail);
  const [error, setError] = useState("");
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [salesEnabled, setSalesEnabled] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await apiFetch<CourseDetailDTO>(`/api/courses/${encodeURIComponent(slug)}`);
      setCourse(courseFromDTO(data.course));
      setProfessor(data.professor);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void apiFetch<{ onDemandSales: boolean }>("/api/capabilities").then((capabilities) => setSalesEnabled(capabilities.onDemandSales)).catch(() => setSalesEnabled(false));
    if (new URLSearchParams(window.location.search).get("renovar") === "1") setCheckoutOpen(true);
    if (!initialDetail) void load();
  }, [load, initialDetail]);

  return (
    <div className="min-h-screen" style={{ backgroundColor: "#FAF8F5", fontFamily: "'Roboto', sans-serif" }}>
      {course && checkoutOpen && (
        <CheckoutModal
          course={course}
          onClose={() => setCheckoutOpen(false)}
        />
      )}

      <PublicHeader
        rightSlot={
          <Link href="/login"
            className="min-h-11 border px-3 py-2 text-xs font-medium tracking-widest transition-all duration-200 hover:brightness-110 sm:px-4"
            style={{ color: "#173B6C", borderColor: "#B58A43" }}
          >
            INICIAR SESIÓN
          </Link>
        }
      />

      {loading ? (
        <LoadingScreen label="Cargando curso..." />
      ) : error ? (
        <ErrorPanel title="Curso no disponible" message={error} onRetry={() => void load()} />
      ) : course ? (
        <CourseDetail
          course={course}
          professor={professor}
          onBuy={() => setCheckoutOpen(true)}
          salesEnabled={course.lifecycle !== "on-demand" || salesEnabled}
        />
      ) : null}

      <footer className="px-6 pb-28 pt-5 text-center lg:pb-5" style={{ backgroundColor: "#173B6C" }}>
        <p className="text-xs" style={{ color: "rgba(250,248,245,0.4)" }}>
          © {new Date().getFullYear()} Estudio Jurídico Rozenblum ·{" "}
          <Link href="/terminos-y-condiciones" className="hover:underline">Términos de Servicio</Link> ·{" "}
          <Link href="/politica-de-privacidad" className="hover:underline">Política de Privacidad</Link>
        </p>
      </footer>
    </div>
  );
}
