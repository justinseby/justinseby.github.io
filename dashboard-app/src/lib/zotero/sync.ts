// Two-way sync of paper folders. Each project and personal folder is one Zotero collection, and
// the papers in it are kept the same on both sides.
//
// For every folder three things are compared: who is in it here, who is in it in Zotero, and who
// was in it on both sides last time (the links). A paper missing on one side was removed there if
// it was linked before, and is new on the other side if it was not.
//
// Nothing is ever deleted: removing only takes a paper out of a folder. Every step can be
// interrupted and repeated safely.
import type { ZItem, ZoteroApi } from "./api.ts";
import { fromZotero, isPaper, isPdf, normalTitle, samePaper, toZotero, type PaperFields } from "./convert.ts";

export interface SyncFolder {
  kind: "project" | "folder";
  id: string;
  name: string;
  zotero_key: string | null;
  zotero_name: string | null;
  /** Archived projects keep syncing if they are linked, but get no new Zotero folder. */
  archived: boolean;
}
export interface SyncPaper extends PaperFields {
  id: string;
  zotero_key: string | null;
  zotero_pdf_key: string | null;
}
export interface LinkRow {
  collection_key: string;
  item_key: string;
  paper_id: string | null;
}
export interface Membership {
  folder_id: string;
  paper_id: string;
}

/** Where the dashboard's side lives: Supabase in the app, memory in the tests. */
export interface SyncStore {
  load(): Promise<{ folders: SyncFolder[]; papers: SyncPaper[]; members: Membership[]; links: LinkRow[] }>;
  /** Forget the last seen library version, so that an interrupted sync starts over in full. */
  invalidate(): Promise<void>;
  updateFolder(folder: SyncFolder, patch: { name?: string; zotero_key?: string | null; zotero_name?: string | null }): Promise<void>;
  updatePaper(id: string, patch: { zotero_key?: string; zotero_pdf_key?: string | null }): Promise<void>;
  addPaper(values: PaperFields & { zotero_key: string; zotero_pdf_key: string | null }): Promise<SyncPaper>;
  addMember(folder: SyncFolder, paperId: string): Promise<void>;
  removeMember(folder: SyncFolder, paperId: string): Promise<void>;
  saveLinks(rows: LinkRow[]): Promise<void>;
  /** All links of a collection, or only those of the given items. */
  dropLinks(collection: string, items?: string[]): Promise<void>;
}

export interface SyncResult {
  /** Library version this sync saw in full; null when the next one has to read everything again. */
  version: number | null;
  addedHere: number;
  addedInZotero: number;
  removedHere: number;
  removedInZotero: number;
  failed: number;
  /** PDFs lying in a folder without any paper details; they cannot be listed here. */
  loosePdfs: number;
  /** Zotero collections without a counterpart here. */
  onlyInZotero: { key: string; name: string; path: string }[];
  /** Whether anything in the dashboard was changed. */
  changedHere: boolean;
}

