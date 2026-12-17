import { useState } from "react";
import { Link2, Pencil, Plus, Trash2, X } from "lucide-react";
import { insert, list, remove, update, useLoad } from "../../lib/db.ts";
import { go, setQuery, type Route } from "../../lib/route.ts";
import type { Paper, PaperStatus, ProjectPaper } from "../../lib/types.ts";
import { Modal } from "../../components/Modal.tsx";
import { useProjects } from "../../components/pickers.tsx";
import { useAllTags } from "../../components/TagInput.tsx";
import { confirmDanger, ErrorText, PageHeader, SearchBox, Select, Tabs } from "../../components/ui.tsx";
import { FolderPanel } from "./FolderPanel.tsx";
import { useFolders } from "./folders.ts";
import { LinkPaper } from "./LinkPaper.tsx";
import { PaperForm } from "./PaperForm.tsx";
import { PaperRows } from "./PaperRows.tsx";
import { FolderLink, SyncButton, SyncProblem } from "./Zotero.tsx";

type StatusTab = PaperStatus | "active" | "all";
type Sort = "added" | "year" | "title" | "rating";

export function PapersView({ route }: { route: Route }) {
  const status = (route.query.get("status") as StatusTab) || "active";
  const project = route.query.get("project") ?? "";
  const folder = route.query.get("folder") ?? "";
  const tag = route.query.get("tag") ?? "";
  const year = route.query.get("year") ?? "";
  const rating = route.query.get("rating") ?? "";
  const search = route.query.get("q") ?? "";
  const sort = (route.query.get("sort") as Sort) || "added";
  const [modal, setModal] = useState<"new" | "link" | null>(null);
  const [actionError, setActionError] = useState("");
  const { projects } = useProjects();
  const tags = useAllTags();
  const { folders, folderPapers, missing, error: folderError } = useFolders();

  const { data, error } = useLoad(async () => {
    const [papers, links] = await Promise.all([list<Paper>("papers"), list<ProjectPaper>("project_papers")]);
    return { papers, links };
  }, []);
  const papers = data?.papers ?? [];
  const years = [...new Set(papers.map((p) => p.year).filter((y): y is number => !!y))].sort((a, b) => b - a);

  const base = papers.filter(
    (p) =>
      (!project || data!.links.some((l) => l.project_id === project && l.paper_id === p.id)) &&
      (!folder || folderPapers.some((l) => l.folder_id === folder && l.paper_id === p.id)) &&
      (!tag || p.tags.includes(tag)) &&
      (!year || String(p.year) === year) &&
      (!rating || (p.rating ?? 0) >= Number(rating)) &&
      (!search ||
        [p.title, p.authors.join(" "), p.publication, p.abstract, p.summary, p.findings, p.doi, p.tags.join(" ")].join(" ").toLowerCase().includes(search.toLowerCase())),
  );
  const inTab = (p: Paper) => (status === "all" ? true : status === "active" ? p.status !== "archived" : p.status === status);
  const counts = Object.fromEntries((["to_read", "reading", "read", "to_cite"] as PaperStatus[]).map((s) => [s, base.filter((p) => p.status === s).length]));
  const shown = base.filter(inTab).sort((a, b) =>
    sort === "year" ? (b.year ?? 0) - (a.year ?? 0) : sort === "title" ? a.title.localeCompare(b.title) : sort === "rating" ? (b.rating ?? 0) - (a.rating ?? 0) : b.created_at.localeCompare(a.created_at),
  );

  const inFolder = folders.find((f) => f.id === folder);
  const inProject = projects.find((p) => p.id === project);
  const linked = project ? (data?.links ?? []).filter((l) => l.project_id === project) : folderPapers.filter((l) => l.folder_id === folder);
  const linkTable = project ? "project_papers" : "folder_papers";
  const link = (paper_id: string): Record<string, string> => (project ? { project_id: project, paper_id } : { folder_id: folder, paper_id });
  const run = (p: Promise<unknown>) => void p.then(() => setActionError(""), (e: Error) => setActionError(e.message));

  function renameFolder() {
    const name = window.prompt("Folder name", inFolder!.name)?.trim();
    if (name && name !== inFolder!.name) run(update("paper_folders", folder, { name }));
  }

  function deleteFolder() {
    if (!confirmDanger(`Delete the folder “${inFolder!.name}”? Its papers stay in your library, and the folder stays in Zotero.`)) return;
    run(remove("paper_folders", { id: folder }).then(() => go("papers")));
  }

  return (
    <section>
      <PageHeader
        section="papers"
        title="Papers"
        subtitle="Your reading library. Each paper is stored once and can be linked to any number of projects."
        actions={<><SyncButton /><button className="primary" onClick={() => setModal("new")}><Plus size={16} /> Paper</button></>}
      />
      <SyncProblem />
      <div className="library">
        <FolderPanel projects={projects} folders={folders} projectPapers={data?.links ?? []} folderPapers={folderPapers} total={papers.filter((p) => p.status !== "archived").length} project={project} folder={folder} missing={missing} />
        <div className="library-main">
          {(inFolder || inProject) && (
            <div className="section-head">
              <h2 className="section-title">{inFolder?.name ?? <a href={`#/projects/${project}`}>{inProject!.title}</a>}</h2>
              <span className="row">
                <FolderLink zoteroKey={(inFolder ?? inProject)!.zotero_key} />
                <button onClick={() => setModal("link")}><Link2 size={14} /> Add from library</button>
                {inFolder && <button className="icon" aria-label="Rename folder" onClick={renameFolder}><Pencil size={14} /></button>}
                {inFolder && <button className="icon danger" aria-label="Delete folder" onClick={deleteFolder}><Trash2 size={15} /></button>}
              </span>
            </div>
          )}
          <Tabs
            value={status}
            options={[["active", "Library"], ["to_read", "To read"], ["reading", "Reading"], ["read", "Read"], ["to_cite", "To cite"], ["archived", "Archived"]]}
            counts={counts}
            onChange={(v) => setQuery("status", v)}
          />
          <div className="filters">
            <SearchBox value={search} onChange={(v) => setQuery("q", v)} placeholder="Search title, authors, notes" />
            <Select label="Tag" allLabel="Any tag" value={tag} options={tags.map((t) => [t, `#${t}`] as [string, string])} onChange={(v) => setQuery("tag", v)} />
            <Select label="Year" allLabel="Any year" value={year} options={years.map((y) => [String(y), String(y)] as [string, string])} onChange={(v) => setQuery("year", v)} />
            <Select label="Rating" allLabel="Any rating" value={rating} options={[["3", "★★★ or more"], ["4", "★★★★ or more"], ["5", "★★★★★"]]} onChange={(v) => setQuery("rating", v)} />
            <Select label="Sort" value={sort} options={[["added", "Recently added"], ["year", "Year"], ["title", "Title"], ["rating", "Rating"]] as [Sort, string][]} onChange={(v) => setQuery("sort", v || undefined)} />
          </div>
          <ErrorText error={error || folderError || actionError} />
          <div className="card list-card">
            {data && (
              <PaperRows
                papers={shown}
                empty={papers.length && (project || folder) && !linked.length ? "No papers in this folder yet." : papers.length ? "No papers match these filters." : "Your library is empty. Add a paper by DOI, arXiv or PubMed id."}
                trailing={project || folder ? (p) => (
                  <button className="icon" aria-label={`Take ${p.title} out of this folder`} title="Take out of this folder (keeps the paper)" onClick={() => run(remove(linkTable, link(p.id)))}><X size={15} /></button>
                ) : undefined}
              />
            )}
          </div>
        </div>
      </div>
      {modal === "new" && (
        <Modal title="Add paper" wide onClose={() => setModal(null)}>
          <PaperForm presetProjectId={project || undefined} presetFolderId={folder || undefined} onDone={() => setModal(null)} />
        </Modal>
      )}
      {modal === "link" && (
        <Modal title="Add a paper from your library" onClose={() => setModal(null)}>
          <LinkPaper linked={linked.map((l) => l.paper_id)} onPick={(id) => insert(linkTable, link(id)).then(() => setModal(null))} />
        </Modal>
      )}
    </section>
  );
}
