import { notFound } from "next/navigation";
import CourseDetailPage from "../../../features/catalog/CourseDetailPage";
import { getCourse, indexableCourse } from "../../../lib/public-data";
import { coursePath } from "../../../lib/public-links";
import { firmId, JsonLd, publicMetadata, site } from "../../../lib/seo";
import { INSTITUTIONAL } from "../../../lib/institutional";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  const detail = await getCourse(slug);
  if (!detail) return { title: "Curso", robots: { index: false } };
  const { course } = detail;
  return {
    ...publicMetadata(coursePath(slug), course.title, course.description, course.img),
    robots: { index: indexableCourse(course), follow: true },
  };
}

export default async function CursoPage({ params }: Props) {
  const { slug } = await params;
  const detail = await getCourse(slug);
  if (detail === null) notFound();
  const course = detail?.course;
  return <>
    {course && indexableCourse(course) && <JsonLd data={{
      "@type": "Course", name: course.title, description: course.description,
      url: site + coursePath(slug), image: course.img, inLanguage: "es-AR",
      provider: { "@type": "Organization", "@id": firmId, name: INSTITUTIONAL.name, url: site + "/" },
    }} />}
    <CourseDetailPage key={slug} slug={slug} initialDetail={detail} />
  </>;
}
