import { useState } from "react";
import { Folder, FolderKanban, Library, Plus } from "lucide-react";
import { insert } from "../../lib/db.ts";
import { href } from "../../lib/route.ts";
import type { FolderPaper, PaperFolder, Project, ProjectPaper } from "../../lib/types.ts";
import { addFromZotero, useSyncStatus } from "../../lib/zotero/index.ts";
import { ErrorText } from "../../components/ui.tsx";

/** Projects and personal folders, the same list Zotero shows. */
export function FolderPanel({ projects, folders, projectPapers, folderPapers, total, project, folder, missing }: {
  projects: Project[];
  folders: PaperFolder[];
  projectPapers: ProjectPaper[];
  folderPapers: FolderPaper[];
  total: number;
  project: string;
  folder: string;
  missing: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const { result, running } = useSyncStatus();
  const inProject = (id: string) => projectPapers.filter((l) => l.project_id === id).length;
  const shownProjects = projects.filter((p) => p.status !== "archived" || p.id === project);
  // Hide the ones added since the last sync.
  const onlyInZotero = (result?.onlyInZotero ?? []).filter((c) => !folders.some((f) => f.zotero_key === c.key));

  async function create() {
    if (!name.trim()) return setAdding(false);
    try {
      await insert("paper_folders", { name: name.trim() });
      setName("");
      setAdding(false);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const row = (key: string, to: string, on: boolean, Icon: typeof Folder, label: string, count: number) => (
    <li key={key}>
      <a href={to} className={on ? "on" : ""} aria-current={on ? "true" : undefined}><Icon size={15} /> <span className="folder-name">{label}</span> <span className="muted small">{count}</span></a>
    </li>
  );

  return (
    <aside className="card folder-panel" aria-label="Folders">
      <ul>{row("all", href("papers"), !project && !folder, Library, "All papers", total)}</ul>
      {shownProjects.length > 0 && (
        <>
          <h3>Projects</h3>
          <ul>{shownProjects.map((p) => row(p.id, href("papers", { project: p.id }), project === p.id, FolderKanban, p.title, inProject(p.id)))}</ul>
        </>
      )}
      {missing ? (
        <p className="muted small">To use your own folders and Zotero, run <code>009_zotero.sql</code> in Supabase first.</p>
      ) : (
        <>
          <div className="folder-head">
            <h3>My folders</h3>
            <button className="icon" aria-label="New folder" onClick={() => setAdding(true)}><Plus size={15} /></button>
          </div>
          <ul>
            {folders.map((f) => row(f.id, href("papers", { folder: f.id }), folder === f.id, Folder, f.name, folderPapers.filter((l) => l.folder_id === f.id).length))}
          </ul>
          {adding && (
            <form className="row" onSubmit={(e) => { e.preventDefault(); void create(); }}>
              <input autoFocus aria-label="Folder name" placeholder="Folder name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setAdding(false)} />
              <button className="small">Add</button>
            </form>
          )}
          {folders.length === 0 && !adding && <p className="muted small">For papers outside a project, such as “To discuss”.</p>}
          <ErrorText error={error} />
        </>
      )}
      {onlyInZotero.length > 0 && (
        <details>
          <summary>Only in Zotero ({onlyInZotero.length})</summary>
          <ul>
            {onlyInZotero.map((c) => (
              <li key={c.key} className="only-zotero">
                <span className="folder-name">{c.path}</span>
                <button className="small" disabled={running} onClick={() => void addFromZotero(c).catch((e: Error) => setError(e.message))}>Show here</button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </aside>
  );
}