export async function syncZotero({ api, store, lastVersion, confirmRemovals }: {
  api: ZoteroApi;
  store: SyncStore;
  lastVersion: number | null;
  /** Asked before many papers leave their folders; return false to stop. */
  confirmRemovals: (count: number) => boolean;
}): Promise<SyncResult> {
  const { folders, papers, members, links } = await store.load();
  const first = await api.collections();
  const live = new Map(first.collections.map((c) => [c.key, c]));
  const result: SyncResult = { version: null, addedHere: 0, addedInZotero: 0, removedHere: 0, removedInZotero: 0, failed: 0, loosePdfs: 0, onlyInZotero: [], changedHere: false };
  let wroteZotero = false;
  let newMatch = false;

  const updateFolder = async (f: SyncFolder, patch: Parameters<SyncStore["updateFolder"]>[1]) => {
    await store.updateFolder(f, patch);
    Object.assign(f, patch);
    result.changedHere = true;
  };
  const forget = async (collection: string) => {
    if (!links.some((l) => l.collection_key === collection)) return;
    await store.dropLinks(collection);
    links.splice(0, links.length, ...links.filter((l) => l.collection_key !== collection));
  };

  // ── 1. Folders ────────────────────────────────────────────────────────────

  // A collection that was deleted in Zotero is made again below rather than emptying the folder here.
  for (const f of folders) {
    if (f.zotero_key && !live.has(f.zotero_key)) {
      await store.invalidate();
      await forget(f.zotero_key);
      await updateFolder(f, { zotero_key: null, zotero_name: null });
    }
  }
  // Links of folders that no longer exist here would look like removals if the folder came back.
  const used = new Set(folders.map((f) => f.zotero_key).filter((k): k is string => !!k));
  for (const c of new Set(links.map((l) => l.collection_key))) if (!used.has(c)) await forget(c);

  for (const f of folders) {
    const c = f.zotero_key ? live.get(f.zotero_key) : undefined;
    if (!c || c.name === f.name.trim()) continue;
    if (f.zotero_name === f.name.trim()) {
      await updateFolder(f, { name: c.name, zotero_name: c.name }); // renamed in Zotero
    } else {
      const [r] = await api.write("collections", [{ key: c.key, version: c.version, name: f.name.trim() }]);
      wroteZotero = true;
      if (r.error) result.failed++;
      else await updateFolder(f, { zotero_name: f.name.trim() });
    }
  }

  const toCreate: SyncFolder[] = [];
  for (const f of folders.filter((x) => !x.zotero_key && !x.archived)) {
    const match = first.collections.find((c) => !c.parent && !used.has(c.key) && normalTitle(c.name) === normalTitle(f.name));
    if (match) {
      used.add(match.key);
      newMatch = true;
      await store.invalidate();
      await updateFolder(f, { zotero_key: match.key, zotero_name: match.name });
    } else toCreate.push(f);
  }
  if (toCreate.length) {
    const made = await api.write("collections", toCreate.map((f) => ({ name: f.name.trim(), parentCollection: false })));
    wroteZotero = true;
    for (const [i, f] of toCreate.entries()) {
      if (!made[i].key) result.failed++;
      else {
        used.add(made[i].key!);
        await updateFolder(f, { zotero_key: made[i].key, zotero_name: f.name.trim() });
      }
    }
  }
  const path = (c: { name: string; parent: string | null }): string => {
    const parent = c.parent ? live.get(c.parent) : undefined;
    return parent ? `${path(parent)} / ${c.name}` : c.name;
  };
  result.onlyInZotero = first.collections.filter((c) => !used.has(c.key)).map((c) => ({ key: c.key, name: c.name, path: path(c) })).sort((a, b) => a.path.localeCompare(b.path));

  // ── 2. What is in each Zotero folder ──────────────────────────────────────

  const linked = folders.filter((f) => f.zotero_key);
  const linkedItems = new Map(linked.map((f) => [f.zotero_key!, new Set<string>()]));
  for (const l of links) linkedItems.get(l.collection_key)?.add(l.item_key);

  const remote = new Map<string, Set<string>>();
  const items = new Map<string, ZItem>();
  const pdfOf = new Map<string, string>();
  if (first.version === lastVersion && !wroteZotero && !newMatch) {
    for (const [c, keys] of linkedItems) remote.set(c, new Set(keys)); // nothing changed in Zotero
  } else {
    let version = wroteZotero ? undefined : first.version;
    for (const f of linked) {
      const r = await api.collectionItems(f.zotero_key!, version);
      version = r.version;
      remote.set(f.zotero_key!, new Set(r.items.filter(isPaper).map((i) => i.key)));
      for (const i of r.items) {
        if (isPaper(i)) items.set(i.key, i);
        else if (isPdf(i) && !i.data.parentItem) result.loosePdfs++;
        else if (isPdf(i) && !pdfOf.has(i.data.parentItem)) pdfOf.set(i.data.parentItem, i.key);
      }
    }
  }

  // ── 3. Compare ────────────────────────────────────────────────────────────

  const byId = new Map(papers.map((p) => [p.id, p]));
  const byKey = new Map(papers.filter((p) => p.zotero_key).map((p) => [p.zotero_key!, p]));
  const linkPaper = new Map(links.map((l) => [l.item_key, l.paper_id]));
  const matches = new Map<string, SyncPaper | undefined>();
  /** The dashboard paper a Zotero item stands for. Duplicate items can share one paper. */
  const paperOf = (key: string): SyncPaper | undefined => {
    if (matches.has(key)) return matches.get(key);
    let p = byKey.get(key) ?? byId.get(linkPaper.get(key) ?? "");
    const item = items.get(key);
    if (!p && item && !linkPaper.has(key)) {
      const fields = fromZotero(item);
      p = papers.find((x) => samePaper(x, fields));
    }
    matches.set(key, p);
    return p;
  };

  const pull: { folder: SyncFolder; item: string }[] = [];
  const removeHere: { folder: SyncFolder; paper: SyncPaper; items: string[] }[] = [];
  const push: { folder: SyncFolder; paper: SyncPaper }[] = [];
  const removeThere: { collection: string; item: string }[] = [];
  const agreed: LinkRow[] = [];
  const gone: { collection: string; items: string[] }[] = [];

  for (const folder of linked) {
    const c = folder.zotero_key!;
    const there = remote.get(c)!;
    const before = linkedItems.get(c)!;
    const here = new Set(members.filter((m) => m.folder_id === folder.id).map((m) => m.paper_id));
    const keysOf = new Map<string, string[]>();

    for (const key of there) {
      const p = paperOf(key);
      if (p) keysOf.set(p.id, [...(keysOf.get(p.id) ?? []), key]);
      else if (before.has(key)) removeThere.push({ collection: c, item: key }); // paper deleted here
      else pull.push({ folder, item: key });
    }
    for (const [paperId, keys] of keysOf) {
      if (here.has(paperId)) agreed.push(...keys.filter((k) => !before.has(k)).map((k) => ({ collection_key: c, item_key: k, paper_id: paperId })));
      else if (keys.some((k) => before.has(k))) removeThere.push(...keys.map((k) => ({ collection: c, item: k })));
      else pull.push(...keys.map((item) => ({ folder, item })));
    }
    const stale = [...before].filter((k) => !there.has(k));
    for (const paperId of here) {
      if (keysOf.has(paperId)) continue;
      const paper = byId.get(paperId)!;
      const old = stale.filter((k) => k === paper.zotero_key || linkPaper.get(k) === paperId);
      if (old.length) removeHere.push({ folder, paper, items: old });
      else push.push({ folder, paper });
    }
    const waiting = new Set(removeHere.filter((r) => r.folder === folder).flatMap((r) => r.items));
    gone.push({ collection: c, items: stale.filter((k) => !waiting.has(k)) });
  }

  const removals = removeHere.length + removeThere.length;
  if (removals > 10 && !confirmRemovals(removals)) {
    throw new Error(`Paused: ${removals} papers would be taken out of their folders. Press Sync to review.`);
  }

  // ── 4. Bring the dashboard up to date ─────────────────────────────────────

  for (const { folder, item } of pull) {
    let p = matches.get(item);
    if (!p) {
      const fields = fromZotero(items.get(item)!);
      p = papers.find((x) => samePaper(x, fields)); // may have been added a moment ago
      if (!p) {
        p = await store.addPaper({ ...fields, zotero_key: item, zotero_pdf_key: pdfOf.get(item) ?? null });
        papers.push(p);
        byId.set(p.id, p);
        byKey.set(item, p);
      }
      matches.set(item, p);
    }
    if (!members.some((m) => m.folder_id === folder.id && m.paper_id === p.id)) {
      await store.addMember(folder, p.id);
      members.push({ folder_id: folder.id, paper_id: p.id });
      result.addedHere++;
    }
    agreed.push({ collection_key: folder.zotero_key!, item_key: item, paper_id: p.id });
  }
  for (const { folder, paper, items: old } of removeHere) {
    await store.removeMember(folder, paper.id);
    await store.dropLinks(folder.zotero_key!, old);
    result.removedHere++;
  }
  for (const g of gone) if (g.items.length) await store.dropLinks(g.collection, g.items);
  if (agreed.length) await store.saveLinks(agreed);

  // Remember which item, and which PDF, each paper opens.
  for (const key of items.keys()) {
    const p = paperOf(key);
    if (!p) continue;
    const pdf = pdfOf.get(key) ?? null;
    if (p.zotero_key !== key && (!p.zotero_key || !items.has(p.zotero_key))) {
      await store.updatePaper(p.id, { zotero_key: key, zotero_pdf_key: pdf });
      byKey.delete(p.zotero_key ?? "");
      byKey.set(key, p);
      Object.assign(p, { zotero_key: key, zotero_pdf_key: pdf });
      result.changedHere = true;
    } else if (p.zotero_key === key && p.zotero_pdf_key !== pdf) {
      await store.updatePaper(p.id, { zotero_pdf_key: pdf });
      p.zotero_pdf_key = pdf;
      result.changedHere = true;
    }
  }
  if (result.addedHere || result.removedHere) result.changedHere = true;

  // ── 5. Bring Zotero up to date ────────────────────────────────────────────

  const adds = new Map<string, { paper: SyncPaper; collections: string[] }>();
  for (const { folder, paper } of push) {
    const a = adds.get(paper.id) ?? { paper, collections: [] };
    a.collections.push(folder.zotero_key!);
    adds.set(paper.id, a);
  }
  const removes = new Map<string, string[]>();
  for (const r of removeThere) removes.set(r.item, [...(removes.get(r.item) ?? []), r.collection]);

  if (adds.size || removes.size) {
    const keys = new Set([...removes.keys(), ...[...adds.values()].map((a) => a.paper.zotero_key).filter((k): k is string => !!k)]);
    const current = new Map((await api.itemsByKey([...keys])).map((i) => [i.key, i]));
    const changes = new Map<string, { item: ZItem; add: string[]; remove: string[]; paper?: SyncPaper }>();
    const create: { paper: SyncPaper; collections: string[] }[] = [];

    for (const [key, collections] of removes) {
      const item = current.get(key);
      if (item) changes.set(key, { item, add: [], remove: collections });
      else for (const c of collections) await store.dropLinks(c, [key]);
    }
    for (const { paper, collections } of adds.values()) {
      let item = paper.zotero_key ? current.get(paper.zotero_key) : undefined;
      if (!item) {
        // Already in the library, just not in this folder? Then use it instead of adding a copy.
        const words = normalTitle(paper.title).split(" ").slice(0, 8).join(" ");
        item = (words ? await api.searchTop(words) : []).find((i) => isPaper(i) && !(byKey.has(i.key) && byKey.get(i.key) !== paper) && samePaper(paper, fromZotero(i)));
        if (item) {
          await store.updatePaper(paper.id, { zotero_key: item.key, zotero_pdf_key: null });
          Object.assign(paper, { zotero_key: item.key, zotero_pdf_key: null });
          byKey.set(item.key, paper);
          result.changedHere = true;
        }
      }
      if (!item) create.push({ paper, collections });
      else {
        const c = changes.get(item.key) ?? { item, add: [], remove: [] };
        changes.set(item.key, { ...c, add: collections, paper });
      }
    }

    const changed = [...changes.values()];
    if (changed.length) {
      wroteZotero = true;
      const res = await api.write(
        "items",
        changed.map(({ item, add, remove }) => ({
          key: item.key,
          version: item.version,
          collections: [...new Set([...(item.data.collections as string[]), ...add])].filter((c) => !remove.includes(c)),
        })),
      );
      for (const [i, { item, add, remove, paper }] of changed.entries()) {
        if (res[i].error) {
          result.failed++;
          continue;
        }
        if (paper) await store.saveLinks(add.map((c) => ({ collection_key: c, item_key: item.key, paper_id: paper.id })));
        for (const c of remove) await store.dropLinks(c, [item.key]);
        result.addedInZotero += add.length;
        result.removedInZotero += remove.length;
      }
    }
    if (create.length) {
      wroteZotero = true;
      const res = await api.write("items", create.map((x) => toZotero(x.paper, x.collections)));
      for (const [i, { paper, collections }] of create.entries()) {
        const key = res[i].key;
        if (!key) {
          result.failed++;
          continue;
        }
        await store.updatePaper(paper.id, { zotero_key: key, zotero_pdf_key: null });
        await store.saveLinks(collections.map((c) => ({ collection_key: c, item_key: key, paper_id: paper.id })));
        result.addedInZotero += collections.length;
        result.changedHere = true;
      }
    }
  }

  // After writing, the next sync reads everything once more, so nothing done meanwhile is missed.
  result.version = wroteZotero || result.failed ? null : first.version;
  return result;
}
