import { BRAND_LOGO_URL } from "@rozenblum/shared";
import LandingPage from "../features/LandingPage";
import { INSTITUTIONAL as firm } from "../lib/institutional";
import { getCourses, getFeatured, getHome } from "../lib/public-data";
import { areaPath } from "../lib/public-links";
import { firmId, JsonLd, publicMetadata, site } from "../lib/seo";

export const revalidate = 300;
const title = "Estudio Jurídico Rozenblum en Resistencia, Chaco";
const homeMetadata = publicMetadata("/", title,
  "Asesoramiento legal en Resistencia, Chaco. Conocé las áreas de práctica, el equipo de la Dra. Karin Rozenblum y los cursos de formación jurídica.");

export const metadata = { ...homeMetadata, title: { absolute: title } };

export default async function HomePage() {
  const [home, courses, featured] = await Promise.all([getHome(), getCourses(), getFeatured()]);
  return <>
    <JsonLd data={{
      "@type": "LegalService", "@id": firmId, name: firm.name, url: site + "/",
      logo: site + BRAND_LOGO_URL, image: home?.brand.heroImage,
      telephone: firm.phone, email: firm.email, hasMap: firm.mapsHref,
      address: { "@type": "PostalAddress", streetAddress: firm.address.split(",")[0],
        addressLocality: "Resistencia", addressRegion: "Chaco", addressCountry: "AR" },
      founder: { "@type": "Person", name: "Karin Rozenblum" }, foundingDate: "2004",
      sameAs: [firm.instagramHref, firm.tiktokHref, firm.youtubeHref],
      knowsAbout: home?.practiceAreas.map(area => ({ "@type": "Thing", name: area.title, url: site + areaPath(area) })),
    }} />
    <LandingPage initialHome={home} initialCourses={courses} initialFeatured={featured} />
  </>;
}
