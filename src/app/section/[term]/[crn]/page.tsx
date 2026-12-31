import { notFound } from "next/navigation";
import { isCRN, isTermCode } from "@/lib/privacy";
import { SectionView } from "@/components/section-view";

export default async function SectionPage({ params }: { params: Promise<{ term: string; crn: string }> }) {
  const { term, crn } = await params;
  if (!isTermCode(term) || !isCRN(crn)) notFound();
  return <SectionView term={term} crn={crn} />;
}
