import CatalogPage from "../../features/catalog/index";
import { getCourses } from "../../lib/public-data";
import { publicMetadata } from "../../lib/seo";

export const revalidate = 300;
export const metadata = publicMetadata("/catalogo", "Cursos de capacitación jurídica online",
  "Consultá los programas, docentes, duración y precios de los cursos del Estudio Jurídico Rozenblum.");

export default async function CatalogoPage() {
  return <CatalogPage initialCourses={await getCourses()} />;
}
