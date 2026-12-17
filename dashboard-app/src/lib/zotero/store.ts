// The dashboard's side of the sync, in Supabase. Writes are quiet: the runner announces the
// change once, when the whole sync is done.
import { currentUserId, listAll, sb } from "../db.ts";
import type { LinkRow, Membership, SyncFolder, SyncPaper, SyncStore } from "./sync.ts";

const PAPER_COLUMNS = "id,title,authors,year,publication,abstract,doi,arxiv_id,pmid,url,zotero_key,zotero_pdf_key";

function ok<T extends { error: { message: string } | null }>(res: T): T {
  if (res.error) throw new Error(res.error.message);
  return res;
}
const table = (f: SyncFolder) => (f.kind === "project" ? { folders: "projects", members: "project_papers", id: "project_id" } : { folders: "paper_folders", members: "folder_papers", id: "folder_id" });

export const supabaseStore: SyncStore = {
  async load() {
    const [projects, folders, papers, inProject, inFolder, links] = await Promise.all([
      listAll<{ id: string; title: string; status: string; zotero_key: string | null; zotero_name: string | null }>("projects", "id,title,status,zotero_key,zotero_name", ["id"]),
      listAll<{ id: string; name: string; zotero_key: string | null; zotero_name: string | null }>("paper_folders", "id,name,zotero_key,zotero_name", ["id"]),
      listAll<SyncPaper>("papers", PAPER_COLUMNS, ["id"]),
      listAll<{ project_id: string; paper_id: string }>("project_papers", "project_id,paper_id", ["project_id", "paper_id"]),
      listAll<Membership>("folder_papers", "folder_id,paper_id", ["folder_id", "paper_id"]),
      listAll<LinkRow>("zotero_links", "collection_key,item_key,paper_id", ["collection_key", "item_key"]),
    ]);
    return {
      folders: [
        ...projects.map(({ title, status, ...p }): SyncFolder => ({ ...p, kind: "project", name: title, archived: status === "archived" })),
        ...folders.map((f): SyncFolder => ({ ...f, kind: "folder", archived: false })),
      ],
      papers,
      members: [...inProject.map((m) => ({ folder_id: m.project_id, paper_id: m.paper_id })), ...inFolder],
      links,
    };
  },

  async invalidate() {
    ok(await sb().from("zotero_account").update({ library_version: null }).eq("user_id", await currentUserId()));
  },

  async updateFolder(folder, { name, ...patch }) {
    const renamed = name === undefined ? {} : folder.kind === "project" ? { title: name } : { name };
    ok(await sb().from(table(folder).folders).update({ ...patch, ...renamed }).eq("id", folder.id));
  },

  async updatePaper(id, patch) {
    ok(await sb().from("papers").update(patch).eq("id", id));
  },

  async addPaper(values) {
    return ok(await sb().from("papers").insert(values).select(PAPER_COLUMNS).single()).data as unknown as SyncPaper;
  },

  async addMember(folder, paper_id) {
    const t = table(folder);
    ok(await sb().from(t.members).upsert({ [t.id]: folder.id, paper_id }, { onConflict: `${t.id},paper_id` }));
  },

  async removeMember(folder, paper_id) {
    const t = table(folder);
    ok(await sb().from(t.members).delete().match({ [t.id]: folder.id, paper_id }));
  },

  async saveLinks(rows) {
    if (rows.length) ok(await sb().from("zotero_links").upsert(rows, { onConflict: "user_id,collection_key,item_key" }));
  },

  async dropLinks(collection, items) {
    const q = sb().from("zotero_links").delete().eq("collection_key", collection);
    // Keys go in the address, so keep each request short.
    if (!items) ok(await q);
    else for (let i = 0; i < items.length; i += 100) ok(await sb().from("zotero_links").delete().eq("collection_key", collection).in("item_key", items.slice(i, i + 100)));
  },
};
