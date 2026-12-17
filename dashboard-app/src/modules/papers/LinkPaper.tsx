import { useState } from "react";
import { list, useLoad } from "../../lib/db.ts";
import type { Paper } from "../../lib/types.ts";
import { ErrorText } from "../../components/ui.tsx";

/** Pick a paper from the library that is not in the project or folder yet. */
export function LinkPaper({ linked, onPick }: { linked: string[]; onPick: (paperId: string) => Promise<unknown> }) {
  const { data: papers = [] } = useLoad(() => list<Paper>("papers", { order: [["title"]] }), []);
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const options = papers.filter((p) => !linked.includes(p.id) && (!q || `${p.title} ${p.authors.join(" ")} ${p.doi ?? ""}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="form">
      <input autoFocus placeholder="Search your library" aria-label="Search papers" value={q} onChange={(e) => setQ(e.target.value)} />
      <ErrorText error={error} />
      <ul className="pick-list">
        {options.slice(0, 50).map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => void onPick(p.id).catch((e: Error) => setError(e.message))}>
              <strong>{p.title}</strong>
              <span className="muted small">{[p.authors[0], p.year].filter(Boolean).join(" · ")}</span>
            </button>
          </li>
        ))}
        {options.length === 0 && <li className="muted small">{papers.length ? "No matching papers that aren’t already linked." : "Your library is empty."}</li>}
      </ul>
    </div>
  );
}
