// The Zotero connection as the app sees it: connect, disconnect, when to sync, and its status.
import { useEffect, useSyncExternalStore } from "react";
import { CHANGED, currentUserId, emitChange, insert, list, sb, upsert, useLoad } from "../db.ts";
import type { Paper } from "../types.ts";
import { LibraryChanged, ZoteroApi } from "./api.ts";
import { supabaseStore } from "./store.ts";
import { syncZotero, type SyncResult } from "./sync.ts";

interface Account {
  api_key: string;
  zotero_user_id: number;
  username: string;
  library_version: number | null;
  synced_at: string | null;
}

export interface SyncStatus {
  running: boolean;
  error: string;
  result: SyncResult | null;
  finishedAt: Date | null;
}

let status: SyncStatus = { running: false, error: "", result: null, finishedAt: null };
const listeners = new Set<() => void>();
function setStatus(patch: Partial<SyncStatus>) {
  status = { ...status, ...patch };
  listeners.forEach((l) => l());
}
export const useSyncStatus = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
  );

/** The tables of 009_zotero.sql are not there yet. */
export const isMissingTable = (message: string) => /could not find the table|relation .* does not exist/i.test(message);

async function account(): Promise<Account | null> {
  try {
    return (await list<Account>("zotero_account"))[0] ?? null;
  } catch (e) {
    if (isMissingTable((e as Error).message)) return null;
    throw e;
  }
}

/** The connected account without its key, or null. Undefined while loading. */
export function useZoteroAccount() {
  const { data, error } = useLoad(async () => {
    const a = await account();
    return a && { username: a.username };
  }, []);
  return { account: data, error };
}

/** Where a click on "Read" goes: the PDF when there is one, otherwise the paper in Zotero. */
export const readLink = (p: Paper) => (p.zotero_pdf_key ? `zotero://open-pdf/library/items/${p.zotero_pdf_key}` : p.zotero_key ? `zotero://select/library/items/${p.zotero_key}` : null);
export const folderLink = (key: string) => `zotero://select/library/collections/${key}`;

const LOCK = "zotero-sync";

export async function connect(key: string) {
  const info = await ZoteroApi.checkKey(key);
  if (!info.canWrite) throw new Error("This key is read-only. Create one with both library access and write access.");
  await upsert("zotero_account", { user_id: await currentUserId(), api_key: key, zotero_user_id: info.userId, username: info.username, library_version: null, synced_at: null }, "user_id");
  await sync(true);
}

/** Forget the key and everything learned from Zotero. Papers and folders stay on both sides. */
export async function disconnect() {
  const run = async (q: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await q;
    if (error) throw new Error(error.message);
  };
  await navigator.locks.request(LOCK, async () => {
    const user_id = await currentUserId();
    await run(sb().from("zotero_account").delete().eq("user_id", user_id));
    await run(sb().from("zotero_links").delete().eq("user_id", user_id));
    await run(sb().from("papers").update({ zotero_key: null, zotero_pdf_key: null }).eq("user_id", user_id));
    await run(sb().from("projects").update({ zotero_key: null, zotero_name: null }).eq("user_id", user_id));
    await run(sb().from("paper_folders").update({ zotero_key: null, zotero_name: null }).eq("user_id", user_id));
  });
  setStatus({ error: "", result: null, finishedAt: null });
  emitChange();
}

/** Show a folder that so far exists only in Zotero here as well. */
export async function addFromZotero(c: { key: string; name: string }) {
  await supabaseStore.invalidate();
  await insert("paper_folders", { name: c.name, zotero_key: c.key, zotero_name: c.name });
  await sync(true);
}

let again = false;
let announcing = false;

/** One sync at a time, across tabs too. Asking during a sync runs another one right after. */
export async function sync(manual = false): Promise<void> {
  if (status.running) {
    again = true;
    return;
  }
  setStatus({ running: true });
  let announce = true;
  try {
    await navigator.locks.request(LOCK, async () => {
      const a = await account();
      if (!a) {
        announce = false;
        return;
      }
      const api = new ZoteroApi(a.api_key, a.zotero_user_id);
      const once = (lastVersion: number | null) =>
        syncZotero({
          api,
          store: supabaseStore,
          lastVersion,
          confirmRemovals: (n) => manual && window.confirm(`${n} papers were removed from folders on one side and will be taken out on the other side too. No paper is deleted. Continue?`),
        });
      let result: SyncResult;
      try {
        result = await once(a.library_version);
      } catch (e) {
        if (!(e instanceof LibraryChanged)) throw e;
        await new Promise((r) => setTimeout(r, 2000));
        result = await once(null);
      }
      const { error } = await sb().from("zotero_account").update({ library_version: result.version, synced_at: new Date().toISOString() }).eq("user_id", await currentUserId());
      if (error) throw new Error(error.message);
      setStatus({ error: result.failed ? `${result.failed} changes did not reach Zotero. They are tried again at the next sync.` : "", result, finishedAt: new Date() });
      announce = result.changedHere;
    });
  } catch (e) {
    setStatus({ error: (e as Error).message });
  } finally {
    setStatus({ running: false });
    if (announce) {
      announcing = true;
      emitChange();
      announcing = false;
    }
    if (again) {
      again = false;
      void sync();
    }
  }
}

/** Keeps the folders in step: on opening, shortly after any change, and on returning to the tab. */
export function useAutoSync() {
  useEffect(() => {
    let timer: number | undefined;
    let last = Date.now();
    const soon = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        last = Date.now();
        void sync();
      }, ms);
    };
    const onChange = () => !announcing && soon(3000);
    const onShow = () => document.visibilityState === "visible" && Date.now() - last > 60_000 && soon(0);
    soon(500);
    window.addEventListener(CHANGED, onChange);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(CHANGED, onChange);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);
}
