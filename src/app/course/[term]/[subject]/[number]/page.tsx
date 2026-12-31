import { CourseView } from "@/components/course-view";
import { catalogKey, isTermCode } from "@/lib/privacy";
import { notFound } from "next/navigation";

export default async function CoursePage({ params }: { params: Promise<{ term: string; subject: string; number: string }> }) {
  const { term, subject, number } = await params;
  const key = catalogKey({ subject: subject.toUpperCase(), number: number.toUpperCase() });
  if (!isTermCode(term) || !key) notFound();
  return <CourseView term={term} subject={key.subject} number={key.number} />;
}
