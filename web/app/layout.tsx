import type { Metadata } from "next";
import { BRAND_LOGO_URL } from "@rozenblum/shared";
import "./globals.css";
import { INSTITUTIONAL } from "../lib/institutional";
import { site } from "../lib/seo";

export const metadata: Metadata = {
  icons: {
    icon: { url: BRAND_LOGO_URL, type: "image/png", sizes: "192x192" },
    apple: BRAND_LOGO_URL,
  },
  metadataBase: new URL(site),
  title: { default: INSTITUTIONAL.name, template: `%s | ${INSTITUTIONAL.name}` },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-AR">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="preconnect" href="https://res.cloudinary.com" />
      </head>
      <body>{children}</body>
    </html>
  );
}
