import { notFound } from "next/navigation";
import PublicHeader from "../../../components/layout/PublicHeader";
import { getHome } from "../../../lib/public-data";
import { areaPath, areaSlug } from "../../../lib/public-links";
import { firmId, JsonLd, publicMetadata, site } from "../../../lib/seo";
import { INSTITUTIONAL as firm } from "../../../lib/institutional";

type Props = { params: Promise<{ slug: string }> };

export const revalidate = 300;

export async function generateStaticParams() {
  const home = await getHome();
  return home?.practiceAreas.map(area => ({ slug: areaSlug(area) })) ?? [];
}

async function findArea({ params }: Props) {
  const { slug } = await params;
  const home = await getHome();
  if (!home) throw new Error("No se pudieron consultar las áreas de práctica.");
  const area = home.practiceAreas.find(item => areaSlug(item) === slug);
  if (!area) notFound();
  return area;
}

export async function generateMetadata(props: Props) {
  const area = await findArea(props);
  return publicMetadata(areaPath(area), area.title + " en Resistencia, Chaco", area.desc);
}

export default async function AreaPage(props: Props) {
  const area = await findArea(props);
  return <>
    <PublicHeader />
    <main className="mx-auto max-w-3xl px-5 py-12 text-navy sm:py-20">
      <JsonLd data={{
        "@type": "Service", name: area.title, description: area.desc, url: site + areaPath(area),
        provider: { "@type": "LegalService", "@id": firmId, name: firm.name, url: site + "/" },
      }} />
      <a href="/#areas" className="text-sm underline underline-offset-4">Áreas de práctica</a>
      <h1 className="my-6 text-balance font-serif text-4xl font-medium sm:text-5xl">{area.title}</h1>
      <p className="text-lg leading-relaxed">{area.desc}</p>
      {area.casos.map(({ id, q, a }) => (
        <section key={id} className="mt-8 border-t border-navy/15 pt-6">
          <h2 className="font-serif text-2xl font-medium">{q}</h2>
          <p className="mt-3 whitespace-pre-line leading-relaxed">{a}</p>
        </section>
      ))}
      <footer className="mt-10 border-t border-gold pt-6">
        <p className="font-medium">{firm.name}</p>
        <address className="my-3 not-italic">{firm.address} · <a className="underline" href={firm.phoneHref}>{firm.phone}</a></address>
        <a className="inline-block bg-navy px-6 py-3 text-white" href="/#contacto">Consultar al estudio</a>
      </footer>
    </main>
  </>;
}
