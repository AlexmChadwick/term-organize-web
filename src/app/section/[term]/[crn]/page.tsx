import { SectionView } from "@/components/section-view";
import { TERM_CODE_PATTERN } from "@/lib/bundled-terms";

export default async function SectionPage({ params }: { params: Promise<{ term: string; crn: string }> }) {
  const { term, crn } = await params;
  if (!TERM_CODE_PATTERN.test(term)) {
    return <p role="alert" className="state text-bad">Invalid section link. The term code must have six digits.</p>;
  }
  return <SectionView term={term} crn={decodeURIComponent(crn)} />;
}
