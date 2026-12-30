import type { MetadataRoute } from "next";
import { site } from "../lib/seo";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/alumno", "/profesor", "/login", "/confirmacion", "/redes$"] },
    sitemap: site + "/sitemap.xml",
  };
}
