import { listAll, useLoad } from "../../lib/db.ts";
import type { FolderPaper, PaperFolder } from "../../lib/types.ts";
import { isMissingTable } from "../../lib/zotero/index.ts";

/** Personal folders and what is in them. `missing` until 009_zotero.sql has been run. */
export function useFolders() {
  const { data, error } = useLoad(async () => {
    const [folders, folderPapers] = await Promise.all([
      listAll<PaperFolder>("paper_folders", "id,name,zotero_key", ["name", "id"]),
      listAll<FolderPaper>("folder_papers", "folder_id,paper_id", ["folder_id", "paper_id"]),
    ]);
    return { folders, folderPapers };
  }, []);
  const missing = isMissingTable(error);
  return { folders: data?.folders ?? [], folderPapers: data?.folderPapers ?? [], missing, error: missing ? "" : error };
}
