import { ProfessorView } from "@/components/professor-view";
import { RATE_MY_PROFESSORS_NOTE, professorRateMyProfessorsURL } from "@/lib/professor-rmp";

export default async function ProfessorPage({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const decoded = decodeURIComponent(name);
  const href = professorRateMyProfessorsURL(decoded);
  return (
    <div className="grid gap-4">
      <ProfessorView name={decoded} />
      <section className="card p-5">
        <a className="underline" href={href} target="_blank" rel="noreferrer">
          Search on Rate My Professors
        </a>
        <p className="mt-2 text-sm text-muted">{RATE_MY_PROFESSORS_NOTE}</p>
      </section>
    </div>
  );
}
