import type { Metadata } from "next";
import { BRAND_LOGO_URL } from "@rozenblum/shared";
import { INSTITUTIONAL as firm } from "./institutional";

function siteOrigin() {
  try {
    const url = new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://rozenblum.vercel.app");
    if (["https:", "http:"].includes(url.protocol)) return url.origin;
  } catch { /* Use the deployed public origin when configuration is incomplete. */ }
  return "https://rozenblum.vercel.app";
}

export const site = siteOrigin();
export const firmId = site + "/#estudio";

export function publicMetadata(path: string, title: string, description: string, image = BRAND_LOGO_URL): Metadata {
  const url = site + path;
  const preview = image && URL.canParse(image, site) ? new URL(image, site) : null;
  const safePreview = preview && !preview.username && !preview.password &&
    (preview.origin === site || preview.origin === "https://res.cloudinary.com");
  const images = [safePreview ? preview.href : site + BRAND_LOGO_URL];
  return {
    title, description, alternates: { canonical: url },
    openGraph: { type: "website", locale: "es_AR", siteName: firm.name, url, title, description, images },
    twitter: { card: "summary", title, description, images },
  };
}

export function JsonLd({ data }: { data: Record<string, unknown> }) {
  const json = JSON.stringify({ "@context": "https://schema.org", ...data }).replace(/</g, "\\u003c");
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
