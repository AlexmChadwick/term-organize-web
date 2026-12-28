import { notFound } from "next/navigation";
import { catalogKey, isTermCode } from "@/lib/privacy";
import { CourseView } from "@/components/course-view";

export default async function CoursePage({ params }: { params: Promise<{ term: string; subject: string; number: string }> }) {
  const { term, subject, number } = await params;
  if (!isTermCode(term) || !catalogKey({ subject, number })) notFound();
  return <CourseView term={term} subject={subject.toUpperCase()} number={number.toUpperCase()} />;
}
