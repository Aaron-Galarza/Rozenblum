import type { MetadataRoute } from "next";
import { getCourses, getHome, indexableCourse } from "../lib/public-data";
import { areaPath, coursePath } from "../lib/public-links";
import { site } from "../lib/seo";

export const revalidate = 300;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [home, courses] = await Promise.all([getHome(), getCourses()]);
  const paths = new Set(["/", "/catalogo"]);
  home?.practiceAreas.forEach(area => paths.add(areaPath(area)));
  courses?.filter(indexableCourse).forEach(course => paths.add(coursePath(course.slug)));
  return Array.from(paths, path => ({ url: site + path }));
}
