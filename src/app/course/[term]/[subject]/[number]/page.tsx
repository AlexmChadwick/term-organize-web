import { CourseView } from "@/components/course-view";
import { TERM_CODE_PATTERN } from "@/lib/bundled-terms";

export default async function CoursePage({ params }: { params: Promise<{ term: string; subject: string; number: string }> }) {
  const { term, subject, number } = await params;
  if (!TERM_CODE_PATTERN.test(term)) {
    return <p role="alert" className="state text-bad">Invalid course link. The term code must have six digits.</p>;
  }
  return <CourseView term={term} subject={decodeURIComponent(subject).toUpperCase()} number={decodeURIComponent(number).toUpperCase()} />;
}
