"use client";

import { useApp } from "@/lib/app-state";
import { TextInput } from "@/components/ui";
import { courseColorForCode, instructorDisplayName } from "@/lib/models";
import Link from "next/link";
import { useMemo, useState } from "react";

function ProfessorMark({ name }: { name: string }) {
  const color = courseColorForCode(name);
  return (
    <span
      className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-sm font-semibold"
      style={{ background: color.fill, color: color.stroke, boxShadow: `inset 0 0 0 1px ${color.stroke}` }}
    >
      {instructorDisplayName(name).slice(0, 1)}
    </span>
  );
}

export default function ProfessorsPage() {
  const { index, retryCatalog } = useApp();
  const [query, setQuery] = useState("");
  const people = useMemo(() => {
    if (!index) return [];
    const text = query.trim().toLowerCase();
    const list = text
      ? index.instructors.filter((person) => person.displayName.toLowerCase().includes(text) || person.name.toLowerCase().includes(text) || (person.email ?? "").toLowerCase().includes(text))
      : index.instructors;
    return list.slice(0, 80);
  }, [index, query]);

  if (!index) return <h1 className="text-3xl font-semibold tracking-tight">Professors</h1>;

  return (
    <div className="grid gap-4">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Professors</h1>
        <p className="text-muted">{index.instructors.length.toLocaleString()} people listed on sections this term.</p>
      </header>
      <TextInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by name" />
      <ul className="grid gap-2">
        {people.map((person) => (
          <li key={person.name}>
            <Link className="card flex items-center gap-3 p-4 hover:border-accent" href={`/professor/${encodeURIComponent(person.name)}`}>
              <ProfessorMark name={person.displayName} />
              <div className="min-w-0">
                <div className="font-semibold">{instructorDisplayName(person.name)}</div>
                <div className="text-sm text-muted">
                  {person.courseKeys.length} course{person.courseKeys.length === 1 ? "" : "s"} · {person.crns.length} sections
                  {person.email ? ` · ${person.email}` : ""}
                </div>
              </div>
            </Link>
          </li>
        ))}
      </ul>
      {!index.instructors.length ? (
        <div>
          <p role="status">No instructors are listed for this term.</p>
          <button className="btn mt-3" type="button" onClick={retryCatalog}>Retry directory</button>
        </div>
      ) : null}
      {index.instructors.length && query && !people.length ? <p role="status" className="state text-muted">No instructor matches that name.</p> : null}
      {!query && people.length ? <p className="text-sm text-muted">Showing the first 80. Type a name to narrow the list.</p> : null}
    </div>
  );
}
